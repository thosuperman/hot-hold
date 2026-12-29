import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import twilio from "twilio";
import type { WebSocket, WebSocketServer } from "ws";
import { toWebSocketBaseUrl, type AppConfig } from "../config.js";
import { AnthropicReader, type FactReader } from "../dialogue/reader.js";
import { AnthropicWriter, ScriptedWriter, type LineWriter } from "../dialogue/writer.js";
import { Game } from "../engine/game.js";
import type { Logger } from "../observability/logger.js";
import { SPEECH_OPTIONS } from "../telephony/speech-options.js";
import { buildRejectTwiml, buildRelayTwiml } from "../telephony/relay-twiml.js";
import { signWsToken, verifyWsToken } from "../telephony/webhook-security.js";
import { CallSession, type Timings, type VoiceSettings } from "./call-session.js";
import { HourlyLimit, type SessionGuardrails } from "./guardrails.js";
import type { Rooms } from "./rooms.js";
import { ProbeSession } from "./probe-session.js";
import { VoiceDetector } from "./voice-detector.js";
import { inboundSchema } from "./protocol.js";
import { RunTelemetry, saveReport, type RunReport } from "./telemetry.js";

interface ActiveCall {
  sessionId: string;
  callSid: string;
  twiml: string;
  /** The web page following this call, if any. */
  room: string;
  connected: boolean;
  /** A timing test call, without the game. */
  probe: boolean;
  /** From our own test page. Only these calls may keep a transcript. */
  testing: boolean;
  cut: string;
  listening: boolean;
  onVoice: (() => void) | null;
  session: CallSession | null;
  expiry: NodeJS.Timeout;
  finish: (() => void) | null;
}

export interface RelayGateway {
  answerCall(params: Record<string, string>): string;
  endCall(callSid: string): void;
  handleUpgrade(wss: WebSocketServer, request: IncomingMessage, socket: Duplex, head: Buffer): void;
  activeCount(): number;
  /** The most recent finished run, for tests and tools. */
  lastReport(): RunReport | null;
  sessionFor(callSid: string): CallSession | null;
  close(): void;
}

export function createWriter(config: AppConfig): LineWriter {
  return config.LLM_PROVIDER === "anthropic"
    ? new AnthropicWriter(config.LLM_MODEL, config.ANTHROPIC_API_KEY || undefined)
    : new ScriptedWriter();
}

export function createReader(config: AppConfig): FactReader | null {
  return config.LLM_PROVIDER === "anthropic"
    ? new AnthropicReader(config.LLM_MODEL, config.ANTHROPIC_API_KEY || undefined)
    : null;
}

export function createRelayGateway(deps: {
  config: AppConfig;
  logger: Logger;
  guardrails: SessionGuardrails;
  writer?: LineWriter;
  reader?: FactReader;
  rooms: Rooms;
  timings?: Partial<Timings>;
  seed?: () => number;
}): RelayGateway {
  const { config, logger, guardrails, rooms } = deps;
  const writer = deps.writer ?? createWriter(config);
  const reader = deps.reader ?? createReader(config);
  const nextSeed = deps.seed ?? (() => crypto.randomInt(0, 2 ** 31));
  const calls = new Map<string, ActiveCall>();
  const callerLimit = new HourlyLimit(config.MAX_CALLS_PER_CALLER_PER_HOUR);
  let last: RunReport | null = null;

  const voices: VoiceSettings = {
    mode: config.VOICE_SWITCH,
    ttsProvider: config.CONVERSATION_RELAY_TTS_PROVIDER,
    voices: { narrator: config.NARRATOR_VOICE, victoria: config.NPC_A_VOICE, greg: config.NPC_B_VOICE }
  };

  /** Counts calls per caller without keeping the number itself. */
  function overCallerLimit(from: string): boolean {
    return from !== "" && !callerLimit.take(crypto.createHmac("sha256", config.WS_AUTH_SECRET).update(from).digest("base64url"));
  }

  function release(call: ActiveCall): void {
    if (calls.get(call.callSid) !== call) return;
    calls.delete(call.callSid);
    clearTimeout(call.expiry);
    call.session?.close();
    call.finish?.();
    guardrails.end(call.sessionId);
  }

  function signatureValid(request: IncomingMessage): boolean {
    const header = request.headers["x-twilio-signature"];
    if (typeof header !== "string" || !config.TWILIO_AUTH_TOKEN) return false;
    const base = config.PUBLIC_BASE_URL.replace(/\/+$/, "");
    return [toWebSocketBaseUrl(base), base].some((b) =>
      twilio.validateRequest(config.TWILIO_AUTH_TOKEN, header, `${b}${request.url ?? ""}`, {})
    );
  }

  return {
    answerCall(params) {
      const callSid = params.CallSid ?? `CA-${crypto.randomUUID()}`;
      const known = calls.get(callSid);
      if (known) return known.twiml; // Twilio retried the webhook.

      const from = params.From ?? "";
      if (!guardrails.canStart()) {
        logger.warn("Call refused: at the limit");
        return buildRejectTwiml("Hot Hold is busy right now. Please call again in a few minutes.");
      }
      // Our own test page. Only it can choose a setup or ask for a timing call.
      const testing = config.TEST_CALL_CODE !== "" && from === "client:tester";
      const speech = testing ? SPEECH_OPTIONS[params.stt ?? ""] : undefined;
      const inBrowser = from.startsWith("client:");
      const room = params.room ?? "";
      if (inBrowser && !testing && !rooms.claim(room)) {
        return buildRejectTwiml("This call link has expired. Please press call on the website again.");
      }
      if (!inBrowser && overCallerLimit(from)) {
        return buildRejectTwiml("You have played a lot of Hot Hold this hour. Please call again later.");
      }

      const sessionId = `hh-${crypto.randomUUID().slice(0, 12)}`;
      guardrails.start(sessionId, inBrowser ? "webrtc" : "pstn");
      const base = config.PUBLIC_BASE_URL.replace(/\/+$/, "");
      const token = signWsToken({ sessionId, role: "caller" }, config.WS_AUTH_SECRET, 120);
      const sttModel = speech ? speech.model : config.CONVERSATION_RELAY_STT_MODEL;
      const listen = testing && params.ear ? params.ear === "1" : config.FAST_BARGE_IN;
      const audioToken = signWsToken({ sessionId, role: "media_stream" }, config.WS_AUTH_SECRET, 120);
      const twiml = buildRelayTwiml({
        ...(listen ? { audioUrl: `${toWebSocketBaseUrl(base)}/ws/audio/${audioToken}` } : {}),
        // The token is part of the path because not every client keeps query strings.
        wsUrl: `${toWebSocketBaseUrl(base)}/ws/relay/${token}`,
        endedUrl: `${base}/webhooks/relay-ended`,
        sttProvider: speech?.provider ?? config.CONVERSATION_RELAY_STT_PROVIDER,
        sttModel,
        ...(sttModel === "flux" ? { endOfTurn: speech ? speech.endOfTurn : config.FLUX_END_OF_TURN } : {}),
        voices
      });
      const call: ActiveCall = {
        sessionId,
        callSid,
        twiml,
        room: inBrowser ? room : "",
        connected: false,
        listening: false,
        onVoice: null,
        cut: params.cut ?? "",
        testing,
        probe: testing && params.probe === "1",
        session: null,
        finish: null,
        expiry: setTimeout(() => release(call), config.MAX_CALL_DURATION_SECONDS * 1000)
      };
      call.expiry.unref();
      calls.set(callSid, call);
      return twiml;
    },

    endCall(callSid) {
      const call = calls.get(callSid);
      if (call) release(call);
    },

    handleUpgrade(wss, request, socket, head) {
      const refuse = (status: string) => {
        socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
        socket.destroy();
      };
      const audio = (request.url ?? "").startsWith("/ws/audio/");
      const token = (request.url ?? "").split("/")[3]?.split("?")[0] ?? "";
      const verified = verifyWsToken(token, config.WS_AUTH_SECRET);
      const call = [...calls.values()].find((c) => c.sessionId === verified?.sessionId);
      const role = audio ? "media_stream" : "caller";
      if (!verified || verified.role !== role || !call || (audio ? call.listening : call.connected)) return refuse("401 Unauthorized");

      const signed = signatureValid(request);
      if (config.VALIDATE_TWILIO_SIGNATURE && !signed) {
        logger.warn("Relay connection refused: bad Twilio signature. Check PUBLIC_BASE_URL and TWILIO_AUTH_TOKEN.");
        return refuse("403 Forbidden");
      }
      if (audio) {
        call.listening = true;
        wss.handleUpgrade(request, socket, head, (ws) => bindAudio(ws, call));
        return;
      }
      call.connected = true;
      wss.handleUpgrade(request, socket, head, (ws) => bind(ws, call, signed));
    },

    activeCount: () => calls.size,
    lastReport: () => last,
    sessionFor: (callSid) => calls.get(callSid)?.session ?? null,

    close() {
      for (const call of [...calls.values()]) release(call);
    }
  };

  /** The caller's audio is checked for speech and then dropped. It is never stored. */
  function bindAudio(ws: WebSocket, call: ActiveCall): void {
    const detector = new VoiceDetector();
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(raw.toString("utf8")) as { event?: string; media?: { payload?: string } };
        if (m.event !== "media" || typeof m.media?.payload !== "string") return;
        if (detector.push(Buffer.from(m.media.payload, "base64"))) call.onVoice?.();
      } catch {
        logger.warn("Unreadable audio message");
      }
    });
    ws.on("error", (err) => logger.warn("Audio socket error", { error: err.message }));
  }

  function bindProbe(ws: WebSocket, call: ActiveCall): void {
    const probe = new ProbeSession((m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m)), `${config.PUBLIC_BASE_URL.replace(/\/+$/, "")}/audio/silence.wav`, call.cut);
    call.onVoice = () => {
      logger.info("probe event", { call: call.sessionId, type: "voice" });
      probe.onVoice();
    };
    ws.on("message", (raw) => {
      try {
        const m = inboundSchema.parse(JSON.parse(raw.toString("utf8")));
        if (m.type !== "info" || m.name !== "tokensPlayed") {
          logger.info("probe event", { call: call.sessionId, type: m.type, ...(m.type === "info" ? { name: m.name, value: m.value } : {}), ...(m.type === "error" ? { error: m.description } : {}) });
        }
        probe.handle(m);
      } catch {
        logger.warn("Unreadable probe message");
      }
    });
    ws.on("close", () => {
      probe.close();
      release(call);
    });
    ws.on("error", (err) => logger.warn("Relay socket error", { error: err.message }));
  }

  /** Sends the page a new view whenever something changed. */
  function follow(call: ActiveCall, session: CallSession): { stop: () => void } {
    if (!call.room) return { stop: () => undefined };
    let shown = "";
    const show = () => {
      const view = session.view();
      const state = JSON.stringify({ ...view, elapsedSeconds: 0 });
      if (state === shown) return;
      shown = state;
      rooms.publish(call.room, view);
    };
    const timer = setInterval(show, 120);
    return {
      stop: () => {
        clearInterval(timer);
        show();
      }
    };
  }

  function bind(ws: WebSocket, call: ActiveCall, signed: boolean): void {
    if (call.probe) return bindProbe(ws, call);
    const seed = nextSeed();
    const telemetry = new RunTelemetry({
      sessionId: call.sessionId,
      source: signed ? "live" : "simulated",
      writer: writer.name,
      voiceSwitch: voices.mode,
      seed
    });
    const session = new CallSession({
      game: new Game(seed),
      writer,
      ...(reader ? { reader } : {}),
      voices,
      telemetry,
      silenceUrl: `${config.PUBLIC_BASE_URL.replace(/\/+$/, "")}/audio/silence.wav`,
      ...(deps.timings ? { timings: deps.timings } : {}),
      send: (message) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      }
    });
    call.session = session;
    const show = follow(call, session);
    call.onVoice = () => {
      if (config.LOG_TRANSCRIPTS) logger.info("relay event", { call: call.sessionId, type: "voice" });
      session.onVoice();
    };
    call.finish = () => {
      call.finish = null;
      show.stop();
      const { game } = session;
      last = telemetry.report(
        game.getEnding()?.id ?? null,
        config.LOG_TRANSCRIPTS && call.testing ? { heardByVictoria: game.heardBy("victoria"), heardByGreg: game.heardBy("greg"), ledger: game.ledger.all(), contradictions: game.ledger.allContradictions() } : undefined
      );
      if (config.NODE_ENV !== "test") {
        try {
          saveReport(config.RUN_REPORT_DIR, last);
        } catch (err) {
          logger.error("Could not save the run report", { error: String(err) });
        }
      }
      logger.info("Call finished", { sessionId: call.sessionId, ending: last.ending, durationMs: last.durationMs });
    };

    ws.on("message", (raw) => {
      let json: unknown;
      try {
        json = JSON.parse(raw.toString("utf8"));
      } catch {
        telemetry.count("badMessages");
        return;
      }
      const parsed = inboundSchema.safeParse(json);
      if (!parsed.success) {
        telemetry.count("badMessages");
        return;
      }
      if (config.LOG_TRANSCRIPTS) {
        // Shape of each event, for test calls. The caller's words are left out.
        const m = parsed.data;
        logger.info("relay event", {
          call: call.sessionId,
          type: m.type,
          ...(m.type === "info" ? { name: m.name, value: m.value } : {}),
          ...(m.type === "dtmf" ? { digit: m.digit } : {})
        });
      }
      if (parsed.data.type === "error") {
        logger.error("ConversationRelay reported an error", { description: parsed.data.description });
      }
      session.handle(parsed.data);
    });
    ws.on("close", () => release(call));
    ws.on("error", (err) => logger.warn("Relay socket error", { error: err.message }));
  }
}

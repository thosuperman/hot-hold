import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { DeepgramVoice } from "./telephony/deepgram-voice.js";
import { WebSocketServer, type WebSocket } from "ws";
import { ConferenceMuteAdapter } from "./audio-routing/conference-mute-adapter.js";
import {
  MediaStreamsFallbackAdapter,
  type MediaStreamInboundMessage
} from "./audio-routing/media-streams-fallback.js";
import {
  hasTwilioCoreCredentials,
  hasTwilioWebRtcCredentials,
  toWebSocketBaseUrl,
  type AppConfig
} from "./config.js";
import { createFloorControlStore, type FloorControlStore } from "./floor-control/store.js";
import { TurnManager } from "./floor-control/turn-manager.js";
import { GameStateMachine, SessionGuardrails } from "./game/state-machine.js";
import type { ConversationRelayInboundMessage } from "./npc/conversation-relay.js";
import {
  NpcOrchestrator,
  ScriptedPocResponder,
  type NpcResponder
} from "./npc/orchestrator.js";
import { createLogger, type Logger } from "./observability/logger.js";
import { createRelayGateway, type RelayGateway } from "./session/relay-gateway.js";
import type { LineWriter } from "./dialogue/writer.js";
import type { Timings } from "./session/call-session.js";
import { PocTelemetryCollector } from "./poc/telemetry.js";
import {
  buildConversationRelayAppTwiml,
  buildMediaStreamsFallbackTwiml,
  buildRejectTwiml
} from "./telephony/twiml-builder.js";
import { TwilioTelephonyAdapter } from "./telephony/twilio-adapter.js";
import type { CallerChannel, NpcRole, TelephonyAdapter } from "./telephony/types.js";
import {
  createTwilioSignatureMiddleware,
  signWsToken,
  verifyWsToken
} from "./telephony/webhook-security.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ServerDependencies {
  config: AppConfig;
  logger?: Logger;
  telephony?: TelephonyAdapter;
  floorStore?: FloorControlStore;
  responder?: NpcResponder;
  /** Overrides for the single-connection mode, used by tests. */
  relay?: { writer?: LineWriter; timings?: Partial<Timings>; seed?: () => number };
}

export interface HotHoldServer {
  app: express.Express;
  httpServer: http.Server;
  wss: WebSocketServer;
  conferenceAdapter: ConferenceMuteAdapter;
  mediaStreamsFallback: MediaStreamsFallbackAdapter;
  orchestrator: NpcOrchestrator;
  turnManager: TurnManager;
  telemetry: PocTelemetryCollector;
  guardrails: SessionGuardrails;
  sessions: Map<string, GameStateMachine>;
  relay: RelayGateway;
  close(): Promise<void>;
}

export function createHotHoldServer(deps: ServerDependencies): HotHoldServer {
  const { config } = deps;
  const logger = deps.logger ?? createLogger("hot-hold", config.NODE_ENV === "test");
  const telephony = deps.telephony ?? new TwilioTelephonyAdapter(config, logger);
  const floorStore = deps.floorStore ?? createFloorControlStore(config.REDIS_URL);
  const responder = deps.responder ?? new ScriptedPocResponder();

  const telemetry = new PocTelemetryCollector();
  const sessions = new Map<string, GameStateMachine>();
  const callSidToSessionId = new Map<string, string>();
  const guardrails = new SessionGuardrails({
    maxConcurrentSessions: config.MAX_CONCURRENT_SESSIONS,
    maxCallDurationSeconds: config.MAX_CALL_DURATION_SECONDS,
    dailySpendCapUsd: config.DAILY_SPEND_CAP_USD,
    costPerMinPstnUsd: config.ESTIMATED_COST_PER_MIN_PSTN_USD,
    costPerMinWebRtcUsd: config.ESTIMATED_COST_PER_MIN_WEBRTC_USD
  });

  const deepgram = new DeepgramVoice(config.DEEPGRAM_API_KEY, config.PUBLIC_BASE_URL.replace(/\/+$/, ""));
  const relay = createRelayGateway({ config, logger, guardrails, deepgram, ...deps.relay });

  let orchestratorRef: NpcOrchestrator | null = null;

  const turnManager = new TurnManager(
    floorStore,
    {
      maxTurns: config.MAX_HOLD_TURNS,
      safetyTimeoutMs: config.HOLD_SAFETY_TIMEOUT_MS,
      interNpcPauseMs: config.INTER_NPC_PAUSE_MS,
      speakerFallbackTimeoutMs: config.SPEAKER_FALLBACK_TIMEOUT_MS
    },
    logger,
    {
      onDispatchNpcTurn: async (sessionId, speaker, turnIndex) => {
        await orchestratorRef?.dispatchPrivateHoldTurn(sessionId, speaker, turnIndex);
      },
      onHoldWindowEnded: (sessionId) => {
        const win = turnManager.getWindow(sessionId);
        telemetry.recordHoldWindowEnded(sessionId, win?.interNpcPausesMs ?? []);
      },
      onOverlapDetected: (sessionId) => {
        telemetry.recordOverlapCollision(sessionId);
      }
    }
  );

  const orchestrator = new NpcOrchestrator(turnManager, responder, logger, {
    onPromptReceivedWhileMuted: (sessionId, role, voicePrompt) => {
      telemetry.recordMutedPromptBleed(sessionId, role, voicePrompt);
    },
    onAiLegDtmfObserved: (sessionId, _role, _digit, humanMuted) => {
      telemetry.recordAiLegDtmf(sessionId, humanMuted);
    },
    onInterruptObserved: ({ sessionId, truncated }) => {
      telemetry.recordInterrupt(sessionId, truncated);
    },
    onNpcResponseSent: ({ sessionId, latencyMs }) => {
      telemetry.recordNpcResponseLatency(sessionId, latencyMs);
    }
  });
  orchestratorRef = orchestrator;

  const onHoldToggle = (event: {
    sessionId: string;
    previousMuted: boolean;
    nextMuted: boolean;
    source: "hangupOnStar" | "rest_api" | "media_streams_dtmf";
    latencyMs?: number;
  }) => {
    telemetry.recordHoldToggle(
      event.sessionId,
      event.previousMuted,
      event.nextMuted,
      event.source,
      event.latencyMs
    );

    const game = sessions.get(event.sessionId);
    if (game) {
      if (event.nextMuted) {
        game.enterFakeHold();
        telemetry.recordHoldWindowStarted(event.sessionId);
      } else {
        const { holdDurationMs } = game.exitFakeHold();
        telemetry.recordMuteDuration(event.sessionId, holdDurationMs);
      }
    }
    void orchestrator.setFakeHoldMode(event.sessionId, event.nextMuted);
  };

  const conferenceAdapter = new ConferenceMuteAdapter(
    telephony,
    logger,
    onHoldToggle,
    (sessionId, gapMs) => telemetry.recordRejoinGap(sessionId, gapMs)
  );

  const mediaStreamsFallback = new MediaStreamsFallbackAdapter(logger, {
    onHoldToggle
  });

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());

  const publicPocDir = path.resolve(__dirname, "../public/poc");
  app.use("/poc", express.static(publicPocDir));

  const twilioSigMiddleware = createTwilioSignatureMiddleware(config);

  app.get("/audio/line/:file", (req, res) => {
    void deepgram.serve(String(req.params.file).split(".")[0]!, res);
  });

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "hot-hold-poc",
      audioRoutingMode: config.AUDIO_ROUTING_MODE,
      redisConfigured: Boolean(config.REDIS_URL),
      twilioCoreReady: hasTwilioCoreCredentials(config),
      twilioWebRtcReady: hasTwilioWebRtcCredentials(config),
      activeSessions: guardrails.getActiveCount(),
      dailySpendUsd: guardrails.getDailySpendUsd()
    });
  });

  const handleVoiceEntry = async (
    req: express.Request,
    res: express.Response
  ) => {
    if (config.AUDIO_ROUTING_MODE === "single-relay") {
      res.type("text/xml").send(relay.answerCall(req.body as Record<string, string>));
      return;
    }

    const check = guardrails.canStartSession();
    if (!check.allowed) {
      res
        .type("text/xml")
        .send(buildRejectTwiml(`Hot Hold is currently at capacity. ${check.reason}`));
      return;
    }

    const callSid = String(req.body.CallSid ?? `CA-${crypto.randomUUID()}`);
    const from = String(req.body.From ?? "");
    const channel: CallerChannel = from.startsWith("client:") ? "webrtc" : "pstn";
    const sessionId = `hh-${crypto.randomUUID().slice(0, 12)}`;
    const conferenceName = `hot-hold-${sessionId}`;

    const game = new GameStateMachine(sessionId);
    game.startCall();
    game.enterPublic();
    sessions.set(sessionId, game);
    callSidToSessionId.set(callSid, sessionId);
    guardrails.registerSession(sessionId, channel);
    orchestrator.registerSession(sessionId, game);
    telemetry.initSession(sessionId, channel, config.AUDIO_ROUTING_MODE);

    const baseUrl = config.PUBLIC_BASE_URL.replace(/\/+$/, "");
    const wsBase = toWebSocketBaseUrl(baseUrl);

    if (config.AUDIO_ROUTING_MODE === "media-streams-fallback") {
      const token = signWsToken(
        { sessionId, role: "media_stream" },
        config.WS_AUTH_SECRET
      );
      const twiml = buildMediaStreamsFallbackTwiml({
        wsUrl: `${wsBase}/ws/media-stream?token=${encodeURIComponent(token)}`,
        sessionId,
        callerChannel: channel
      });
      res.type("text/xml").send(twiml);
      return;
    }

    const toggleActionUrl = `${baseUrl}/webhooks/toggle-hold?session=${encodeURIComponent(sessionId)}`;
    const statusCallbackUrl = `${baseUrl}/webhooks/conference-events?session=${encodeURIComponent(sessionId)}`;

    const { twiml } = conferenceAdapter.initSession({
      sessionId,
      conferenceName,
      humanCallSid: callSid,
      toggleActionUrl,
      statusCallbackUrl
    });

    res.type("text/xml").send(twiml);

    // Spawn 2x To=app:AP... AI legs staggered >=1.1s to respect 1 CPS default outbound limit.
    if (hasTwilioCoreCredentials(config) || deps.telephony) {
      const spawnStarted = Date.now();
      void telephony
        .spawnAiParticipantsStaggered({
          conferenceName,
          sessionId,
          staggerMs: config.AI_LEG_STAGGER_MS,
          legs: [
            { role: "npc_a", label: "npc_a" },
            { role: "npc_b", label: "npc_b" }
          ]
        })
        .then((spawned) => {
          const perLeg = spawned.map((p) => p.createdAtMs - p.requestedAtMs);
          telemetry.recordAiSpawnMetrics(sessionId, perLeg, Date.now() - spawnStarted);
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("429") || msg.toLowerCase().includes("cps")) {
            telemetry.recordCps429(sessionId);
          }
          logger.error("Failed to spawn AI conference legs", { sessionId, error: msg });
        });
    }
  };

  app.post("/webhooks/voice", twilioSigMiddleware, (req, res) => {
    void handleVoiceEntry(req, res);
  });

  app.post("/webhooks/toggle-hold", twilioSigMiddleware, async (req, res) => {
    const sessionId = String(req.query.session ?? "");
    const callSid = String(req.body.CallSid ?? "");
    const callStatus = String(req.body.CallStatus ?? "in-progress");
    const dialCallStatus = req.body.DialCallStatus
      ? String(req.body.DialCallStatus)
      : undefined;

    const baseUrl = config.PUBLIC_BASE_URL.replace(/\/+$/, "");
    const toggleActionUrl = `${baseUrl}/webhooks/toggle-hold?session=${encodeURIComponent(sessionId)}`;

    const result = await conferenceAdapter.handleHangupOnStarCallback({
      sessionId,
      callSid,
      callStatus,
      dialCallStatus,
      toggleActionUrl,
      chimeUrl: config.HOLD_CHIME_URL || undefined
    });

    if (result.action === "hangup_cleanup") {
      await finalizeSession(sessionId);
    }

    res.type("text/xml").send(result.twiml);
  });

  app.post("/webhooks/conference-events", twilioSigMiddleware, async (req, res) => {
    const sessionId = String(req.query.session ?? "");
    const conferenceSid = String(req.body.ConferenceSid ?? "");
    const friendlyName = String(req.body.FriendlyName ?? "");
    const statusCallbackEvent = String(req.body.StatusCallbackEvent ?? "");
    const sequenceNumber = req.body.SequenceNumber
      ? Number(req.body.SequenceNumber)
      : undefined;
    const callSid = req.body.CallSid ? String(req.body.CallSid) : undefined;
    const participantLabel = req.body.ParticipantLabel
      ? String(req.body.ParticipantLabel)
      : undefined;
    const muted =
      typeof req.body.Muted === "string"
        ? req.body.Muted.toLowerCase() === "true"
        : undefined;

    // Idempotency check against duplicate Twilio webhook deliveries
    const dedupeKey = `conf:${conferenceSid}:${sequenceNumber ?? "na"}:${statusCallbackEvent}:${callSid ?? ""}`;
    const isFresh = await floorStore.claimCallbackKey(dedupeKey, 120_000);
    if (!isFresh) {
      res.status(200).json({ deduplicated: true });
      return;
    }

    conferenceAdapter.handleConferenceEvent(sessionId, {
      conferenceSid,
      friendlyName,
      statusCallbackEvent,
      callSid,
      participantLabel,
      muted,
      sequenceNumber,
      timestampMs: Date.now()
    });

    if (
      statusCallbackEvent === "participant-speech-stop" &&
      (participantLabel === "npc_a" || participantLabel === "npc_b")
    ) {
      await turnManager.onSpeakerStopped(sessionId, participantLabel);
    }

    if (statusCallbackEvent === "conference-end") {
      await finalizeSession(sessionId);
    }

    res.status(200).json({ ok: true });
  });

  app.post("/webhooks/relay-ended", twilioSigMiddleware, (req, res) => {
    relay.endCall(String(req.body.CallSid ?? ""));
    res.type("text/xml").send("<Response><Hangup/></Response>");
  });

  app.post("/webhooks/call-status", twilioSigMiddleware, async (req, res) => {
    const callSid = String(req.body.CallSid ?? "");
    const callStatus = String(req.body.CallStatus ?? "").toLowerCase();
    if (["completed", "failed", "canceled", "busy", "no-answer"].includes(callStatus)) relay.endCall(callSid);
    const errorCode = req.body.ErrorCode ? String(req.body.ErrorCode) : "";
    const sessionId =
      String(req.query.session ?? "") || callSidToSessionId.get(callSid) || "";

    if (sessionId && errorCode === "64108") {
      telemetry.recordRtpTimeout64108(sessionId);
    }

    if (
      sessionId &&
      (callStatus === "completed" ||
        callStatus === "failed" ||
        callStatus === "canceled")
    ) {
      await finalizeSession(sessionId);
    }

    res.status(200).json({ ok: true });
  });

  /**
   * TwiML Application voice webhook:
   * - When invoked by To=app:AP...?role=npc_a&session=... -> returns <Connect><ConversationRelay>
   * - When invoked by a browser WebRTC client (no role param) -> routes into handleVoiceEntry
   */
  app.post("/webhooks/twiml-app", twilioSigMiddleware, (req, res) => {
    const roleParam = String(req.query.role ?? req.body.role ?? "");
    const sessionId = String(req.query.session ?? req.body.session ?? "");

    if (roleParam !== "npc_a" && roleParam !== "npc_b") {
      void handleVoiceEntry(req, res);
      return;
    }

    const role: NpcRole = roleParam;
    const baseUrl = config.PUBLIC_BASE_URL.replace(/\/+$/, "");
    const wsBase = toWebSocketBaseUrl(baseUrl);
    const token = signWsToken({ sessionId, role }, config.WS_AUTH_SECRET);
    const voice = role === "npc_a" ? config.NPC_A_VOICE : config.NPC_B_VOICE;

    const welcomeGreeting =
      role === "npc_a"
        ? "Welcome to the final round at Apex Corp. Press star anytime if you need to put us on a quick hold."
        : undefined;

    const twiml = buildConversationRelayAppTwiml({
      wsUrl: `${wsBase}/ws/conversation-relay?token=${encodeURIComponent(token)}`,
      voice,
      ttsProvider: config.CONVERSATION_RELAY_TTS_PROVIDER,
      sttProvider: config.CONVERSATION_RELAY_STT_PROVIDER,
      dtmfDetection: true,
      interruptible: "speech",
      welcomeGreeting,
      customParameters: { sessionId, role }
    });

    res.type("text/xml").send(twiml);
  });

  // ---- PoC Control & Telemetry API ----

  // Browser test calls. Closed without a code, because each call costs money.
  app.post("/api/test/token", (req, res) => {
    const expected = config.TEST_CALL_CODE;
    if (!expected) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const digest = (v: string) => crypto.createHash("sha256").update(v).digest();
    if (!crypto.timingSafeEqual(digest(String(req.body?.code ?? "")), digest(expected))) {
      res.status(403).json({ error: "Wrong access code" });
      return;
    }
    try {
      res.json(telephony.createWebRtcToken({ identity: "tester" }));
    } catch (err) {
      logger.error("Could not create a call token", { error: String(err) });
      res.status(503).json({ error: "Browser calls are not set up" });
    }
  });
  // Played to cut a line short when the caller starts to speak.
  app.get("/audio/silence.wav", (_req, res) => res.sendFile(path.resolve(__dirname, "../public/silence.wav"), { maxAge: "1d" }));
  if (config.TEST_CALL_CODE) {
    app.get("/test", (_req, res) => res.sendFile(path.resolve(__dirname, "../public/test.html")));
    app.get("/test/probe.js", (_req, res) => res.sendFile(path.resolve(__dirname, "../public/test-probe.js")));
    app.use("/test/clips", express.static(path.resolve(__dirname, "../public/test-clips")));
    app.get("/test/voice-sdk.js", (_req, res) =>
      res.sendFile(path.resolve(__dirname, "../node_modules/@twilio/voice-sdk/dist/twilio.min.js"))
    );
  }

  // These routes have no login, so they stay closed unless switched on for a test session.
  app.use("/api/poc", (_req, res, next) => {
    if (config.POC_API_ENABLED || config.NODE_ENV === "test") next();
    else res.status(404).json({ error: "Not found" });
  });

  app.get("/api/poc/token", (req, res) => {
    const identity = String(req.query.identity ?? `player-${crypto.randomUUID().slice(0, 8)}`);
    try {
      const tokenPayload = telephony.createWebRtcToken({ identity });
      res.json(tokenPayload);
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : "Twilio WebRTC token unavailable"
      });
    }
  });

  app.get("/api/poc/sessions", (_req, res) => {
    const list = Array.from(sessions.values()).map((game) => game.toPublicSnapshot());
    res.json({ sessions: list });
  });

  app.post("/api/poc/sessions/:sessionId/mute", async (req, res) => {
    const sessionId = req.params.sessionId;
    const muted = Boolean(req.body?.muted);

    try {
      const adapter =
        config.AUDIO_ROUTING_MODE === "media-streams-fallback"
          ? mediaStreamsFallback
          : conferenceAdapter;
      const event = await adapter.setHumanMuted(sessionId, muted, "rest_api");
      res.json({ ok: true, event });
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : "Failed to toggle mute"
      });
    }
  });

  app.get("/api/poc/sessions/:sessionId/metrics", (req, res) => {
    const summary = telemetry.buildSummary(req.params.sessionId);
    if (!summary) {
      res.status(404).json({ error: "Session telemetry not found" });
      return;
    }
    const game = sessions.get(req.params.sessionId);
    res.json({
      telemetry: summary,
      game: game ? game.toPublicSnapshot() : null
    });
  });

  async function finalizeSession(sessionId: string): Promise<void> {
    await turnManager.cleanupSession(sessionId);
    await conferenceAdapter.cleanupSession(sessionId);
    await mediaStreamsFallback.cleanupSession(sessionId);
    orchestrator.cleanupSession(sessionId);
    const game = sessions.get(sessionId);
    if (game && game.getPhase() !== "ENDED") {
      game.resolveOnTimeout();
    }
    const { estimatedCostUsd } = guardrails.endSession(sessionId);
    telemetry.recordEstimatedCost(sessionId, estimatedCostUsd);
  }

  // ---- HTTP + WebSocket Server ----

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  httpServer.on("upgrade", (request, socket, head) => {
    const reqUrl = new URL(request.url ?? "/", "http://localhost");
    const pathname = reqUrl.pathname;
    if (pathname.startsWith("/ws/relay/") || pathname.startsWith("/ws/audio/")) {
      relay.handleUpgrade(wss, request, socket, head);
      return;
    }
    const token = reqUrl.searchParams.get("token") ?? "";
    const verified = verifyWsToken(token, config.WS_AUTH_SECRET);

    if (!verified) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    if (
      pathname === "/ws/conversation-relay" &&
      (verified.role === "npc_a" || verified.role === "npc_b")
    ) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        bindConversationRelaySocket(ws, verified.sessionId, verified.role as NpcRole);
      });
      return;
    }

    if (pathname === "/ws/media-stream" && verified.role === "media_stream") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        bindMediaStreamSocket(ws, verified.sessionId);
      });
      return;
    }

    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
  });

  function bindConversationRelaySocket(ws: WebSocket, sessionId: string, role: NpcRole): void {
    orchestrator.attachConnection(sessionId, role, {
      send: (msg) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      },
      close: () => {
        if (ws.readyState === ws.OPEN) {
          ws.close();
        }
      }
    });

    ws.on("message", (raw) => {
      try {
        const parsed = JSON.parse(raw.toString("utf8")) as ConversationRelayInboundMessage;
        void orchestrator.handleInboundMessage(sessionId, role, parsed);
      } catch (err) {
        logger.warn("Malformed ConversationRelay JSON frame", {
          sessionId,
          role,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    });

    ws.on("close", () => {
      orchestrator.detachConnection(sessionId, role);
    });
  }

  function bindMediaStreamSocket(ws: WebSocket, sessionId: string): void {
    mediaStreamsFallback.attachConnection(sessionId, {
      send: (msg) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      }
    });

    ws.on("message", (raw) => {
      try {
        const parsed = JSON.parse(raw.toString("utf8")) as MediaStreamInboundMessage;
        void mediaStreamsFallback.handleInboundMessage(sessionId, parsed);
      } catch (err) {
        logger.warn("Malformed Media Streams JSON frame", {
          sessionId,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    });

    ws.on("close", () => {
      void mediaStreamsFallback.cleanupSession(sessionId);
    });
  }

  return {
    app,
    httpServer,
    wss,
    conferenceAdapter,
    mediaStreamsFallback,
    orchestrator,
    turnManager,
    telemetry,
    guardrails,
    sessions,
    relay,
    async close() {
      relay.close();
      for (const sessionId of Array.from(sessions.keys())) {
        await turnManager.cleanupSession(sessionId);
      }
      await floorStore.close();
      // Open calls would otherwise keep the process alive for ever.
      for (const client of wss.clients) client.terminate();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  };
}

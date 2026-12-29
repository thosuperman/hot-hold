import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer } from "ws";
import { hasBrowserCalls, type AppConfig } from "./config.js";
import type { FactReader } from "./dialogue/reader.js";
import type { LineWriter } from "./dialogue/writer.js";
import { createLogger, type Logger } from "./observability/logger.js";
import type { Timings } from "./session/call-session.js";
import { HourlyLimit, SessionGuardrails } from "./session/guardrails.js";
import { createRelayGateway, type RelayGateway } from "./session/relay-gateway.js";
import { Rooms } from "./session/rooms.js";
import { createCallToken } from "./telephony/call-token.js";
import { createTwilioSignatureMiddleware } from "./telephony/webhook-security.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Everything the page loads comes from this site, apart from Twilio's own call servers. */
const PAGE_POLICY = [
  "default-src 'self'",
  "connect-src 'self' https://*.twilio.com wss://*.twilio.com",
  "media-src 'self' blob: https://*.twilio.com",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join("; ");

export interface ServerDependencies {
  config: AppConfig;
  logger?: Logger;
  /** Replacements used by tests. */
  relay?: { writer?: LineWriter; reader?: FactReader; timings?: Partial<Timings>; seed?: () => number };
}

export interface HotHoldServer {
  app: express.Express;
  httpServer: http.Server;
  relay: RelayGateway;
  close(): Promise<void>;
}

export function createHotHoldServer(deps: ServerDependencies): HotHoldServer {
  const { config } = deps;
  const logger = deps.logger ?? createLogger("hot-hold", config.NODE_ENV === "test");
  const guardrails = new SessionGuardrails({
    maxConcurrentSessions: config.MAX_CONCURRENT_SESSIONS,
    dailySpendCapUsd: config.DAILY_SPEND_CAP_USD,
    costPerMinPstnUsd: config.ESTIMATED_COST_PER_MIN_PSTN_USD,
    costPerMinWebRtcUsd: config.ESTIMATED_COST_PER_MIN_WEBRTC_USD
  });
  const rooms = new Rooms();
  const relay = createRelayGateway({ config, logger, guardrails, rooms, ...deps.relay });
  const visitorCalls = new HourlyLimit(config.MAX_CALLS_PER_CALLER_PER_HOUR);
  const codeTries = new HourlyLimit(200);
  /** Visitors are counted by a keyed hash, so no address is stored. */
  const visitor = (req: express.Request) =>
    crypto.createHmac("sha256", config.WS_AUTH_SECRET).update(req.ip ?? "").digest("base64url");

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": PAGE_POLICY,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "microphone=(self), camera=(), geolocation=()"
    });
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", activeCalls: guardrails.activeCount() });
  });

  // ---- Twilio ----

  const fromTwilio = [express.urlencoded({ extended: false, limit: "20kb" }), createTwilioSignatureMiddleware(config)];
  const answer: express.RequestHandler = (req, res) => {
    res.type("text/xml").send(relay.answerCall(req.body as Record<string, string>));
  };
  app.post("/webhooks/voice", fromTwilio, answer);
  app.post("/webhooks/twiml-app", fromTwilio, answer);
  app.post("/webhooks/relay-ended", fromTwilio, ((req, res) => {
    relay.endCall(String(req.body.CallSid ?? ""));
    res.type("text/xml").send("<Response><Hangup/></Response>");
  }) as express.RequestHandler);
  app.post("/webhooks/call-status", fromTwilio, ((req, res) => {
    if (["completed", "busy", "failed", "no-answer", "canceled"].includes(String(req.body.CallStatus))) {
      relay.endCall(String(req.body.CallSid ?? ""));
    }
    res.sendStatus(204);
  }) as express.RequestHandler);
  // Played to cut a line short when the caller starts to speak.
  app.get("/audio/silence.wav", (_req, res) => res.sendFile(path.join(ROOT, "public/silence.wav"), { maxAge: "1d" }));

  // ---- The website ----

  app.get("/api/status", (_req, res) => {
    res.set("Cache-Control", "no-store").json({
      phone: config.TWILIO_PHONE_NUMBER || null,
      browserCalls: hasBrowserCalls(config),
      open: guardrails.canStart()
    });
  });

  app.post("/api/call", (req, res) => {
    res.set("Cache-Control", "no-store");
    const refuse = (status: number, error: string) => void res.status(status).json({ error });
    if (!hasBrowserCalls(config)) return refuse(503, "Browser calls are closed right now.");
    if (!guardrails.canStart()) return refuse(503, "All lines are busy. Please try again in a few minutes.");
    if (!visitorCalls.take(visitor(req))) return refuse(429, "That's a lot of interviews for one hour. Please come back later.");
    const room = rooms.open();
    if (!room) return refuse(503, "All lines are busy. Please try again in a few minutes.");
    res.json({ token: createCallToken(config, `web-${crypto.randomBytes(6).toString("hex")}`), room });
  });

  app.get("/api/live/:room", (req, res) => {
    let stop: (() => void) | null = null;
    const start = () => res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    stop = rooms.watch(req.params.room, (view) => {
      if (!res.headersSent) start();
      res.write(`data: ${JSON.stringify(view)}\n\n`);
      if (view.over) res.end();
    });
    if (!stop) return void res.status(404).json({ error: "No such call" });
    if (!res.headersSent) start().flushHeaders();
    const beat = setInterval(() => res.write(": still here\n\n"), 15_000);
    res.on("close", () => {
      clearInterval(beat);
      stop?.();
    });
  });

  app.get("/vendor/voice-sdk.js", (_req, res) =>
    res.sendFile(path.join(ROOT, "node_modules/@twilio/voice-sdk/dist/twilio.min.js"), { maxAge: "1d" })
  );
  app.use(express.static(path.join(ROOT, "public/site"), {
      extensions: ["html"],
      // Fonts never change. Everything else is checked each time, so a page never mixes two releases.
      setHeaders: (res, file) => void res.set("Cache-Control", file.endsWith(".woff2") ? "public, max-age=31536000, immutable" : "no-cache")
    }));

  // ---- Our own test page. Closed without a code. ----

  if (config.TEST_CALL_CODE) {
    const digest = (v: string) => crypto.createHash("sha256").update(v).digest();
    app.post("/api/test/token", express.json({ limit: "1kb" }), (req, res) => {
      if (!codeTries.take(visitor(req)) || !crypto.timingSafeEqual(digest(String(req.body?.code ?? "")), digest(config.TEST_CALL_CODE))) {
        res.status(403).json({ error: "Wrong access code" });
        return;
      }
      res.json({ token: createCallToken(config, "tester") });
    });
    app.use("/test", (_req, res, next) => {
      res.removeHeader("Content-Security-Policy");
      next();
    });
    app.use("/test", express.static(path.join(ROOT, "public/test"), { extensions: ["html"] }));
  }

  app.use((_req, res) => void res.status(404).sendFile(path.join(ROOT, "public/site/404.html")));
  app.use(((err, _req, res, _next) => {
    const status = (err as { status?: number }).status ?? 500;
    if (status >= 500) logger.error("Request failed", { error: String(err) });
    if (res.headersSent) return void res.end();
    res.status(status).json({ error: "Something went wrong" });
  }) as express.ErrorRequestHandler);

  // ---- Call audio and events ----

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  httpServer.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (/^\/ws\/(relay|audio)\//.test(request.url ?? "")) return relay.handleUpgrade(wss, request, socket, head);
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
  });

  return {
    app,
    httpServer,
    relay,
    async close() {
      relay.close();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      httpServer.closeAllConnections();
      if (httpServer.listening) await new Promise<void>((r) => httpServer.close(() => r()));
    }
  };
}

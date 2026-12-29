import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createHotHoldServer, type HotHoldServer } from "../src/server.js";
import type { LiveView } from "../src/session/call-session.js";
import { HourlyLimit, SessionGuardrails } from "../src/session/guardrails.js";
import { Rooms } from "../src/session/rooms.js";
import { FakeRelay } from "../src/tools/fake-relay.js";

let server: HotHoldServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

const KEYS = {
  TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000",
  TWILIO_API_KEY: "SK00000000000000000000000000000000",
  TWILIO_API_SECRET: "not-a-real-secret",
  TWILIO_TWIML_APP_SID: "AP00000000000000000000000000000000"
};

async function open(env: Record<string, string> = KEYS) {
  const config = loadConfig({ NODE_ENV: "test", VALIDATE_TWILIO_SIGNATURE: "false", WS_AUTH_SECRET: "server-test-secret", ...env });
  server = createHotHoldServer({ config, relay: { seed: () => 1, timings: { msPerChar: 1, endMarginMs: 60, returnDelayMs: 10, keyDebounceMs: 0 } } });
  await new Promise<void>((r) => server!.httpServer.listen(0, "127.0.0.1", r));
  config.PUBLIC_BASE_URL = `http://127.0.0.1:${(server.httpServer.address() as { port: number }).port}`;
  const base = config.PUBLIC_BASE_URL;
  const post = (path: string, body: Record<string, string> = {}) =>
    fetch(base + path, { method: "POST", body: new URLSearchParams(body), headers: { "content-type": "application/x-www-form-urlencoded" } });
  return { base, post };
}

describe("limits", () => {
  const rules = { maxConcurrentSessions: 2, dailySpendCapUsd: 0.5, costPerMinPstnUsd: 0.1, costPerMinWebRtcUsd: 0.1 };

  it("caps calls at once and money per day, and starts fresh the next day", () => {
    const g = new SessionGuardrails(rules);
    g.start("a", "pstn", 0);
    expect(g.canStart(0)).toBe(true);
    g.start("b", "webrtc", 0);
    expect(g.canStart(0)).toBe(false);
    g.end("a", 60_000 * 6);
    expect(g.spentTodayUsd(60_000 * 6)).toBeCloseTo(0.6);
    expect(g.canStart(60_000 * 6)).toBe(false);
    g.end("a", 60_000 * 60);
    expect(g.spentTodayUsd(60_000 * 60)).toBeCloseTo(0.6);
    expect(g.canStart(86_400_000)).toBe(true);
  });

  it("counts per key and forgets after an hour", () => {
    const limit = new HourlyLimit(2);
    expect([limit.take("a", 0), limit.take("a", 1), limit.take("a", 2), limit.take("b", 2)]).toEqual([true, true, false, true]);
    expect(limit.take("a", 3_600_002)).toBe(true);
  });

  it("admits one call per room, and none after it expires", () => {
    const rooms = new Rooms();
    const id = rooms.open(0)!;
    expect([rooms.claim("made-up", 1), rooms.claim(id, 1), rooms.claim(id, 2)]).toEqual([false, true, false]);
    expect(rooms.claim(rooms.open(0)!, 600_000)).toBe(false);
  });
});

describe("public site", () => {
  it("gives no secrets, and no made-up phone number", async () => {
    const { base } = await open({ ...KEYS, TWILIO_PHONE_NUMBER: "+15551234567" });
    const status = await (await fetch(`${base}/api/status`)).json();
    expect(status).toEqual({ phone: null, browserCalls: true, open: true });
    const text = await (await fetch(`${base}/health`)).text();
    expect(text).toBe(JSON.stringify({ status: "ok", activeCalls: 0 }));
    const page = await fetch(base);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect((await fetch(`${base}/.env`)).status).toBe(404);
    expect((await fetch(`${base}/test`)).status).toBe(404);
  });

  it("is honest when browser calls are not set up", async () => {
    const { post } = await open({});
    expect((await post("/api/call")).status).toBe(503);
  });

  it("limits how often one visitor can call", async () => {
    const { post } = await open({ ...KEYS, MAX_CALLS_PER_CALLER_PER_HOUR: "2" });
    expect([(await post("/api/call")).status, (await post("/api/call")).status, (await post("/api/call")).status]).toEqual([200, 200, 429]);
  });

  it("refuses a browser call without a fresh room, or with test settings", async () => {
    const { post } = await open({ ...KEYS, TEST_CALL_CODE: "test-code-123456" });
    const call = async (body: Record<string, string>) => (await post("/webhooks/voice", { CallSid: `CA${Math.random()}`, ...body })).text();
    expect(await call({ From: "client:web-1" })).toContain("<Hangup");
    expect(await call({ From: "client:web-1", room: "guess", probe: "1" })).toContain("<Hangup");
    const { room } = await (await post("/api/call")).json();
    expect(await call({ From: "client:web-1", room })).toContain("<ConversationRelay");
    expect(await call({ From: "client:web-1", room })).toContain("<Hangup");
    expect(await call({ From: "client:tester" })).toContain("<ConversationRelay");
  });

  it("shows the page only what the player has heard, until the game is over", async () => {
    const { base, post } = await open();
    const { room } = await (await post("/api/call")).json();
    const relay = new FakeRelay({ baseUrl: base, from: "client:web-1", params: { room } });
    await relay.connect();
    const views: LiveView[] = [];
    const stream = await fetch(`${base}/api/live/${room}`);
    const done = (async () => {
      let text = "";
      for await (const part of stream.body!.pipeThrough(new TextDecoderStream())) {
        text += part;
        for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
          if (text.startsWith("data: ")) views.push(JSON.parse(text.slice(6, end)) as LiveView);
          text = text.slice(end + 2);
        }
      }
    })();
    const game = () => server!.relay.sessionFor(relay.callSid)!.game;
    await relay.until(() => relay.lines.length >= 2 && !relay.speaking(), "the opening");
    relay.press();
    await relay.until(() => game().snapshot().discovered.length > 0, "a discovery");
    await relay.until(() => game().getPhase() === "public" && !relay.speaking(), "the return");
    const { secrets } = game().caseFile;
    relay.hangUp();
    await done;
    expect(views.length).toBeGreaterThan(2);
    expect(views.at(-1)!.over).toBe(true);
    expect(views.some((v) => v.phase === "hold")).toBe(true);
    for (const v of views) {
      const shown = JSON.stringify(v);
      const known = new Set(v.discovered.map((d) => d.id));
      for (const s of secrets) if (!known.has(s.id)) expect(shown).not.toContain(s.label);
    }
  });

  it("does not reveal whether a room exists beyond its own id", async () => {
    const { base } = await open();
    expect((await fetch(`${base}/api/live/nope`)).status).toBe(404);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { loadConfig } from "../src/config.js";
import { createHotHoldServer, type HotHoldServer } from "../src/server.js";
import type { TelephonyAdapter } from "../src/telephony/types.js";
import { signWsToken } from "../src/telephony/webhook-security.js";

function createMockTelephony(): TelephonyAdapter {
  return {
    spawnAiParticipantsStaggered: vi.fn().mockResolvedValue([
      {
        role: "npc_a",
        label: "npc_a",
        callSid: "CA-npc-a",
        requestedAtMs: 100,
        createdAtMs: 250
      },
      {
        role: "npc_b",
        label: "npc_b",
        callSid: "CA-npc-b",
        requestedAtMs: 1350,
        createdAtMs: 1500
      }
    ]),
    setParticipantMuted: vi.fn().mockResolvedValue({ latencyMs: 38 }),
    endConference: vi.fn().mockResolvedValue(undefined),
    createWebRtcToken: vi.fn().mockReturnValue({
      token: "mock-webrtc-jwt",
      identity: "tester",
      expiresAtIso: new Date(Date.now() + 900_000).toISOString()
    })
  };
}

describe("Hot Hold Phase 1 PoC Server Integration", () => {
  let server: HotHoldServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  async function startServer(overrides: Record<string, string> = {}) {
    const config = loadConfig({
      NODE_ENV: "test",
      PORT: "0",
      PUBLIC_BASE_URL: "https://poc.example.test",
      VALIDATE_TWILIO_SIGNATURE: "false",
      WS_AUTH_SECRET: "integration-test-secret-1234",
      AUDIO_ROUTING_MODE: "conference",
      AI_LEG_STAGGER_MS: "0",
      INTER_NPC_PAUSE_MS: "20",
      ...overrides
    });
    const telephony = createMockTelephony();
    server = createHotHoldServer({ config, telephony });
    await new Promise<void>((resolve) => server!.httpServer.listen(0, resolve));
    const addr = server.httpServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    return { server, telephony, baseUrl: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}` };
  }

  it("executes full Conference H1-H6 webhook + ConversationRelay WebSocket + deduplication flow", async () => {
    const { baseUrl, wsBase, telephony } = await startServer();

    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { audioRoutingMode: string };
    expect(health.audioRoutingMode).toBe("conference");

    // 2. PSTN voice entry -> returns Conference TwiML with hangupOnStar="true"
    const voiceRes = await fetch(`${baseUrl}/webhooks/voice`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallSid: "CA-human-99", From: "+14155550199" }).toString()
    });
    expect(voiceRes.status).toBe(200);
    const voiceXml = await voiceRes.text();
    expect(voiceXml).toContain('hangupOnStar="true"');
    expect(voiceXml).toContain('endConferenceOnExit="false"');
    expect(voiceXml).toContain('beep="false"');

    // Extract sessionId from toggle-hold action URL
    const match = voiceXml.match(/session=(hh-[a-f0-9-]+)/);
    expect(match).not.toBeNull();
    const sessionId = match![1]!;

    // Verify staggered AI participant spawn was invoked
    expect(telephony.spawnAiParticipantsStaggered).toHaveBeenCalledTimes(1);

    // 3. Connect npc_a ConversationRelay WebSocket (unauthorized token rejected, valid token accepted)
    await expect(
      new Promise<void>((resolve, reject) => {
        const badWs = new WebSocket(`${wsBase}/ws/conversation-relay?token=invalid`);
        badWs.on("open", () => resolve());
        badWs.on("error", (err) => reject(err));
      })
    ).rejects.toThrow();

    const validToken = signWsToken(
      { sessionId, role: "npc_a" },
      "integration-test-secret-1234"
    );
    const receivedFrames: unknown[] = [];
    const ws = new WebSocket(
      `${wsBase}/ws/conversation-relay?token=${encodeURIComponent(validToken)}`
    );
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    ws.on("message", (data) => receivedFrames.push(JSON.parse(data.toString("utf8"))));

    // 4. Press '*' -> enter FAKE_HOLD via /webhooks/toggle-hold
    const holdRes = await fetch(`${baseUrl}/webhooks/toggle-hold?session=${sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        CallSid: "CA-human-99",
        CallStatus: "in-progress",
        DialCallStatus: "answered"
      }).toString()
    });
    const holdXml = await holdRes.text();
    expect(holdXml).toContain('muted="true"');

    // Duplicate conference event is deduplicated
    const confBody = new URLSearchParams({
      ConferenceSid: "CF-int-1",
      FriendlyName: `hot-hold-${sessionId}`,
      StatusCallbackEvent: "participant-join",
      SequenceNumber: "1",
      CallSid: "CA-human-99",
      ParticipantLabel: "human",
      Muted: "true"
    }).toString();

    const ev1 = await fetch(`${baseUrl}/webhooks/conference-events?session=${sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: confBody
    });
    expect(await ev1.json()).toEqual({ ok: true });

    const ev2 = await fetch(`${baseUrl}/webhooks/conference-events?session=${sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: confBody
    });
    expect(await ev2.json()).toEqual({ deduplicated: true });

    // 5. Press '*' while muted -> exit FAKE_HOLD
    const unholdRes = await fetch(`${baseUrl}/webhooks/toggle-hold?session=${sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        CallSid: "CA-human-99",
        CallStatus: "in-progress",
        DialCallStatus: "completed"
      }).toString()
    });
    expect(await unholdRes.text()).toContain('muted="false"');

    // 6. Inspect telemetry & verify REST mute endpoint
    const restMuteRes = await fetch(`${baseUrl}/api/poc/sessions/${sessionId}/mute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ muted: true })
    });
    expect(restMuteRes.status).toBe(200);

    const metricsRes = await fetch(`${baseUrl}/api/poc/sessions/${sessionId}/metrics`);
    const metrics = (await metricsRes.json()) as {
      telemetry: {
        h2: { enterHoldCount: number; exitHoldWhileMutedCount: number };
        h3: { restMuteLatenciesMs: number[] };
      };
      game: { phase: string };
    };
    expect(metrics.telemetry.h2.enterHoldCount).toBe(2);
    expect(metrics.telemetry.h2.exitHoldWhileMutedCount).toBe(1);
    expect(metrics.telemetry.h3.restMuteLatenciesMs).toEqual([38]);
    expect(metrics.game.phase).toBe("FAKE_HOLD");

    ws.close();
  });

  it("supports Fallback A media-streams-fallback mode over /ws/media-stream", async () => {
    const { baseUrl, wsBase } = await startServer({
      AUDIO_ROUTING_MODE: "media-streams-fallback"
    });

    const voiceRes = await fetch(`${baseUrl}/webhooks/voice`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallSid: "CA-ms-1", From: "+14155550100" }).toString()
    });
    const xml = await voiceRes.text();
    expect(xml).toContain("<Stream");
    expect(xml).toContain("media-streams-fallback");

    const tokenMatch = xml.match(/token=([^"&]+)/);
    expect(tokenMatch).not.toBeNull();
    const token = decodeURIComponent(tokenMatch![1]!);

    const ws = new WebSocket(`${wsBase}/ws/media-stream?token=${encodeURIComponent(token)}`);
    const outbound: unknown[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    ws.on("message", (d) => outbound.push(JSON.parse(d.toString("utf8"))));

    ws.send(
      JSON.stringify({
        event: "start",
        sequenceNumber: "1",
        streamSid: "MZ-int-1",
        start: { streamSid: "MZ-int-1", accountSid: "AC1", callSid: "CA-ms-1", tracks: ["inbound"] }
      })
    );
    ws.send(
      JSON.stringify({
        event: "dtmf",
        sequenceNumber: "2",
        streamSid: "MZ-int-1",
        dtmf: { track: "inbound_track", digit: "*" }
      })
    );
    ws.send(
      JSON.stringify({
        event: "dtmf",
        sequenceNumber: "3",
        streamSid: "MZ-int-1",
        dtmf: { track: "inbound_track", digit: "*" }
      })
    );

    await new Promise((r) => setTimeout(r, 80));
    expect(outbound).toContainEqual({ event: "clear", streamSid: "MZ-int-1" });
    ws.close();
  });
});

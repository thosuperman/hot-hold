import { describe, expect, it } from "vitest";
import {
  createMulawSilenceFrameBase64,
  MediaStreamsFallbackAdapter,
  type MediaStreamOutboundMessage
} from "../src/audio-routing/media-streams-fallback.js";
import { createLogger } from "../src/observability/logger.js";

describe("MediaStreamsFallbackAdapter (Fallback A)", () => {
  it("toggles fake hold via native RFC 2833 '*' DTMF with 0ms gap, gates inbound audio, and clears outbound buffer on unmute", async () => {
    const sent: MediaStreamOutboundMessage[] = [];
    const forwardedFrames: string[] = [];

    const adapter = new MediaStreamsFallbackAdapter(createLogger("test", true), {
      onInboundAudioFrame: (_sid, payload) => forwardedFrames.push(payload)
    });

    adapter.attachConnection("ms-1", {
      send: (msg) => sent.push(msg)
    });

    await adapter.handleInboundMessage("ms-1", {
      event: "start",
      sequenceNumber: "1",
      streamSid: "MZ-123",
      start: {
        streamSid: "MZ-123",
        accountSid: "AC-1",
        callSid: "CA-1",
        tracks: ["inbound"]
      }
    });

    const frame = createMulawSilenceFrameBase64();
    expect(Buffer.from(frame, "base64").length).toBe(160);

    // Live audio is forwarded
    await adapter.handleInboundMessage("ms-1", {
      event: "media",
      sequenceNumber: "2",
      streamSid: "MZ-123",
      media: { track: "inbound", chunk: "1", timestamp: "20", payload: frame }
    });
    expect(forwardedFrames).toHaveLength(1);

    // Press '*' -> enters fake hold
    await adapter.handleInboundMessage("ms-1", {
      event: "dtmf",
      sequenceNumber: "3",
      streamSid: "MZ-123",
      dtmf: { track: "inbound_track", digit: "*" }
    });
    expect(adapter.isHumanMuted("ms-1")).toBe(true);
    expect(adapter.getState("ms-1")?.lastLeaveRejoinGapMs).toBe(0);

    // Inbound audio frames while muted are strictly gated (H1 isolation)
    await adapter.handleInboundMessage("ms-1", {
      event: "media",
      sequenceNumber: "4",
      streamSid: "MZ-123",
      media: { track: "inbound", chunk: "2", timestamp: "40", payload: frame }
    });
    expect(forwardedFrames).toHaveLength(1);
    expect(adapter.getStats("ms-1")?.inboundFramesGatedWhileMuted).toBe(1);

    // Outbound NPC audio continues playing to the human while muted
    expect(adapter.sendOutboundAudio("ms-1", frame, "npc_turn_1")).toBe(true);
    expect(sent.some((m) => m.event === "media")).toBe(true);
    expect(sent.some((m) => m.event === "mark")).toBe(true);

    // Press '*' again while muted -> unmutes immediately and flushes outbound TTS via 'clear'
    await adapter.handleInboundMessage("ms-1", {
      event: "dtmf",
      sequenceNumber: "5",
      streamSid: "MZ-123",
      dtmf: { track: "inbound_track", digit: "*" }
    });
    expect(adapter.isHumanMuted("ms-1")).toBe(false);
    expect(sent[sent.length - 1]).toEqual({ event: "clear", streamSid: "MZ-123" });
    expect(adapter.getStats("ms-1")?.clearCommandsSent).toBe(1);
  });
});

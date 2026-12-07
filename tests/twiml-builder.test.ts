import { describe, expect, it } from "vitest";
import {
  buildConversationRelayAppTwiml,
  buildHumanConferenceTwiml,
  buildMediaStreamsFallbackTwiml,
  buildRejectTwiml
} from "../src/telephony/twiml-builder.js";

describe("twiml-builder", () => {
  it("generates human Conference TwiML with hangupOnStar, beep=false, endConferenceOnExit=false, and statusCallback on initial join", () => {
    const xml = buildHumanConferenceTwiml({
      conferenceName: "hot-hold-test-1",
      muted: false,
      toggleActionUrl: "https://example.test/webhooks/toggle-hold?session=s1",
      statusCallbackUrl: "https://example.test/webhooks/conference-events?session=s1",
      includeStatusCallback: true
    });

    expect(xml).toContain('hangupOnStar="true"');
    expect(xml).toContain('action="https://example.test/webhooks/toggle-hold?session=s1"');
    expect(xml).toContain('beep="false"');
    expect(xml).toContain('endConferenceOnExit="false"');
    expect(xml).toContain('muted="false"');
    expect(xml).toContain("statusCallbackEvent=");
    expect(xml).toContain("hot-hold-test-1");
    expect(xml).not.toContain('hold="true"');
  });

  it("generates muted rejoin TwiML with optional chime and omits duplicate statusCallback", () => {
    const xml = buildHumanConferenceTwiml({
      conferenceName: "hot-hold-test-1",
      muted: true,
      toggleActionUrl: "https://example.test/webhooks/toggle-hold?session=s1",
      includeStatusCallback: false,
      chimeUrl: "https://example.test/chime.mp3"
    });

    expect(xml).toContain("<Play>https://example.test/chime.mp3</Play>");
    expect(xml).toContain('hangupOnStar="true"');
    expect(xml).toContain('muted="true"');
    expect(xml).not.toContain("statusCallback=");
  });

  it("generates ConversationRelay TwiML for To=app:AP... AI legs", () => {
    const xml = buildConversationRelayAppTwiml({
      wsUrl: "wss://example.test/ws/conversation-relay?token=abc",
      voice: "voice-a",
      ttsProvider: "ElevenLabs",
      sttProvider: "deepgram",
      dtmfDetection: true,
      interruptible: "speech",
      welcomeGreeting: "Welcome to Apex Corp.",
      customParameters: { sessionId: "s1", role: "npc_a" }
    });

    expect(xml).toContain("<Connect>");
    expect(xml).toContain("<ConversationRelay");
    expect(xml).toContain('url="wss://example.test/ws/conversation-relay?token=abc"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('interruptible="speech"');
    expect(xml).toContain('name="role" value="npc_a"');
  });

  it("generates Media Streams Fallback A TwiML", () => {
    const xml = buildMediaStreamsFallbackTwiml({
      wsUrl: "wss://example.test/ws/media-stream?token=xyz",
      sessionId: "s1",
      callerChannel: "pstn"
    });

    expect(xml).toContain("<Connect>");
    expect(xml).toContain("<Stream");
    expect(xml).toContain('url="wss://example.test/ws/media-stream?token=xyz"');
    expect(xml).toContain('name="mode" value="media-streams-fallback"');
  });

  it("generates clean reject TwiML", () => {
    const xml = buildRejectTwiml("At capacity.");
    expect(xml).toContain("At capacity.");
    expect(xml).toContain("<Hangup/>");
  });
});

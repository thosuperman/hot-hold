import { describe, expect, it, vi } from "vitest";
import { ConferenceMuteAdapter } from "../src/audio-routing/conference-mute-adapter.js";
import { createLogger } from "../src/observability/logger.js";
import type { TelephonyAdapter } from "../src/telephony/types.js";

function createFakeTelephony(): TelephonyAdapter & {
  endConferenceMock: ReturnType<typeof vi.fn>;
  setParticipantMutedMock: ReturnType<typeof vi.fn>;
} {
  const endConferenceMock = vi.fn().mockResolvedValue(undefined);
  const setParticipantMutedMock = vi.fn().mockResolvedValue({ latencyMs: 42 });

  return {
    spawnAiParticipantsStaggered: vi.fn().mockResolvedValue([]),
    setParticipantMuted: setParticipantMutedMock,
    endConference: endConferenceMock,
    createWebRtcToken: vi.fn().mockReturnValue({
      token: "jwt",
      identity: "player",
      expiresAtIso: new Date().toISOString()
    }),
    endConferenceMock,
    setParticipantMutedMock
  };
}

describe("ConferenceMuteAdapter (Gate H2 & H3)", () => {
  it("toggles fake hold into and out of muted=true via hangupOnStar and measures leave/rejoin gap", async () => {
    const telephony = createFakeTelephony();
    const rejoinGaps: number[] = [];
    const toggles: Array<{ prev: boolean; next: boolean }> = [];

    const adapter = new ConferenceMuteAdapter(
      telephony,
      createLogger("test", true),
      (ev) => toggles.push({ prev: ev.previousMuted, next: ev.nextMuted }),
      (_sid, gapMs) => rejoinGaps.push(gapMs)
    );

    const { twiml: initialTwiml } = adapter.initSession({
      sessionId: "s1",
      conferenceName: "hot-hold-s1",
      humanCallSid: "CA-human-1",
      toggleActionUrl: "https://example.test/webhooks/toggle-hold?session=s1",
      statusCallbackUrl: "https://example.test/webhooks/conference-events?session=s1"
    });
    expect(initialTwiml).toContain('muted="false"');

    // Conference joins
    adapter.handleConferenceEvent("s1", {
      conferenceSid: "CF-1",
      friendlyName: "hot-hold-s1",
      statusCallbackEvent: "participant-join",
      callSid: "CA-human-1",
      participantLabel: "human",
      muted: false,
      timestampMs: 1000
    });

    // Press '*' to ENTER fake hold (muted=true)
    const enterRes = await adapter.handleHangupOnStarCallback({
      sessionId: "s1",
      callSid: "CA-human-1",
      callStatus: "in-progress",
      dialCallStatus: "answered",
      toggleActionUrl: "https://example.test/webhooks/toggle-hold?session=s1",
      nowMs: 2000
    });
    expect(enterRes.action).toBe("rejoined");
    expect(enterRes.twiml).toContain('muted="true"');
    expect(adapter.isHumanMuted("s1")).toBe(true);

    // Human rejoins 280ms later
    adapter.handleConferenceEvent("s1", {
      conferenceSid: "CF-1",
      friendlyName: "hot-hold-s1",
      statusCallbackEvent: "participant-join",
      callSid: "CA-human-1",
      participantLabel: "human",
      muted: true,
      timestampMs: 2280
    });
    expect(rejoinGaps).toEqual([280]);

    // Press '*' WHILE MUTED to EXIT fake hold (muted=false)
    const exitRes = await adapter.handleHangupOnStarCallback({
      sessionId: "s1",
      callSid: "CA-human-1",
      callStatus: "in-progress",
      dialCallStatus: "completed",
      toggleActionUrl: "https://example.test/webhooks/toggle-hold?session=s1",
      nowMs: 5000
    });
    expect(exitRes.action).toBe("rejoined");
    expect(exitRes.twiml).toContain('muted="false"');
    expect(adapter.isHumanMuted("s1")).toBe(false);

    adapter.handleConferenceEvent("s1", {
      conferenceSid: "CF-1",
      friendlyName: "hot-hold-s1",
      statusCallbackEvent: "participant-join",
      callSid: "CA-human-1",
      participantLabel: "human",
      muted: false,
      timestampMs: 5240
    });
    expect(rejoinGaps).toEqual([280, 240]);
    expect(toggles).toEqual([
      { prev: false, next: true },
      { prev: true, next: false }
    ]);
  });

  it("cleans up conference when caller actually hangs up instead of pressing star", async () => {
    const telephony = createFakeTelephony();
    const adapter = new ConferenceMuteAdapter(telephony, createLogger("test", true));

    adapter.initSession({
      sessionId: "s2",
      conferenceName: "hot-hold-s2",
      humanCallSid: "CA-human-2",
      toggleActionUrl: "https://example.test/webhooks/toggle-hold?session=s2",
      statusCallbackUrl: "https://example.test/webhooks/conference-events?session=s2"
    });

    adapter.handleConferenceEvent("s2", {
      conferenceSid: "CF-2",
      friendlyName: "hot-hold-s2",
      statusCallbackEvent: "participant-join",
      callSid: "CA-human-2",
      participantLabel: "human",
      muted: false,
      timestampMs: 1000
    });

    const res = await adapter.handleHangupOnStarCallback({
      sessionId: "s2",
      callSid: "CA-human-2",
      callStatus: "completed",
      dialCallStatus: "completed",
      toggleActionUrl: "https://example.test/webhooks/toggle-hold?session=s2"
    });

    expect(res.action).toBe("hangup_cleanup");
    expect(telephony.endConferenceMock).toHaveBeenCalledWith("CF-2");
    expect(adapter.getState("s2")?.cleanedUp).toBe(true);
  });

  it("supports zero-gap REST Muted=true/false toggle and reconciles participant-mute events", async () => {
    const telephony = createFakeTelephony();
    const adapter = new ConferenceMuteAdapter(telephony, createLogger("test", true));

    adapter.initSession({
      sessionId: "s3",
      conferenceName: "hot-hold-s3",
      humanCallSid: "CA-human-3",
      toggleActionUrl: "https://example.test/webhooks/toggle-hold?session=s3",
      statusCallbackUrl: "https://example.test/webhooks/conference-events?session=s3"
    });

    const toggle = await adapter.setHumanMuted("s3", true, "rest_api");
    expect(toggle.nextMuted).toBe(true);
    expect(toggle.latencyMs).toBe(42);
    expect(telephony.setParticipantMutedMock).toHaveBeenCalledWith({
      conferenceSidOrName: "hot-hold-s3",
      participantId: "CA-human-3",
      muted: true
    });

    // Twilio fires participant-mute with Muted=false when unmuted
    adapter.handleConferenceEvent("s3", {
      conferenceSid: "CF-3",
      friendlyName: "hot-hold-s3",
      statusCallbackEvent: "participant-mute",
      callSid: "CA-human-3",
      participantLabel: "human",
      muted: false,
      timestampMs: 2000
    });
    expect(adapter.isHumanMuted("s3")).toBe(false);
  });
});

import type { Logger } from "../observability/logger.js";
import { buildHumanConferenceTwiml, buildRejectTwiml } from "../telephony/twiml-builder.js";
import type { ConferenceWebhookEvent, TelephonyAdapter } from "../telephony/types.js";
import type {
  AudioRoutingAdapter,
  AudioRoutingState,
  HoldToggleEvent,
  HoldToggleSource
} from "./types.js";

export interface HangupOnStarParams {
  sessionId: string;
  callSid: string;
  callStatus: string;
  dialCallStatus?: string;
  toggleActionUrl: string;
  chimeUrl?: string;
  nowMs?: number;
}

export interface HangupOnStarResult {
  action: "rejoined" | "hangup_cleanup" | "session_missing";
  twiml: string;
  toggleEvent?: HoldToggleEvent;
}

export class ConferenceMuteAdapter implements AudioRoutingAdapter {
  readonly mode = "conference" as const;
  private readonly states = new Map<string, AudioRoutingState>();
  private readonly pendingRejoinTimestampMs = new Map<string, number>();

  constructor(
    private readonly telephony: TelephonyAdapter,
    private readonly logger: Logger,
    private readonly onHoldToggle?: (event: HoldToggleEvent) => void,
    private readonly onRejoinMeasured?: (sessionId: string, gapMs: number) => void
  ) {}

  initSession(params: {
    sessionId: string;
    conferenceName: string;
    humanCallSid: string;
    toggleActionUrl: string;
    statusCallbackUrl: string;
  }): { state: AudioRoutingState; twiml: string } {
    const state: AudioRoutingState = {
      sessionId: params.sessionId,
      mode: "conference",
      conferenceName: params.conferenceName,
      humanCallSid: params.humanCallSid,
      humanMuted: false,
      humanInConference: false,
      toggleCount: 0,
      cleanedUp: false
    };
    this.states.set(params.sessionId, state);

    const twiml = buildHumanConferenceTwiml({
      conferenceName: params.conferenceName,
      muted: false,
      toggleActionUrl: params.toggleActionUrl,
      statusCallbackUrl: params.statusCallbackUrl,
      includeStatusCallback: true,
      participantLabel: "human"
    });

    return { state, twiml };
  }

  getState(sessionId: string): AudioRoutingState | undefined {
    return this.states.get(sessionId);
  }

  isHumanMuted(sessionId: string): boolean {
    return this.states.get(sessionId)?.humanMuted ?? false;
  }

  /**
   * Handles POST /webhooks/toggle-hold fired when the caller presses '*' under
   * <Dial hangupOnStar="true"> (or when the caller hangs up).
   */
  async handleHangupOnStarCallback(
    params: HangupOnStarParams
  ): Promise<HangupOnStarResult> {
    const nowMs = params.nowMs ?? Date.now();
    const state = this.states.get(params.sessionId);
    if (!state || !state.conferenceName) {
      return {
        action: "session_missing",
        twiml: buildRejectTwiml("Session not found.")
      };
    }

    // Distinguish actual caller hangup from '*' hangupOnStar exit.
    // When caller hangs up, Twilio sets CallStatus="completed" (or terminal DialCallStatus).
    const normalizedCallStatus = params.callStatus.toLowerCase();
    const normalizedDialStatus = (params.dialCallStatus ?? "").toLowerCase();
    const isCallerHangup =
      normalizedCallStatus === "completed" ||
      normalizedCallStatus === "canceled" ||
      normalizedCallStatus === "failed" ||
      normalizedDialStatus === "failed" ||
      normalizedDialStatus === "busy" ||
      normalizedDialStatus === "no-answer" ||
      normalizedDialStatus === "canceled";

    if (isCallerHangup) {
      await this.cleanupSession(params.sessionId);
      return {
        action: "hangup_cleanup",
        twiml: "<Response><Hangup/></Response>"
      };
    }

    const previousMuted = state.humanMuted;
    const nextMuted = !previousMuted;
    state.humanMuted = nextMuted;
    state.humanInConference = false;
    state.toggleCount += 1;
    state.lastToggleSource = "hangupOnStar";
    state.lastToggleRequestedAtMs = nowMs;

    this.pendingRejoinTimestampMs.set(params.sessionId, nowMs);

    const toggleEvent: HoldToggleEvent = {
      sessionId: params.sessionId,
      previousMuted,
      nextMuted,
      source: "hangupOnStar",
      timestampMs: nowMs
    };

    this.onHoldToggle?.(toggleEvent);

    const twiml = buildHumanConferenceTwiml({
      conferenceName: state.conferenceName,
      muted: nextMuted,
      toggleActionUrl: params.toggleActionUrl,
      includeStatusCallback: false,
      chimeUrl: nextMuted ? params.chimeUrl : undefined,
      participantLabel: "human"
    });

    this.logger.info("Toggled fake hold via hangupOnStar", {
      sessionId: params.sessionId,
      previousMuted,
      nextMuted,
      toggleCount: state.toggleCount
    });

    return {
      action: "rejoined",
      twiml,
      toggleEvent
    };
  }

  /**
   * Toggles Muted=true/false directly via Twilio Participants REST API.
   * Zero leave/rejoin audio gap; primary path for WebRTC UI button.
   */
  async setHumanMuted(
    sessionId: string,
    muted: boolean,
    source: HoldToggleSource = "rest_api"
  ): Promise<HoldToggleEvent> {
    const state = this.states.get(sessionId);
    if (!state) {
      throw new Error(`Audio routing session not found: ${sessionId}`);
    }

    const conferenceTarget = state.conferenceSid ?? state.conferenceName;
    const participantTarget = state.humanCallSid ?? "human";
    if (!conferenceTarget) {
      throw new Error(`No conference target bound for session: ${sessionId}`);
    }

    const previousMuted = state.humanMuted;
    const { latencyMs } = await this.telephony.setParticipantMuted({
      conferenceSidOrName: conferenceTarget,
      participantId: participantTarget,
      muted
    });

    const nowMs = Date.now();
    state.humanMuted = muted;
    state.toggleCount += 1;
    state.lastToggleSource = source;
    state.lastToggleRequestedAtMs = nowMs;
    state.lastRestMuteLatencyMs = latencyMs;

    const event: HoldToggleEvent = {
      sessionId,
      previousMuted,
      nextMuted: muted,
      source,
      timestampMs: nowMs,
      latencyMs
    };
    this.onHoldToggle?.(event);
    return event;
  }

  /**
   * Reconciles Twilio Conference statusCallback events against local state
   * to prevent stale participant states and measure leave/rejoin gaps.
   */
  handleConferenceEvent(sessionId: string, event: ConferenceWebhookEvent): void {
    const state = this.states.get(sessionId);
    if (!state) return;

    if (event.conferenceSid && !state.conferenceSid) {
      state.conferenceSid = event.conferenceSid;
    }

    const isHuman =
      event.participantLabel === "human" ||
      (Boolean(event.callSid) && event.callSid === state.humanCallSid);

    if (!isHuman) {
      if (event.statusCallbackEvent === "conference-end") {
        state.cleanedUp = true;
      }
      return;
    }

    switch (event.statusCallbackEvent) {
      case "participant-join": {
        state.humanInConference = true;
        if (typeof event.muted === "boolean") {
          state.humanMuted = event.muted;
        }
        const leaveTs = this.pendingRejoinTimestampMs.get(sessionId);
        if (typeof leaveTs === "number") {
          const gapMs = Math.max(0, event.timestampMs - leaveTs);
          state.lastLeaveRejoinGapMs = gapMs;
          this.pendingRejoinTimestampMs.delete(sessionId);
          this.onRejoinMeasured?.(sessionId, gapMs);
        }
        break;
      }
      case "participant-leave": {
        state.humanInConference = false;
        break;
      }
      case "participant-mute": {
        // Note: Twilio fires participant-mute for BOTH mute (Muted=true) and unmute (Muted=false).
        if (typeof event.muted === "boolean") {
          state.humanMuted = event.muted;
        }
        break;
      }
      default:
        break;
    }
  }

  async cleanupSession(sessionId: string): Promise<void> {
    const state = this.states.get(sessionId);
    if (!state || state.cleanedUp) return;
    state.cleanedUp = true;
    state.humanInConference = false;
    this.pendingRejoinTimestampMs.delete(sessionId);

    if (state.conferenceSid) {
      try {
        await this.telephony.endConference(state.conferenceSid);
      } catch (err) {
        this.logger.warn("Conference cleanup returned error (may already be ended)", {
          sessionId,
          conferenceSid: state.conferenceSid,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }
}

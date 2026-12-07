import type { AudioRoutingAdapter, AudioRoutingState, HoldToggleEvent, HoldToggleSource } from "./types.js";

/**
 * Architectural seam preserving compatibility with the WhisperWire final fallback
 * (Twilio Conference Coaching=true -> Coaching=false on AI Leg 2) without building
 * a second product ahead of Hot Hold completion.
 *
 * Only activated if both Hot Hold Conference (Gate H2) and Media Streams Fallback A
 * prove unreliable in live telephony tests.
 */
export interface WhisperWireCoachingConfig {
  coachRole: "npc_b";
  callSidToCoach: string;
}

export class WhisperWireAdapterSeam implements AudioRoutingAdapter {
  readonly mode = "whisper-wire-coaching" as const;

  getState(_sessionId: string): AudioRoutingState | undefined {
    return undefined;
  }

  isHumanMuted(_sessionId: string): boolean {
    return false;
  }

  async setHumanMuted(
    _sessionId: string,
    _muted: boolean,
    _source: HoldToggleSource
  ): Promise<HoldToggleEvent> {
    throw new Error(
      "WhisperWire adapter seam is reserved as final fallback and is not active for Hot Hold."
    );
  }

  async cleanupSession(_sessionId: string): Promise<void> {
    // No-op seam
  }
}

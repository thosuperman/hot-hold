export type AudioRoutingMode =
  | "conference"
  | "media-streams-fallback"
  | "whisper-wire-coaching";

export type HoldToggleSource =
  | "hangupOnStar"
  | "rest_api"
  | "media_streams_dtmf";

export interface AudioRoutingState {
  sessionId: string;
  mode: AudioRoutingMode;
  conferenceName?: string;
  conferenceSid?: string;
  humanCallSid?: string;
  humanMuted: boolean;
  humanInConference: boolean;
  toggleCount: number;
  lastToggleSource?: HoldToggleSource;
  lastToggleRequestedAtMs?: number;
  lastLeaveRejoinGapMs?: number;
  lastRestMuteLatencyMs?: number;
  cleanedUp: boolean;
}

export interface HoldToggleEvent {
  sessionId: string;
  previousMuted: boolean;
  nextMuted: boolean;
  source: HoldToggleSource;
  timestampMs: number;
  latencyMs?: number;
}

export interface AudioRoutingAdapter {
  readonly mode: AudioRoutingMode;
  getState(sessionId: string): AudioRoutingState | undefined;
  isHumanMuted(sessionId: string): boolean;
  setHumanMuted(
    sessionId: string,
    muted: boolean,
    source: HoldToggleSource
  ): Promise<HoldToggleEvent>;
  cleanupSession(sessionId: string): Promise<void>;
}

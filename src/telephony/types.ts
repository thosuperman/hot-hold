export type NpcRole = "npc_a" | "npc_b";
export type CallerChannel = "pstn" | "webrtc";

export interface AiLegSpec {
  role: NpcRole;
  label: string;
}

export interface SpawnedParticipant {
  role: NpcRole;
  label: string;
  callSid: string;
  requestedAtMs: number;
  createdAtMs: number;
}

export interface ConferenceWebhookEvent {
  conferenceSid: string;
  friendlyName: string;
  statusCallbackEvent:
    | "conference-start"
    | "conference-end"
    | "participant-join"
    | "participant-leave"
    | "participant-mute"
    | "participant-hold"
    | "participant-modify"
    | "participant-speech-start"
    | "participant-speech-stop"
    | "announcement-start"
    | "announcement-end"
    | string;
  callSid?: string;
  participantLabel?: string;
  muted?: boolean;
  hold?: boolean;
  sequenceNumber?: number;
  timestampMs: number;
}

export interface TelephonyAdapter {
  spawnAiParticipantsStaggered(params: {
    conferenceName: string;
    sessionId: string;
    legs: AiLegSpec[];
    staggerMs: number;
  }): Promise<SpawnedParticipant[]>;

  setParticipantMuted(params: {
    conferenceSidOrName: string;
    participantId: string;
    muted: boolean;
  }): Promise<{ latencyMs: number }>;

  endConference(conferenceSid: string): Promise<void>;

  createWebRtcToken(params: {
    identity: string;
    ttlSeconds?: number;
  }): { token: string; identity: string; expiresAtIso: string };
}

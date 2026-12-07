import twilio from "twilio";
import type { AppConfig } from "../config.js";
import { hasTwilioCoreCredentials, hasTwilioWebRtcCredentials } from "../config.js";
import type { Logger } from "../observability/logger.js";
import type { AiLegSpec, SpawnedParticipant, TelephonyAdapter } from "./types.js";

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TwilioTelephonyAdapter implements TelephonyAdapter {
  private readonly client: ReturnType<typeof twilio> | null;

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger
  ) {
    this.client = hasTwilioCoreCredentials(config)
      ? twilio(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN)
      : null;
  }

  private requireClient(): ReturnType<typeof twilio> {
    if (!this.client) {
      throw new Error(
        "Twilio credentials are not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_TWIML_APP_SID, and TWILIO_PHONE_NUMBER."
      );
    }
    return this.client;
  }

  async spawnAiParticipantsStaggered(params: {
    conferenceName: string;
    sessionId: string;
    legs: AiLegSpec[];
    staggerMs: number;
  }): Promise<SpawnedParticipant[]> {
    const client = this.requireClient();
    const results: SpawnedParticipant[] = [];

    for (let i = 0; i < params.legs.length; i += 1) {
      const leg = params.legs[i];
      if (!leg) continue;

      if (i > 0 && params.staggerMs > 0) {
        await sleep(params.staggerMs);
      }

      const requestedAtMs = Date.now();
      const query = new URLSearchParams({
        role: leg.role,
        session: params.sessionId,
        conference: params.conferenceName
      }).toString();

      const appTarget = `app:${this.config.TWILIO_TWIML_APP_SID}?${query}`;
      const participant = await client
        .conferences(params.conferenceName)
        .participants.create({
          from: this.config.TWILIO_PHONE_NUMBER,
          to: appTarget,
          earlyMedia: true,
          beep: "false",
          endConferenceOnExit: false,
          label: leg.label
        });

      const createdAtMs = Date.now();
      this.logger.info("Spawned AI conference participant", {
        sessionId: params.sessionId,
        role: leg.role,
        callSid: participant.callSid,
        createLatencyMs: createdAtMs - requestedAtMs
      });

      results.push({
        role: leg.role,
        label: leg.label,
        callSid: participant.callSid,
        requestedAtMs,
        createdAtMs
      });
    }

    return results;
  }

  async setParticipantMuted(params: {
    conferenceSidOrName: string;
    participantId: string;
    muted: boolean;
  }): Promise<{ latencyMs: number }> {
    const client = this.requireClient();
    const started = Date.now();
    await client
      .conferences(params.conferenceSidOrName)
      .participants(params.participantId)
      .update({ muted: params.muted });
    return { latencyMs: Date.now() - started };
  }

  async endConference(conferenceSid: string): Promise<void> {
    const client = this.requireClient();
    await client.conferences(conferenceSid).update({ status: "completed" });
    this.logger.info("Conference terminated for cleanup", { conferenceSid });
  }

  createWebRtcToken(params: {
    identity: string;
    ttlSeconds?: number;
  }): { token: string; identity: string; expiresAtIso: string } {
    if (!hasTwilioWebRtcCredentials(this.config)) {
      throw new Error(
        "Twilio WebRTC credentials are not configured. Set TWILIO_ACCOUNT_SID, TWILIO_API_KEY, TWILIO_API_SECRET, and TWILIO_TWIML_APP_SID."
      );
    }

    const ttlSeconds = params.ttlSeconds ?? 900;
    const { AccessToken } = twilio.jwt;
    const { VoiceGrant } = AccessToken;

    const token = new AccessToken(
      this.config.TWILIO_ACCOUNT_SID,
      this.config.TWILIO_API_KEY,
      this.config.TWILIO_API_SECRET,
      { identity: params.identity, ttl: ttlSeconds }
    );

    const voiceGrant = new VoiceGrant({
      outgoingApplicationSid: this.config.TWILIO_TWIML_APP_SID,
      incomingAllow: false
    });
    token.addGrant(voiceGrant);

    return {
      token: token.toJwt(),
      identity: params.identity,
      expiresAtIso: new Date(Date.now() + ttlSeconds * 1000).toISOString()
    };
  }
}

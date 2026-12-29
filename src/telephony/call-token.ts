import twilio from "twilio";
import type { AppConfig } from "../config.js";

/** A short pass that lets a browser place one kind of call: to our own game. */
export function createCallToken(config: AppConfig, identity: string, ttlSeconds = 600): string {
  const { AccessToken } = twilio.jwt;
  const token = new AccessToken(config.TWILIO_ACCOUNT_SID, config.TWILIO_API_KEY, config.TWILIO_API_SECRET, {
    identity,
    ttl: ttlSeconds
  });
  token.addGrant(new AccessToken.VoiceGrant({ outgoingApplicationSid: config.TWILIO_TWIML_APP_SID, incomingAllow: false }));
  return token.toJwt();
}

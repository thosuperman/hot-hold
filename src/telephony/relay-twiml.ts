import twilio from "twilio";
import { VOICE_LANG, type VoiceSettings } from "../session/call-session.js";
import type { VoiceId } from "../engine/types.js";

/** One caller, one ConversationRelay connection, three voices. */
export function buildRelayTwiml(options: {
  wsUrl: string;
  endedUrl: string;
  /** Sends a copy of the caller's audio here, to notice speech sooner. */
  audioUrl?: string;
  sttProvider: string;
  /** Empty uses the provider's default model. */
  sttModel?: string | undefined;
  /** Flux only: how sure it must be that the caller has finished, 0.5 to 0.9. */
  endOfTurn?: number | undefined;
  voices: VoiceSettings;
}): string {
  const response = new twilio.twiml.VoiceResponse();
  if (options.audioUrl) response.start().stream({ url: options.audioUrl, track: "inbound_track" });
  const connect = response.connect({ action: options.endedUrl, method: "POST" });
  const { voices } = options;
  // The SDK types lag behind the documented attributes, hence the plain record.
  const attributes: Record<string, unknown> = {
    url: options.wsUrl,
    language: VOICE_LANG.narrator,
    transcriptionLanguage: "en-US",
    transcriptionProvider: options.sttProvider,
    ...(options.sttModel ? { speechModel: options.sttModel } : {}),
    ...(options.endOfTurn ? { eotThreshold: options.endOfTurn } : {}),
    ttsProvider: voices.ttsProvider,
    voice: voices.voices.narrator,
    dtmfDetection: true,
    interruptible: "any",
    reportInputDuringAgentSpeech: "any",
    events: "speaker-events tokens-played",
    hints: "Apex, Victoria, Greg, weekends, on call, job offer, other offers, experience, relocate, salary, thousand, board, budget"
  };
  const relay = connect.conversationRelay(attributes);
  if (voices.mode === "language") {
    for (const id of Object.keys(VOICE_LANG) as VoiceId[]) {
      relay.language({
        code: VOICE_LANG[id],
        ttsProvider: voices.ttsProvider,
        voice: voices.voices[id],
        transcriptionProvider: options.sttProvider,
        ...(options.sttModel ? { speechModel: options.sttModel } : {})
      });
    }
  }
  return response.toString();
}

export function buildRejectTwiml(reason: string): string {
  const response = new twilio.twiml.VoiceResponse();
  response.say({ voice: "Polly.Joanna" }, reason);
  response.hangup();
  return response.toString();
}

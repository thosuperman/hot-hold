import twilio from "twilio";

const { VoiceResponse } = twilio.twiml;

export interface HumanConferenceTwimlOptions {
  conferenceName: string;
  muted: boolean;
  toggleActionUrl: string;
  statusCallbackUrl?: string;
  includeStatusCallback?: boolean;
  chimeUrl?: string;
  participantLabel?: string;
}

/**
 * Generates TwiML for the human caller leg in Conference mode.
 *
 * Verified Twilio rules enforced here:
 * - hangupOnStar="true" exits <Dial> on '*' without dropping the caller, posting to toggleActionUrl.
 * - beep="false" prevents audible join/leave chimes from giving away fake hold.
 * - endConferenceOnExit="false" prevents pressing '*' from terminating the conference.
 * - statusCallback/statusCallbackEvent are attached on initial join (Twilio honors them only from the first participant).
 * - muted="true/false" gates only inbound audio; NEVER uses Hold=true.
 */
export function buildHumanConferenceTwiml(options: HumanConferenceTwimlOptions): string {
  const response = new VoiceResponse();

  if (options.chimeUrl) {
    response.play(options.chimeUrl);
  }

  const dial = response.dial({
    hangupOnStar: true,
    action: options.toggleActionUrl,
    method: "POST"
  });

  const conferenceAttrs: Record<string, unknown> = {
    beep: "false",
    startConferenceOnEnter: true,
    endConferenceOnExit: false,
    muted: options.muted,
    participantLabel: options.participantLabel ?? "human"
  };

  if (options.includeStatusCallback && options.statusCallbackUrl) {
    conferenceAttrs.statusCallback = options.statusCallbackUrl;
    conferenceAttrs.statusCallbackMethod = "POST";
    conferenceAttrs.statusCallbackEvent =
      "start end join leave mute hold modify speaker announcement";
  }

  dial.conference(conferenceAttrs, options.conferenceName);
  return response.toString();
}

export interface ConversationRelayTwimlOptions {
  wsUrl: string;
  voice: string;
  ttsProvider: string;
  sttProvider: string;
  dtmfDetection?: boolean;
  interruptible?: "none" | "speech" | "dtmf" | "any";
  welcomeGreeting?: string;
  customParameters?: Record<string, string>;
}

/**
 * Generates TwiML returned by the TwiML Application when Twilio dials To=app:AP... into a Conference.
 */
export function buildConversationRelayAppTwiml(
  options: ConversationRelayTwimlOptions
): string {
  const response = new VoiceResponse();
  const connect = response.connect();

  const relayAttrs: Record<string, unknown> = {
    url: options.wsUrl,
    voice: options.voice,
    ttsProvider: options.ttsProvider,
    transcriptionProvider: options.sttProvider,
    dtmfDetection: options.dtmfDetection ?? true,
    interruptible: options.interruptible ?? "speech",
    reportInputDuringAgentSpeech: "speech"
  };

  if (options.welcomeGreeting) {
    relayAttrs.welcomeGreeting = options.welcomeGreeting;
  }

  const relay = connect.conversationRelay(relayAttrs);
  if (options.customParameters) {
    for (const [name, value] of Object.entries(options.customParameters)) {
      relay.parameter({ name, value });
    }
  }

  return response.toString();
}

export interface MediaStreamsFallbackTwimlOptions {
  wsUrl: string;
  sessionId: string;
  callerChannel: "pstn" | "webrtc";
}

/**
 * Fallback A: Single-leg bidirectional <Connect><Stream>.
 * Delivers native RFC 2833 'dtmf' JSON events for all keys (0-9, *, #) with zero leave/rejoin gap.
 */
export function buildMediaStreamsFallbackTwiml(
  options: MediaStreamsFallbackTwimlOptions
): string {
  const response = new VoiceResponse();
  const connect = response.connect();
  const stream = connect.stream({
    url: options.wsUrl
  });
  stream.parameter({ name: "sessionId", value: options.sessionId });
  stream.parameter({ name: "callerChannel", value: options.callerChannel });
  stream.parameter({ name: "mode", value: "media-streams-fallback" });
  return response.toString();
}

export function buildRejectTwiml(reason: string): string {
  const response = new VoiceResponse();
  response.say({ voice: "Polly.Joanna" }, reason);
  response.hangup();
  return response.toString();
}

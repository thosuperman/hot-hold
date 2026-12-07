import type { Logger } from "../observability/logger.js";
import type {
  AudioRoutingAdapter,
  AudioRoutingState,
  HoldToggleEvent,
  HoldToggleSource
} from "./types.js";

/**
 * Twilio Media Streams inbound WebSocket message types.
 * Spec: mono 8,000 Hz audio/x-mulaw, base64-encoded, 160-byte (20ms) frames.
 */
export type MediaStreamInboundMessage =
  | { event: "connected"; protocol: string; version: string }
  | {
      event: "start";
      sequenceNumber: string;
      streamSid: string;
      start: {
        streamSid: string;
        accountSid: string;
        callSid: string;
        tracks: string[];
        customParameters?: Record<string, string>;
      };
    }
  | {
      event: "media";
      sequenceNumber: string;
      streamSid: string;
      media: {
        track: "inbound" | "outbound";
        chunk: string;
        timestamp: string;
        payload: string;
      };
    }
  | {
      event: "dtmf";
      sequenceNumber: string;
      streamSid: string;
      dtmf: {
        track: "inbound_track";
        digit: string;
      };
    }
  | {
      event: "mark";
      sequenceNumber: string;
      streamSid: string;
      mark: { name: string };
    }
  | {
      event: "stop";
      sequenceNumber: string;
      streamSid: string;
      stop: { accountSid: string; callSid: string };
    };

export type MediaStreamOutboundMessage =
  | { event: "media"; streamSid: string; media: { payload: string } }
  | { event: "mark"; streamSid: string; mark: { name: string } }
  | { event: "clear"; streamSid: string };

export interface MediaStreamConnection {
  send(message: MediaStreamOutboundMessage): void;
}

export interface MediaStreamSessionStats {
  inboundFramesForwarded: number;
  inboundFramesGatedWhileMuted: number;
  outboundFramesSent: number;
  clearCommandsSent: number;
  dtmfDigitsReceived: string[];
}

/**
 * Generates a 20ms mono 8kHz u-law silence frame (160 bytes of 0xFF), base64-encoded.
 */
export function createMulawSilenceFrameBase64(): string {
  return Buffer.alloc(160, 0xff).toString("base64");
}

/**
 * Fallback A: Single-leg bidirectional <Connect><Stream> Virtual Conference adapter.
 *
 * Activated if Gate H2 fails on PSTN (i.e. if <Dial hangupOnStar="true"> does not
 * fire while Muted=true). Receives native RFC 2833 'dtmf' events for all keys with
 * zero leave/rejoin gap, drops inbound audio frames while humanMuted=true, and sends
 * {'event':'clear'} on unmute for immediate mid-sentence barge-in.
 */
export class MediaStreamsFallbackAdapter implements AudioRoutingAdapter {
  readonly mode = "media-streams-fallback" as const;
  private readonly states = new Map<string, AudioRoutingState>();
  private readonly streamSids = new Map<string, string>();
  private readonly connections = new Map<string, MediaStreamConnection>();
  private readonly stats = new Map<string, MediaStreamSessionStats>();

  constructor(
    private readonly logger: Logger,
    private readonly callbacks?: {
      onHoldToggle?: (event: HoldToggleEvent) => void;
      onInboundAudioFrame?: (sessionId: string, mulawBase64: string) => void;
      onMarkCompleted?: (sessionId: string, markName: string) => void;
    }
  ) {}

  attachConnection(sessionId: string, conn: MediaStreamConnection): void {
    this.connections.set(sessionId, conn);
    if (!this.states.has(sessionId)) {
      this.states.set(sessionId, {
        sessionId,
        mode: "media-streams-fallback",
        humanMuted: false,
        humanInConference: true,
        toggleCount: 0,
        cleanedUp: false
      });
    }
    if (!this.stats.has(sessionId)) {
      this.stats.set(sessionId, {
        inboundFramesForwarded: 0,
        inboundFramesGatedWhileMuted: 0,
        outboundFramesSent: 0,
        clearCommandsSent: 0,
        dtmfDigitsReceived: []
      });
    }
  }

  getState(sessionId: string): AudioRoutingState | undefined {
    return this.states.get(sessionId);
  }

  getStats(sessionId: string): MediaStreamSessionStats | undefined {
    return this.stats.get(sessionId);
  }

  isHumanMuted(sessionId: string): boolean {
    return this.states.get(sessionId)?.humanMuted ?? false;
  }

  async setHumanMuted(
    sessionId: string,
    muted: boolean,
    source: HoldToggleSource = "media_streams_dtmf"
  ): Promise<HoldToggleEvent> {
    const state = this.states.get(sessionId);
    if (!state) {
      throw new Error(`Media Streams session not found: ${sessionId}`);
    }

    const previousMuted = state.humanMuted;
    const nowMs = Date.now();
    state.humanMuted = muted;
    state.toggleCount += 1;
    state.lastToggleSource = source;
    state.lastToggleRequestedAtMs = nowMs;
    state.lastLeaveRejoinGapMs = 0;

    // On unmute, immediately flush any buffered NPC audio for instant mid-sentence barge-in.
    if (previousMuted && !muted) {
      this.sendClear(sessionId);
    }

    const event: HoldToggleEvent = {
      sessionId,
      previousMuted,
      nextMuted: muted,
      source,
      timestampMs: nowMs,
      latencyMs: 0
    };
    this.callbacks?.onHoldToggle?.(event);
    return event;
  }

  async handleInboundMessage(
    sessionId: string,
    message: MediaStreamInboundMessage
  ): Promise<void> {
    const sessionStats = this.stats.get(sessionId);
    const state = this.states.get(sessionId);
    if (!state || !sessionStats) return;

    switch (message.event) {
      case "start": {
        this.streamSids.set(sessionId, message.streamSid);
        state.humanCallSid = message.start.callSid;
        this.logger.info("Media Streams fallback started", {
          sessionId,
          streamSid: message.streamSid,
          callSid: message.start.callSid
        });
        break;
      }
      case "dtmf": {
        const digit = message.dtmf.digit;
        sessionStats.dtmfDigitsReceived.push(digit);
        if (digit === "*") {
          await this.setHumanMuted(sessionId, !state.humanMuted, "media_streams_dtmf");
        }
        break;
      }
      case "media": {
        if (state.humanMuted) {
          // Software audio isolation: drop human inbound PCMU frames while on fake hold.
          sessionStats.inboundFramesGatedWhileMuted += 1;
          return;
        }
        sessionStats.inboundFramesForwarded += 1;
        this.callbacks?.onInboundAudioFrame?.(sessionId, message.media.payload);
        break;
      }
      case "mark": {
        this.callbacks?.onMarkCompleted?.(sessionId, message.mark.name);
        break;
      }
      case "stop": {
        await this.cleanupSession(sessionId);
        break;
      }
      default:
        break;
    }
  }

  sendOutboundAudio(sessionId: string, mulawBase64: string, markName?: string): boolean {
    const conn = this.connections.get(sessionId);
    const streamSid = this.streamSids.get(sessionId);
    const sessionStats = this.stats.get(sessionId);
    if (!conn || !streamSid || !sessionStats) return false;

    conn.send({
      event: "media",
      streamSid,
      media: { payload: mulawBase64 }
    });
    sessionStats.outboundFramesSent += 1;

    if (markName) {
      conn.send({
        event: "mark",
        streamSid,
        mark: { name: markName }
      });
    }
    return true;
  }

  sendClear(sessionId: string): boolean {
    const conn = this.connections.get(sessionId);
    const streamSid = this.streamSids.get(sessionId);
    const sessionStats = this.stats.get(sessionId);
    if (!conn || !streamSid || !sessionStats) return false;

    conn.send({ event: "clear", streamSid });
    sessionStats.clearCommandsSent += 1;
    return true;
  }

  async cleanupSession(sessionId: string): Promise<void> {
    const state = this.states.get(sessionId);
    if (state) {
      state.cleanedUp = true;
      state.humanInConference = false;
    }
    this.connections.delete(sessionId);
    this.streamSids.delete(sessionId);
  }
}

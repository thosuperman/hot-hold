import type { AudioRoutingMode, HoldToggleSource } from "../audio-routing/types.js";
import type { CallerChannel, NpcRole } from "../telephony/types.js";

export interface SessionTelemetry {
  sessionId: string;
  channel: CallerChannel;
  routingMode: AudioRoutingMode;
  createdAtMs: number;
  // Gate H1: Muted audio isolation
  h1: {
    mutedPromptBleedCount: number;
    bleedSamples: Array<{ role: NpcRole; prompt: string; ts: number }>;
  };
  // Gate H2: DTMF while muted & hangupOnStar
  h2: {
    enterHoldCount: number;
    exitHoldWhileMutedCount: number;
    toggleSources: Record<HoldToggleSource, number>;
    leaveRejoinGapsMs: number[];
    accidentalConferenceDrops: number;
    aiLegDtmfObservedWhileMuted: number;
    aiLegDtmfObservedWhileLive: number;
  };
  // Gate H3: Unmute latency & mid-sentence barge-in
  h3: {
    restMuteLatenciesMs: number[];
    interruptsObserved: number;
    interruptTruncationsSucceeded: number;
    npcReactionLatenciesMs: number[];
  };
  // Gate H4: Autonomous AI-to-AI turn-taking
  h4: {
    holdWindowsStarted: number;
    holdWindowsEndedCleanly: number;
    aiOverlapCollisions: number;
    interNpcPausesMs: number[];
  };
  // Gate H5: Isolated context & 65s mute stability
  h5: {
    longestContinuousMuteMs: number;
    rtpTimeout64108Count: number;
    confrontationTurns: number;
  };
  // Gate H6: PSTN/WebRTC parity, 1-CPS stagger, join latency, cost
  h6: {
    aiLegSpawnLatenciesMs: number[];
    bothNpcsLiveLatencyMs: number | null;
    cps429Errors: number;
    estimatedCostUsd: number;
  };
}

export function percentile95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx] ?? null;
}

export class PocTelemetryCollector {
  private readonly sessions = new Map<string, SessionTelemetry>();

  initSession(
    sessionId: string,
    channel: CallerChannel,
    routingMode: AudioRoutingMode
  ): SessionTelemetry {
    const record: SessionTelemetry = {
      sessionId,
      channel,
      routingMode,
      createdAtMs: Date.now(),
      h1: { mutedPromptBleedCount: 0, bleedSamples: [] },
      h2: {
        enterHoldCount: 0,
        exitHoldWhileMutedCount: 0,
        toggleSources: {
          hangupOnStar: 0,
          rest_api: 0,
          media_streams_dtmf: 0
        },
        leaveRejoinGapsMs: [],
        accidentalConferenceDrops: 0,
        aiLegDtmfObservedWhileMuted: 0,
        aiLegDtmfObservedWhileLive: 0
      },
      h3: {
        restMuteLatenciesMs: [],
        interruptsObserved: 0,
        interruptTruncationsSucceeded: 0,
        npcReactionLatenciesMs: []
      },
      h4: {
        holdWindowsStarted: 0,
        holdWindowsEndedCleanly: 0,
        aiOverlapCollisions: 0,
        interNpcPausesMs: []
      },
      h5: {
        longestContinuousMuteMs: 0,
        rtpTimeout64108Count: 0,
        confrontationTurns: 0
      },
      h6: {
        aiLegSpawnLatenciesMs: [],
        bothNpcsLiveLatencyMs: null,
        cps429Errors: 0,
        estimatedCostUsd: 0
      }
    };
    this.sessions.set(sessionId, record);
    return record;
  }

  get(sessionId: string): SessionTelemetry | undefined {
    return this.sessions.get(sessionId);
  }

  recordMutedPromptBleed(sessionId: string, role: NpcRole, prompt: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h1.mutedPromptBleedCount += 1;
    s.h1.bleedSamples.push({ role, prompt: prompt.slice(0, 120), ts: Date.now() });
  }

  recordHoldToggle(
    sessionId: string,
    previousMuted: boolean,
    nextMuted: boolean,
    source: HoldToggleSource,
    latencyMs?: number
  ): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h2.toggleSources[source] += 1;
    if (!previousMuted && nextMuted) {
      s.h2.enterHoldCount += 1;
    } else if (previousMuted && !nextMuted) {
      s.h2.exitHoldWhileMutedCount += 1;
    }
    if (source === "rest_api" && typeof latencyMs === "number") {
      s.h3.restMuteLatenciesMs.push(latencyMs);
    }
  }

  recordRejoinGap(sessionId: string, gapMs: number): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h2.leaveRejoinGapsMs.push(gapMs);
  }

  recordAiLegDtmf(sessionId: string, humanMuted: boolean): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    if (humanMuted) {
      s.h2.aiLegDtmfObservedWhileMuted += 1;
    } else {
      s.h2.aiLegDtmfObservedWhileLive += 1;
    }
  }

  recordInterrupt(sessionId: string, truncated: boolean): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h3.interruptsObserved += 1;
    if (truncated) {
      s.h3.interruptTruncationsSucceeded += 1;
    }
  }

  recordNpcResponseLatency(sessionId: string, latencyMs: number): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h3.npcReactionLatenciesMs.push(latencyMs);
  }

  recordHoldWindowStarted(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h4.holdWindowsStarted += 1;
  }

  recordHoldWindowEnded(sessionId: string, pausesMs: number[]): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h4.holdWindowsEndedCleanly += 1;
    s.h4.interNpcPausesMs.push(...pausesMs);
  }

  recordOverlapCollision(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h4.aiOverlapCollisions += 1;
  }

  recordMuteDuration(sessionId: string, durationMs: number): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    if (durationMs > s.h5.longestContinuousMuteMs) {
      s.h5.longestContinuousMuteMs = durationMs;
    }
  }

  recordRtpTimeout64108(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h5.rtpTimeout64108Count += 1;
  }

  recordAiSpawnMetrics(
    sessionId: string,
    perLegLatenciesMs: number[],
    bothNpcsLiveLatencyMs: number
  ): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h6.aiLegSpawnLatenciesMs.push(...perLegLatenciesMs);
    s.h6.bothNpcsLiveLatencyMs = bothNpcsLiveLatencyMs;
  }

  recordCps429(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h6.cps429Errors += 1;
  }

  recordEstimatedCost(sessionId: string, estimatedCostUsd: number): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.h6.estimatedCostUsd = estimatedCostUsd;
  }

  buildSummary(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    return {
      ...s,
      computed: {
        h2LeaveRejoinP95Ms: percentile95(s.h2.leaveRejoinGapsMs),
        h3RestMuteP95Ms: percentile95(s.h3.restMuteLatenciesMs),
        h3NpcReactionP95Ms: percentile95(s.h3.npcReactionLatenciesMs),
        h4InterNpcPauseP95Ms: percentile95(s.h4.interNpcPausesMs)
      }
    };
  }
}

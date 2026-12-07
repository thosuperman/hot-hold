import type { CallerChannel } from "../telephony/types.js";
import {
  APEX_CORP_SCENARIO,
  selectRandomizedSecrets,
  type EndingDefinition,
  type EndingId,
  type ScenarioDefinition,
  type SecretDefinition
} from "./scenario-apex.js";

export type GamePhase =
  | "IDLE"
  | "RINGING"
  | "PUBLIC"
  | "FAKE_HOLD"
  | "CONFRONTATION"
  | "ENDED";

export type NpcAllianceState = "UNITED" | "STRAINED" | "FRACTURED";

export interface PublicGameSnapshot {
  sessionId: string;
  scenarioId: string;
  phase: GamePhase;
  humanMuted: boolean;
  holdCount: number;
  currentOfferUsd: number;
  suspicionScore: number;
  npcAlliance: NpcAllianceState;
  discoveredSecrets: Array<{ id: string; label: string; confronted: boolean }>;
  ending: EndingDefinition | null;
  elapsedSeconds: number;
}

export interface ConfrontationResult {
  matchedSecrets: string[];
  suspicionDelta: number;
  offerDeltaUsd: number;
  alliance: NpcAllianceState;
  ending: EndingDefinition | null;
}

export class GameStateMachine {
  private phase: GamePhase = "IDLE";
  private humanMuted = false;
  private holdCount = 0;
  private holdStartedAtMs: number | null = null;
  private currentOfferUsd: number;
  private suspicionScore = 0;
  private npcAlliance: NpcAllianceState = "UNITED";
  private ending: EndingDefinition | null = null;

  private readonly activeSecrets: SecretDefinition[];
  private readonly discoveredSecretIds = new Set<string>();
  private readonly confrontedSecretIds = new Set<string>();
  private readonly startedAtMs: number;

  constructor(
    public readonly sessionId: string,
    public readonly scenario: ScenarioDefinition = APEX_CORP_SCENARIO,
    options?: { rng?: () => number; startedAtMs?: number }
  ) {
    this.activeSecrets = selectRandomizedSecrets(scenario, options?.rng);
    this.currentOfferUsd = scenario.startingOfferUsd;
    this.startedAtMs = options?.startedAtMs ?? Date.now();
  }

  getPhase(): GamePhase {
    return this.phase;
  }

  getActiveSecrets(): readonly SecretDefinition[] {
    return this.activeSecrets;
  }

  getSecretDescriptions(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const secret of this.activeSecrets) {
      out[secret.id] = secret.description;
    }
    return out;
  }

  getSuspicionScore(): number {
    return this.suspicionScore;
  }

  getCurrentOfferUsd(): number {
    return this.currentOfferUsd;
  }

  getNpcAlliance(): NpcAllianceState {
    return this.npcAlliance;
  }

  getEnding(): EndingDefinition | null {
    return this.ending;
  }

  startCall(): void {
    if (this.phase !== "IDLE") return;
    this.phase = "RINGING";
  }

  enterPublic(): void {
    if (this.phase === "ENDED") return;
    this.phase = "PUBLIC";
    this.humanMuted = false;
  }

  enterFakeHold(nowMs = Date.now()): { holdCount: number; suspicionDelta: number } {
    if (this.phase === "ENDED") {
      return { holdCount: this.holdCount, suspicionDelta: 0 };
    }
    this.phase = "FAKE_HOLD";
    this.humanMuted = true;
    this.holdCount += 1;
    this.holdStartedAtMs = nowMs;

    let suspicionDelta = 0;
    if (this.holdCount > 3) {
      suspicionDelta = 20;
      this.adjustSuspicion(suspicionDelta);
    }

    return { holdCount: this.holdCount, suspicionDelta };
  }

  exitFakeHold(nowMs = Date.now()): { holdDurationMs: number; suspicionDelta: number } {
    const holdDurationMs =
      this.holdStartedAtMs !== null ? Math.max(0, nowMs - this.holdStartedAtMs) : 0;
    this.holdStartedAtMs = null;
    this.humanMuted = false;

    let suspicionDelta = 0;
    if (holdDurationMs > 15_000) {
      suspicionDelta = 15;
      this.adjustSuspicion(suspicionDelta);
    }

    if (this.phase !== "ENDED") {
      this.phase = this.discoveredSecretIds.size > 0 ? "CONFRONTATION" : "PUBLIC";
    }

    return { holdDurationMs, suspicionDelta };
  }

  /**
   * Marks a secret as discovered ONLY when it is actually spoken during FAKE_HOLD.
   */
  recordSecretSpokenDuringHold(secretId: string): boolean {
    if (!this.humanMuted || this.phase !== "FAKE_HOLD") {
      return false;
    }
    const exists = this.activeSecrets.some((s) => s.id === secretId);
    if (!exists) return false;
    this.discoveredSecretIds.add(secretId);
    return true;
  }

  /**
   * Evaluates a live player utterance for confrontations against discovered secrets,
   * verbatim-eavesdropping suspicion spikes, alliance fracture, and ending resolution.
   */
  evaluatePlayerUtterance(utterance: string): ConfrontationResult {
    if (this.phase === "ENDED") {
      return {
        matchedSecrets: [],
        suspicionDelta: 0,
        offerDeltaUsd: 0,
        alliance: this.npcAlliance,
        ending: this.ending
      };
    }

    const lower = utterance.toLowerCase();
    const matchedSecrets: string[] = [];
    let offerDeltaUsd = 0;
    let suspicionDelta = 0;

    // Verbatim eavesdropping giveaway ("I heard you on hold", "I was listening", etc.)
    const explicitEavesdropAdmission =
      /(heard you|was listening|on mute|fake hold|didn't put you on hold|never put you on hold)/i.test(
        lower
      );
    if (explicitEavesdropAdmission) {
      suspicionDelta += 35;
    }

    for (const secret of this.activeSecrets) {
      if (!this.discoveredSecretIds.has(secret.id)) continue;
      if (this.confrontedSecretIds.has(secret.id)) continue;

      const hit = secret.keywords.some((kw) => lower.includes(kw.toLowerCase()));
      if (hit) {
        this.confrontedSecretIds.add(secret.id);
        matchedSecrets.push(secret.id);
        offerDeltaUsd += secret.offerBoostUsd;

        if (secret.id === "blame_greg" || this.confrontedSecretIds.size >= 2) {
          this.npcAlliance =
            secret.id === "blame_greg" || this.confrontedSecretIds.size >= 3
              ? "FRACTURED"
              : "STRAINED";
        }
      }
    }

    if (matchedSecrets.length > 0 && !explicitEavesdropAdmission) {
      // Smooth confrontation keeps suspicion manageable
      suspicionDelta += 10;
    }

    if (offerDeltaUsd > 0) {
      this.currentOfferUsd = Math.min(
        this.scenario.maxOfferUsd,
        this.currentOfferUsd + offerDeltaUsd
      );
    }

    if (suspicionDelta !== 0) {
      this.adjustSuspicion(suspicionDelta);
    }

    // Check deterministic win/loss ending triggers
    const resolved = this.tryResolveEndingFromUtterance(lower);
    return {
      matchedSecrets,
      suspicionDelta,
      offerDeltaUsd,
      alliance: this.npcAlliance,
      ending: resolved
    };
  }

  adjustSuspicion(delta: number): number {
    this.suspicionScore = Math.max(0, Math.min(100, this.suspicionScore + delta));
    if (this.suspicionScore >= 100 && this.phase !== "ENDED") {
      this.finish("blacklisted");
    }
    return this.suspicionScore;
  }

  private tryResolveEndingFromUtterance(lower: string): EndingDefinition | null {
    if (this.phase === "ENDED") return this.ending;

    if (this.suspicionScore >= 100) {
      return this.finish("blacklisted");
    }

    const wantsSettlement = /(settlement|hush|consulting|nda|payout|whistleblow)/i.test(lower);
    if (wantsSettlement && this.confrontedSecretIds.has("project_glasshouse")) {
      return this.finish("whistleblower_settlement");
    }

    const wantsTakeover = /(take your job|vp seat|report victoria|greg.*back me|hostile takeover)/i.test(
      lower
    );
    if (wantsTakeover && this.npcAlliance === "FRACTURED") {
      return this.finish("hostile_takeover");
    }

    const acceptsOffer =
      /\b(i accept|accept the offer|we have a deal|you have a deal|let's sign|i'll take it|shake on it)\b/i.test(
        lower
      );
    if (acceptsOffer && this.currentOfferUsd >= 420_000) {
      return this.finish("dream_offer");
    }

    return null;
  }

  finish(endingId: EndingId): EndingDefinition {
    const def = this.scenario.endings[endingId];
    this.ending = def;
    this.phase = "ENDED";
    this.humanMuted = false;
    return def;
  }

  /**
   * Resolves the deterministic ending when the call clock expires or the player hangs up.
   */
  resolveOnTimeout(): EndingDefinition {
    if (this.ending) return this.ending;
    if (this.suspicionScore >= 100) {
      return this.finish("blacklisted");
    }
    if (this.npcAlliance === "FRACTURED" && this.confrontedSecretIds.size >= 2) {
      return this.finish("hostile_takeover");
    }
    if (this.currentOfferUsd >= 420_000) {
      return this.finish("dream_offer");
    }
    if (this.confrontedSecretIds.has("project_glasshouse")) {
      return this.finish("whistleblower_settlement");
    }
    return this.finish("blacklisted");
  }

  /**
   * Safe public snapshot for frontend UI — NEVER exposes undiscovered secrets or hidden NPC prompts.
   */
  toPublicSnapshot(nowMs = Date.now()): PublicGameSnapshot {
    const discoveredSecrets = this.activeSecrets
      .filter((s) => this.discoveredSecretIds.has(s.id))
      .map((s) => ({
        id: s.id,
        label: s.label,
        confronted: this.confrontedSecretIds.has(s.id)
      }));

    return {
      sessionId: this.sessionId,
      scenarioId: this.scenario.id,
      phase: this.phase,
      humanMuted: this.humanMuted,
      holdCount: this.holdCount,
      currentOfferUsd: this.currentOfferUsd,
      suspicionScore: this.suspicionScore,
      npcAlliance: this.npcAlliance,
      discoveredSecrets,
      ending: this.ending,
      elapsedSeconds: Math.floor(Math.max(0, nowMs - this.startedAtMs) / 1000)
    };
  }
}

export interface GuardrailConfig {
  maxConcurrentSessions: number;
  maxCallDurationSeconds: number;
  dailySpendCapUsd: number;
  costPerMinPstnUsd: number;
  costPerMinWebRtcUsd: number;
}

export class SessionGuardrails {
  private readonly activeSessions = new Map<
    string,
    { channel: CallerChannel; startedAtMs: number }
  >();
  private dailySpendUsd = 0;
  private dayBucket = new Date().toISOString().slice(0, 10);

  constructor(private readonly config: GuardrailConfig) {}

  private rollDayIfNeeded(nowMs = Date.now()): void {
    const bucket = new Date(nowMs).toISOString().slice(0, 10);
    if (bucket !== this.dayBucket) {
      this.dayBucket = bucket;
      this.dailySpendUsd = 0;
    }
  }

  canStartSession(nowMs = Date.now()): { allowed: true } | { allowed: false; reason: string } {
    this.rollDayIfNeeded(nowMs);
    if (this.activeSessions.size >= this.config.maxConcurrentSessions) {
      return {
        allowed: false,
        reason: `Concurrent session limit (${this.config.maxConcurrentSessions}) reached.`
      };
    }
    if (this.dailySpendUsd >= this.config.dailySpendCapUsd) {
      return {
        allowed: false,
        reason: `Daily spend cap ($${this.config.dailySpendCapUsd.toFixed(2)}) reached.`
      };
    }
    return { allowed: true };
  }

  registerSession(sessionId: string, channel: CallerChannel, nowMs = Date.now()): void {
    this.activeSessions.set(sessionId, { channel, startedAtMs: nowMs });
  }

  isDurationExceeded(sessionId: string, nowMs = Date.now()): boolean {
    const entry = this.activeSessions.get(sessionId);
    if (!entry) return false;
    const elapsedSec = (nowMs - entry.startedAtMs) / 1000;
    return elapsedSec >= this.config.maxCallDurationSeconds;
  }

  endSession(sessionId: string, nowMs = Date.now()): { durationSeconds: number; estimatedCostUsd: number } {
    this.rollDayIfNeeded(nowMs);
    const entry = this.activeSessions.get(sessionId);
    this.activeSessions.delete(sessionId);
    if (!entry) {
      return { durationSeconds: 0, estimatedCostUsd: 0 };
    }
    const durationSeconds = Math.max(0, (nowMs - entry.startedAtMs) / 1000);
    const ratePerMin =
      entry.channel === "pstn"
        ? this.config.costPerMinPstnUsd
        : this.config.costPerMinWebRtcUsd;
    const estimatedCostUsd = Number(((durationSeconds / 60) * ratePerMin).toFixed(4));
    this.dailySpendUsd = Number((this.dailySpendUsd + estimatedCostUsd).toFixed(4));
    return { durationSeconds, estimatedCostUsd };
  }

  getActiveCount(): number {
    return this.activeSessions.size;
  }

  getDailySpendUsd(): number {
    return this.dailySpendUsd;
  }
}

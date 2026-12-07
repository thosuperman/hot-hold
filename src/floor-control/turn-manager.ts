import type { Logger } from "../observability/logger.js";
import type { NpcRole } from "../telephony/types.js";
import type { FloorControlStore, FloorLock } from "./store.js";

export interface HoldWindowConfig {
  maxTurns: number;
  safetyTimeoutMs: number;
  interNpcPauseMs: number;
  speakerFallbackTimeoutMs: number;
}

export interface HoldWindowRuntime {
  sessionId: string;
  active: boolean;
  startedAtMs: number;
  turnsCompleted: number;
  nextSpeaker: NpcRole;
  currentSpeaker: NpcRole | null;
  currentLock: FloorLock | null;
  lastSpeechEndMs: number | null;
  overlapCollisions: number;
  interNpcPausesMs: number[];
  terminatedReason?: "unmuted" | "turn_cap" | "safety_timeout" | "ended";
  safetyTimer?: NodeJS.Timeout;
  speakerFallbackTimer?: NodeJS.Timeout;
  pauseTimer?: NodeJS.Timeout;
}

export interface TurnDispatchCallbacks {
  onDispatchNpcTurn: (sessionId: string, speaker: NpcRole, turnIndex: number) => Promise<void>;
  onHoldWindowEnded?: (
    sessionId: string,
    reason: "unmuted" | "turn_cap" | "safety_timeout" | "ended",
    turnsCompleted: number
  ) => void;
  onOverlapDetected?: (sessionId: string, attemptedSpeaker: NpcRole, currentSpeaker: NpcRole) => void;
}

/**
 * Backend text-bus Director for autonomous AI-to-AI turn-taking during FAKE_HOLD.
 *
 * Guarantees:
 * - Strict speaker mutex backed by Redis/InMemory FloorControlStore (0 talk-over collisions).
 * - Advances turns only after Conference `participant-speech-stop` (or duration fallback timer).
 * - Enforces hard turn budget (4-6 turns) and 30s safety timeout to prevent runaway loops.
 */
export class TurnManager {
  private readonly windows = new Map<string, HoldWindowRuntime>();

  constructor(
    private readonly store: FloorControlStore,
    private readonly config: HoldWindowConfig,
    private readonly logger: Logger,
    private readonly callbacks: TurnDispatchCallbacks
  ) {}

  getWindow(sessionId: string): HoldWindowRuntime | undefined {
    return this.windows.get(sessionId);
  }

  async startHoldWindow(
    sessionId: string,
    initialSpeaker: NpcRole = "npc_a"
  ): Promise<HoldWindowRuntime> {
    await this.stopHoldWindow(sessionId, "ended");

    const runtime: HoldWindowRuntime = {
      sessionId,
      active: true,
      startedAtMs: Date.now(),
      turnsCompleted: 0,
      nextSpeaker: initialSpeaker,
      currentSpeaker: null,
      currentLock: null,
      lastSpeechEndMs: null,
      overlapCollisions: 0,
      interNpcPausesMs: []
    };

    runtime.safetyTimer = setTimeout(() => {
      void this.stopHoldWindow(sessionId, "safety_timeout");
    }, this.config.safetyTimeoutMs);

    this.windows.set(sessionId, runtime);
    await this.dispatchNextTurn(sessionId);
    return runtime;
  }

  async stopHoldWindow(
    sessionId: string,
    reason: "unmuted" | "turn_cap" | "safety_timeout" | "ended"
  ): Promise<void> {
    const runtime = this.windows.get(sessionId);
    if (!runtime || !runtime.active) return;

    runtime.active = false;
    runtime.terminatedReason = reason;
    if (runtime.safetyTimer) clearTimeout(runtime.safetyTimer);
    if (runtime.speakerFallbackTimer) clearTimeout(runtime.speakerFallbackTimer);
    if (runtime.pauseTimer) clearTimeout(runtime.pauseTimer);

    if (runtime.currentLock) {
      await this.store.releaseFloor(sessionId, runtime.currentLock.token);
      runtime.currentLock = null;
    } else {
      await this.store.forceReleaseFloor(sessionId);
    }
    runtime.currentSpeaker = null;

    this.callbacks.onHoldWindowEnded?.(sessionId, reason, runtime.turnsCompleted);
  }

  /**
   * Called when Twilio fires Conference `participant-speech-stop` for the currently speaking NPC.
   */
  async onSpeakerStopped(sessionId: string, speaker: NpcRole): Promise<void> {
    const runtime = this.windows.get(sessionId);
    if (!runtime || !runtime.active) return;
    if (runtime.currentSpeaker !== speaker) return;

    if (runtime.speakerFallbackTimer) {
      clearTimeout(runtime.speakerFallbackTimer);
      runtime.speakerFallbackTimer = undefined;
    }

    if (runtime.currentLock) {
      await this.store.releaseFloor(sessionId, runtime.currentLock.token);
      runtime.currentLock = null;
    }

    runtime.currentSpeaker = null;
    runtime.turnsCompleted += 1;
    runtime.lastSpeechEndMs = Date.now();
    runtime.nextSpeaker = speaker === "npc_a" ? "npc_b" : "npc_a";

    if (runtime.turnsCompleted >= this.config.maxTurns) {
      await this.stopHoldWindow(sessionId, "turn_cap");
      return;
    }

    runtime.pauseTimer = setTimeout(() => {
      void this.dispatchNextTurn(sessionId);
    }, this.config.interNpcPauseMs);
  }

  async dispatchNextTurn(sessionId: string): Promise<boolean> {
    const runtime = this.windows.get(sessionId);
    if (!runtime || !runtime.active) return false;

    if (runtime.turnsCompleted >= this.config.maxTurns) {
      await this.stopHoldWindow(sessionId, "turn_cap");
      return false;
    }

    const speaker = runtime.nextSpeaker;
    const lock = await this.store.acquireFloor(
      sessionId,
      speaker,
      this.config.speakerFallbackTimeoutMs + 2000
    );

    if (!lock) {
      if (runtime.currentSpeaker) {
        runtime.overlapCollisions += 1;
        this.callbacks.onOverlapDetected?.(sessionId, speaker, runtime.currentSpeaker);
      }
      this.logger.warn("Floor lock already held; preventing NPC talk-over", {
        sessionId,
        attemptedSpeaker: speaker,
        currentSpeaker: runtime.currentSpeaker
      });
      return false;
    }

    if (runtime.lastSpeechEndMs !== null) {
      runtime.interNpcPausesMs.push(Math.max(0, Date.now() - runtime.lastSpeechEndMs));
    }

    runtime.currentSpeaker = speaker;
    runtime.currentLock = lock;

    const turnIndex = runtime.turnsCompleted;
    runtime.speakerFallbackTimer = setTimeout(() => {
      void this.onSpeakerStopped(sessionId, speaker);
    }, this.config.speakerFallbackTimeoutMs);

    await this.callbacks.onDispatchNpcTurn(sessionId, speaker, turnIndex);
    return true;
  }

  cleanupSession(sessionId: string): Promise<void> {
    return this.stopHoldWindow(sessionId, "ended").then(() => {
      this.windows.delete(sessionId);
    });
  }
}

export type CallerChannel = "pstn" | "webrtc";

export interface GuardrailConfig {
  maxConcurrentSessions: number;
  dailySpendCapUsd: number;
  costPerMinPstnUsd: number;
  costPerMinWebRtcUsd: number;
}

/** Limits how many calls run at once and how much a day of calls may cost. */
export class SessionGuardrails {
  private readonly active = new Map<string, { channel: CallerChannel; startedAtMs: number }>();
  private spentUsd = 0;
  private day = "";

  constructor(private readonly config: GuardrailConfig) {}

  canStart(nowMs = Date.now()): boolean {
    this.rollDay(nowMs);
    return this.active.size < this.config.maxConcurrentSessions && this.spentUsd < this.config.dailySpendCapUsd;
  }

  start(sessionId: string, channel: CallerChannel, nowMs = Date.now()): void {
    this.active.set(sessionId, { channel, startedAtMs: nowMs });
  }

  end(sessionId: string, nowMs = Date.now()): void {
    const call = this.active.get(sessionId);
    if (!this.active.delete(sessionId) || !call) return;
    this.rollDay(nowMs);
    const perMinute = call.channel === "pstn" ? this.config.costPerMinPstnUsd : this.config.costPerMinWebRtcUsd;
    this.spentUsd += (Math.max(0, nowMs - call.startedAtMs) / 60_000) * perMinute;
  }

  activeCount(): number {
    return this.active.size;
  }

  spentTodayUsd(nowMs = Date.now()): number {
    this.rollDay(nowMs);
    return Number(this.spentUsd.toFixed(4));
  }

  private rollDay(nowMs: number): void {
    const day = new Date(nowMs).toISOString().slice(0, 10);
    if (day === this.day) return;
    this.day = day;
    this.spentUsd = 0;
  }
}

/** Counts events per key within one hour. Keys are hashed by the caller of this class. */
export class HourlyLimit {
  private readonly times = new Map<string, number[]>();

  constructor(private readonly max: number) {}

  /** Records one event. Returns false if the key is over its limit. */
  take(key: string, nowMs = Date.now()): boolean {
    for (const [k, t] of this.times) if (nowMs - t.at(-1)! > 3_600_000) this.times.delete(k);
    const recent = (this.times.get(key) ?? []).filter((t) => nowMs - t <= 3_600_000);
    if (recent.length >= this.max) return false;
    this.times.set(key, [...recent, nowMs]);
    return true;
  }
}

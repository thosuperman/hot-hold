import fs from "node:fs";
import path from "node:path";

/**
 * Where a run came from. "live" is set only when Twilio's signature on the
 * WebSocket request was checked, so a simulated run cannot be counted as a call.
 */
export type RunSource = "live" | "simulated";

export type Series =
  /** Star received to first text sent. Server side only. */
  | "holdSwitchServerMs"
  /** Star received to the first private line being heard. */
  | "holdEnterAudioMs"
  /** Star received to the greeting on return. Includes the deliberate pause that lets the player speak first. */
  | "holdReturnAudioMs"
  /** Star received to the current line going quiet. */
  | "starToQuietMs"
  /** One character's audio ending to the other's starting. */
  | "characterGapMs"
  /** Final transcript to first text sent. */
  | "replyServerMs"
  /** Final transcript to Twilio reporting audio. */
  | "replyAudioMs"
  /** Caller noticed as speaking to the character going quiet. */
  | "bargeInMs"
  /** Second reading of a sentence, done while the reply is written. */
  | "factReadMs";

export type Counter =
  | "holdEntries"
  | "holdExits"
  | "ignoredKeys"
  | "promptsDroppedInHold"
  | "promptsDroppedAfterHold"
  | "lines"
  /** Lines cut by our own voice detector. */
  | "voiceCuts"
  /** Of those, cuts where no speech followed, so the line was picked up again. */
  | "resumedLines"
  | "fallbackLines"
  | "blockedSecret"
  | "blockedSalary"
  | "blockedCommitment"
  | "speechEndEstimated"
  | "badMessages"
  | "relayErrors"
  | "factReadFailures"
  /** Replies swapped for an accusation before anything was heard. */
  | "repliesReplaced";

export interface RunReport {
  sessionId: string;
  source: RunSource;
  writer: string;
  voiceSwitch: string;
  seed: number;
  startedAt: string;
  durationMs: number;
  ending: string | null;
  series: Partial<Record<Series, number[]>>;
  counters: Partial<Record<Counter, number>>;
  /** Present only when transcript logging is switched on. */
  transcript?: unknown;
}

export class RunTelemetry {
  private readonly series: Partial<Record<Series, number[]>> = {};
  private readonly counters: Partial<Record<Counter, number>> = {};
  private readonly startedAtMs = Date.now();

  constructor(
    private readonly meta: Pick<RunReport, "sessionId" | "source" | "writer" | "voiceSwitch" | "seed">
  ) {}

  time(name: Series, ms: number): void {
    (this.series[name] ??= []).push(Math.round(ms));
  }

  count(name: Counter): void {
    this.counters[name] = (this.counters[name] ?? 0) + 1;
  }

  report(ending: string | null, transcript?: unknown): RunReport {
    return {
      ...this.meta,
      startedAt: new Date(this.startedAtMs).toISOString(),
      durationMs: Date.now() - this.startedAtMs,
      ending,
      series: this.series,
      counters: this.counters,
      ...(transcript ? { transcript } : {})
    };
  }
}

export function saveReport(dir: string, report: RunReport): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${report.source}-${report.startedAt.replace(/[:.]/g, "-")}-${report.sessionId}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2), { mode: 0o600 });
  return file;
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

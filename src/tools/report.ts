import fs from "node:fs";
import path from "node:path";
import { percentile, type RunReport, type Series } from "../session/telemetry.js";

/** Summarises saved runs against the agreed limits. Live and simulated runs are never mixed. */
const dir = process.argv[2] ?? "poc-runs";
const runs = fs.existsSync(dir)
  ? fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as RunReport)
  : [];

const LIMITS: Array<[Series, string, number]> = [
  ["starToQuietMs", "Star to silence, p95", 1000],
  ["holdEnterAudioMs", "Star to private talk, p95", 1000],
  ["holdReturnAudioMs", "Star to return greeting, p95", 1000],
  ["holdSwitchServerMs", "Star to first text (server), p95", 1000],
  ["characterGapMs", "Gap between characters, p95", 1500],
  ["bargeInMs", "Barge-in, p95", 700],
  ["replyAudioMs", "Reply to audio, p95 (no limit set)", Infinity]
];

for (const source of ["live", "simulated"] as const) {
  const group = runs.filter((r) => r.source === source);
  console.log(`\n${source.toUpperCase()}: ${group.length} runs`);
  if (group.length === 0) continue;
  for (const [name, label, limit] of LIMITS) {
    const all = group.flatMap((r) => r.series[name] ?? []);
    const p95 = percentile(all, 95);
    const verdict = p95 === null ? "no data" : p95 < limit ? "pass" : "FAIL";
    console.log(`  ${label}: ${p95 ?? "-"} ms, n=${all.length}, ${Number.isFinite(limit) ? verdict : "info"}`);
  }
  const totals: Record<string, number> = {};
  for (const r of group) for (const [k, v] of Object.entries(r.counters)) totals[k] = (totals[k] ?? 0) + (v ?? 0);
  console.log("  Counters:", totals);
  console.log("  Endings:", group.map((r) => r.ending ?? "hung up").join(", "));
}

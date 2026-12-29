/** Measures contradiction detection on written pairs with the real model. Costs well under a cent. */
import { config as loadEnv } from "dotenv";
import { AnthropicReader, withoutFalseClashes } from "../dialogue/reader.js";
import { Game } from "../engine/game.js";
import { CONSISTENT, CONTRADICTIONS, INTENTS } from "./contradiction-cases.js";

loadEnv({ quiet: true });
const reader = new AnthropicReader(process.env.LLM_MODEL || "claude-haiku-5-5", process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY);
const times: number[] = [];
let failures = 0;

async function found(pair: readonly [string, string], withReader: boolean): Promise<boolean> {
  const game = new Game(1, 0);
  game.factsFromReader = withReader;
  for (const text of pair) {
    game.onPlayer(text, 0);
    if (!withReader) continue;
    const t = Date.now();
    try {
      const signal = AbortSignal.timeout(6_000);
      const { facts } = await reader.read(text, null, signal);
      game.addFacts(await withoutFalseClashes(reader, facts, (f) => game.clashesWith(f), signal), game.currentTurn(), 0);
      times.push(Date.now() - t);
    } catch (error) {
      failures += 1;
      if (failures === 1) console.log("read failed:", String(error).slice(0, 300));
    }
  }
  return game.ledger.allContradictions().some((c) => c.speaker === "player");
}

async function run(pairs: ReadonlyArray<readonly [string, string]>, expected: boolean, withReader: boolean) {
  const results: boolean[] = new Array(pairs.length).fill(false);
  let next = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (next < pairs.length) {
        const i = next++;
        results[i] = await found(pairs[i]!, withReader);
      }
    })
  );
  const wrong = pairs.filter((_, i) => results[i] !== expected);
  console.log(
    `${expected ? "contradictions found" : "false accusations"} (${withReader ? "with reader" : "word rules only"}): ` +
      `${results.filter(Boolean).length}/${pairs.length}`
  );
  if (withReader) for (const [a, b] of wrong) console.log(`   wrong: ${a} / ${b}`);
}

for (const withReader of [false, true]) {
  await run(CONTRADICTIONS, true, withReader);
  await run(CONSISTENT, false, withReader);
}
const missed: string[] = [];
let right = 0;
let nextIntent = 0;
await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (nextIntent < INTENTS.length) {
      const [text, expected] = INTENTS[nextIntent++]!;
      const t = Date.now();
      const { acts } = await reader.read(text, null, AbortSignal.timeout(6_000)).catch(() => ({ acts: [] }));
      times.push(Date.now() - t);
      const got = acts.map((a) => (a.type === "question" ? `asks ${a.topic}` : a.type === "demand" ? `demand ${a.topic}` : a.type));
      if (expected === null ? got.length === 0 : got.includes(expected)) right += 1;
      else missed.push(`   wrong: ${text} -> ${got.join(", ") || "nothing"} (expected ${expected ?? "nothing"})`);
    }
  })
);
console.log(`intents: ${right}/${INTENTS.length}`);
for (const m of missed) console.log(m);
times.sort((a, b) => a - b);
const at = (q: number) => times[Math.min(times.length - 1, Math.ceil(q * times.length) - 1)];
console.log(`reads ${times.length}, failed ${failures}, median ${at(0.5)} ms, p95 ${at(0.95)} ms`);

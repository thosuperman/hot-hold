/** Measures contradiction detection on written pairs with the real model. Costs well under a cent. */
import { config as loadEnv } from "dotenv";
import { AnthropicReader, readClosely } from "../dialogue/reader.js";
import { Game } from "../engine/game.js";
import { CONSISTENT, CONTRADICTIONS, HONEST_CALLS, INTENTS } from "./contradiction-cases.js";

loadEnv({ quiet: true });
const reader = new AnthropicReader(process.env.LLM_MODEL || "claude-haiku-5-5", process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY);
const times: number[] = [];
let failures = 0;

async function found(pair: readonly string[], withReader: boolean, show = false): Promise<boolean> {
  const game = new Game(1, 0);
  game.factsFromReader = withReader;
  for (const text of pair) {
    const earlier = game.earlierClaims();
    game.onPlayer(text, 0);
    if (!withReader) continue;
    const t = Date.now();
    try {
      await readClosely(reader, game, { text, question: null, earlier, turn: game.currentTurn() }, AbortSignal.timeout(6_000));
      times.push(Date.now() - t);
    } catch (error) {
      failures += 1;
      if (failures === 1) console.log("read failed:", String(error).slice(0, 300));
    }
  }
  const caught = game.ledger.allContradictions().filter((c) => c.speaker === "player");
  if (show) for (const c of caught) console.log(`   accused: ${c.earlier.quote} / ${c.later.quote}`);
  return caught.length > 0;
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
const accused = await Promise.all([...HONEST_CALLS, ...HONEST_CALLS].map((c) => found(c, true, true)));
console.log(`honest calls accused: ${accused.filter(Boolean).length}/${accused.length}`);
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

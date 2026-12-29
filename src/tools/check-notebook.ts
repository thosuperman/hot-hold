/** Which subjects does the reader write down for ordinary sentences? Anything not listed is an invention. */
import { config as loadEnv } from "dotenv";
import { AnthropicReader } from "../dialogue/reader.js";

loadEnv({ quiet: true });
const reader = new AnthropicReader(process.env.LLM_MODEL || "claude-haiku-5-5", process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY);
/** Sentence, and the subjects that belong in the notebook. */
const SAID: ReadonlyArray<readonly [string, string]> = [
  ["I love working weekends.", "weekends"], ["By the way, I never work weekends.", "weekends"], ["I once lost a chess game to a pigeon.", ""],
  ["Hi, thanks for having me.", ""], ["What's the office like?", ""], ["Greg, are you happy here?", ""], ["I want two hundred thousand, and my weekends free.", "weekends"],
  ["I have nine years of experience.", "experience"], ["I can start on Monday.", "start_date"], ["I'd move for this job.", "relocation"],
  ["I have an offer from a bank.", "other_offers"], ["Nobody else has offered me anything.", "other_offers"], ["Okay, I'll take the job.", ""], ["Yes.", ""], ["No.", ""],
  ["I'm good with people.", ""], ["My biggest weakness is honesty.", ""], ["I left my last job because it was boring.", ""], ["I'd make the coffee, then fix the printer.", ""],
  ["Tell me more about the product.", ""], ["I need some time to think.", ""], ["You two are very funny.", ""], ["I'm great at Python.", ""], ["I keep a snowman in my freezer.", ""]
];
const invented = new Map<string, number>();
let missed = 0;
let next = 0;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (next < SAID.length * 2) {
      const i = next++;
      const [text, topic] = SAID[i % SAID.length]!;
      const question = i < SAID.length ? null : "So, tell me about yourself. Is anyone else chasing you?";
      const { facts } = await reader.read(text, question, AbortSignal.timeout(6_000)).catch(() => ({ facts: [] }));
      if (topic && !facts.some((f) => f.topic === topic)) missed += 1;
      const answers = question !== null && /^(Yes|No)\.$/.test(text) ? "other_offers" : topic;
      for (const f of facts) if (f.topic !== answers) invented.set(`${f.topic}=${f.value}: ${text}`, (invented.get(`${f.topic}=${f.value}: ${text}`) ?? 0) + 1);
    }
  })
);
console.log(`sentences ${SAID.length * 2}, invented ${[...invented.values()].reduce((a, b) => a + b, 0)}, missed ${missed}`);
for (const [k, n] of invented) console.log(`   ${n}x ${k}`);

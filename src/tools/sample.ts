import { loadConfig } from "../config.js";
import { createLogger } from "../observability/logger.js";
import { createHotHoldServer } from "../server.js";
import { FakeRelay } from "./fake-relay.js";

/** Plays fixed games over the simulated connection and prints them. No phone is involved.
 * Set LLM_PROVIDER=anthropic to have the model write the lines. That also measures its delay. */
const GAMES: Array<{ seed: number; steps: string[] }> = [
  { seed: 7, steps: ["I love solving hard problems, and I love working weekends.", "*", "Is it true that the new hire is on call every weekend?", "I want 200 thousand and no weekends.", "Do you promise?", "I'll take it.", "Yes."] },
  { seed: 21, steps: ["I once fixed a server with a hair dryer.", "I accept.", "Yes, absolutely."] },
  { seed: 33, steps: ["Honestly, I just need health insurance.", "I heard you while I was on hold.", "*", "DECOY"] }
];

const live = process.env.LLM_PROVIDER === "anthropic";
const config = loadConfig({
  ...process.env,
  NODE_ENV: "development",
  AUDIO_ROUTING_MODE: "single-relay",
  VOICE_SWITCH: "language",
  VALIDATE_TWILIO_SIGNATURE: "false",
  MAX_CONCURRENT_SESSIONS: "10",
  MAX_CALLS_PER_CALLER_PER_HOUR: "99",
  LOG_TRANSCRIPTS: "false",
  RUN_REPORT_DIR: "/tmp/hot-hold-sample"
});
/** Faster than speech, but slow enough for the next line to be written while this one plays. */
const msPerChar = live ? 20 : 1;
let seed = 0;
const server = createHotHoldServer({
  config,
  logger: createLogger("sample", true),
  relay: { seed: () => seed, timings: { returnDelayMs: 30, msPerChar: 2 * msPerChar, keyDebounceMs: 0, silenceMs: 60_000 } }
});
await new Promise<void>((r) => server.httpServer.listen(0, "127.0.0.1", r));
config.PUBLIC_BASE_URL = `http://127.0.0.1:${(server.httpServer.address() as { port: number }).port}`;

async function connect(g: (typeof GAMES)[number], log: string[]): Promise<FakeRelay> {
  seed = g.seed;
  const relay = new FakeRelay({
    baseUrl: config.PUBLIC_BASE_URL,
    msPerChar,
    onLine: (l) => log.push(`${l.voice.toUpperCase()}: ${l.text}${l.cut ? " --" : ""}`)
  });
  await relay.connect();
  while (!server.relay.sessionFor(relay.callSid)) await new Promise((r) => setTimeout(r, 5));
  return relay;
}

async function play(g: (typeof GAMES)[number], relay: FakeRelay, log: string[]): Promise<void> {
  const game = server.relay.sessionFor(relay.callSid)!.game;
  const calmTicks = live ? 300 : 8;
  const quiet = async () => {
    // Two lines may follow each other, so wait until it stays quiet.
    for (let calm = 0; calm < calmTicks && !relay.closed; ) {
      await new Promise((r) => setTimeout(r, 10));
      calm = relay.speaking() ? 0 : calm + 1;
    }
  };
  relay.press(); // Skip the introduction.
  await quiet();
  for (const step of g.steps) {
    if (relay.closed) break;
    if (step === "*") {
      log.push("[star]");
      relay.press();
      await relay.until(() => game.getPhase() === "hold", "hold");
      await relay.until(() => game.getPhase() !== "hold", "return", 90_000);
    } else {
      const text = step === "DECOY" ? `Is it true that ${game.caseFile.decoy.text}?` : step;
      log.push(`PLAYER: ${text}`);
      relay.say(text);
    }
    await quiet();
  }
  relay.hangUp();
  await relay.until(() => relay.closed, "close");
}

const logs = GAMES.map((g) => [`\n--- seed ${g.seed}, ${live ? config.LLM_MODEL : "authored lines"}`]);
const relays: FakeRelay[] = [];
for (const [i, g] of GAMES.entries()) relays.push(await connect(g, logs[i]!));
const results = await Promise.allSettled(GAMES.map((g, i) => play(g, relays[i]!, logs[i]!)));
for (const log of logs) console.log(log.join("\n"));
await server.close();
const failed = results.filter((r) => r.status === "rejected");
for (const f of failed) console.error(String(f.reason));
process.exitCode = failed.length ? 1 : 0;

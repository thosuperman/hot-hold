import { loadConfig } from "../config.js";
import { createLogger } from "../observability/logger.js";
import { createHotHoldServer } from "../server.js";
import { FakeRelay } from "./fake-relay.js";

/** Plays fixed games over the simulated connection and prints them. No phone and no model involved. */
const GAMES: Array<{ seed: number; steps: string[] }> = [
  { seed: 7, steps: ["I love solving hard problems, and I love working weekends.", "*", "Is it true that the new hire is on call every weekend?", "I want 200 thousand and no weekends.", "Do you promise?", "I'll take it.", "Yes."] },
  { seed: 21, steps: ["I once fixed a server with a hair dryer.", "I accept.", "Yes, absolutely."] },
  { seed: 33, steps: ["Honestly, I just need health insurance.", "I heard you while I was on hold.", "*", "DECOY"] }
];

const config = loadConfig({ VALIDATE_TWILIO_SIGNATURE: "false", MAX_CALLS_PER_CALLER_PER_HOUR: "99", RUN_REPORT_DIR: "/tmp/hot-hold-sample" });
let seed = 0;
const server = createHotHoldServer({
  config,
  logger: createLogger("sample", true),
  relay: { seed: () => seed, timings: { returnDelayMs: 30, msPerChar: 2, keyDebounceMs: 0 } }
});
await new Promise<void>((r) => server.httpServer.listen(0, "127.0.0.1", r));
config.PUBLIC_BASE_URL = `http://127.0.0.1:${(server.httpServer.address() as { port: number }).port}`;

for (const g of GAMES) {
  seed = g.seed;
  console.log(`\n--- seed ${seed}`);
  const relay = new FakeRelay({
    baseUrl: config.PUBLIC_BASE_URL,
    msPerChar: 1,
    onLine: (l) => console.log(`${l.voice.toUpperCase()}: ${l.text}${l.cut ? " --" : ""}`)
  });
  await relay.connect();
  const game = server.relay.sessionFor(relay.callSid)!.game;
  const quiet = async () => {
    // Two lines may follow each other, so wait until it stays quiet.
    for (let calm = 0; calm < 8 && !relay.closed; ) {
      await new Promise((r) => setTimeout(r, 10));
      calm = relay.speaking() ? 0 : calm + 1;
    }
  };
  await quiet();
  for (const step of g.steps) {
    if (relay.closed) break;
    if (step === "*") {
      console.log("[star]");
      relay.press();
      await relay.until(() => game.getPhase() === "hold", "hold");
      await relay.until(() => game.getPhase() !== "hold", "return", 20_000);
    } else {
      const text = step === "DECOY" ? `Is it true that ${game.caseFile.decoy.text}?` : step;
      console.log(`PLAYER: ${text}`);
      relay.say(text);
    }
    await quiet();
  }
  relay.hangUp();
  await relay.until(() => relay.closed, "close");
}
await server.close();

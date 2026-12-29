import "dotenv/config";
import readline from "node:readline";
import { loadConfig } from "../config.js";
import { createLogger } from "../observability/logger.js";
import { createHotHoldServer } from "../server.js";
import { FakeRelay } from "./fake-relay.js";

/** Play in the terminal. Type to speak, * to toggle hold, Ctrl+C to hang up. No phone involved. */
const config = loadConfig({
  ...process.env,
  AUDIO_ROUTING_MODE: "single-relay",
  VALIDATE_TWILIO_SIGNATURE: "false",
  VOICE_SWITCH: "language",
  PORT: "0"
});
const server = createHotHoldServer({ config, logger: createLogger("play", true) });
await new Promise<void>((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
const { port } = server.httpServer.address() as { port: number };
config.PUBLIC_BASE_URL = `http://127.0.0.1:${port}`;

const relay = new FakeRelay({
  baseUrl: config.PUBLIC_BASE_URL,
  msPerChar: Number(process.env.MS_PER_CHAR ?? 25),
  onLine: (l) => console.log(`${l.voice.toUpperCase()}: ${l.text}${l.cut ? " --" : ""}`)
});
await relay.connect();
console.log("Writer:", config.LLM_PROVIDER, "\n");

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const text = line.trim();
  if (text === "*") {
    relay.press();
    const held = server.relay.sessionFor(relay.callSid)?.game.getPhase() !== "hold";
    console.log(held ? "[star: they think you are on hold]" : "[star: you are back]");
  } else if (text) relay.say(text);
});
await relay.until(() => relay.closed, "the end of the call", 600_000);
rl.close();
await server.close();

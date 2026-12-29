import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { loadConfig } from "../src/config.js";
import { parseActs, readClosely, type Fact, type FactReader } from "../src/dialogue/reader.js";
import type { LineRequest, LineWriter } from "../src/dialogue/writer.js";
import { createHotHoldServer, type HotHoldServer } from "../src/server.js";
import { playedPart, type Timings } from "../src/session/call-session.js";
import { FakeRelay, type FakeRelayOptions } from "../src/tools/fake-relay.js";

/** Simulated calls. These check our logic, not Twilio's audio. */

class SpyWriter implements LineWriter {
  readonly name = "spy";
  readonly requests: LineRequest[] = [];
  delayMs = 0;
  async *write(request: LineRequest) {
    this.requests.push(request);
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    yield request.beat.fallback;
  }
}

const FAST: Partial<Timings> = {
  silenceMs: 60_000,
  returnDelayMs: 15,
  msPerChar: 1,
  endMarginMs: 1_500,
  keyDebounceMs: 0
};

let server: HotHoldServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(options: { timings?: Partial<Timings>; env?: Record<string, string>; seed?: number; reader?: FactReader } = {}) {
  const writer = new SpyWriter();
  const config = loadConfig({
    NODE_ENV: "test",
    VALIDATE_TWILIO_SIGNATURE: "false",
    WS_AUTH_SECRET: "relay-test-secret-1234",
    ...options.env
  });
  server = createHotHoldServer({
    config,
    relay: { writer, ...(options.reader ? { reader: options.reader } : {}), timings: { ...FAST, ...options.timings }, seed: () => options.seed ?? 1 }
  });
  await new Promise<void>((r) => server!.httpServer.listen(0, "127.0.0.1", r));
  config.PUBLIC_BASE_URL = `http://127.0.0.1:${(server.httpServer.address() as { port: number }).port}`;
  const dial = async (o: Partial<FakeRelayOptions> = {}) => {
    const relay = new FakeRelay({ baseUrl: config.PUBLIC_BASE_URL, ...o });
    await relay.connect();
    return relay;
  };
  return { writer, dial, config, game: (r: FakeRelay) => server!.relay.sessionFor(r.callSid)!.game };
}

const letters = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const quiet = (r: FakeRelay) => () => !r.speaking();

async function pastIntro(r: FakeRelay) {
  await r.until(() => r.lines.length >= 2 && !r.speaking(), "the opening");
}

describe("captions", () => {
  it("show the words played, without the tail of the line before", () => {
    const line = "Victoria, whoever takes this is on call.";
    expect(playedPart(line, "Victoria, whoever ")).toBe("Victoria, whoever");
    expect(playedPart(line, "WeekendsVictoria, whoever")).toBe("Victoria, whoever");
    expect(playedPart(line, "")).toBe("");
    expect(playedPart(line, "something else")).toBe("");
  });
});

describe("simulated call", () => {
  it("plays the introduction and opening in different voices", async () => {
    const { dial } = await start();
    const r = await dial();
    await pastIntro(r);
    expect(r.lines.map((l) => l.voice)).toEqual(["narrator", "victoria"]);
    expect(r.lines[0]!.text).toMatch(/fictional A\.I\./);
  });

  it("switches hold 30 times out of 30, with the right phase and voice each time", async () => {
    const { dial, game } = await start();
    const r = await dial();
    await pastIntro(r);
    for (let i = 1; i <= 30; i += 1) {
      const before = r.lines.length;
      const sent = r.received.length;
      r.press();
      await r.until(() => (game(r).getPhase() === "hold") === (i % 2 === 1), `toggle ${i}`);
      if (i % 2 === 1) await r.until(() => r.speaking() || r.lines.length > before, `private line ${i}`);
      const texts = r.received.slice(sent).filter((m) => m.type === "text");
      if (i % 2 === 1) for (const m of texts) expect(m).toMatchObject({ interruptible: "dtmf" });
    }
    r.hangUp();
    await r.until(() => server!.relay.activeCount() === 0);
    expect(server!.relay.lastReport()!.counters).toMatchObject({ holdEntries: 15, holdExits: 15 });
  });

  it("gives every line the voice of its speaker", async () => {
    const { dial, writer, game } = await start();
    const r = await dial();
    await pastIntro(r);
    for (let i = 0; i < 3; i += 1) {
      r.press();
      await r.until(() => game(r).getPhase() === "hold", "hold to start");
      await r.until(() => game(r).getPhase() === "public" && !r.speaking(), "hold to end");
    }
    const written = new Set(writer.requests.map((q) => `${q.beat.speaker}: ${q.beat.fallback}`));
    const spoken = r.lines.slice(1);
    expect(spoken.length).toBeGreaterThanOrEqual(15);
    for (const l of spoken) expect(written).toContain(`${l.voice}: ${l.text}`);
  });

  it("never lets caller speech during hold reach a character", async () => {
    const { dial, writer, game } = await start();
    const r = await dial();
    await pastIntro(r);
    r.press();
    await r.until(() => game(r).getPhase() === "hold");
    for (let i = 0; i < 5; i += 1) r.say(`SENTINEL ${i} I can hear everything you say`);
    await r.until(() => game(r).getPhase() === "public" && !r.speaking(), "return");
    r.say("Hello again.");
    await r.until(() => writer.requests.some((q) => q.prompt.includes("Hello again")));
    expect(writer.requests.some((q) => q.prompt.includes("SENTINEL"))).toBe(false);
    expect(JSON.stringify(game(r).ledger.all())).not.toContain("SENTINEL");
    r.hangUp();
    await r.until(() => server!.relay.activeCount() === 0);
    expect(server!.relay.lastReport()!.counters.promptsDroppedInHold).toBe(5);
  });

  it("drops hold speech whose transcript arrives after the return", async () => {
    const { dial, writer, game } = await start({ timings: { returnDelayMs: 5_000 } });
    const r = await dial();
    await pastIntro(r);
    r.press();
    await r.until(() => game(r).getPhase() === "hold");
    r.raw({ type: "info", name: "clientSpeaking", value: "on" });
    r.raw({ type: "info", name: "clientSpeaking", value: "off" });
    r.press();
    r.raw({ type: "prompt", voicePrompt: "SENTINEL they are lying", last: true });
    await r.until(() => game(r).getPhase() === "public");
    r.say("I'm back.");
    await r.until(() => writer.requests.some((q) => q.prompt.includes("I'm back")));
    expect(writer.requests.some((q) => q.prompt.includes("SENTINEL"))).toBe(false);
  });

  it("stops a line at once when the player talks over it, and remembers only what was heard", async () => {
    const { dial, game } = await start();
    const r = await dial({ msPerChar: 5 });
    await r.until(() => r.speaking());
    r.press(); // Skip the introduction.
    await r.until(() => r.lines.length === 1 && r.speaking());
    await new Promise((res) => setTimeout(res, 60));
    r.say("Wait, stop.");
    await r.until(() => r.lines.some((l) => l.voice === "victoria" && l.cut));
    await r.until(() => game(r).heardBy("victoria").some((l) => l.speaker === "player"));
    const cut = game(r).heardBy("victoria").find((l) => l.cut)!;
    expect(cut.text.length).toBeLessThan(50);
  });

  it("does not teach a secret whose line was cut, even if audio stops before the key arrives", async () => {
    const { dial, game } = await start();
    const r = await dial({ msPerChar: 3 });
    await r.until(() => r.speaking());
    r.press();
    await r.until(() => r.speaking() && r.lines.length === 1);
    r.press();
    await r.until(() => game(r).getPhase() === "hold" && r.lines.length === 3 && r.speaking(), "the leak to start");
    r.press();
    await r.until(() => game(r).getPhase() === "public");
    expect(r.lines[3]!.cut).toBe(true);
    expect(game(r).snapshot().discovered).toEqual([]);
  });

  it("keeps talking when the interrupt message arrives after the key", async () => {
    const { dial, game } = await start();
    const r = await dial({ msPerChar: 2 });
    await r.until(() => r.speaking());
    r.press();
    await r.until(() => r.lines.some((l) => l.voice === "victoria" && l.text.includes("Welcome")), "the opening");
    r.press();
    await r.until(() => game(r).snapshot().discovered.length > 0, "the private talk");
  });

  it("stops at once when our detector hears the caller, and answers what they said", async () => {
    const { dial, game } = await start();
    const r = await dial({ msPerChar: 4 });
    await r.until(() => r.lines.length === 1 && r.speaking(), "the opening");
    await r.until(() => game(r) !== null && r.received.some((m) => m.type === "text" && m.last && r.lines.length === 1));
    await new Promise((x) => setTimeout(x, 40));
    server!.relay.sessionFor(r.callSid)!.onVoice();
    await r.until(() => r.lines.length === 2);
    expect(r.lines[1]!.cut).toBe(true);
    r.say("My parrot has a law degree.");
    await r.until(() => r.lines.length >= 3 || r.speaking(), "an answer");
    expect(game(r).heardBy("victoria").some((l) => l.speaker === "player")).toBe(true);
  });

  it("picks a line up again after a noise, and stops trusting a noisy line", async () => {
    const { dial } = await start({ timings: { resumeAfterMs: 20 } });
    const r = await dial({ msPerChar: 4 });
    const noise = async (lines: number) => {
      await r.until(() => r.lines.length === lines && r.speaking());
      await new Promise((x) => setTimeout(x, 40));
      server!.relay.sessionFor(r.callSid)!.onVoice();
    };
    await noise(1);
    await noise(2);
    await noise(3);
    await r.until(() => r.lines.length === 4, "the full line");
    expect(r.lines.map((l) => l.cut)).toEqual([false, true, true, false]);
    expect(r.lines[3]!.text).toMatch(/[.?!]$/);
  });

  it("ignores the detector while on hold", async () => {
    const { dial, game } = await start();
    const r = await dial({ msPerChar: 2 });
    await pastIntro(r);
    r.press();
    await r.until(() => game(r).getPhase() === "hold" && r.speaking());
    const before = r.lines.length;
    server!.relay.sessionFor(r.callSid)!.onVoice();
    await r.until(() => r.lines.length > before);
    expect(r.lines[before]!.cut).toBe(false);
  });

  it("reacts in private to something unexpected the player said", async () => {
    const { dial, game } = await start();
    const r = await dial();
    await pastIntro(r);
    r.say("My parrot has a law degree.");
    await r.until(() => game(r).heardBy("victoria").some((l) => l.speaker === "player"));
    r.press();
    await r.until(() => r.lines.some((l) => l.text.includes("Are they gone")));
    expect(r.lines.find((l) => l.text.includes("Are they gone"))!.text).toContain("My parrot has a law degree");
  });

  it("finishes a whole game, reads the ending and hangs up", async () => {
    const { dial, game } = await start();
    const r = await dial();
    await pastIntro(r);
    r.say("I accept.");
    await r.until(() => game(r).isAwaitingConfirmation(), "confirmation");
    r.say("Yes.");
    await r.until(() => r.ended, "the end");
    expect(r.lines.at(-1)).toMatchObject({ voice: "narrator" });
    expect(r.lines.at(-1)!.text).toMatch(/^The Trap/);
    await r.until(() => server!.relay.activeCount() === 0);
    expect(server!.relay.lastReport()).toMatchObject({ ending: "the_trap", source: "simulated" });
  });

  it("ends by itself when nobody speaks", async () => {
    const { dial } = await start({ timings: { silenceMs: 40 } });
    const r = await dial();
    await r.until(() => r.ended, "the end");
    expect(r.lines.length).toBeLessThan(10);
  });

  it("ends at the hard stop, even during hold", async () => {
    const { dial } = await start({ timings: { hardStopMs: 400 } });
    const r = await dial({ msPerChar: 4 });
    await r.until(() => r.speaking());
    r.press();
    await r.until(() => r.speaking() && r.lines.length === 1);
    r.press();
    await r.until(() => r.ended, "the end");
    expect(r.lines.at(-1)!.text).toMatch(/^Position Filled/);
  });

  it("still works when speaker events never arrive", async () => {
    const { dial, game } = await start({ timings: { msPerChar: 1, endMarginMs: 30 } });
    const r = await dial({ speakerEvents: false });
    await pastIntro(r);
    r.press();
    await r.until(() => game(r).snapshot().discovered.length > 0, "a discovery");
  });
});

describe("browser test calls", () => {
  const ask = (base: string, code: string) =>
    fetch(`${base}/api/test/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) }).then((x) => x.status);

  it("are closed unless an access code is set, and need the right one", async () => {
    const closed = await start();
    expect(await ask(closed.config.PUBLIC_BASE_URL, "")).toBe(404);
    await server!.close();
    const sid = { TWILIO_ACCOUNT_SID: "AC1", TWILIO_API_KEY: "SK1", TWILIO_API_SECRET: "test", TWILIO_TWIML_APP_SID: "AP1" };
    const open = await start({ env: { TEST_CALL_CODE: "a-long-test-code", ...sid } });
    expect(await ask(open.config.PUBLIC_BASE_URL, "wrong")).toBe(403);
    expect(await ask(open.config.PUBLIC_BASE_URL, "a-long-test-code")).toBe(200);
  });
});

describe("speech setups", () => {
  const callFrom = async (from: string, code: string) => {
    const s = await start({ env: { TEST_CALL_CODE: code } });
    const res = await fetch(`${s.config.PUBLIC_BASE_URL}/webhooks/voice`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallSid: "CAsetup", From: from, stt: "google" })
    });
    return res.text();
  };

  it("can be chosen by the test page only", async () => {
    expect(await callFrom("client:tester", "a-long-test-code")).toContain('transcriptionProvider="google"');
    await server!.close();
    expect(await callFrom("+15550001111", "a-long-test-code")).not.toContain("google");
    await server!.close();
    expect(await callFrom("client:tester", "")).not.toContain("google");
  });
});

describe("connection safety", () => {
  it("answers a repeated webhook with the same instructions", async () => {
    const { config } = await start();
    const post = () =>
      fetch(`${config.PUBLIC_BASE_URL}/webhooks/voice`, { method: "POST", body: new URLSearchParams({ CallSid: "CA1", From: "+15005550006" }) }).then((x) => x.text());
    expect(await post()).toBe(await post());
    expect(server!.relay.activeCount()).toBe(1);
  });

  it("refuses a missing, forged or reused token", async () => {
    const { dial, config } = await start();
    const twiml = await (await fetch(`${config.PUBLIC_BASE_URL}/webhooks/voice`, { method: "POST", body: new URLSearchParams({ CallSid: "CA9", From: "x" }) })).text();
    const url = /url="([^"]+)"/.exec(twiml)![1]!;
    const attempt = (u: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(u);
        ws.on("open", () => resolve("open"));
        ws.on("error", () => resolve("refused"));
      });
    expect(await attempt(`${url}x`)).toBe("refused");
    expect(await attempt(url)).toBe("open");
    expect(await attempt(url)).toBe("refused");
    void dial;
  });

  it("refuses unsigned connections when signature checks are on", async () => {
    const { config } = await start({ env: { VALIDATE_TWILIO_SIGNATURE: "true", TWILIO_AUTH_TOKEN: "test-token" } });
    const res = await fetch(`${config.PUBLIC_BASE_URL}/webhooks/voice`, { method: "POST", body: new URLSearchParams({ CallSid: "CA1" }) });
    expect(res.status).toBe(403);
  });

  it("limits calls at once and calls per caller", async () => {
    const { config } = await start({ env: { MAX_CONCURRENT_SESSIONS: "2", MAX_CALLS_PER_CALLER_PER_HOUR: "1" } });
    const call = (sid: string, from: string) =>
      fetch(`${config.PUBLIC_BASE_URL}/webhooks/voice`, { method: "POST", body: new URLSearchParams({ CallSid: sid, From: from }) }).then((x) => x.text());
    expect(await call("CA1", "+15005550001")).toContain("ConversationRelay");
    expect(await call("CA2", "+15005550001")).toContain("this hour");
    expect(await call("CA3", "+15005550002")).toContain("ConversationRelay");
    expect(await call("CA4", "+15005550003")).toContain("busy");
  });

  it("survives malformed messages and keeps two calls apart", async () => {
    const { dial, writer, game } = await start();
    const [a, b] = await Promise.all([dial({ from: "+15005550001" }), dial({ from: "+15005550002" })]);
    await Promise.all([pastIntro(a!), pastIntro(b!)]);
    a!.raw("not json");
    a!.raw({ type: "prompt" });
    a!.raw({ type: "something-new" });
    a!.say("Only caller A said this.");
    await a!.until(() => writer.requests.some((q) => q.prompt.includes("Only caller A")));
    expect(JSON.stringify(game(b!).heardBy("victoria"))).not.toContain("Only caller A");
    expect(quiet(b!)()).toBe(true);
  });
});

describe("facts read while the reply is written", () => {
  /** Hears "mornings" as willing to work weekends and "goats" as not. */
  const reader = (delayMs: number): FactReader => ({
    async read(text) {
      await new Promise((r) => setTimeout(r, delayMs));
      if (text.includes("broken")) throw new Error("no answer");
      const value = text.includes("mornings") ? true : text.includes("goats") ? false : null;
      return {
        facts: value === null ? [] : [{ topic: "weekends" as const, value, quote: text, conditional: false, revision: false }],
        acts: parseActs(text.includes("contract") ? "wants accept" : "none", text)
      };
    }
  });

  async function talk(readMs: number, writeMs: number, lines: string[]) {
    const { dial, writer } = await start({ reader: reader(readMs), timings: { readerWaitMs: 40 } });
    const r = await dial();
    await pastIntro(r);
    writer.delayMs = writeMs;
    const kinds: string[] = [];
    for (const text of lines) {
      const before = r.lines.length;
      r.say(text);
      await r.until(() => r.lines.length > before && !r.speaking(), `a reply to ${text}`);
      const spoken = r.lines.slice(before);
      expect(spoken).toHaveLength(1);
      const heard = letters(spoken[0]!.text);
      kinds.push(writer.requests.find((q) => letters(q.beat.fallback) === heard)?.beat.kind ?? heard);
    }
    r.hangUp();
    await r.until(() => server!.relay.activeCount() === 0);
    return { kinds, counters: server!.relay.lastReport()!.counters };
  }

  it("turns the reply into the accusation if the reader is first", async () => {
    const { kinds, counters } = await talk(5, 80, ["I am fresh in the mornings.", "I keep goats.", "I like soup."]);
    expect(kinds).toEqual(["dig", "call_out", "interview"]);
    expect(counters.repliesReplaced).toBe(1);
  });

  it("prefers the accusation to answering a demand that is also a lie", async () => {
    const { kinds } = await talk(5, 80, ["I am fresh in the mornings.", "I never work weekends, because of my goats."]);
    expect(kinds).toEqual(["dig", "call_out"]);
  });

  it("raises it on the next turn if the reader is too slow", async () => {
    const { kinds, counters } = await talk(60, 0, ["I am fresh in the mornings.", "I keep goats.", "I like soup.", "I like tea."]);
    expect(kinds).toEqual(["dig", "interview", "call_out", "interview"]);
    expect(counters.repliesReplaced).toBeUndefined();
  });

  it("understands an unusual yes, and still asks for a plain one", async () => {
    const { kinds } = await talk(20, 0, ["Send me the contract."]);
    expect(kinds).toEqual(["confirm"]);
  });

  it("reads a sentence that recognition split in two as one", async () => {
    const seen: string[] = [];
    const { dial } = await start({ reader: { read: async (text) => (seen.push(text), { facts: [], acts: [] }) } });
    const r = await dial();
    await pastIntro(r);
    r.say("What does Greg do?");
    r.say("on weekends.");
    for (const line of ["I like trains.", "Sorry.", "I misspoke.", "I hate trains, sorry.", "They are loud."]) r.say(line);
    await r.until(() => seen.length === 7, "seven readings");
    expect(seen.slice(0, 3)).toEqual(["What does Greg do?", "What does Greg do on weekends.", "I like trains."]);
    expect(seen.slice(5)).toEqual(["Sorry I misspoke I hate trains, sorry.", "They are loud."]);
  });

  it("carries on if the reader fails", async () => {
    const { kinds, counters } = await talk(5, 0, ["This is broken.", "I like soup."]);
    expect(kinds).toEqual(["interview", "interview"]);
    expect(counters.factReadFailures).toBe(1);
  });
});

describe("second opinion before an accusation", () => {
  const facts: Fact[] = [
    { topic: "weekends", value: false, quote: "Every weekend sounds exhausting.", conditional: false, revision: false },
    { topic: "relocation", value: true, quote: "I'd move.", conditional: false, revision: false }
  ];
  async function hear(reader: Partial<FactReader>) {
    const added: string[] = [];
    await readClosely(
      { read: async () => ({ facts: reader.spot ? [] : facts, acts: [] }), ...reader },
      {
        clashesWith: (f) => (f.topic === "weekends" ? "I can work weekends." : null),
        addFacts: (kept) => (added.push(...kept.map((f) => f.topic)), false),
        addClash: (before) => (added.push(before), true)
      },
      { text: "I had a steak.", question: null, earlier: ["I like tea.", "I'm a vegetarian."], turn: 1 },
      AbortSignal.timeout(1_000)
    );
    return added;
  }

  it("drops a clash that the second reading does not see, or cannot check", async () => {
    expect(await hear({ clash: async () => false })).toEqual(["relocation"]);
    expect(await hear({ clash: async () => Promise.reject(new Error("down")) })).toEqual(["relocation"]);
  });

  it("keeps a clash that is confirmed", async () => {
    expect(await hear({ clash: async () => true })).toEqual(["weekends", "relocation"]);
  });

  it("catches a lie on any subject, once confirmed", async () => {
    const spot = async () => 1;
    expect(await hear({ spot, clash: async () => true })).toEqual(["I'm a vegetarian."]);
    expect(await hear({ spot, clash: async () => false })).toEqual([]);
  });
});

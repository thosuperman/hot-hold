import { describe, expect, it } from "vitest";
import { checkSentence, cleanForSpeech, guardedSentences } from "../src/dialogue/guard.js";
import { buildRequest } from "../src/dialogue/writer.js";
import { Game, type Beat } from "../src/engine/game.js";
import { hold, say, SEEDS } from "./helpers.js";

async function run(game: Game, beat: Beat, chunks: string[], timeoutMs = 200, delayMs = 0) {
  const fallbacks: string[] = [];
  const blocked: string[] = [];
  async function* source() {
    for (const c of chunks) {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (c === "ERROR") throw new Error("model failed");
      yield c;
    }
  }
  const out: string[] = [];
  for await (const s of guardedSentences(game, beat, source(), { onBlocked: (r) => blocked.push(r), onFallback: (r) => fallbacks.push(r) }, timeoutMs)) out.push(s);
  return { out, fallbacks, blocked };
}

describe("output check", () => {
  it("stops every secret from being said to the player before it is used", () => {
    for (const seed of SEEDS) {
      const g = new Game(seed, 0);
      const beat = g.opening();
      for (const s of g.caseFile.secrets) expect(checkSentence(g, beat, s.fallbackLeak)).toBe("secret");
    }
  });

  it("stops a character from saying what only the other one knows", () => {
    const seed = SEEDS.find((s) => new Game(s, 0).caseFile.secrets.some((x) => x.solo))!;
    const g = new Game(seed, 0);
    hold(g);
    hold(g);
    g.startHold();
    const solo = g.caseFile.secrets.find((s) => s.solo)!;
    const beat = { ...g.nextHoldBeat()!, speaker: "victoria" as const };
    expect(checkSentence(g, beat, solo.fallbackLeak)).toBe("secret");
  });

  it("stops a hint at the weekend trap in front of the player", () => {
    const g = new Game(1, 0);
    expect(checkSentence(g, g.opening(), `I need that to last all ${g.caseFile.weekendsTrap} of them.`)).toBe("secret");
  });

  it("stops invented salaries and promises", () => {
    const g = new Game(1, 0);
    const beat = g.opening();
    expect(checkSentence(g, beat, "We can do 400 thousand.")).toBe("salary");
    expect(checkSentence(g, beat, "Congratulations, you're hired!")).toBe("commitment");
    expect(checkSentence(g, beat, "And there is no weekend work.")).toBe("commitment");
    expect(checkSentence(g, beat, "Tell me about yourself.")).toBeNull();
  });

  it("keeps an allowed delivery direction and drops the others", async () => {
    const g = new Game(1, 0);
    expect((await run(g, g.opening(), ["[sighs] Right then. [door slams] Hello there."])).out).toEqual(["[sighs] Right then.", "Hello there."]);
  });

  it("checks the words behind a delivery direction", async () => {
    const g = new Game(1, 0);
    expect((await run(g, g.opening(), ["[laughs] Congratulations, you're hired!"])).blocked).toEqual(["commitment"]);
  });

  it("lets every authored line through", () => {
    for (const seed of SEEDS) {
      const g = new Game(seed, 0);
      const check = (b: Beat) => expect(checkSentence(g, b, cleanForSpeech(b.fallback)), `${seed} ${b.kind}: ${b.fallback}`).toBeNull();
      check(g.opening());
      for (let round = 0; round < 2; round += 1) {
        g.startHold();
        for (let b = g.nextHoldBeat(); b; b = g.nextHoldBeat()) {
          check(b);
          g.onSpoken(b, b.fallback, true, 0);
        }
        g.endHold();
      }
      for (const text of ["What about the last engineer?", "I want 300 thousand and no weekends.", "I accept."]) {
        for (const b of g.onPlayer(text, 0)) check(b);
      }
    }
  });

  it("lets a character quote the player in full", async () => {
    const g = new Game(1, 0);
    say(g, "I love working weekends.");
    const [beat] = g.onPlayer("I want 200 thousand and no weekends.", 0);
    expect(beat!.kind).toBe("call_out");
    const { out, blocked } = await run(g, beat!, [beat!.fallback]);
    expect(blocked).toEqual([]);
    expect(out.join(" ")).toContain("I want 200 thousand and no weekends");
    expect(checkSentence(g, beat!, "Fine, 200 thousand.")).toBe("salary");
  });

  it("uses the authored line when the model fails, stalls, or omits the fact", async () => {
    const g = new Game(1, 0);
    g.startHold();
    g.nextHoldBeat();
    const leak = g.nextHoldBeat()!;
    expect(await run(g, leak, ["ERROR"])).toMatchObject({ out: [leak.fallback], fallbacks: ["error"] });
    expect(await run(g, leak, ["Too late."], 20, 100)).toMatchObject({ out: [leak.fallback], fallbacks: ["timeout"] });
    expect((await run(g, leak, ["Nice shoes, Greg."])).out).toEqual(["Nice shoes, Greg.", leak.fallback]);
  });

  it("limits a monologue", async () => {
    const g = new Game(1, 0);
    const { out } = await run(g, g.opening(), Array.from({ length: 30 }, () => "Another short sentence here. "));
    expect(out.length).toBeLessThanOrEqual(4);
  });

  it("removes stage directions and labels", () => {
    expect(cleanForSpeech('Victoria: *smiles* [sighs] "Welcome!" 😀')).toBe("Welcome!");
  });
});

describe("prompts", () => {
  it("contain only what that character knows", () => {
    for (const seed of SEEDS) {
      const g = new Game(seed, 0);
      say(g, "Hello. I love working weekends.");
      hold(g);
      g.startHold();
      for (let b = g.nextHoldBeat(); b; b = g.nextHoldBeat()) {
        const r = buildRequest(g, b);
        const text = `${r.system}\n${r.prompt}`;
        for (const s of g.caseFile.secrets) {
          if (!g.knows(b.speaker, s)) expect(text, `${seed} ${b.kind} ${s.id}`).not.toContain(s.fact);
          if (!g.knows(b.speaker, s)) expect(text, `${seed} ${b.kind} ${s.id}`).not.toMatch(s.tells);
        }
        expect(text).not.toMatch(/suspicion|trust score|ending/i);
        g.onSpoken(b, b.fallback, true, 0);
      }
    }
  });
});

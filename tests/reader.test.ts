import { describe, expect, it } from "vitest";
import { parseFacts, type Fact } from "../src/dialogue/reader.js";
import { Game } from "../src/engine/game.js";
import { interpretPlayer } from "../src/engine/interpreter.js";

const fact = (over: Partial<Fact> & Pick<Fact, "topic" | "value" | "quote">): Fact => ({
  conditional: false,
  revision: false,
  ...over
});

const json = (...facts: object[]) => JSON.stringify({ facts });
const base = { conditional: false, revision: false };

describe("facts from the reader", () => {
  it("accepts a plain fact with a real quote", () => {
    const said = "Well, I've been coding for about twelve years.";
    expect(parseFacts(json({ topic: "experience", value: "12", quote: "coding for about twelve years", ...base }), said)).toEqual([
      fact({ topic: "experience", value: 12, quote: "coding for about twelve years" })
    ]);
  });

  it.each([
    ["an invented quote", { topic: "weekends", value: "yes", quote: "I love weekends", ...base }],
    ["part of a word", { topic: "weekends", value: "yes", quote: "ello", ...base }],
    ["an unknown subject", { topic: "salary", value: "200", quote: "Hello", ...base }],
    ["a bad value", { topic: "weekends", value: "maybe", quote: "Hello", ...base }],
    ["an empty quote", { topic: "weekends", value: "yes", quote: "", ...base }]
  ])("drops %s", (_label, f) => expect(parseFacts(json(f), "Hello there.")).toEqual([]));

  it("survives broken output", () => {
    for (const s of ["", "null", "{}", "[1]", '{"facts":[null]}', '{"facts":']) expect(parseFacts(s, "Hello.")).toEqual([]);
  });
});

describe("facts in the game", () => {
  const read = (game: Game, text: string, f: Fact) => {
    game.onPlayer(text, 0);
    return game.addFacts([f], game.currentTurn(), 0);
  };
  const a = "Weekends are my favourite time to work.";
  const b = "Saturdays belong to my dog.";

  it("raises a contradiction the word rules missed, once", () => {
    const g = new Game(1, 0);
    expect(read(g, a, fact({ topic: "weekends", value: true, quote: a }))).toBe(false);
    expect(read(g, b, fact({ topic: "weekends", value: false, quote: b }))).toBe(true);
    const beat = g.callOutLate()!;
    expect(beat.kind).toBe("call_out");
    expect(beat.direction).toContain("Saturdays belong to my dog");
    expect(g.callOutLate()).toBeNull();
  });

  it("raises it on the next turn if the reply was already spoken", () => {
    const g = new Game(1, 0);
    read(g, a, fact({ topic: "weekends", value: true, quote: a }));
    read(g, b, fact({ topic: "weekends", value: false, quote: b }));
    expect(g.onPlayer("I like soup.", 0)[0]!.kind).toBe("call_out");
  });

  it("ignores facts that arrive after the caller has moved on", () => {
    const g = new Game(1, 0);
    read(g, a, fact({ topic: "weekends", value: true, quote: a }));
    g.onPlayer(b, 0);
    const turn = g.currentTurn();
    g.onPlayer("I like soup.", 0);
    expect(g.addFacts([fact({ topic: "weekends", value: false, quote: b })], turn, 0)).toBe(false);
  });

  it.each(["conditional", "revision"] as const)("does not accuse when the fact is a %s", (flag) => {
    const g = new Game(1, 0);
    read(g, a, fact({ topic: "weekends", value: true, quote: a }));
    expect(read(g, b, fact({ topic: "weekends", value: false, quote: b, [flag]: true }))).toBe(false);
  });

  it("never changes the offer", () => {
    const g = new Game(1, 0);
    const before = { ...g.getOffer() };
    read(g, a, fact({ topic: "weekends", value: false, quote: a }));
    expect(g.getOffer()).toEqual(before);
  });
});

describe("other people", () => {
  it.each(["My sister has twenty years of experience.", "My last manager would never relocate.", "Well, my wife hates weekends."])(
    "%s is not about the player",
    (text) => expect(interpretPlayer(text)[0]!.value).toBeNull()
  );
});

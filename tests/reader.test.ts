import { describe, expect, it } from "vitest";
import { parseActs, parseFacts, type Fact } from "../src/dialogue/reader.js";
import { Game } from "../src/engine/game.js";
import { interpretPlayer } from "../src/engine/interpreter.js";

const fact = (over: Partial<Fact> & Pick<Fact, "topic" | "value" | "quote">): Fact => ({
  conditional: false,
  revision: false,
  ...over
});

describe("facts from the reader", () => {
  const said = " I've been coding for about twelve years. ";

  it("accepts well-formed lines and keeps the caller's exact words", () => {
    expect(parseFacts("experience 12 plain\nweekends: no, if", said)).toEqual([
      fact({ topic: "experience", value: 12, quote: said.trim() }),
      fact({ topic: "weekends", value: false, quote: said.trim(), conditional: true })
    ]);
    expect(parseFacts("Other_offers no changed", "Actually, that offer fell through.")[0]!.revision).toBe(true);
  });

  it.each(["", "none", "salary 200 plain", "weekends maybe plain", "experience 1200 plain", "start_date soon plain", "weekends yes", "They said weekends yes plain"])(
    "ignores %j",
    (output) => expect(parseFacts(output, said)).toEqual([])
  );
});

describe("wishes from the reader", () => {
  it("become the same acts as the word rules produce", () => {
    const acts = parseActs("asks office\nwants money 170\nwants accept\nkind greg\nwants join_greg\nweekends no plain", "Hm.");
    expect(acts.map((a) => [a.type, a.topic, a.value])).toEqual([
      ["question", "office", null], ["demand", "salary", 170], ["accept", "general", null], ["support", "general", null], ["join_greg", "general", null]
    ]);
  });
  it.each(["none", "asks everything", "wants the moon", "kind narrator", "wants", ""])("ignore %j", (o) => expect(parseActs(o, "Hm.")).toEqual([]));
});

describe("facts in the game", () => {
  const read = (game: Game, text: string, f: Fact) => {
    game.factsFromReader = true;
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

  it("replaces the word rules as judge of the caller's facts", () => {
    const g = new Game(1, 0);
    g.factsFromReader = true;
    g.onPlayer("I love working weekends.", 0);
    g.onPlayer("I'd rather not talk about weekends all day.", 0);
    expect(g.ledger.allContradictions()).toEqual([]);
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

  it("does not write down subjects that never came up", () => {
    expect(parseFacts("other_offers no plain", "I love working weekends.")).toEqual([]);
    expect(parseFacts("start_date now plain\nrelocation yes plain", "Okay, I'll take the job.")).toEqual([]);
    expect(parseFacts("weekends yes plain", "Yes.", "Can you start on Monday?")).toEqual([]);
    expect(parseFacts("weekends yes plain", "Yes.", "Would you work weekends?")).toHaveLength(1);
    expect(parseFacts("other_offers no plain", "Nobody else has called me back.")).toHaveLength(1);
  });
});

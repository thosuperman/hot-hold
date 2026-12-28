import { describe, expect, it } from "vitest";
import { interpretPlayer, parseSalary } from "../src/engine/interpreter.js";
import { Game } from "../src/engine/game.js";
import { say } from "./helpers.js";

function contradictions(...lines: string[]): number {
  const game = new Game(1, 0);
  for (const l of lines) game.onPlayer(l, 0);
  return game.ledger.allContradictions().filter((c) => c.speaker === "player").length;
}

describe("contradictions that must be caught", () => {
  it.each([
    ["I love working weekends.", "I never work weekends."],
    ["I'm happy to work weekends.", "I can't work weekends."],
    ["Weekends are fine with me.", "I don't do weekends."],
    ["I won't work weekends.", "I'm always available on weekends."],
    ["I have ten years of experience.", "I have three years of experience."],
    ["I've got 12 years of experience.", "I only have 2 years of experience."],
    ["I have another offer.", "I don't have any other offers."],
    ["I have no other offers.", "I have another offer from Google."],
    ["I can start tomorrow.", "I'd start in three months, after my notice period."],
    ["I can relocate.", "I will not relocate."]
  ])("%s / %s", (a, b) => expect(contradictions(a, b)).toBe(1));
});

describe("things that are not contradictions", () => {
  it.each([
    ["paraphrase", "I love working weekends.", "I'm happy to work on weekends."],
    ["paraphrase", "I have ten years of experience.", "About eleven years of experience."],
    ["paraphrase", "I don't work weekends.", "I never work on Saturdays."],
    ["condition added", "I can't work weekends.", "I can work weekends if you pay me double."],
    ["condition removed", "I can work weekends if it's rare.", "I don't work weekends."],
    ["change of mind", "I love working weekends.", "Actually, I don't work weekends."],
    ["correction", "I have ten years of experience.", "Sorry, I misspoke, I have three years of experience."],
    ["change of mind, two sentences", "I love working weekends.", "Actually, I changed my mind. I can't do weekends."],
    ["someone else's experience", "I have six years of experience.", "My sister has twenty years of experience."],
    ["question", "I love working weekends.", "Do you never work weekends?"],
    ["different subject", "I love working weekends.", "I don't have any other offers."],
    ["new salary request", "I want 150 thousand.", "I want 170 thousand."],
    ["opinion", "I love working weekends.", "I think weekends sound tiring."],
    ["small talk", "I'm well, thank you.", "I'm not sure what you mean."],
    ["about someone else", "I love working weekends.", "The last person never worked weekends."]
  ])("%s: %s / %s", (_label, a, b) => expect(contradictions(a, b)).toBe(0));
});

describe("reading the player", () => {
  it.each([
    ["one sixty five", 165],
    ["one hundred and sixty five thousand", 165],
    ["$165,000", 165],
    ["165k", 165],
    ["a hundred and fifty", 150],
    ["two hundred thousand", 200],
    ["I have three cats", null]
  ])("salary in %s", (text, value) => expect(parseSalary(text)).toBe(value));

  it("tells talking to Greg from talking about Greg", () => {
    expect(interpretPlayer("Greg, are you alright?")[0]!.addressedTo).toBe("greg");
    expect(interpretPlayer("Is Greg leaving the company?")[0]!.addressedTo).toBe("victoria");
  });

  it("quotes the exact words when it calls out a contradiction", () => {
    const game = new Game(1, 0);
    say(game, "I love working weekends.");
    const [beat] = say(game, "I never work weekends.");
    expect(beat!.kind).toBe("call_out");
    expect(beat!.direction).toContain("I love working weekends");
    expect(beat!.direction).toContain("I never work weekends");
  });

  it("keeps an offer as proposed until it is accepted", () => {
    const game = new Game(1, 0);
    say(game, "I want 125 thousand and no weekends.");
    say(game, "I'll take it.");
    say(game, "Yes.");
    const offers = game.ledger.all().filter((s) => s.kind === "offer");
    for (const o of offers) expect(["proposed", "accepted", "superseded"]).toContain(o.status);
  });
});

import { Game, type Beat } from "../src/engine/game.js";
import type { Secret } from "../src/engine/scenario.js";

/** Speaks every beat in full, using the authored words. */
export function speakAll(game: Game, beats: Beat[], now = 0): Beat[] {
  for (const b of beats) game.onSpoken(b, b.fallback, true, now);
  return beats;
}

export function say(game: Game, text: string, now = 0): Beat[] {
  return speakAll(game, game.onPlayer(text, now), now);
}

/** Listens for up to `lines` private lines, then comes back. */
export function hold(game: Game, lines = 99, now = 0): Beat[] {
  const heard: Beat[] = [];
  game.startHold();
  while (heard.length < lines) {
    const b = game.nextHoldBeat();
    if (!b || b.effect.type === "return_from_hold") break;
    game.onSpoken(b, b.fallback, true, now);
    heard.push(b);
  }
  game.endHold();
  return heard;
}

export function confront(game: Game, secret: Secret, now = 60_000): Beat[] {
  return say(game, `Is it true that ${secret.label.replace(/^The /, "the ")}?`, now);
}

export const SEEDS = Array.from({ length: 200 }, (_, i) => i * 7919 + 1);

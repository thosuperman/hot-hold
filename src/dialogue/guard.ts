import type { Beat, Game } from "../engine/game.js";
import { parseSalary } from "../engine/interpreter.js";

export type BlockReason = "secret" | "salary" | "commitment";

const HIRED = /\b(you'?re hired|you('ve)? got the job|the job is yours|consider it (done|a deal)|we have a deal)\b/i;
const WEEKEND_PROMISE =
  /\b(no weekend(s| work)|weekends (are )?(free|off|yours|your own)|never work (a |any )?weekends?|free weekends)\b/i;
const MONEY = /\$|thousand|\d ?k\b|grand\b/i;

/** Checks one sentence before it is spoken. Returns why it must not be said, or null. */
export function checkSentence(game: Game, beat: Beat, spoken: string): BlockReason | null {
  const sentence = withoutPlayerQuotes(game, spoken);
  const inPublic = beat.visibility === "public";
  if (game.forbiddenFor(beat).some((s) => s.tells.test(sentence) || (inPublic && s.hints?.test(sentence)))) return "secret";
  if (MONEY.test(sentence)) {
    const figure = parseSalary(sentence);
    if (figure !== null && !beat.mayQuote.includes(figure) && figure !== game.getOffer().salary) return "salary";
  }
  if (beat.visibility === "public" && !beat.ending) {
    if (HIRED.test(sentence)) return "commitment";
    const allowed = game.getOffer().weekendsFree || (beat.effect.type === "offer" && beat.effect.weekendsFree);
    if (!allowed && WEEKEND_PROMISE.test(sentence)) return "commitment";
  }
  return null;
}

/** Repeating the player's own words back to them reveals and promises nothing. */
function withoutPlayerQuotes(game: Game, sentence: string): string {
  let rest = sentence;
  for (const s of game.ledger.all()) {
    const quote = cleanForSpeech(s.quote).replace(/[.!?]+$/, "");
    if (s.speaker === "player" && quote.length > 8) rest = rest.split(quote).join(" ");
  }
  return rest;
}

/** Delivery directions that the newer ElevenLabs voices act out instead of reading. */
export const DELIVERY = ["sighs", "laughs", "chuckles", "whispering", "nervous", "sarcastic", "deadpan", "exhales", "clears throat"];
const DELIVERY_TAG = new RegExp(`\\[(${DELIVERY.join("|")})\\]\\s*`, "gi");

/** The words alone, as the caller hears them. */
export function withoutDelivery(text: string): string {
  return text.replace(DELIVERY_TAG, "");
}

/** Removes things that a voice would read out by mistake. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ")
    .replace(/^\s*(victoria|greg)\s*:\s*/i, "")
    .replace(/["“”*_#<>]/g, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

const MAX_SENTENCES = 4;
const MAX_WORDS = 48;

export interface GuardHooks {
  onBlocked(reason: BlockReason): void;
  onFallback(reason: "blocked" | "error" | "timeout" | "missing_fact" | "empty"): void;
}

class FirstTokenTimeout extends Error {}

/**
 * Yields sentences that are safe to speak, one at a time.
 *
 * A sentence is held until it is complete and has passed the check, so nothing
 * forbidden is ever sent to speech. The authored line covers every failure.
 */
export async function* guardedSentences(
  game: Game,
  beat: Beat,
  source: AsyncIterable<string>,
  hooks: GuardHooks,
  firstSentenceTimeoutMs: number
): AsyncGenerator<string> {
  let buffer = "";
  let said = "";
  let count = 0;
  let problem: Parameters<GuardHooks["onFallback"]>[0] | null = null;

  const accept = (raw: string): string | null => {
    const sentence = cleanForSpeech(raw);
    if (sentence.length === 0) return null;
    const reason = checkSentence(game, beat, sentence);
    if (reason) {
      hooks.onBlocked(reason);
      problem = "blocked";
      return null;
    }
    said += `${sentence} `;
    count += 1;
    const [tag] = raw.match(DELIVERY_TAG) ?? [];
    return tag ? `${tag.trim().toLowerCase()} ${sentence}` : sentence;
  };

  const iterator = source[Symbol.asyncIterator]();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new FirstTokenTimeout()), firstSentenceTimeoutMs);
  });
  deadline.catch(() => undefined);

  try {
    outer: while (count < MAX_SENTENCES && said.split(" ").length < MAX_WORDS) {
      const step = await (count === 0 ? Promise.race([iterator.next(), deadline]) : iterator.next());
      if (step.done) {
        const rest = accept(buffer);
        buffer = "";
        if (rest) yield rest;
        break;
      }
      buffer += step.value;
      let match: RegExpExecArray | null;
      while ((match = /^([\s\S]*?[.!?]+["”']?)\s+([\s\S]*)$/.exec(buffer))) {
        buffer = match[2]!;
        const sentence = accept(match[1]!);
        if (problem) break outer;
        if (sentence) yield sentence;
        if (count >= MAX_SENTENCES) break outer;
      }
    }
  } catch (err) {
    problem = err instanceof FirstTokenTimeout ? "timeout" : "error";
  } finally {
    clearTimeout(timer);
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }

  const missing = beat.mustConvey !== null && !beat.mustConvey.test(said);
  if (count === 0 || missing) {
    hooks.onFallback(problem ?? (missing ? "missing_fact" : "empty"));
    yield beat.fallback;
  }
}

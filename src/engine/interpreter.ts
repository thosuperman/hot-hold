import type { NpcId, PlayerAct, PlayerActType, StatementValue, Topic } from "./types.js";

/**
 * Rule-based reading of the player's sentence.
 *
 * This is the only reader of player speech that can change the game. No language
 * model output is ever used to close a deal, move an offer or end the call.
 */

const TOPICS: ReadonlyArray<[Topic, RegExp]> = [
  ["weekends", /weekend|saturday|sunday|on.?call|work.?life|overtime|late nights?|vacation|holidays?\b/i],
  ["salary", /salary|\bpay\b|paid|money|compensation|budget|\bboard\b|\d{2,3} ?(k|thousand)\b|\$ ?\d|hundred|raise\b/i],
  ["last_engineer", /last (engineer|person|hire|one|guy)|predecessor|previous (engineer|person|hire)|who had this job|bathroom|jury|fire alarm|escaped?\b/i],
  ["backup_candidate", /other candidates?|another candidate|backup|nephew|tennis|\btodd\b|someone else/i],
  ["product", /product|demo\b|slide ?show|artificial intelligence|\bA\.?I\.?\b|typing/i],
  ["greg_leaving", /bakery|baker\b|goat|competitor|greg.{0,20}(leaving|quit|leave)|are you leaving|you.?re leaving/i],
  ["victoria_past", /\b(degree|diploma|business school|cruise|candles?|pyramid)\b/i],
  ["office", /\b(office|headquarters|building|storage unit|aquarium)\b/i],
  ["other_offers", /other offers?|another offer|(offer|interview\w*|talking) (from|with|at) (another|other|google|apple|amazon)/i],
  ["experience", /\byears?\b.{0,20}(experience|engineer|coding|doing)|experience\b/i],
  ["start_date", /\bstart(ing)?\b.{0,20}(monday|tomorrow|next|immediately|week|month)|notice period/i],
  ["relocation", /relocat|move to|remote|from home|commut/i]
];

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90
};

/** Turns "one sixty five thousand", "165k" or "$165,000" into 165. */
export function parseSalary(text: string): number | null {
  const digits = /\$? ?(\d{1,3}(?:,\d{3})+|\d{2,6}) ?(k|thousand|grand)?/i.exec(text);
  if (digits) {
    const raw = Number(digits[1]!.replace(/,/g, ""));
    const value = raw >= 1000 ? Math.round(raw / 1000) : raw;
    return value >= 40 && value <= 900 ? value : null;
  }
  const words = text.toLowerCase().replace(/-/g, " ").replace(/\ba hundred\b/g, "one hundred").split(/[^a-z]+/);
  let best: number | null = null;
  for (let i = 0; i < words.length; i += 1) {
    let total = 0;
    let used = 0;
    let j = i;
    const head = WORD_NUMBERS[words[j] ?? ""];
    if (head === undefined) continue;
    if (words[j + 1] === "hundred") {
      total = head * 100;
      j += 2;
      used += 2;
      if (words[j] === "and") j += 1;
    } else if (head < 10 && (WORD_NUMBERS[words[j + 1] ?? ""] ?? 0) >= 10) {
      total = head * 100;
      j += 1;
      used += 1;
    }
    while (WORD_NUMBERS[words[j] ?? ""] !== undefined) {
      total += WORD_NUMBERS[words[j]!]!;
      j += 1;
      used += 1;
    }
    if (used > 0 && total >= 40 && total <= 900 && (best === null || total > best)) best = total;
  }
  return best;
}

function parseSmallNumber(text: string): number | null {
  const d = /\b(\d{1,2})\b/.exec(text);
  if (d) return Number(d[1]);
  for (const w of text.toLowerCase().split(/[^a-z]+/)) {
    if (WORD_NUMBERS[w] !== undefined) return WORD_NUMBERS[w]!;
  }
  return null;
}

const FIRST_PERSON = /\b(i|i'?m|i'?ve|i'?d|i'?ll|me|my|mine|myself)\b/i;
const OTHER_PERSON = /\b(he|she|they|you|your|greg|victoria|person|people|guy|engineer|everyone|nobody|somebody|friend|colleague)\b/i;

/** "My sister has twenty years of experience" is about the sister. */
const MY_SOMEONE =
  /^\W*(?:(?:and|but|so|well|oh|also)\W+)*my (?:\w+ )?(?:sister|brother|mother|mom|mum|father|dad|parents?|wife|husband|partner|girlfriend|boyfriend|son|daughter|kids?|cousin|uncle|aunt|friend|boss|manager|colleague|coworker|roommate|neighbou?r|team|dog|cat|parrot)\b/i;

/** "The last person never worked weekends" says nothing about the player. */
function isAboutSomeoneElse(sentence: string): boolean {
  return MY_SOMEONE.test(sentence) || (OTHER_PERSON.test(sentence) && !FIRST_PERSON.test(sentence));
}

const NEGATIVE = /\b(no|not|never|don'?t|do not|can'?t|cannot|won'?t|will not|refuse|hate|isn'?t|haven'?t)\b/i;
const REVISION = /\b(actually|changed? my mind|let me (correct|rephrase)|i meant|correction|on second thought|scratch that|i misspoke)\b/i;
const QUESTION = /\?\s*$|^(so |and |but |wait,? |sorry,? |ok(ay)?,? )*(what|who|why|how|when|where|is|are|do|does|did|can|could|will|would|have|has|isn'?t|aren'?t|doesn'?t)\b/i;
const CONDITION = /\b(if|unless|provided|as long as|only when|assuming)\b\s+(.{3,})/i;
const ACCEPT = /\b(i accept|i'?ll take (it|the job)|(we|you) have a deal|it'?s a deal|\bdeal(?=[.!]*$)|(count me in|i'?m in)(?=[.!]*$)|let'?s do it|sign me up|where do i sign)\b/i;
const REJECT = /\b(no deal|i (decline|refuse)|not (interested|taking)|i'?ll pass|no thank(s| you)|turn(ing)? (it|this|you) down)\b/i;
const LEAVE = /\b(i'?m (leaving|out|done)|good ?bye|i'?m hanging up|i'?ll go (now|elsewhere)|i'?m going to go|walk(ing)? away)\b/i;
const LISTENING = /\b(i (heard|could hear|can hear) (you|everything|all|both|that)|i was listening|never put you on hold|wasn'?t (really )?on hold|fake hold|heard (you|everything) (on|during|while))\b/i;
const SUPPORT = /\b(you deserve|i('?m| am) (on your side|with you|sorry (to hear|you))|that sounds (hard|rough|exhausting|awful)|i (understand|appreciate|respect)|you'?re (right|great|good)|good point|thank(s| you),? greg|i'?d have your back)\b/i;
const INSULT = /\b(idiot|stupid|liar|you'?re lying|incompetent|ridiculous|pathetic|clown|shut up)\b/i;
const HELP = /\b(i (can|could|will|'?d|would) (help|fix|cover|share|take some)|let me help|together|we could split)\b/i;
const JOIN = /\b(take me with you|(can|could|let) (i|me) (come|go|join)( along)? with you|(come|go) with you|room for (one|two) more|join you (there|at|on)|are (they|you) hiring (there|too)|need (a|another|an extra) (hand|partner|helper))\b/i;
const OPINION = /\b(i (think|feel|believe|guess|love|like|enjoy)|sounds|seems)\b/i;
const PROMISE = /\b(i (will|promise|can commit|'?ll)|i'?ll)\b/i;
const DEMAND = /\b(i (want|need|require|expect|would like|'?d like|won'?t|don'?t|never|can'?t)|give me|make it|how about|what about|put (it|that) in writing|unless|raise|match|at least|no weekends|free weekends|weekends off)\b/i;

function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]*/g) ?? [text]).map((s) => s.trim()).filter((s) => s.length > 1);
}

export function topicsOf(text: string): Topic[] {
  const found = TOPICS.filter(([, re]) => re.test(text)).map(([t]) => t);
  return found.length > 0 ? found : ["general"];
}

export function addressee(text: string): NpcId | "both" {
  const greg = /\bgreg\b/i.test(text);
  const victoria = /\bvictoria\b/i.test(text);
  if (greg === victoria) return "both";
  // "Greg, ..." talks to Greg. "Is Greg leaving?" talks about him, so it is for Victoria.
  const direct = /(^|[,.!?]\s*|\b(hey|so|and|thanks|thank you|ok|okay|well|but) )(greg|victoria)\s*[,.!?]|,\s*(greg|victoria)\s*[.!?]*$/i.exec(text);
  if (direct) return greg ? "greg" : "victoria";
  return greg ? "victoria" : "greg";
}

function valueFor(topic: Topic, sentence: string): StatementValue {
  switch (topic) {
    case "salary":
      return parseSalary(sentence);
    case "weekends":
      // The value is "is willing to work weekends".
      if (/weekends? (off|free)|free weekends|no weekends|protect\w* my weekends/i.test(sentence)) return false;
      if (NEGATIVE.test(sentence)) return /\bdon'?t mind|no problem|not a problem/i.test(sentence);
      return /\b(love|happy|fine|can|will|always|sure|available|like|don'?t mind)\b/i.test(sentence) ? true : null;
    case "experience":
      return parseSmallNumber(sentence);
    case "other_offers":
      return !NEGATIVE.test(sentence);
    case "start_date":
      return /tomorrow|immediately|right away|monday/i.test(sentence)
        ? "now"
        : /month|notice/i.test(sentence)
          ? "later"
          : null;
    case "relocation":
      return /relocat|move/i.test(sentence) ? !NEGATIVE.test(sentence) : null;
    default:
      return null;
  }
}

function typeOf(sentence: string, topic: Topic): PlayerActType {
  if (LISTENING.test(sentence)) return "admit_listening";
  if (JOIN.test(sentence)) return "join_greg";
  if (QUESTION.test(sentence)) {
    // "How about one fifty?" and "Can you do no weekends?" are demands in question form.
    if (
      (topic === "salary" && parseSalary(sentence) !== null && !/\bboard\b|budget|approved/i.test(sentence)) ||
      (topic === "weekends" && /no weekends|weekends off|free weekends/i.test(sentence))
    ) {
      return "demand";
    }
    return "question";
  }
  if (LEAVE.test(sentence)) return "leave";
  if (REJECT.test(sentence)) return "reject";
  if (ACCEPT.test(sentence) && !NEGATIVE.test(sentence)) {
    return CONDITION.test(sentence) ? "conditional" : "accept";
  }
  if (INSULT.test(sentence)) return "insult";
  if (SUPPORT.test(sentence)) return "support";
  if (HELP.test(sentence)) return "offer_to_help";
  if (CONDITION.test(sentence)) return "conditional";
  if ((topic === "salary" || topic === "weekends") && DEMAND.test(sentence)) return "demand";
  if (PROMISE.test(sentence)) return "promise";
  if (OPINION.test(sentence) && valueFor(topic, sentence) === null) return "opinion";
  return "claim";
}

export function interpretPlayer(text: string): PlayerAct[] {
  const acts: PlayerAct[] = [];
  const to = addressee(text);
  // "Actually, I changed my mind. I can't do weekends." The correction covers what follows.
  let revision = false;
  for (const sentence of splitSentences(text)) {
    revision ||= REVISION.test(sentence);
    const condition = CONDITION.exec(sentence)?.[2]?.replace(/[.!?]+$/, "").trim() ?? null;
    for (const topic of topicsOf(sentence)) {
      const type = typeOf(sentence, topic);
      acts.push({
        type,
        topic,
        value: type !== "demand" && isAboutSomeoneElse(sentence) ? null : valueFor(topic, sentence),
        condition,
        addressedTo: to,
        revision,
        quote: sentence
      });
    }
  }
  return acts;
}

export const YES = /^(yes|yeah|yep|yup|sure|correct|absolutely|definitely|okay|ok|of course|i do|deal|that'?s right|it is|confirmed?)\b/i;
export const NO = /^(no|nope|wait|not yet|hold on|actually no|never)\b/i;

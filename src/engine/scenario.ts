import type { NpcId, Topic } from "./types.js";

export type Rng = () => number;

/** Small seeded generator, so any call can be replayed from its seed. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function shuffled<T>(rng: Rng, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export interface Secret {
  id: string;
  topic: Topic;
  label: string;
  /** Characters who know it when the call starts. */
  owners: NpcId[];
  /** Who lets it slip. */
  leaker: NpcId;
  /** True when the leaker only says it while alone, so the colleague never learns it. */
  solo: boolean;
  /** What the prompt is told, and only once the rules schedule the leak. */
  fact: string;
  /** Spoken if the model fails to say the fact. */
  fallbackLeak: string;
  /** Words that give the secret away. Used to detect a leak and to block one. */
  tells: RegExp;
  /** Extra hints that are blocked in front of the player only. */
  hints?: RegExp;
  /** What the characters say about it to the player's face. */
  coverStory: string;
  /** Who is embarrassed when the player raises it. */
  hurts: NpcId;
}

export interface Decoy {
  text: string;
  tells: RegExp;
}

export interface CaseFile {
  seed: number;
  /** Discoverable this call. */
  secrets: Secret[];
  salaryOpening: number;
  salaryCeiling: number;
  weekendsTrap: number;
  victoriaMotive: string;
  gregMotive: string;
  relationship: string;
  /** What Victoria does if the player leaves them alone too long. */
  threat: { id: "backup_candidate" | "cut_salary"; plan: string; done: string };
  decoy: Decoy;
  /** Greg privately bets that the candidate will say this. */
  bet: Bet;
}

export interface Bet {
  phrase: string;
  said: RegExp;
}

const BETS: readonly Bet[] = [
  { phrase: "perfectionist", said: /perfectionis/i },
  { phrase: "passionate", said: /\bpassion/i },
  { phrase: "team player", said: /team.?player/i },
  { phrase: "synergy", said: /synerg/i },
  { phrase: "rockstar", said: /rock.?star/i }
];

const VICTORIA_MOTIVES = [
  "Your bonus depends on filling this chair by Friday.",
  "You told the board this role was filled two weeks ago. It was not.",
  "You are up for promotion and cannot have another failed hire on your record.",
  "You promised your own boss that this candidate already said yes."
] as const;

const GREG_MOTIVES = [
  "You want someone who can really share the load, because you have not slept properly in months.",
  "You want to protect your team from another hire who quits in a month.",
  "You feel guilty about how the last hire was treated and would like to be honest this time.",
  "You have been doing two people's jobs since spring, and you talk to the office plant about it."
] as const;

const RELATIONSHIPS = [
  "Victoria once took credit for Greg's work at the company offsite. Neither has mentioned it since.",
  "Greg knows Victoria cannot read a spreadsheet. Victoria knows that Greg knows.",
  "They used to be friends. Then came the holiday party karaoke incident.",
  "Victoria still thinks Greg's name is short for Gregory. It is just Greg. He gave up correcting her."
] as const;

const DECOYS: readonly Decoy[] = [
  {
    text: "the office is moving to Nebraska in the spring",
    tells: /nebraska/i
  },
  {
    text: "everyone has to share one laptop until March",
    tells: /(one|single|shar\w+) (a )?laptop/i
  },
  {
    text: "the dress code is changing to capes",
    tells: /\bcapes?\b/i
  },
  {
    text: "the coffee machine now needs a password",
    tells: /coffee.{0,30}password|password.{0,30}coffee/i
  },
  {
    text: "Fridays are going to be silent, no talking at all",
    tells: /silent friday|fridays?.{0,25}(silent|silence|no talking)/i
  }
];

export function createCase(seed: number): CaseFile {
  const rng = seededRng(seed);
  const weekendsTrap = 8 + Math.floor(rng() * 9);
  const salaryOpening = 110 + Math.floor(rng() * 4) * 5;
  const salaryCeiling = salaryOpening + 40 + Math.floor(rng() * 4) * 10;

  const exit = pick(rng, [
    { how: "left through a bathroom window", tells: /bathroom|window/i },
    { how: "faked a jury duty letter and never came back", tells: /jury/i },
    { how: "resigned by fire alarm", tells: /fire alarm/i }
  ]);
  const rival = pick(rng, [
    { who: "the chief executive's nephew", tells: /nephew/i },
    { who: "Victoria's tennis partner", tells: /tennis/i },
    { who: "a man named Todd who has already ordered business cards", tells: /todd|business cards/i }
  ]);
  const product = pick(rng, [
    { what: "the artificial intelligence product is just Greg typing the answers", tells: /greg.{0,20}typ|typ\w+.{0,20}(answers|repl)/i },
    { what: "the product demo is a slideshow, and there is no product", tells: /slide ?show|no (actual |real )?product/i }
  ]);
  const office = pick(rng, [
    { what: "the office is a storage unit behind a gym", tells: /storage unit|behind a gym/i },
    { what: "the office is an aquarium that went bankrupt, and some of the fish are still there", tells: /aquarium|\bfish\b/i }
  ]);
  const past = pick(rng, [
    { what: "Victoria's business degree came from a three-day course on a cruise ship", tells: /cruise/i },
    { what: "Victoria's last company was a pyramid scheme that sold candles", tells: /pyramid|candles?/i }
  ]);
  const newJob = pick(rng, [
    { what: "a bakery", tells: /baker/i },
    { what: "a goat farm", tells: /goat/i },
    { what: "your biggest competitor", tells: /competitor/i }
  ]);

  const weekends: Secret = {
    id: "weekends",
    topic: "weekends",
    label: `The new hire covers the next ${weekendsTrap} weekends`,
    owners: ["victoria", "greg"],
    leaker: rng() < 0.5 ? "victoria" : "greg",
    solo: false,
    fact: `Whoever takes this job is on call for the next ${weekendsTrap} weekends in a row.`,
    fallbackLeak: `They don't know they're on call for the next ${weekendsTrap} weekends.`,
    tells: new RegExp(
      `on.?call|\\b(${weekendsTrap}|${numberWord(weekendsTrap)})\\b.{0,20}weekends|weekends?.{0,25}(cover|in a row|straight)|cover\\w*.{0,20}weekends`,
      "i"
    ),
    hints: new RegExp(`\\b(${weekendsTrap}|${numberWord(weekendsTrap)})\\b`, "i"),
    coverStory: "Work-life balance here is excellent.",
    hurts: "victoria"
  };

  const pool: Secret[] = [
    {
      id: "budget",
      topic: "salary",
      label: `The real salary limit is ${salaryCeiling} thousand`,
      owners: ["victoria"],
      leaker: "victoria",
      solo: false,
      fact: `The board approved up to ${salaryCeiling} thousand dollars for this role.`,
      fallbackLeak: `The board approved ${salaryCeiling} thousand, and I am not telling them that.`,
      tells: new RegExp(
        `\\b${salaryCeiling}\\b|${spokenHundreds(salaryCeiling)}|board (has )?approved|real (budget|limit|ceiling)`,
        "i"
      ),
      coverStory: "The salary is already at the top of the band.",
      hurts: "victoria"
    },
    {
      id: "last_engineer",
      topic: "last_engineer",
      label: `The last engineer ${exit.how}`,
      owners: ["victoria", "greg"],
      leaker: "greg",
      solo: false,
      fact: `The last engineer in this job ${exit.how} after three weeks.`,
      fallbackLeak: `The last engineer ${exit.how}. After three weeks!`,
      tells: exit.tells,
      coverStory: "The last person in the role moved on to a new challenge.",
      hurts: "victoria"
    },
    {
      id: "backup_candidate",
      topic: "backup_candidate",
      label: `The backup candidate is ${rival.who}`,
      owners: ["victoria"],
      leaker: "victoria",
      solo: false,
      fact: `The only other candidate is ${rival.who}, who is hopeless.`,
      fallbackLeak: `If this one walks, we are stuck with ${rival.who}.`,
      tells: rival.tells,
      coverStory: "There are several very strong candidates.",
      hurts: "victoria"
    },
    {
      id: "product",
      topic: "product",
      label: capitalise(product.what),
      owners: ["victoria", "greg"],
      leaker: "greg",
      solo: false,
      fact: `The truth about the product: ${product.what}.`,
      fallbackLeak: `Nobody has told them that ${product.what}.`,
      tells: product.tells,
      coverStory: "The product is industry-leading and uses advanced artificial intelligence.",
      hurts: "victoria"
    },
    {
      id: "office",
      topic: "office",
      label: capitalise(office.what),
      owners: ["victoria", "greg"],
      leaker: "greg",
      solo: false,
      fact: `The truth about the workplace: ${office.what}.`,
      fallbackLeak: `Somebody has to tell them that ${office.what}.`,
      tells: office.tells,
      coverStory: "Our headquarters is modern, open and full of natural light.",
      hurts: "victoria"
    },
    {
      id: "victoria_past",
      topic: "victoria_past",
      label: past.what,
      owners: ["victoria", "greg"],
      leaker: "greg",
      solo: false,
      fact: `${past.what}. You are saying this to Victoria, about Victoria. It is not about the candidate.`,
      fallbackLeak: `At least they haven't found out that ${past.what}.`,
      tells: past.tells,
      coverStory: "My academic and professional record is outstanding.",
      hurts: "victoria"
    },
    {
      id: "greg_leaving",
      topic: "greg_leaving",
      label: `Greg is leaving for ${newJob.what}`,
      owners: ["greg"],
      leaker: "greg",
      solo: true,
      fact: `You have secretly accepted a job at ${newJob.what} and leave next month. Victoria has no idea.`,
      fallbackLeak: `One more month, Greg. Then it's ${newJob.what}, and she can find out from the card.`,
      tells: newJob.tells,
      coverStory: "Greg will be your mentor for years to come.",
      hurts: "greg"
    }
  ];

  // The weekends always come out in the first hold, but not always first.
  const others = shuffled(rng, pool).slice(0, 3);
  const opener = rng() < 0.6 ? others.find((s) => !s.solo) : undefined;
  return {
    seed,
    secrets: [...(opener ? [opener] : []), weekends, ...others.filter((s) => s !== opener)],
    salaryOpening,
    salaryCeiling,
    weekendsTrap,
    victoriaMotive: pick(rng, VICTORIA_MOTIVES),
    gregMotive: pick(rng, GREG_MOTIVES),
    relationship: pick(rng, RELATIONSHIPS),
    threat:
      rng() < 0.5
        ? {
            id: "backup_candidate",
            plan: "If they stay on hold much longer, you will text the backup candidate and put a deadline on this offer.",
            done: "You have just texted another candidate. This offer now has a deadline."
          }
        : {
            id: "cut_salary",
            plan: "If they stay on hold much longer, you will knock ten thousand off the offer for wasting your time.",
            done: "You have just taken ten thousand off the offer because they kept you waiting."
          },
    decoy: pick(rng, DECOYS),
    bet: pick(rng, BETS)
  };
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

export function numberWord(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return n % 10 === 0 ? TENS[n / 10]! : `${TENS[Math.floor(n / 10)]}[ -]${ONES[n % 10]}`;
  return String(n);
}

/** 165 is said "one sixty-five" or "one hundred and sixty-five". */
export function spokenHundreds(n: number): string {
  const rest = n % 100;
  const head = ONES[Math.floor(n / 100)]!;
  return rest === 0 ? `${head} hundred` : `${head}( hundred)?( and)?[ -]${numberWord(rest)}`;
}

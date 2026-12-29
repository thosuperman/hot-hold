import { interpretPlayer, NO, YES } from "./interpreter.js";
import type { Fact } from "../dialogue/reader.js";
import { COMPARABLE, Ledger, type Contradiction } from "./ledger.js";
import { createCase, spokenHundreds, type CaseFile, type Secret } from "./scenario.js";
import {
  NPC_IDS,
  otherNpc,
  type NpcId,
  type PlayerAct,
  type Speaker,
  type Statement,
  type Topic,
  type Visibility
} from "./types.js";

export type EndingId =
  | "dream_offer"
  | "fair_deal"
  | "the_trap"
  | "mutiny"
  | "dodged_bullet"
  | "walked_out"
  | "position_filled"
  | "busted"
  | "new_greg"
  | "new_horizons";

export interface Ending {
  id: EndingId;
  title: string;
  won: boolean;
  /** Read out by the narrator. */
  summary: string;
}

export interface Offer {
  salary: number;
  weekendsFree: boolean;
  deadline: boolean;
}

type Effect =
  | { type: "leak"; secretId: string }
  | { type: "cover"; topic: Topic }
  | { type: "offer"; salary: number; weekendsFree: boolean }
  | { type: "decoy" }
  | { type: "nickname" }
  | { type: "bet" }
  | { type: "threat" }
  | { type: "return_from_hold" }
  | { type: "confirm" }
  | { type: "none" };

/** One line to be spoken. The rules choose the content; the model only finds the words. */
export interface Beat {
  id: string;
  kind: string;
  speaker: NpcId;
  visibility: Visibility;
  /** Instruction to the model playing this character. */
  direction: string;
  /** Used when the model is unavailable, too slow, or breaks a rule. */
  fallback: string;
  /** The line is useless unless it says this. */
  mustConvey: RegExp | null;
  /** Secrets this line may mention. Everything else is blocked. */
  maySay: string[];
  /** Salary figures (in thousands) this line may mention. */
  mayQuote: number[];
  heardBy: Speaker[];
  effect: Effect;
  ending: Ending | null;
}

export interface HeardLine {
  speaker: Speaker;
  text: string;
  visibility: Visibility;
  heardBy: Speaker[];
  turn: number;
  cut: boolean;
}

export type Phase = "public" | "hold" | "ended";

export const FINAL_ROUND_MS = 210_000;
export const HARD_STOP_MS = 285_000;
export const MAX_HOLD_BEATS = 8;

const EVERYONE: Speaker[] = ["victoria", "greg", "player"];

const INTERVIEW_QUESTIONS = [
  { ask: "ask casually how they feel about weekends", topic: "weekends" },
  { ask: "ask how many years of experience they have", topic: "experience" },
  { ask: "ask whether they have other offers", topic: "other_offers" },
  { ask: "ask what salary they have in mind", topic: "salary" },
  { ask: "ask what they would do in their first week", topic: "general" },
  { ask: "ask about a time when everything went wrong and it was their fault", topic: "general" },
  { ask: "ask why they are leaving their current job", topic: "general" },
  { ask: "ask how their worst enemy at work would describe them", topic: "general" }
] as const;

const FALLBACK_QUESTIONS = [
  "How do you feel about weekends, generally?",
  "How many years have you been doing this?",
  "Are you talking to anyone else?",
  "What salary did you have in mind?",
  "What would you do in your first week?",
  "Tell me about a disaster that was entirely your fault.",
  "Why are you leaving your current job?",
  "How would your worst enemy at work describe you?"
];

/** Replies that change nothing. Only these may be replaced once the reader has understood more. */
export const SMALL_TALK: ReadonlySet<string> = new Set(["interview", "dig", "answer", "slip"]);

export class Game {
  readonly caseFile: CaseFile;
  readonly ledger = new Ledger();

  private phase: Phase = "public";
  private turn = 0;
  private beatCount = 0;
  private readonly transcript: HeardLine[] = [];

  private offer: Offer;
  private readonly trust: Record<NpcId, number> = { victoria: 40, greg: 45 };
  private suspicion = 0;
  private alliedWithGreg = false;

  private readonly discovered = new Set<string>();
  private readonly confronted = new Set<string>();
  private readonly probes = new Map<string, number>();
  private readonly calledOut = new Set<string>();
  private readonly late: Contradiction[] = [];
  /** Set when a reader supplies the caller's facts. The word rules then stop judging them. */
  factsFromReader = false;

  /** Private line in which one of them named the candidate, until it slips out in public. */
  private nickname: { by: NpcId; line: string } | null = null;
  private slipped = false;
  private bet: "none" | "open" | "won" = "none";
  private dugLast = false;
  /** Set once Victoria has offered the candidate Greg's own job. */
  private gregsJob = false;

  private holdCount = 0;
  private holdBeat = 0;
  private holdQueue: Array<() => Beat | null> = [];
  private lastLeakAtMs: number | null = null;
  private decoyPlanted = false;
  private threatDone = false;
  private threatAnnounced = false;

  /** True only once the exact terms have been heard. A yes before that never closes a deal. */
  private pendingAccept = false;
  private stonewalled = 0;
  private readonly dodged = new Map<string, number>();
  private lastPublicKind: Beat["kind"] | null = null;
  private askedToConfirm = false;
  private leaveThreats = 0;
  private finalRound = false;
  private questionIndex = 0;
  private ending: Ending | null = null;

  constructor(
    seed: number,
    private readonly startedAtMs: number = Date.now()
  ) {
    this.caseFile = createCase(seed);
    this.offer = { salary: this.caseFile.salaryOpening, weekendsFree: false, deadline: false };
  }

  // ---------------------------------------------------------------- queries

  getPhase(): Phase {
    return this.phase;
  }

  getEnding(): Ending | null {
    return this.ending;
  }

  getOffer(): Readonly<Offer> {
    return this.offer;
  }

  getSuspicion(): number {
    return this.suspicion;
  }

  getTrust(id: NpcId): number {
    return this.trust[id];
  }

  isDiscovered(secretId: string): boolean {
    return this.discovered.has(secretId);
  }

  isConfronted(secretId: string): boolean {
    return this.confronted.has(secretId);
  }

  isAwaitingConfirmation(): boolean {
    return this.pendingAccept;
  }

  /** Exactly what one character has heard. Nothing else ever reaches its prompt. */
  heardBy(id: NpcId): HeardLine[] {
    return this.transcript.filter((l) => l.heardBy.includes(id));
  }

  /** Secrets this character knew at the start or has heard since. */
  knows(id: NpcId, secret: Secret): boolean {
    return secret.owners.includes(id) || this.heardBy(id).some((l) => secret.tells.test(l.text));
  }

  /** For the web page. Holds only what the player has already heard, until the game is over. */
  snapshot(nowMs = Date.now()) {
    const broken = new Set(this.ledger.allContradictions().map((c) => c.later.id));
    return {
      phase: this.phase,
      elapsedSeconds: Math.floor((nowMs - this.startedAtMs) / 1000),
      holds: this.holdCount,
      offer: { ...this.offer },
      discovered: this.caseFile.secrets
        .filter((s) => this.discovered.has(s.id))
        .map((s) => ({ id: s.id, label: s.label, used: this.confronted.has(s.id) })),
      secretsTotal: this.caseFile.secrets.length,
      /** What the player has claimed, which the characters remember too. */
      claims: this.ledger
        .all()
        .filter((s) => s.speaker === "player" && ((COMPARABLE.has(s.topic) && s.value !== null && s.kind !== "question") || broken.has(s.id)))
        .map((s) => ({ topic: s.topic, quote: clip(s.quote), broken: broken.has(s.id) })),
      lines: this.transcript.map((l) => ({ speaker: l.speaker, text: l.text, private: l.visibility === "private", cut: l.cut })),
      ending: this.ending,
      missed: this.ending ? this.caseFile.secrets.filter((s) => !this.discovered.has(s.id)).map((s) => s.label) : []
    };
  }

  // ------------------------------------------------------------ public talk

  opening(): Beat {
    return this.beat({
      kind: "opening",
      speaker: "victoria",
      direction:
        "Welcome the candidate to their final interview at Apex. Say your name, say Greg from engineering is here too, then ask why they want to work at Apex. Two short sentences.",
      fallback: "Welcome to Apex! I'm Victoria, and this is Greg from engineering. So, why Apex?"
    });
  }

  /** The player said something while the characters could hear them. */
  onPlayer(text: string, nowMs = Date.now()): Beat[] {
    if (this.phase === "ended") return [];
    if (this.phase === "hold") throw new Error("Player speech must not reach the game during hold");
    this.turn += 1;
    this.record("player", text, "public", EVERYONE, false);

    const acts = interpretPlayer(text);
    const contradictions = this.recordPlayerActs(acts, nowMs);
    return this.decide(text, acts, contradictions, nowMs);
  }

  /**
   * Second look at the same sentence, with what the reader understood. Only used
   * when the word rules took it for small talk. Returns null if nothing changes.
   */
  reconsider(text: string, acts: PlayerAct[], turn: number, nowMs = Date.now()): Beat[] | null {
    if (turn !== this.turn || this.phase !== "public" || this.ending || acts.length === 0) return null;
    const beats = this.decide(text, acts, [], nowMs);
    return beats.length > 0 && !SMALL_TALK.has(beats[0]!.kind) ? beats : null;
  }

  private decide(text: string, acts: PlayerAct[], contradictions: Contradiction[], nowMs: number): Beat[] {
    if (this.decoyPlanted && this.caseFile.decoy.tells.test(text)) {
      this.suspicion = 100;
      return [this.bustedBeat("The candidate just repeated the fake story that you two invented while they were on hold. It proves they were listening.")];
    }

    if (acts.some((a) => a.type === "admit_listening")) {
      this.addSuspicion(60);
      if (this.suspicion >= 100) {
        return [this.bustedBeat("The candidate has as good as admitted that they listened to you while on hold.")];
      }
      return [
        this.beat({
          kind: "suspicious",
          speaker: "victoria",
          direction:
            "The candidate claims to have heard something while on hold. You are sure that is impossible. Laugh it off, but sound rattled. One sentence.",
          fallback: "Heard us? You were on hold. That's not how phones work."
        })
      ];
    }

    if (this.pendingAccept) {
      const settled = this.settlePending(text, acts);
      if (settled) return settled;
    }

    if (acts.some((a) => a.type === "join_greg")) {
      const leaving = this.caseFile.secrets.find((s) => s.id === "greg_leaving");
      if (leaving && this.discovered.has(leaving.id) && !this.confronted.has(leaving.id)) return [this.elopeBeat(leaving)];
    }

    const confrontation = this.tryConfront(text, acts, nowMs);
    if (confrontation) return confrontation;

    if (this.bet === "open" && this.caseFile.bet.said.test(text)) return [this.betWonBeat()];

    const repeatedYes = this.askedToConfirm && YES.test(text.trim());
    this.askedToConfirm = false;
    if (repeatedYes || acts.some((a) => a.type === "accept")) return [this.askToConfirm()];

    const leave = acts.find((a) => a.type === "leave" || a.type === "reject");
    if (leave) return this.onLeave(leave);

    this.applyTone(acts);

    const ally = this.tryAlliance(acts);
    if (ally) return ally;

    const lie = contradictions.find((c) => !this.calledOut.has(c.id)) ?? this.lateContradiction();
    if (lie) return [this.callOut(lie)];

    const demand = acts.find((a) => a.type === "demand" || (a.type === "conditional" && a.topic !== "general"));
    if (demand) {
      const answer = this.onDemand(acts, demand);
      if (answer) return answer;
    }

    if (this.shouldCallFinalRound(nowMs)) return [this.finalRoundBeat()];

    return [this.converse(acts)];
  }

  /** Nobody has spoken for a while. */
  onSilence(count: number, nowMs = Date.now()): Beat | null {
    if (this.phase !== "public" || this.ending) return null;
    if (this.shouldCallFinalRound(nowMs)) return this.finalRoundBeat();
    if (count === 1) {
      return this.beat({
        kind: "nudge",
        speaker: "greg",
        direction: "The candidate has gone quiet. Check gently that they are still there. One short sentence.",
        fallback: "Hello? Did we lose you?"
      });
    }
    return this.beat({
      kind: "nudge",
      speaker: "victoria",
      direction:
        "The candidate is still silent. Tell them they may press star to put you both on hold if they need a moment to think. One sentence.",
      fallback: "Take your time. Press star and put us on hold, if you need to think."
    });
  }

  /** The player pressed star to come back and has not said anything yet. */
  onReturn(): Beat {
    return this.beat({
      kind: "welcome_back",
      speaker: "victoria",
      direction:
        "The candidate is suddenly back on the line. Snap into your bright public voice, as if you had been saying nothing at all. One very short sentence.",
      fallback: "You're back! We were just saying how great you are."
    });
  }

  /** The clock ran out. */
  onTimeUp(): Beat | null {
    if (this.ending) return null;
    return this.endingBeat(
      "position_filled",
      "victoria",
      "You are out of time. Tell the candidate, politely and coldly, that the position has just been filled. One sentence.",
      "I'm so sorry. While we were talking, the position was filled."
    );
  }

  // -------------------------------------------------------------- fake hold

  startHold(): void {
    if (this.phase !== "public") return;
    this.phase = "hold";
    this.holdCount += 1;
    this.holdBeat = 0;
    this.holdQueue = this.planHold();
  }

  /**
   * The next private line, or null when the characters have nothing left to say.
   * The queue is finite, so a private conversation cannot run on by itself.
   */
  nextHoldBeat(): Beat | null {
    if (this.phase !== "hold") return null;
    while (this.holdQueue.length > 0 && this.holdBeat < MAX_HOLD_BEATS) {
      // The last line is always the return, so a hold can never end in silence.
      if (this.holdBeat === MAX_HOLD_BEATS - 1) this.holdQueue = this.holdQueue.slice(-1);
      const make = this.holdQueue.shift()!;
      const beat = make();
      if (beat) {
        this.holdBeat += 1;
        return beat;
      }
    }
    return null;
  }

  /** First private line if the player pressed star right now. Used to prepare it early. */
  previewHoldOpener(): Beat | null {
    if (this.phase !== "public" || this.ending) return null;
    return this.reactionBeat(this.holdCount + 1);
  }

  endHold(): void {
    if (this.phase !== "hold") return;
    this.phase = "public";
    this.holdQueue = [];
  }

  // -------------------------------------------------------- what was spoken

  /**
   * Called when a line finishes or is cut off. Effects apply only if the part
   * that matters was actually heard, so interrupting an offer cancels it and
   * returning too early means not learning the secret.
   */
  onSpoken(beat: Beat, heardText: string, complete: boolean, nowMs = Date.now()): void {
    const text = heardText.trim();
    if (text.length === 0) return;
    this.turn += 1;
    this.record(beat.speaker, text, beat.visibility, beat.heardBy, !complete);

    const conveyed = beat.mustConvey ? beat.mustConvey.test(text) : complete;
    if (beat.visibility === "public") this.lastPublicKind = beat.kind;
    if (beat.ending && !this.ending) this.finish(beat.ending);
    if (!conveyed) return;

    switch (beat.effect.type) {
      case "leak": {
        const secret = this.secret(beat.effect.secretId);
        this.discovered.add(secret.id);
        this.lastLeakAtMs = nowMs;
        const priv = this.state(beat, secret.topic, "fact", text, nowMs);
        const cover = this.ledger.latest({ speaker: beat.speaker, topic: secret.topic, visibility: "public" });
        if (cover) this.ledger.linkDeliberate(cover, priv);
        break;
      }
      case "cover":
        this.state(beat, beat.effect.topic, "claim", text, nowMs);
        break;
      case "offer":
        this.offer.salary = beat.effect.salary;
        this.offer.weekendsFree = beat.effect.weekendsFree;
        this.pendingAccept = false;
        this.ledger.add({
          ...this.base(beat, text, nowMs),
          kind: "offer",
          topic: "salary",
          value: beat.effect.salary,
          status: "proposed"
        });
        if (beat.effect.weekendsFree) {
          this.ledger.add({
            ...this.base(beat, text, nowMs),
            kind: "promise",
            topic: "weekends",
            value: false,
            status: "proposed"
          });
        }
        break;
      case "confirm":
        this.pendingAccept = true;
        break;
      case "nickname":
        this.nickname = { by: beat.speaker, line: text };
        break;
      case "bet":
        this.bet = "open";
        break;
      case "decoy":
        this.decoyPlanted = true;
        break;
      case "threat":
        this.threatDone = true;
        if (this.caseFile.threat.id === "cut_salary") {
          this.offer.salary = Math.max(80, this.offer.salary - 10);
        } else {
          this.offer.deadline = true;
        }
        break;
      default:
        break;
    }
  }

  /** Text that must not be said on this beat, for the output check. */
  forbiddenFor(beat: Beat): Secret[] {
    return this.caseFile.secrets.filter((s) => {
      if (beat.maySay.includes(s.id)) return false;
      if (beat.visibility === "public") return !this.confronted.has(s.id);
      return !this.knows(beat.speaker, s) || !this.discovered.has(s.id);
    });
  }

  // ------------------------------------------------------------- internals

  private planHold(): Array<() => Beat | null> {
    const queue: Array<() => Beat | null> = [];
    const hidden = this.caseFile.secrets.filter((s) => !this.discovered.has(s.id));
    const solo = this.holdCount >= 2 ? hidden.find((s) => s.solo) : undefined;
    const shared = hidden.filter((s) => !s.solo);

    queue.push(() => this.reactionBeat(this.holdCount));

    if (solo) {
      queue.push(() =>
        this.holdBeatOf("exit", "victoria", {
          direction:
            "You are leaving the room for a minute to get coffee. Tell Greg to wait here and not touch the phone. One short sentence.",
          fallback: "I need coffee. Greg, stay here, and don't touch the phone."
        })
      );
      queue.push(() => this.leakBeat(solo));
      queue.push(() =>
        this.holdBeatOf("reenter", "victoria", {
          direction: "You have just walked back in with coffee. Ask Greg who he was talking to. One short sentence.",
          fallback: "I'm back. Who were you talking to?"
        })
      );
    }

    const first = shared[0];
    if (first) queue.push(() => this.leakBeat(first));

    if (this.suspicion >= 40 && !this.decoyPlanted) queue.push(() => this.decoyBeat());
    else if (this.holdCount === 1) queue.push(() => this.nicknameBeat(first));
    else if (this.bet === "none") queue.push(() => this.betBeat());
    else queue.push(() => this.argueBeat(first));

    if (!this.threatDone) {
      queue.push(() => this.threatPlanBeat());
      const second = shared[1];
      if (second && !solo) queue.push(() => this.leakBeat(second));
      queue.push(() => this.threatDoneBeat());
    }
    queue.push(() => this.returnBeat());
    return queue;
  }

  private reactionBeat(holdNumber: number): Beat {
    const last = this.lastPlayerLine();
    const quote = last ? `"${last}"` : null;
    const speaker: NpcId = holdNumber % 2 === 1 ? "victoria" : "greg";
    return this.holdBeatOf("react", speaker, {
      direction: quote
        ? `You both believe the line is on hold. React to your colleague, bluntly, to the last thing the candidate said: ${quote}. Mention something specific from it. One short sentence.`
        : "You both believe the line is on hold. Say what you really think of this candidate so far. One short sentence.",
      fallback:
        speaker === "victoria"
          ? last
            ? `Are they gone? Did you hear that? "${clip(last)}"`
            : "Are they gone? Good. I can stop smiling."
          : last
            ? `I wrote it down. "${clip(last)}" I don't know why I wrote it down.`
            : "They seem nice. That's what worries me."
    });
  }

  private leakBeat(secret: Secret): Beat | null {
    if (this.discovered.has(secret.id)) return null;
    const last = this.latestQuoteOn(secret.topic);
    const link = last ? ` The candidate told you: "${last}". Tie it to that.` : "";
    return this.holdBeatOf(
      "leak",
      secret.leaker,
      {
        direction: `${
          secret.solo ? "You are alone in the room, muttering to yourself." : "Speak privately to your colleague."
        } Let this slip, clearly and completely: ${secret.fact}${link} One or two short sentences.`,
        fallback: secret.fallbackLeak
      },
      {
        mustConvey: secret.tells,
        maySay: [secret.id],
        mayQuote: secret.id === "budget" ? [this.caseFile.salaryCeiling] : [],
        heardBy: secret.solo ? [secret.leaker, "player"] : EVERYONE,
        effect: { type: "leak", secretId: secret.id }
      }
    );
  }

  private nicknameBeat(about: Secret | undefined): Beat {
    const speaker = about ? otherNpc(about.leaker) : "victoria";
    return this.holdBeatOf(
      "nickname",
      speaker,
      {
        direction:
          "Answer your colleague, then give the candidate a private nickname of two or three words, built from the oddest thing they said. Say that this is what you are calling them from now on. Two very short sentences.",
        fallback: "Never mind that. I'm calling this one Captain Weekend."
      },
      { effect: { type: "nickname" } }
    );
  }

  private slipBeat(coined: { by: NpcId; line: string }): Beat {
    this.slipped = true;
    return this.beat({
      kind: "slip",
      speaker: coined.by,
      direction: `While the candidate was on hold you said: "${coined.line}". Now react to what they just said, but start to call them by that nickname to their face, notice halfway, and cover it up terribly. Two very short sentences.`,
      fallback: "Thank you, Captain Week... candidate. Thank you, candidate."
    });
  }

  private betBeat(): Beat {
    const { phrase } = this.caseFile.bet;
    return this.holdBeatOf(
      "bet",
      "greg",
      {
        direction: `Bet Victoria twenty dollars that this candidate will say "${phrase}" before the call ends, because they all do. Say the exact word. One short sentence.`,
        fallback: `Twenty dollars says they use the word ${phrase} before we hang up.`
      },
      { mustConvey: this.caseFile.bet.said, mayQuote: [20], effect: { type: "bet" } }
    );
  }

  private betWonBeat(): Beat {
    this.bet = "won";
    this.addSuspicion(5);
    this.trust.greg = clamp(this.trust.greg + 20);
    return this.beat({
      kind: "bet_won",
      speaker: "greg",
      direction: `The candidate has just said "${this.caseFile.bet.phrase}", so you have won your secret bet with Victoria. You are overjoyed and cannot explain why. Try to hide it and fail. Do not mention the bet or money. Two very short sentences.`,
      fallback: "Yes! Sorry. Yes. Good answer. I'm very calm."
    });
  }

  private elopeBeat(secret: Secret): Beat {
    this.confronted.add(secret.id);
    return this.endingBeat(
      "new_horizons",
      "greg",
      `The candidate wants to come with you, and nobody has ever wanted that. ${secret.fact} Tell Victoria the truth right now, resign, and take the candidate along. Two or three short sentences.`,
      "Victoria, I quit. I'm leaving, and this one's coming with me.",
      [secret.id]
    );
  }

  private argueBeat(about: Secret | undefined): Beat {
    const speaker = about ? otherNpc(about.leaker) : "greg";
    return this.holdBeatOf("argue", speaker, {
      direction:
        "Disagree with what your colleague just said, for your own selfish or guilty reason. Do not repeat it. One short sentence.",
      fallback:
        speaker === "greg"
          ? "We could just tell them. People like honesty. I've read about it."
          : "Greg, that is exactly the kind of thing we do not write down."
    });
  }

  private decoyBeat(): Beat {
    const { decoy } = this.caseFile;
    return this.holdBeatOf(
      "decoy",
      "victoria",
      {
        direction: `You suspect the candidate can somehow hear you. Tell Greg you will test it with a made-up story: that ${decoy.text}. If they mention it, you will know. Two short sentences.`,
        fallback: `Let's test something. Say ${decoy.text}. If they bring it up, they're listening.`
      },
      { mustConvey: decoy.tells, effect: { type: "decoy" } }
    );
  }

  private threatPlanBeat(): Beat {
    this.threatAnnounced = true;
    return this.holdBeatOf("threat_plan", "victoria", {
      direction: `${this.caseFile.threat.plan} Tell Greg. One short sentence.`,
      fallback:
        this.caseFile.threat.id === "backup_candidate"
          ? "Thirty more seconds, and I'm texting the other candidate."
          : "Thirty more seconds of this, and I'm taking ten thousand off."
    });
  }

  private threatDoneBeat(): Beat | null {
    if (this.threatDone || !this.threatAnnounced) return null;
    return this.holdBeatOf(
      "threat_done",
      "victoria",
      {
        direction: `${this.caseFile.threat.done} Announce it to Greg with satisfaction. One short sentence.`,
        fallback:
          this.caseFile.threat.id === "backup_candidate"
            ? "Done. I've texted the other one. Now there's a deadline."
            : "That's it. Ten thousand off the offer."
      },
      { effect: { type: "threat" }, mayQuote: [10] }
    );
  }

  private returnBeat(): Beat {
    return this.beat({
      kind: "auto_return",
      speaker: "victoria",
      direction:
        "You are tired of waiting, so you take the candidate off hold yourself. Switch instantly to your bright public voice and ask whether they are ready to continue. One sentence.",
      fallback: "Hello again! I've taken us off hold. Shall we continue?",
      effect: { type: "return_from_hold" }
    });
  }

  private tryConfront(text: string, acts: PlayerAct[], nowMs: number): Beat[] | null {
    for (const secret of this.caseFile.secrets) {
      if (!this.discovered.has(secret.id) || this.confronted.has(secret.id)) continue;
      const exact = secret.tells.test(text);
      const act = acts.find((a) => a.topic === secret.topic);
      if (!exact && !(act && act.type === "question")) continue;

      if (!exact) {
        // A careful question on the right subject. The first is dodged, the second lands.
        const count = (this.probes.get(secret.id) ?? 0) + 1;
        this.probes.set(secret.id, count);
        this.addSuspicion(5);
        if (count < 2) return [this.dodge(secret)];
      } else {
        this.addSuspicion(act?.type === "question" ? 15 : 25);
        if (this.lastLeakAtMs !== null && nowMs - this.lastLeakAtMs < 6_000) this.addSuspicion(10);
      }

      if (this.suspicion >= 100) {
        return [this.bustedBeat("The candidate knows far too much. You realise that they have been listening while on hold.")];
      }
      return this.land(secret);
    }
    return null;
  }

  private land(secret: Secret): Beat[] {
    this.confronted.add(secret.id);
    if (secret.hurts === "victoria") {
      this.trust.victoria = clamp(this.trust.victoria - 5);
      this.trust.greg = clamp(this.trust.greg + 12);
    } else {
      this.trust.greg = clamp(this.trust.greg - 35);
      this.alliedWithGreg = false;
    }

    if (this.alliedWithGreg && this.countConfronted("victoria") >= 2) return [this.mutinyBeat()];

    const lie = this.ledger
      .allContradictions()
      .find((c) => c.deliberate && c.topic === secret.topic && !this.calledOut.has(c.id));
    if (lie) this.calledOut.add(lie.id);
    const earlier = lie ? ` Earlier you told them: "${clip(lie.earlier.quote)}". They have caught you.` : "";

    const target = secret.hurts;
    const other = otherNpc(target);
    const salary = Math.max(this.offer.salary, Math.min(this.willing(), this.offer.salary + 10));
    const improves = target === "victoria" && salary > this.offer.salary;
    const fixesWeekends = secret.id === "weekends";

    const reaction = this.beat({
      kind: "confronted",
      speaker: target,
      direction: `The candidate has just raised something you hoped they would never find out: ${secret.fact}${earlier} You are caught off guard and do not know how they know. Scramble, badly. One short sentence.`,
      fallback:
        target === "victoria"
          ? "That is... a very specific question. Greg?"
          : "What? No. Who told you that? Nobody. Never mind.",
      maySay: [secret.id],
      mayQuote: secret.id === "budget" ? [this.caseFile.salaryCeiling] : []
    });

    if (secret.id === "greg_leaving") {
      // Victoria needs a new Greg before the call is over.
      this.gregsJob = true;
      return [reaction, this.offerBeat(Math.max(salary, Math.min(this.offer.salary + 15, this.caseFile.salaryCeiling)), this.offer.weekendsFree, [secret.id], true)];
    }
    if (improves || fixesWeekends) {
      return [reaction, this.offerBeat(salary, this.offer.weekendsFree || fixesWeekends, [secret.id])];
    }
    return [
      reaction,
      this.beat({
        kind: "aftershock",
        speaker: other,
        direction: `Your colleague has just been caught out. React honestly, which makes it worse. One short sentence.`,
        fallback: other === "greg" ? "I did say they'd find out." : "Greg. Is there something you would like to share?",
        maySay: [secret.id]
      })
    ];
  }

  private dodge(secret: Secret): Beat {
    const told = this.dodged.get(secret.id) ?? 0;
    this.dodged.set(secret.id, told + 1);
    return this.beat({
      kind: "dodge",
      speaker: "victoria",
      direction: told
        ? `The candidate is asking again about something you would rather hide. You already gave the official line. Do not repeat it. Dodge in a new way: change the subject, blame a meeting, or laugh nervously. One short sentence.`
        : `The candidate has asked about something you would rather hide. Say the official line in your own words, smoothly: "${secret.coverStory}" Sound slightly too cheerful. One short sentence.`,
      fallback: told ? "Gosh, is that the time? Let's talk about you." : secret.coverStory,
      effect: { type: "cover", topic: secret.topic }
    });
  }

  private onDemand(acts: PlayerAct[], demand: PlayerAct): Beat[] | null {
    const wantsWeekends = acts.some((a) => a.topic === "weekends" && a.value === false && a.type !== "opinion");
    const asked = acts.find((a) => a.topic === "salary" && typeof a.value === "number")?.value as number | undefined;
    if (asked === undefined && !wantsWeekends && demand.topic !== "salary") return null;

    const canFreeWeekends =
      this.offer.weekendsFree || this.confronted.has("weekends") || this.trust.greg >= 70;
    const weekendsFree = this.offer.weekendsFree || (wantsWeekends && canFreeWeekends);
    const willing = this.willing();

    let salary = this.offer.salary;
    if (asked !== undefined) salary = Math.max(salary, Math.min(asked, willing));
    else if (demand.topic === "salary") salary = Math.max(salary, Math.min(salary + 5, willing));

    const moved = salary > this.offer.salary || weekendsFree !== this.offer.weekendsFree;
    if (moved) return [this.offerBeat(salary, weekendsFree)];

    if (wantsWeekends && !this.offer.weekendsFree) {
      // Asking again is not leverage. The second time, Greg lets slip what would be.
      this.stonewalled += 1;
      if (this.stonewalled % 2 === 1) return [this.dodge(this.secret("weekends"))];
      const knows = this.discovered.has("weekends");
      return [
        this.beat({
          kind: "refuse",
          speaker: "greg",
          direction: knows
            ? "The candidate wants free weekends and Victoria will not give in. Nervously tell the candidate to ask her about the on-call rota. You should not be helping. One short sentence."
            : "The candidate wants free weekends and Victoria will not give in. Nervously tell the candidate that THEY could put YOU and Victoria on hold and take a minute to think. Say \"you could put us on hold\". You are not leaving and not asking them to wait. One short sentence.",
          fallback: knows ? "Maybe ask her about the, um, the on-call rota. I didn't say that." : "You could always put us on hold and, um, think about it. Just an idea.",
          mustConvey: knows ? /\b(rota|on.call|weekend)/i : /\bus (both )?on hold\b/i,
          maySay: ["weekends"]
        })
      ];
    }
    return [
      this.beat({
        kind: "refuse",
        speaker: "victoria",
        direction: `Refuse the request. You are staying at ${this.offer.salary} thousand unless they give you a reason to move. Do not hint that there is more. One short sentence.`,
        fallback: `I'm afraid ${this.offer.salary} thousand is where we are. Give me a reason.`,
        mayQuote: [this.offer.salary, ...(asked !== undefined ? [asked] : [])]
      })
    ];
  }

  /** Highest salary Victoria can currently be pushed to. Rises only through play. */
  willing(): number {
    const { salaryOpening, salaryCeiling } = this.caseFile;
    const otherOffers = this.ledger.latest({ speaker: "player", topic: "other_offers" })?.value === true;
    const pressure =
      0.25 * this.countConfronted("victoria") +
      (this.confronted.has("budget") ? 0.5 : 0) +
      (otherOffers ? 0.1 : 0) +
      (this.alliedWithGreg ? 0.25 : 0) +
      (this.trust.victoria >= 60 ? 0.15 : 0) +
      (this.leaveThreats > 0 ? 0.1 : 0);
    const raw = salaryOpening + (salaryCeiling - salaryOpening) * Math.min(1, pressure);
    return Math.min(salaryCeiling, Math.round(raw / 5) * 5);
  }

  private offerBeat(salary: number, weekendsFree: boolean, maySay: string[] = [], gregsJob = false): Beat {
    const terms = `${salary} thousand dollars${weekendsFree ? ", and no weekend work" : ""}`;
    return this.beat({
      kind: "offer",
      speaker: "victoria",
      direction: `${
        gregsJob ? "You have just learned that Greg is leaving. Be furious with him for a few words, then offer the candidate his job on the spot. " : ""
      }Make this offer, clearly, as if it hurts: ${terms}. Say the number as "${salary} thousand". One short sentence.`,
      fallback: `Fine. ${salary} thousand${weekendsFree ? ", and your weekends are your own" : ""}.`,
      mustConvey: salaryPattern(salary),
      mayQuote: [salary],
      maySay,
      effect: { type: "offer", salary, weekendsFree }
    });
  }

  private askToConfirm(): Beat {
    this.askedToConfirm = true;
    const { salary, weekendsFree } = this.offer;
    const mine = this.latestQuoteOn("weekends");
    const catchTerm = weekendsFree
      ? "with weekends free"
      : "with our standard on-call terms";
    return this.beat({
      kind: "confirm",
      speaker: "victoria",
      direction: `The candidate seems to be accepting. Read back the exact terms and ask for a clear yes: ${salary} thousand, ${catchTerm}.${
        !weekendsFree && mine ? " Say the on-call part quickly, as if it does not matter." : ""
      } One sentence, ending with a yes-or-no question.`,
      fallback: `So that's ${salary} thousand, ${catchTerm}. Is that a yes?`,
      mustConvey: weekendsFree ? /weekend/i : /on.?call/i,
      mayQuote: [salary],
      maySay: ["weekends"],
      effect: { type: "confirm" }
    });
  }

  private settlePending(text: string, acts: PlayerAct[]): Beat[] | null {
    const said = text.trim();
    const isYes = (YES.test(said) || acts.some((a) => a.type === "accept")) && !/\bbut\b|\bif\b/i.test(said);
    if (isYes) {
      this.pendingAccept = false;
      const proposal = this.ledger.latest({ speaker: "victoria", kind: "offer" });
      if (proposal) this.ledger.setStatus(proposal.id, "accepted");
      return [this.closeDeal()];
    }
    if (NO.test(said) && acts.every((a) => a.topic === "general")) {
      this.pendingAccept = false;
      const proposal = this.ledger.latest({ speaker: "victoria", kind: "offer" });
      if (proposal) this.ledger.setStatus(proposal.id, "rejected");
      return [
        this.beat({
          kind: "not_yet",
          speaker: "victoria",
          direction: "The candidate has not accepted after all. Ask what is stopping them. One short sentence.",
          fallback: "Not yet? What's stopping you?"
        })
      ];
    }
    this.pendingAccept = false;
    return null;
  }

  private closeDeal(): Beat {
    const { salary, weekendsFree } = this.offer;
    if (!weekendsFree) {
      const own = this.latestQuoteOn("weekends");
      const reminder = own ? ` Quote their own words back to them: "${clip(own)}".` : "";
      return this.endingBeat(
        "the_trap",
        "greg",
        `The candidate has just signed up without fixing the weekends. Welcome them, and let slip that you will see them on Saturday, and the ${this.caseFile.weekendsTrap - 1} weekends after that.${reminder} Two short sentences.`,
        `Congratulations! See you Saturday. And the ${this.caseFile.weekendsTrap - 1} weekends after that.`,
        ["weekends"]
      );
    }
    if (this.gregsJob) {
      return this.endingBeat(
        "new_greg",
        "victoria",
        `The candidate has just taken Greg's job, at ${salary} thousand with free weekends. Welcome them, and call them Greg. Two short sentences.`,
        "Welcome aboard, Greg. We don't have the budget for new name tags.",
        ["greg_leaving"],
        [salary]
      );
    }
    if (salary >= this.caseFile.salaryCeiling - 10) {
      return this.endingBeat(
        "dream_offer",
        "victoria",
        `The candidate got nearly everything: ${salary} thousand and free weekends. Congratulate them through gritted teeth. One short sentence.`,
        `Congratulations. I have never enjoyed a phone call less.`,
        [],
        [salary]
      );
    }
    return this.endingBeat(
      "fair_deal",
      "victoria",
      `The candidate accepted ${salary} thousand with free weekends. Welcome them warmly, then hint that they could have asked for more. Two short sentences.`,
      "Welcome to Apex! Honestly, I was expecting you to push harder.",
      [],
      [salary]
    );
  }

  private onLeave(act: PlayerAct): Beat[] {
    this.leaveThreats += 1;
    const leverage = this.discovered.size;
    if (act.type === "reject" && this.leaveThreats === 1 && this.offer.salary < this.willing()) {
      return [this.offerBeat(Math.min(this.willing(), this.offer.salary + 10), this.offer.weekendsFree)];
    }
    if (this.leaveThreats === 1) {
      return [
        this.beat({
          kind: "beg",
          speaker: "greg",
          direction: "The candidate is about to walk away. Beg them to stay, and sound a little too desperate. One short sentence.",
          fallback: "Wait, please don't go. I mean, it's fine. Please don't go."
        })
      ];
    }
    if (leverage >= 2) {
      return [
        this.endingBeat(
          "dodged_bullet",
          "greg",
          "The candidate is leaving, and you envy them. Say goodbye, and quietly ask whether their next company is hiring. One short sentence.",
          "Good call. If you find somewhere better, are they hiring?"
        )
      ];
    }
    return [
      this.endingBeat(
        "walked_out",
        "victoria",
        "The candidate is walking away. Say goodbye as if it were your decision. One short sentence.",
        "Well, we've decided to go in a different direction. Yours."
      )
    ];
  }

  private applyTone(acts: PlayerAct[]): void {
    for (const act of acts) {
      const targets = act.addressedTo === "both" ? NPC_IDS : [act.addressedTo];
      const delta =
        act.type === "support" ? 14 : act.type === "offer_to_help" ? 16 : act.type === "insult" ? -15 : 0;
      if (delta === 0) continue;
      for (const id of targets) this.trust[id] = clamp(this.trust[id] + delta);
    }
  }

  private tryAlliance(acts: PlayerAct[]): Beat[] | null {
    if (this.alliedWithGreg || this.trust.greg < 70) return null;
    if (!acts.some((a) => a.addressedTo !== "victoria" && (a.type === "support" || a.type === "offer_to_help"))) {
      return null;
    }
    this.alliedWithGreg = true;
    if (this.countConfronted("victoria") >= 2) return [this.mutinyBeat()];
    return [
      this.beat({
        kind: "ally",
        speaker: "greg",
        direction:
          "Nobody has been this kind to you at work for years. Take the candidate's side openly, in front of Victoria. One short sentence.",
        fallback: "I like them, Victoria. I'm saying it out loud. I like them."
      })
    ];
  }

  private mutinyBeat(): Beat {
    return this.endingBeat(
      "mutiny",
      "greg",
      "You have had enough of Victoria. Announce that you are hiring the candidate yourself, to replace her. Two short sentences.",
      "That's it. You're hired. You're the new Victoria."
    );
  }

  /** Number of the caller's latest sentence, to match facts that arrive later. */
  currentTurn(): number {
    return this.turn;
  }

  /** The last thing the caller was told, for reading a short answer such as "Twelve". */
  lastPublicLine(): string | null {
    const heard = this.heardBy("victoria").filter((l) => l.visibility === "public" && l.speaker !== "player");
    return heard[heard.length - 1]?.text ?? null;
  }

  /** What the caller said before that this fact would contradict. */
  clashesWith(fact: Fact): string | null {
    return fact.conditional || fact.revision ? null : this.ledger.wouldContradict("player", fact.topic, fact.value);
  }

  /**
   * Adds facts found by the reader. Returns true if the caller has now contradicted themselves.
   */
  addFacts(facts: readonly Fact[], turn: number, nowMs = Date.now()): boolean {
    if (turn !== this.turn || this.phase === "ended") return false;
    for (const f of facts) {
      const { contradiction } = this.ledger.add(
        {
          speaker: "player",
          recipients: ["victoria", "greg"],
          heardBy: EVERYONE,
          kind: f.conditional ? "conditional" : "claim",
          topic: f.topic,
          value: f.value,
          condition: f.conditional ? f.quote : null,
          status: "stated",
          quote: f.quote,
          source: "speech",
          visibility: "public",
          turn,
          atMs: nowMs
        },
        { revision: f.revision }
      );
      if (contradiction) this.late.push(contradiction);
    }
    return this.lateContradiction() !== undefined;
  }

  /**
   * What the player has said so far that they can still be held to.
   * Empty right after an accusation, because their next sentence settles it.
   */
  earlierClaims(): string[] {
    if (this.justCalledOut()) return [];
    const settled = this.ledger.allContradictions().map((c) => c.earlier.quote);
    return this.transcript
      .filter((l) => l.speaker === "player" && l.text.split(/\s+/).length >= 3 && !l.text.trim().endsWith("?"))
      .map((l) => l.text)
      .filter((text) => !settled.some((q) => text.includes(q) || q.includes(text)))
      .slice(-12);
  }

  private justCalledOut(): boolean {
    return this.lastPublicKind === "call_out";
  }

  /** Records a contradiction on any subject. Returns true if it can be raised now. */
  addClash(earlier: string, later: string, turn: number, nowMs = Date.now()): boolean {
    if (turn !== this.turn || this.phase === "ended") return false;
    const said = { speaker: "player" as const, recipients: ["victoria" as const, "greg" as const], heardBy: EVERYONE, kind: "claim" as const, topic: "general" as const, value: null, condition: null, status: "stated" as const, source: "speech" as const, visibility: "public" as const, turn, atMs: nowMs };
    const before = this.ledger.add({ ...said, quote: earlier }).statement;
    this.late.push(this.ledger.addClash(before, { ...said, quote: later }));
    return this.lateContradiction() !== undefined;
  }

  /** Raises a contradiction that the slower reader found. */
  callOutLate(): Beat | null {
    const lie = this.phase === "public" && !this.ending ? this.lateContradiction() : undefined;
    return lie ? this.callOut(lie) : null;
  }

  /** Skips anything the caller has corrected since. */
  private lateContradiction(): Contradiction | undefined {
    return this.late.find(
      (c) =>
        !this.calledOut.has(c.id) &&
        this.ledger.all().find((s) => s.id === c.later.id)?.status !== "superseded"
    );
  }

  private callOut(c: Contradiction): Beat {
    this.calledOut.add(c.id);
    this.trust.victoria = clamp(this.trust.victoria - 8);
    return this.beat({
      kind: "call_out",
      speaker: "victoria",
      direction: `The candidate has contradicted themselves. Earlier they said: "${clip(c.earlier.quote)}". Now they say: "${clip(
        c.later.quote
      )}". Point it out, politely and precisely, and ask which is true. One or two short sentences.`,
      fallback: `Earlier you said, "${clip(c.earlier.quote)}" Now it's "${clip(c.later.quote)}" Which one is it?`
    });
  }

  private shouldCallFinalRound(nowMs: number): boolean {
    return !this.finalRound && nowMs - this.startedAtMs >= (this.offer.deadline ? FINAL_ROUND_MS - 60_000 : FINAL_ROUND_MS);
  }

  private finalRoundBeat(): Beat {
    this.finalRound = true;
    this.askedToConfirm = true;
    const { salary, weekendsFree } = this.offer;
    return this.beat({
      kind: "final_round",
      speaker: "victoria",
      direction: `Time is up. Ask for a decision now: ${salary} thousand, ${
        weekendsFree ? "weekends free" : "with the standard on-call terms"
      }. Demand a yes or a no. One or two short sentences.`,
      fallback: `We need an answer. ${salary} thousand, ${
        weekendsFree ? "weekends free" : "standard on-call terms"
      }. Yes, or no?`,
      mustConvey: weekendsFree ? /weekend/i : /on.?call/i,
      mayQuote: [salary],
      maySay: ["weekends"],
      effect: { type: "confirm" }
    });
  }

  private converse(acts: PlayerAct[]): Beat {
    if (this.nickname && !this.slipped) return this.slipBeat(this.nickname);
    const question = acts.find((a) => a.type === "question" || a.type === "conditional");
    if (question) {
      const secret = this.caseFile.secrets.find((s) => s.topic === question.topic && !this.confronted.has(s.id));
      if (secret) return this.dodge(secret);
      const speaker: NpcId = question.addressedTo === "greg" ? "greg" : "victoria";
      return this.beat({
        kind: "answer",
        speaker,
        direction:
          "Answer the candidate's question briefly, in character. Do not invent salary figures or promise anything. One or two short sentences.",
        fallback:
          speaker === "greg" ? "Good question. I'm not allowed to answer those." : "Great question. The short answer is synergy."
      });
    }

    // Something unexpected deserves a follow-up more than the next question on the list.
    const odd = acts.every((a) => a.topic === "general") && acts.some((a) => a.quote.split(/\s+/).length >= 4);
    if (odd && !this.dugLast) {
      this.dugLast = true;
      return this.beat({
        kind: "dig",
        speaker: acts.some((a) => a.addressedTo === "greg") ? "greg" : "victoria",
        direction:
          "The candidate said something you did not expect. Take it completely seriously, as if it mattered for the job, and ask one sharp follow-up question about it. Two short sentences at most.",
        fallback: "Interesting. Go on. I'm writing that down."
      });
    }
    this.dugLast = false;

    const i = this.questionIndex % INTERVIEW_QUESTIONS.length;
    this.questionIndex += 1;
    const next = INTERVIEW_QUESTIONS[i]!;
    const asGreg = acts.some((a) => a.addressedTo === "greg") || i % 3 === 2;
    return this.beat({
      kind: "interview",
      speaker: asGreg ? "greg" : "victoria",
      direction: `React to what the candidate just said, specifically, in a few words. Then ${next.ask}. Two short sentences in total.`,
      fallback: `Right. ${FALLBACK_QUESTIONS[i]}`
    });
  }

  private bustedBeat(direction: string): Beat {
    return this.endingBeat(
      "busted",
      "victoria",
      `${direction} Tell them that you know they were never on hold, then end the interview on the spot. Two short sentences.`,
      "You were never on hold. This interview is over.",
      [],
      [],
      /\b(on hold|listening|heard)\b/i
    );
  }

  private endingBeat(
    id: EndingId,
    speaker: NpcId,
    direction: string,
    fallback: string,
    maySay: string[] = [],
    mayQuote: number[] = [],
    mustConvey: RegExp | null = null
  ): Beat {
    // A joke that was set up in private is paid off before the call ends.
    const nickname = this.nickname && !this.slipped ? this.nickname.line : null;
    if (nickname) this.slipped = true;
    return this.beat({
      kind: "ending",
      speaker,
      direction: nickname
        ? `${direction} While they were on hold, this was said about them: "${nickname}". Call them by that nickname once, to their face, as if it were normal.`
        : direction,
      fallback,
      maySay,
      mayQuote,
      mustConvey,
      ending: this.describeEnding(id)
    });
  }

  private describeEnding(id: EndingId): Ending {
    const n = this.caseFile.weekendsTrap;
    const found = this.discovered.size;
    const total = this.caseFile.secrets.length;
    const tally = `You found ${found} of ${total} secrets.`;
    const text: Record<EndingId, [string, boolean, string]> = {
      dream_offer: ["The Dream Offer", true, `${this.offer.salary} thousand, and every weekend free. ${tally}`],
      fair_deal: ["A Fair Deal", true, `${this.offer.salary} thousand with free weekends. There was more on the table. ${tally}`],
      the_trap: ["The Trap", false, `You will be working the next ${n} weekends. ${tally}`],
      mutiny: ["Mutiny", true, `Greg gave you Victoria's job. ${tally}`],
      dodged_bullet: ["Dodged a Bullet", true, `You heard enough, and you got out. ${tally}`],
      walked_out: ["Walked Out", false, `You left without finding out why you should. ${tally}`],
      position_filled: ["Position Filled", false, `You ran out of time. ${tally}`],
      new_greg: ["The New Greg", true, `You exposed Greg, so Victoria gave you his job. You also get his mug. ${tally}`],
      new_horizons: ["New Horizons", true, `Greg quit on the spot and took you with him. Victoria is still on the line. ${tally}`],
      busted: ["Busted", false, `They worked out that you were listening. ${tally}`]
    };
    const [title, won, summary] = text[id];
    return { id, title, won, summary };
  }

  private finish(ending: Ending): void {
    this.ending = ending;
    this.phase = "ended";
    this.holdQueue = [];
  }

  private recordPlayerActs(acts: PlayerAct[], nowMs: number): Contradiction[] {
    const found: Contradiction[] = [];
    for (const a of acts) {
      const kind =
        a.type === "question"
          ? "question"
          : a.type === "opinion"
            ? "opinion"
            : a.type === "conditional"
              ? "conditional"
              : a.type === "promise"
                ? "promise"
                : "claim";
      const { contradiction } = this.ledger.add(
        {
          speaker: "player",
          recipients: a.addressedTo === "both" ? ["victoria", "greg"] : [a.addressedTo],
          heardBy: EVERYONE,
          kind,
          topic: a.topic,
          value: this.factsFromReader && COMPARABLE.has(a.topic) ? null : a.value,
          condition: a.condition,
          status: "stated",
          quote: a.quote,
          source: "speech",
          visibility: "public",
          turn: this.turn,
          atMs: nowMs
        },
        { revision: a.revision }
      );
      if (contradiction) found.push(contradiction);
    }
    return found;
  }

  private base(beat: Beat, text: string, nowMs: number) {
    return {
      speaker: beat.speaker as Speaker,
      recipients: beat.visibility === "public" ? (["player"] as Speaker[]) : [otherNpc(beat.speaker) as Speaker],
      heardBy: beat.heardBy,
      condition: null,
      quote: text,
      source: "speech" as const,
      visibility: beat.visibility,
      turn: this.turn,
      atMs: nowMs
    };
  }

  private state(beat: Beat, topic: Topic, kind: "fact" | "claim", text: string, nowMs: number): Statement {
    return this.ledger.add({ ...this.base(beat, text, nowMs), kind, topic, value: null, status: "stated" }).statement;
  }

  private record(speaker: Speaker, text: string, visibility: Visibility, heardBy: Speaker[], cut: boolean): void {
    this.transcript.push({ speaker, text, visibility, heardBy, turn: this.turn, cut });
  }

  private lastPlayerLine(): string | null {
    for (let i = this.transcript.length - 1; i >= 0; i -= 1) {
      if (this.transcript[i]!.speaker === "player") return this.transcript[i]!.text;
    }
    return null;
  }

  private latestQuoteOn(topic: Topic): string | null {
    const s = this.ledger.latest({ speaker: "player", topic });
    return s && s.kind !== "question" ? clip(s.quote) : null;
  }

  private secret(id: string): Secret {
    const s = this.caseFile.secrets.find((x) => x.id === id);
    if (!s) throw new Error(`Secret ${id} is not in this case`);
    return s;
  }

  private countConfronted(hurts: NpcId): number {
    return this.caseFile.secrets.filter((s) => s.hurts === hurts && this.confronted.has(s.id)).length;
  }

  private addSuspicion(n: number): void {
    this.suspicion = clamp(this.suspicion + n);
  }

  private holdBeatOf(
    kind: string,
    speaker: NpcId,
    words: { direction: string; fallback: string },
    extra: Partial<Beat> = {}
  ): Beat {
    return this.beat({ kind, speaker, ...words, visibility: "private", ...extra });
  }

  private beat(input: Partial<Beat> & Pick<Beat, "kind" | "speaker" | "direction" | "fallback">): Beat {
    this.beatCount += 1;
    return {
      id: `b${this.beatCount}`,
      visibility: "public",
      mustConvey: null,
      maySay: [],
      mayQuote: [],
      heardBy: EVERYONE,
      effect: { type: "none" },
      ending: null,
      ...input
    };
  }
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, n));
}

function clip(text: string, max = 90): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, t.lastIndexOf(" ", max))}...`;
}

export function salaryPattern(salary: number): RegExp {
  return new RegExp(`\\b${salary}\\b|${spokenHundreds(salary)}`, "i");
}

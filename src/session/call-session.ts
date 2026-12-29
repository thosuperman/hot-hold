import { guardedSentences, withoutDelivery } from "../dialogue/guard.js";
import { readClosely, type FactReader } from "../dialogue/reader.js";
import { buildRequest, type LineWriter } from "../dialogue/writer.js";
import { Game, HARD_STOP_MS, SMALL_TALK, type Beat, type HeardLine } from "../engine/game.js";
import type { PlayerAct, VoiceId } from "../engine/types.js";
import type { Inbound, Interruptible, Outbound } from "./protocol.js";
import type { RunTelemetry } from "./telemetry.js";

export interface VoiceSettings {
  /**
   * "language": each voice is a <Language> element, chosen by the reply's `lang`.
   * "config": the voice is changed with a config message before each reply.
   * Both are documented. Live calls decide which one we keep.
   */
  mode: "language" | "config";
  ttsProvider: string;
  voices: Record<VoiceId, string>;
}

/** Language tags used only to pick a voice. All dialogue is English. */
export const VOICE_LANG: Record<VoiceId, string> = {
  narrator: "en-US",
  victoria: "en-GB",
  greg: "en-AU"
};

export interface Timings {
  silenceMs: number;
  returnDelayMs: number;
  firstSentenceTimeoutMs: number;
  /** Speech length estimate, used only if Twilio never reports the end of speech. */
  msPerChar: number;
  endMarginMs: number;
  hardStopMs: number;
  keyDebounceMs: number;
  /** How long to wait for the reason when audio stops early. */
  cutGraceMs: number;
  /** After our detector cut a line, how long to wait for real speech before picking the line up again. */
  resumeAfterMs: number;
  /** After the last word was reported as played, how long to wait for the end of speech. */
  playedMarginMs: number;
  /** The longest that small talk waits for the reader before it is spoken. */
  readerWaitMs: number;
}

export const DEFAULT_TIMINGS: Timings = {
  silenceMs: 8_000,
  returnDelayMs: 600,
  firstSentenceTimeoutMs: 2_500,
  msPerChar: 70,
  endMarginMs: 2_500,
  hardStopMs: HARD_STOP_MS,
  keyDebounceMs: 250,
  cutGraceMs: 300,
  resumeAfterMs: 1_200,
  playedMarginMs: 800,
  readerWaitMs: 900
};

export const INTRO =
  "Hot Hold. You're about to interview with two fictional A.I. characters. Press star to put them on hold. They'll think you're gone, but you'll hear everything. Press star again to come back.";

interface Speech {
  beat: Beat | null;
  voice: VoiceId;
  /** The words, without delivery directions. */
  sent: string;
  /** Exactly what was sent, and what Twilio says was played of it. */
  raw: string;
  played: string;
  allSent: boolean;
  firstSentAt: number | null;
  audioStartedAt: number | null;
  locked: boolean;
  abort: AbortController;
  timer: NodeJS.Timeout | null;
  onTextSent: (() => void) | null;
  done: (completed: boolean) => void;
}

const MAX_PREPARED = 4;
/** After this many cuts without speech the line is probably noisy, so we leave interruptions to Twilio. */
const MAX_EMPTY_CUTS = 2;

interface PreparedLine {
  key: string;
  text: Promise<string>;
  abort: AbortController;
}

export interface CallSessionOptions {
  game: Game;
  writer: LineWriter;
  /** Optional second reader for facts that the word rules miss. */
  reader?: FactReader;
  voices: VoiceSettings;
  telemetry: RunTelemetry;
  send: (message: Outbound) => void;
  /** A very short silent sound. Playing it stops the line being read. */
  silenceUrl?: string;
  onFinished?: () => void;
  timings?: Partial<Timings>;
}

/**
 * Runs one phone call over a single ConversationRelay connection.
 *
 * All voices share the connection, so there is one speaker at a time and one
 * owner of the floor: `generation`. Anything that takes the floor raises it, and
 * work started under an older generation stops before it can speak.
 */
/** What the player's own web page shows during the call. */
export type LiveView = ReturnType<Game["snapshot"]> & {
  /** The line being spoken, up to the last word that was played. */
  now: { speaker: VoiceId; text: string; private: boolean } | null;
  over: boolean;
};

export class CallSession {
  readonly game: Game;
  private readonly writer: LineWriter;
  private readonly reader: FactReader | undefined;
  private checkingClash = false;
  private readonly voices: VoiceSettings;
  private readonly telemetry: RunTelemetry;
  private readonly send: (message: Outbound) => void;
  private readonly onFinished: () => void;
  private readonly silenceUrl: string;
  private readonly t: Timings;

  private started = false;
  private closed = false;
  private generation = 0;
  private speech: Speech | null = null;
  private currentVoice: VoiceId | null = null;
  /** Lines written ahead, by key. Oldest first. */
  private readonly prepared = new Map<string, PreparedLine>();

  private silenceTimer: NodeJS.Timeout | null = null;
  private returnTimer: NodeJS.Timeout | null = null;
  private stopTimer: NodeJS.Timeout | null = null;
  private silences = 0;
  private resumeTimer: NodeJS.Timeout | null = null;
  private emptyCuts = 0;
  /** What the characters still have to say after the line being spoken. */
  private upcoming: Beat[] = [];

  private callerSpeaking = false;
  private speakerEventsSeen = false;
  /** Caller speech that began in hold and whose transcript has not arrived yet. */
  private holdSpeechPending = false;
  private dropUntil = 0;

  private lastKeyAt = 0;
  private keyAt: number | null = null;
  private promptAt: number | null = null;
  private quietFrom: number | null = null;
  private cutAt: number | null = null;
  private lastPrompt = "";
  /** Resolves when the reader has answered, or has taken too long. */
  private gate: Promise<unknown> | null = null;
  private bargeAt: number | null = null;
  private audioEndedAt: number | null = null;

  constructor(options: CallSessionOptions) {
    this.game = options.game;
    this.writer = options.writer;
    this.reader = options.reader;
    this.game.factsFromReader = this.reader !== undefined;
    this.voices = options.voices;
    this.telemetry = options.telemetry;
    this.send = options.send;
    this.onFinished = options.onFinished ?? (() => undefined);
    this.silenceUrl = options.silenceUrl ?? "";
    this.t = { ...DEFAULT_TIMINGS, ...options.timings };
  }

  handle(message: Inbound): void {
    if (this.closed) return;
    switch (message.type) {
      case "setup":
        this.start();
        break;
      case "prompt":
        if (message.last !== false) this.onPrompt(message.voicePrompt);
        break;
      case "dtmf":
        this.onKey(message.digit);
        break;
      case "interrupt":
        this.onInterrupt(message.utteranceUntilInterrupt);
        break;
      case "info":
        this.onInfo(message.name ?? "", message.value);
        break;
      case "error":
        this.telemetry.count("relayErrors");
        break;
    }
  }

  view(): LiveView {
    const s = this.speech;
    const heard = s && s.audioStartedAt !== null ? playedPart(withoutDelivery(s.raw), withoutDelivery(s.played)) : "";
    return {
      ...this.game.snapshot(),
      now: s && s.audioStartedAt !== null ? { speaker: s.voice, text: heard, private: s.beat?.visibility === "private" } : null,
      over: this.closed
    };
  }

  /** The caller hung up or the connection dropped. Safe to call twice. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.generation += 1;
    this.stopSpeech();
    for (const p of this.prepared.values()) p.abort.abort();
    for (const timer of [this.silenceTimer, this.returnTimer, this.stopTimer, this.resumeTimer]) if (timer) clearTimeout(timer);
  }

  /**
   * Our own detector heard the caller. Twilio stops a line only after it has
   * recognised a word, so we stop it ourselves and wait for the words.
   */
  onVoice(): void {
    const s = this.speech;
    if (this.closed || !this.silenceUrl || this.emptyCuts >= MAX_EMPTY_CUTS) return;
    // Counts from the moment the text is sent: Twilio reports the start of a line late, or not at all.
    if (!s?.beat || s.locked || s.firstSentAt === null || this.game.getPhase() !== "public") return;
    this.telemetry.count("voiceCuts");
    const { beat, voice } = s;
    const rest = unheardSentences(s.raw, s.played);
    const upcoming = this.upcoming;
    this.bargeAt = this.cutAt = Date.now();
    if (!s.allSent) this.sendText("", true, voice, false, beat);
    this.takeFloor();
    this.send({ type: "play", source: this.silenceUrl, loop: 1, interruptible: true, preemptible: true });
    this.resumeTimer = setTimeout(() => {
      // A cough or a door. Say the sentence again rather than leave a hole.
      if (this.closed || this.callerSpeaking || this.speech || this.game.getPhase() !== "public") return;
      this.emptyCuts += 1;
      this.telemetry.count("resumedLines");
      void this.run(async (gen) => {
        if (rest && !(await this.speak(once(rest), voice, gen, new AbortController(), beat, false))) return;
        await this.speakBeats(upcoming, gen);
      });
    }, this.t.resumeAfterMs);
  }

  // ---------------------------------------------------------------- inbound

  private start(): void {
    if (this.started) return;
    this.started = true;
    this.stopTimer = setTimeout(() => this.onHardStop(), this.t.hardStopMs);
    void this.run(async (gen) => {
      await this.speakPlain(INTRO, "narrator", gen);
      if (gen !== this.generation) return;
      await this.speakBeats([this.game.opening()], gen);
    });
    const opener = this.game.previewHoldOpener();
    if (opener) this.prepare(opener);
  }

  private onPrompt(raw: string): void {
    // Recognition writes "my weekends free" as "my weekend's free", which means the opposite.
    const text = raw.trim().replace(/\bweekend['’]s free\b/gi, "weekends free");
    if (text.length === 0) {
      if (!this.speech) this.armSilence();
      return;
    }
    if (this.game.getPhase() === "hold") {
      this.holdSpeechPending = false;
      this.telemetry.count("promptsDroppedInHold");
      return;
    }
    if (this.holdSpeechPending && Date.now() < this.dropUntil) {
      this.holdSpeechPending = false;
      this.telemetry.count("promptsDroppedAfterHold");
      return;
    }
    this.holdSpeechPending = false;
    if (this.speech?.locked || this.game.getEnding()) return;

    this.takeFloor();
    this.silences = 0;
    this.promptAt = Date.now();
    this.keyAt = null; // The reply answers the caller, not the key.
    const question = this.reader ? (this.game.isAwaitingConfirmation() ? null : this.game.lastPublicLine()) : undefined;
    const earlier = this.game.earlierClaims();
    const beats = this.game.onPlayer(text);
    // A pause can split one sentence in two. Recognition then starts the second half in lower case.
    // "Sorry." and "I misspoke." belong to whatever comes next.
    const goesOn = this.lastPrompt !== "" && (/^[a-z]/.test(text) || CORRECTING.test(this.lastPrompt));
    const whole = goesOn ? `${this.lastPrompt.replace(/[.,!?]+$/, "")} ${text}` : text;
    this.lastPrompt = whole;
    const reading = question === undefined ? null : this.readCloser(whole, question, earlier, beats);
    // Small talk waits briefly for the reader, so a missed meaning can still change the reply.
    this.gate = reading && (isSmallTalk(beats) || mayHideALie(text, beats)) ? this.waitFor(reading) : null;
    void this.run((gen) => this.speakBeats(beats, gen));
    const opener = this.game.previewHoldOpener();
    if (opener) this.prepare(opener);
  }

  /**
   * Reads the sentence again, more carefully, while the reply is being written.
   * If small talk turns out to mean something, a better reply replaces it before
   * anything is heard. A contradiction found too late is raised on the next turn.
   */
  private async readCloser(text: string, question: string | null, earlier: string[], beats: Beat[]): Promise<void> {
    const turn = this.game.currentTurn();
    const gen = this.generation;
    const startedAt = Date.now();
    let acts: PlayerAct[];
    try {
      const signal = AbortSignal.timeout(4_000);
      acts = await readClosely(this.reader!, this.game, { text, question, earlier, turn }, signal, () => (this.checkingClash = true));
      this.telemetry.time("factReadMs", Date.now() - startedAt);
      if (this.closed) return;
    } catch {
      this.telemetry.count("factReadFailures");
      return;
    }
    if (!(isSmallTalk(beats) || mayHideALie(text, beats)) || gen !== this.generation || !this.speech || this.speech.firstSentAt !== null) return;
    const accusation = this.game.callOutLate();
    const better = accusation ? [accusation] : isSmallTalk(beats) ? this.game.reconsider(text, acts, turn) : null;
    if (!better) return;
    this.telemetry.count("repliesReplaced");
    const promptAt = this.promptAt;
    this.takeFloor();
    this.promptAt = promptAt;
    void this.run((g) => this.speakBeats(better, g));
  }

  /** Waits for the reader, and a little longer if it may have caught a lie. */
  private async waitFor(reading: Promise<void>): Promise<void> {
    this.checkingClash = false;
    await Promise.race([reading, pause(this.t.readerWaitMs)]);
    if (this.checkingClash) await Promise.race([reading, pause(this.t.readerWaitMs * 0.7)]);
  }

  private onKey(digit: string): void {
    const now = Date.now();
    if (digit !== "*" || this.speech?.locked || this.game.getEnding() || now - this.lastKeyAt < this.t.keyDebounceMs) {
      this.telemetry.count("ignoredKeys");
      return;
    }
    this.lastKeyAt = now;

    if (this.speech && this.speech.beat === null) {
      // Star during the introduction skips it.
      this.takeFloor();
      void this.run((gen) => this.speakBeats([this.game.opening()], gen));
      return;
    }

    this.quietFrom = this.speech?.audioStartedAt ? now : null;
    this.takeFloor();
    this.keyAt = now;
    if (this.game.getPhase() === "public") this.enterHold();
    else this.leaveHold();
  }

  private onInterrupt(heard: string | undefined): void {
    if (!this.speech || this.speech.locked) return;
    // Twilio reports the interruption after the key press that caused it. By then
    // the next line is already being written, and it must not be stopped.
    if (Date.now() - this.lastKeyAt < 500) return;
    if (this.speakerEventsSeen && this.speech.audioStartedAt === null) return;
    this.takeFloor(heard);
    this.armSilence();
  }

  private onInfo(name: string, value: unknown): void {
    const on = value === "on" || value === true;
    if (name === "agentSpeaking") {
      this.speakerEventsSeen = true;
      if (on) this.onAudioStart();
      else this.onAudioEnd();
    } else if (name === "clientSpeaking") {
      this.callerSpeaking = on;
      if (!on) return;
      this.clearSilence();
      if (this.resumeTimer) clearTimeout(this.resumeTimer);
      if (this.returnTimer) clearTimeout(this.returnTimer);
      if (this.game.getPhase() === "hold") this.holdSpeechPending = true;
      else {
        // Fresh speech after coming back is always heard.
        this.holdSpeechPending = false;
        if (this.speech?.audioStartedAt) this.bargeAt = Date.now();
      }
    } else if (name === "tokensPlayed" && this.speech && typeof value === "string" && value !== this.silenceUrl) {
      // Reports for the previous line can arrive after the next one was sent.
      const s = this.speech;
      const expected = s.raw.slice(s.played.length).trimStart();
      // Reports for a line we cut stop within 0.1 s, so later ones are for the new line.
      const afterCut = this.cutAt !== null && s.firstSentAt !== null && Date.now() - this.cutAt > this.t.cutGraceMs;
      const ours = value.trim().length > 0 && (expected.startsWith(value.trim()) || afterCut);
      if (s.audioStartedAt !== null || ours) s.played += value;
      // After we cut a line, Twilio may not report that the next one started.
      if (s.audioStartedAt === null && ours) this.onAudioStart();
      if (s.allSent && s.played.trim().length >= s.raw.trim().length) {
        // Every word was played. Do not wait long for an "off" that may never come.
        if (s.timer) clearTimeout(s.timer);
        s.timer = setTimeout(() => this.completeSpeech(s), this.t.playedMarginMs);
      }
    } else if (name === "mediaPlaying" && on && this.bargeAt !== null) {
      this.telemetry.time("bargeInMs", Date.now() - this.bargeAt);
      this.bargeAt = null;
    }
  }

  private onAudioStart(): void {
    const now = Date.now();
    const s = this.speech;
    if (!s || s.firstSentAt === null) return;
    s.audioStartedAt ??= now;
    if (this.keyAt !== null) {
      this.telemetry.time(s.beat?.visibility === "private" ? "holdEnterAudioMs" : "holdReturnAudioMs", now - this.keyAt);
    }
    else if (this.promptAt !== null) this.telemetry.time("replyAudioMs", now - this.promptAt);
    else if (this.audioEndedAt !== null && s.beat?.visibility === "private") {
      this.telemetry.time("characterGapMs", now - this.audioEndedAt);
    }
    this.keyAt = this.promptAt = this.audioEndedAt = null;
  }

  private onAudioEnd(): void {
    const now = Date.now();
    if (this.quietFrom !== null) {
      this.telemetry.time("starToQuietMs", now - this.quietFrom);
      this.quietFrom = null;
    }
    if (this.bargeAt !== null) {
      this.telemetry.time("bargeInMs", now - this.bargeAt);
      this.bargeAt = null;
    }
    this.audioEndedAt = now;
    const s = this.speech;
    // An "off" for a line that never reported "on" belongs to the previous line.
    if (!s?.allSent || s.audioStartedAt === null) return;
    if (!this.stoppedEarly(s, now)) {
      this.completeSpeech(s);
      return;
    }
    // Audio can stop before the key press or interruption that caused it arrives.
    // Wait briefly, so that a line that was cut is not counted as heard.
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => this.completeSpeech(s), this.t.cutGraceMs);
  }

  private stoppedEarly(s: Speech, now: number): boolean {
    if (s.played.length > 0) return s.played.trim().length < s.raw.trim().length * 0.95;
    return now - (s.audioStartedAt ?? now) < s.sent.length * this.t.msPerChar * 0.5;
  }

  private onHardStop(): void {
    if (this.speech?.locked || this.game.getEnding()) return;
    this.takeFloor();
    if (this.game.getPhase() === "hold") this.returnToPublic();
    const beat = this.game.onTimeUp();
    if (beat) void this.run((gen) => this.speakBeats([beat], gen));
  }

  // -------------------------------------------------------------- fake hold

  private enterHold(): void {
    this.telemetry.count("holdEntries");
    this.game.startHold();
    this.holdSpeechPending = this.callerSpeaking;
    this.send({
      type: "config",
      session: { interruptible: "dtmf", reportInputDuringAgentSpeech: "dtmf" }
    });
    void this.run((gen) => this.runHold(gen));
    this.prepare(this.game.onReturn());
  }

  private async runHold(gen: number): Promise<void> {
    let beat = this.game.nextHoldBeat();
    while (beat) {
      if (beat.effect.type === "return_from_hold") {
        this.returnToPublic();
        await this.speakBeats([beat], gen);
        return;
      }
      // Write the next line while this one plays, so the characters do not pause to think.
      const playing = beat;
      const speaking = this.speakBeat(playing, gen);
      const next = this.game.nextHoldBeat();
      const line = this.speech;
      if (next && line) line.onTextSent = () => this.prepare(next, playing, line.sent);
      if (!(await speaking)) return;
      beat = next;
    }
  }

  private leaveHold(): void {
    this.returnToPublic();
    const opener = this.game.previewHoldOpener();
    if (opener) this.prepare(opener);
    this.returnTimer = setTimeout(() => {
      if (this.closed || this.callerSpeaking || this.speech || this.game.getPhase() !== "public") return;
      void this.run((gen) => this.speakBeats([this.game.onReturn()], gen));
    }, this.t.returnDelayMs);
  }

  private returnToPublic(): void {
    this.telemetry.count("holdExits");
    this.game.endHold();
    this.dropUntil = Date.now() + 3_000;
    this.send({ type: "config", session: { interruptible: "any", reportInputDuringAgentSpeech: "any" } });
  }

  // --------------------------------------------------------------- speaking

  private run(task: (gen: number) => Promise<void>): Promise<void> {
    const gen = this.generation;
    return task(gen).then(
      () => {
        if (!this.closed && gen === this.generation) this.armSilence();
      },
      () => this.telemetry.count("relayErrors")
    );
  }

  private takeFloor(heard?: string): void {
    this.generation += 1;
    this.clearSilence();
    if (this.returnTimer) clearTimeout(this.returnTimer);
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.stopSpeech(heard);
  }

  private async speakBeats(beats: Beat[], gen: number): Promise<void> {
    for (const [i, beat] of beats.entries()) {
      if (gen !== this.generation) return;
      this.upcoming = beats.slice(i + 1);
      if (!(await this.speakBeat(beat, gen))) return;
      const ending = this.game.getEnding();
      if (ending) {
        await this.speakPlain(`${ending.title}. ${ending.summary} Call again. It's never the same twice.`, "narrator", gen, true);
        if (gen === this.generation) this.finish();
        return;
      }
    }
  }

  private async speakBeat(beat: Beat, gen: number): Promise<boolean> {
    const abort = new AbortController();
    const source = this.takePrepared(beat) ?? this.writer.write(buildRequest(this.game, beat), abort.signal);
    const sentences = guardedSentences(
      this.game,
      beat,
      source,
      {
        onBlocked: (reason) =>
          this.telemetry.count(
            reason === "secret" ? "blockedSecret" : reason === "salary" ? "blockedSalary" : "blockedCommitment"
          ),
        onFallback: () => {
          if (gen === this.generation) this.telemetry.count("fallbackLines");
        }
      },
      this.t.firstSentenceTimeoutMs
    );
    return this.speak(sentences, beat.speaker, gen, abort, beat, beat.ending !== null);
  }

  private speakPlain(text: string, voice: VoiceId, gen: number, locked = false): Promise<boolean> {
    return this.speak(once(text), voice, gen, new AbortController(), null, locked);
  }

  /** Resolves true if the whole line was played, false if it was cut. */
  private async speak(
    sentences: AsyncIterable<string>,
    voice: VoiceId,
    gen: number,
    abort: AbortController,
    beat: Beat | null,
    locked: boolean
  ): Promise<boolean> {
    let resolve!: (completed: boolean) => void;
    const finished = new Promise<boolean>((r) => (resolve = r));
    const s: Speech = {
      beat,
      voice,
      sent: "",
      raw: "",
      played: "",
      allSent: false,
      firstSentAt: null,
      audioStartedAt: null,
      locked,
      abort,
      timer: null,
      onTextSent: null,
      done: resolve
    };
    this.speech = s;

    for await (const sentence of sentences) {
      if (s.firstSentAt === null && beat && this.gate) {
        await this.gate;
        this.gate = null;
      }
      if (gen !== this.generation || this.closed) return false;
      if (s.firstSentAt === null) {
        s.firstSentAt = Date.now();
        this.telemetry.count("lines");
        this.selectVoice(voice);
        if (this.keyAt !== null) this.telemetry.time("holdSwitchServerMs", s.firstSentAt - this.keyAt);
        else if (this.promptAt !== null) this.telemetry.time("replyServerMs", s.firstSentAt - this.promptAt);
      }
      const words = withoutDelivery(sentence);
      const line = `${this.expressive(voice) ? sentence : words} `;
      s.sent += `${words} `;
      s.raw += line;
      this.sendText(line, false, voice, locked, beat);
    }
    if (gen !== this.generation || this.closed) return false;
    this.sendText("", true, voice, locked, beat);
    s.allSent = true;
    s.onTextSent?.();

    s.timer = setTimeout(() => {
      this.telemetry.count("speechEndEstimated");
      this.completeSpeech(s);
    }, s.sent.length * this.t.msPerChar + this.t.endMarginMs);
    return finished;
  }

  private sendText(token: string, last: boolean, voice: VoiceId, locked: boolean, beat: Beat | null): void {
    const inHold = beat?.visibility === "private";
    const interruptible: Interruptible = locked ? "none" : inHold ? "dtmf" : "any";
    this.send({
      type: "text",
      token,
      last,
      interruptible,
      preemptible: !locked,
      ...(this.voices.mode === "language" ? { lang: VOICE_LANG[voice] } : {})
    });
  }

  /** Only the v3 and v4 voices act out directions. Older ones would read them aloud. */
  private expressive(voice: VoiceId): boolean {
    return /-v[34]/.test(this.voices.voices[voice]);
  }

  private selectVoice(voice: VoiceId): void {
    if (this.voices.mode !== "config" || this.currentVoice === voice) return;
    this.currentVoice = voice;
    this.send({
      type: "config",
      language: { voice: this.voices.voices[voice], ttsProvider: this.voices.ttsProvider }
    });
  }

  private completeSpeech(s: Speech): void {
    if (this.speech !== s) return;
    this.speech = null;
    if (s.timer) clearTimeout(s.timer);
    if (s.beat) this.game.onSpoken(s.beat, s.sent, true);
    s.done(true);
  }

  private stopSpeech(heard?: string): void {
    const s = this.speech;
    if (!s) return;
    this.speech = null;
    if (s.timer) clearTimeout(s.timer);
    s.abort.abort();
    if (s.beat && s.firstSentAt !== null) this.game.onSpoken(s.beat, this.heardPart(s, heard), false);
    s.done(false);
  }

  /** What the caller can have heard of a line that was cut. Prefers what Twilio reports. */
  private heardPart(s: Speech, reported?: string): string {
    if (reported !== undefined && reported.trim().length > 0) return withoutDelivery(reported);
    const played = playedPart(withoutDelivery(s.raw), withoutDelivery(s.played));
    if (played) return played;
    if (s.audioStartedAt === null) return "";
    const chars = Math.floor((Date.now() - s.audioStartedAt) / this.t.msPerChar);
    if (chars >= s.sent.length) return s.sent;
    return s.sent.slice(0, Math.max(0, s.sent.lastIndexOf(" ", chars)));
  }

  // -------------------------------------------------------------- lookahead

  private prepare(beat: Beat, speaking?: Beat, spokenText = ""): void {
    const key = lineKey(beat);
    if (this.prepared.has(key)) return;
    if (this.prepared.size >= MAX_PREPARED) {
      const oldest = this.prepared.values().next().value!;
      this.prepared.delete(oldest.key);
      oldest.abort.abort();
    }
    const abort = new AbortController();
    const pending: HeardLine[] = speaking
      ? [
          {
            speaker: speaking.speaker,
            text: spokenText,
            visibility: speaking.visibility,
            heardBy: speaking.heardBy,
            turn: 0,
            cut: false
          }
        ]
      : [];
    const text = collect(this.writer.write(buildRequest(this.game, beat, pending), abort.signal));
    text.catch(() => undefined);
    this.prepared.set(key, { key, text, abort });
  }

  private takePrepared(beat: Beat): AsyncIterable<string> | null {
    const p = this.prepared.get(lineKey(beat));
    if (!p) return null;
    this.prepared.delete(p.key);
    return (async function* () {
      yield await p.text;
    })();
  }

  // ---------------------------------------------------------------- silence

  private armSilence(): void {
    this.clearSilence();
    if (this.closed || this.game.getPhase() !== "public" || this.game.getEnding()) return;
    this.silenceTimer = setTimeout(() => {
      if (this.callerSpeaking || this.speech) return;
      this.silences += 1;
      const beat = this.silences > 3 ? this.game.onTimeUp() : this.game.onSilence(this.silences);
      if (beat) {
        this.takeFloor();
        void this.run((gen) => this.speakBeats([beat], gen));
      }
    }, this.t.silenceMs);
  }

  private clearSilence(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
  }

  private finish(): void {
    this.send({ type: "end", handoffData: JSON.stringify({ ending: this.game.getEnding()?.id ?? null }) });
    this.close();
    this.onFinished();
  }
}

/** Words that only announce a correction. "I can't move. Sorry." is not one. */
const CORRECTING = /^(\W*(sorry|wait|no|actually|i misspoke|scratch that|correction|i mean|let me rephrase( that)?)\b)+\W*$/i;

function isSmallTalk(beats: Beat[]): boolean {
  return beats.length === 1 && SMALL_TALK.has(beats[0]!.kind);
}

/** "I never work weekends" is a demand and a claim. Being caught out matters more than the answer. */
function mayHideALie(text: string, beats: Beat[]): boolean {
  return beats.length === 1 && ["offer", "dodge", "refuse"].includes(beats[0]!.kind) && /weekend/i.test(text) && !text.trim().endsWith("?");
}

function pause(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function lineKey(beat: Beat): string {
  return `${beat.speaker}|${beat.direction}`;
}

async function* once(text: string): AsyncGenerator<string> {
  yield text;
}

/** The line up to the last word played. Reports can begin with the tail of an earlier line, so match by the end. */
export function playedPart(line: string, played: string): string {
  const p = played.trim();
  if (line.startsWith(p)) return p;
  for (let from = 0; from < p.length; from += 1) {
    const at = p.length - from > 3 ? line.indexOf(p.slice(from)) : -1;
    if (at === 0) return p.slice(from).trim();
  }
  return "";
}

/** The rest of a line, from the start of the sentence in which it was cut. */
export function unheardSentences(raw: string, played: string): string {
  let start = 0;
  for (const m of raw.matchAll(/[.!?]+\s+/g)) if (m.index + m[0].trimEnd().length <= played.trimEnd().length) start = m.index + m[0].length;
  return raw.slice(start).trim();
}

async function collect(source: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const part of source) out += part;
  return out;
}

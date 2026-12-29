import WebSocket from "ws";
import type { VoiceId } from "../engine/types.js";
import { VOICE_LANG } from "../session/call-session.js";
import type { Outbound } from "../session/protocol.js";

/**
 * Stands in for Twilio ConversationRelay: opens the WebSocket, "plays" text at a
 * set speed and reports events. It checks our logic. It says nothing about real
 * audio, real speech recognition or real network delay.
 */
export interface FakeRelayOptions {
  baseUrl: string;
  msPerChar?: number;
  callSid?: string;
  from?: string;
  /** Extra values that a browser call passes along. */
  params?: Record<string, string>;
  /** Leave out speaker events, to exercise the estimate. */
  speakerEvents?: boolean;
  onLine?: (line: SpokenLine) => void;
}

export interface SpokenLine {
  voice: VoiceId;
  text: string;
  cut: boolean;
}

const VOICE_BY_LANG = Object.fromEntries(Object.entries(VOICE_LANG).map(([id, lang]) => [lang, id])) as Record<string, VoiceId>;

export class FakeRelay {
  readonly lines: SpokenLine[] = [];
  readonly received: Outbound[] = [];
  readonly callSid: string;
  ended = false;
  closed = false;
  private ws!: WebSocket;
  private reply: { voice: VoiceId; text: string; played: number; last: boolean; on: boolean; interruptible: string } | null = null;
  private unreported = false;
  private timer: NodeJS.Timeout | null = null;
  private waiters: Array<() => void> = [];

  constructor(private readonly o: FakeRelayOptions) {
    this.callSid = o.callSid ?? `CA${Math.random().toString(16).slice(2)}`;
  }

  async connect(): Promise<string> {
    const res = await fetch(`${this.o.baseUrl}/webhooks/voice`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallSid: this.callSid, From: this.o.from ?? "+15005550006", ...this.o.params })
    });
    const twiml = await res.text();
    const url = /<ConversationRelay[^>]* url="([^"]+)"/.exec(twiml)?.[1];
    if (!url) throw new Error(`No relay in TwiML: ${twiml}`);
    this.ws = new WebSocket(url);
    this.ws.on("message", (raw) => this.onMessage(JSON.parse(raw.toString()) as Outbound));
    this.ws.on("close", () => {
      this.closed = true;
      if (this.timer) clearInterval(this.timer);
      this.notify();
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", resolve);
      this.ws.once("error", reject);
    });
    this.send({ type: "setup", sessionId: "VX0", callSid: this.callSid });
    this.timer = setInterval(() => this.tick(), 5);
    return twiml;
  }

  /** A complete caller sentence, with the events a real call produces around it. */
  say(text: string): void {
    this.info("clientSpeaking", "on");
    if (this.reply && ["any", "speech"].includes(this.reply.interruptible)) this.cut(true);
    this.info("clientSpeaking", "off");
    this.send({ type: "prompt", voicePrompt: text, lang: "en-US", last: true });
  }

  /** The start of speech, before any word is recognised. */
  startSpeaking(): void {
    this.info("clientSpeaking", "on");
  }

  press(digit = "*"): void {
    // Order seen on a real call: key, end of speech, interrupt.
    this.send({ type: "dtmf", digit });
    const r = this.reply;
    if (!r || !["any", "dtmf"].includes(r.interruptible)) return;
    const heard = r.text.slice(0, r.played);
    this.cut(false);
    this.send({ type: "interrupt", utteranceUntilInterrupt: heard, durationUntilInterruptMs: 0 });
  }

  raw(message: unknown): void {
    this.ws.send(typeof message === "string" ? message : JSON.stringify(message));
  }

  hangUp(): void {
    this.ws.close();
  }

  speaking(): boolean {
    return this.reply !== null;
  }

  async until(test: () => boolean, label = "condition", timeoutMs = 5_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (!test()) {
      const left = end - Date.now();
      if (left <= 0) throw new Error(`Timed out waiting for ${label}. Heard: ${JSON.stringify(this.lines)}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(left, 20));
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  private onMessage(m: Outbound): void {
    this.received.push(m);
    if (m.type === "end") {
      this.ended = true;
      this.ws.close();
    } else if (m.type === "play") {
      // Seen on real calls: no "off" for the line that was cut, and no "on" for the next one.
      if (this.reply) this.reply.on = false;
      this.cut(false);
      this.unreported = true;
    } else if (m.type === "text") {
      if (!this.reply || this.reply.last) {
        if (this.reply) this.cut(false); // Preempted by a new reply.
        this.reply = {
          voice: VOICE_BY_LANG[m.lang ?? ""] ?? "narrator",
          text: "",
          played: 0,
          last: false,
          on: false,
          interruptible: m.interruptible ?? "any"
        };
      }
      this.reply.text += m.token;
      this.reply.last = m.last;
    }
    this.notify();
  }

  private tick(): void {
    const r = this.reply;
    if (!r || (r.text.length === 0 && !r.last)) return;
    if (!r.on) {
      r.on = true;
      if (!this.unreported) this.info("agentSpeaking", "on");
      this.unreported = false;
    }
    const step = Math.max(1, Math.round(5 / (this.o.msPerChar ?? 0.5)));
    const next = Math.min(r.text.length, r.played + step);
    if (next > r.played) this.info("tokensPlayed", r.text.slice(r.played, next));
    r.played = next;
    if (r.last && r.played >= r.text.length) this.endReply(false);
  }

  private cut(byVoice: boolean): void {
    const r = this.reply;
    if (!r) return;
    const heard = r.text.slice(0, r.played);
    if (byVoice) this.send({ type: "interrupt", utteranceUntilInterrupt: heard, durationUntilInterruptMs: 0 });
    this.endReply(true);
  }

  private endReply(cut: boolean): void {
    const r = this.reply;
    if (!r) return;
    this.reply = null;
    const line = { voice: r.voice, text: (cut ? r.text.slice(0, r.played) : r.text).trim(), cut };
    this.lines.push(line);
    this.o.onLine?.(line);
    if (r.on) this.info("agentSpeaking", "off");
    this.notify();
  }

  private info(name: string, value: string): void {
    if (this.o.speakerEvents === false) return;
    this.send({ type: "info", name, value });
  }

  private send(message: unknown): void {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(message));
  }

  private notify(): void {
    for (const w of this.waiters.splice(0)) w();
  }
}

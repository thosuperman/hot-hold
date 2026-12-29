import type { Inbound, Outbound } from "./protocol.js";

const LINE =
  "This is a timing check, so I will keep reading without a break until you stop me. " +
  "The quick brown fox jumps over the lazy dog and then it runs all the way down to the river and back again " +
  "because nobody told it to rest and it would really like to finish this very long sentence before dinner time comes around. ";

/**
 * Reads one fixed line again and again, for test calls that time how fast a
 * caller can cut in. It has no game and no AI, so only Twilio's delay is measured.
 */
export class ProbeSession {
  private timer: NodeJS.Timeout | null = null;
  private trial = 0;
  private sentAt = 0;

  constructor(
    private readonly send: (message: Outbound) => void,
    private readonly silenceUrl: string,
    private readonly cut: string,
    /** Set for calls that compare voices: returns the message to send for trial n. */
    private readonly compare?: { next: (n: number) => { label: string; message: Outbound } | null; record: (label: string, ms: number) => void }
  ) {}

  handle(message: Inbound): void {
    if (this.compare) return this.compareVoices(message);
    if (message.type === "setup") this.speak();
    if (message.type === "interrupt") this.speakAfter(2_500);
    if (message.type === "info" && message.name === "agentSpeaking" && message.value === "off") this.speakAfter(2_500);
  }

  /** Our own detector heard the caller. A new message replaces the one being read. */
  onVoice(): void {
    this.speakAfter(5_000);
    if (this.cut === "play") this.send({ type: "play", source: this.silenceUrl, loop: 1, interruptible: true, preemptible: true });
    else this.send({ type: "text", token: ".", last: true, interruptible: "any", preemptible: true });
  }

  private label = "";

  private compareVoices(message: Inbound): void {
    const started =
      message.type === "info" && (message.name === "agentSpeaking" || message.name === "mediaPlaying") && message.value === "on";
    if (started && this.sentAt > 0) {
      this.compare!.record(this.label, Date.now() - this.sentAt);
      this.sentAt = 0;
      this.close();
      this.timer = setTimeout(() => this.sendTrial(), 4_500);
    }
    if (message.type === "setup") this.timer = setTimeout(() => this.sendTrial(), 1_000);
  }

  private sendTrial(): void {
    const trial = this.compare!.next(this.trial++);
    if (!trial) return this.send({ type: "end" });
    this.label = trial.label;
    this.sentAt = Date.now();
    this.send(trial.message);
    this.timer = setTimeout(() => {
      this.compare!.record(`${this.label} no start`, -1);
      this.sentAt = 0;
      this.sendTrial();
    }, 9_000);
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  private speakAfter(ms: number): void {
    this.close();
    this.timer = setTimeout(() => this.speak(), ms);
  }

  private speak(): void {
    this.send({ type: "text", token: LINE, last: true, interruptible: "any", preemptible: true });
  }
}

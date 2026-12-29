/** Decodes one 8-bit mu-law sample to a value between -1 and 1. */
function decode(u: number): number {
  const v = ~u & 0xff;
  const magnitude = (((v & 0x0f) << 3) + 0x84) << ((v & 0x70) >> 4);
  return ((v & 0x80 ? 0x84 - magnitude : magnitude - 0x84) / 32768);
}
const TABLE = Float32Array.from({ length: 256 }, (_, i) => decode(i));

const FRAME = 160; // 20 ms at 8 kHz
const WINDOW = 6;
const NEEDED = 5;
const QUIET_FRAMES = 20;
const ABOVE_NOISE_DB = 14;
const MINIMUM_DB = -42;

/**
 * Notices that a caller starts to speak, about 100 ms after the first sound.
 * It compares each 20 ms of audio with the line's own background noise, so it
 * does not wait for a word to be recognised.
 */
export class VoiceDetector {
  private noiseDb = -60;
  private recent: boolean[] = [];
  private quiet = QUIET_FRAMES;
  private active = false;
  private rest = Buffer.alloc(0);

  /** Feeds mu-law audio. True once at the start of each stretch of speech. */
  push(audio: Buffer): boolean {
    let started = false;
    const all = Buffer.concat([this.rest, audio]);
    let at = 0;
    for (; at + FRAME <= all.length; at += FRAME) started = this.frame(all.subarray(at, at + FRAME)) || started;
    this.rest = Buffer.from(all.subarray(at));
    return started;
  }

  private frame(samples: Buffer): boolean {
    let sum = 0;
    for (const s of samples) sum += TABLE[s]! ** 2;
    const db = 10 * Math.log10(sum / FRAME + 1e-9);
    const loud = db > Math.max(MINIMUM_DB, this.noiseDb + ABOVE_NOISE_DB);
    // Falls quickly to a quieter background, rises slowly to a louder one.
    this.noiseDb += (db - this.noiseDb) * (db < this.noiseDb ? 0.2 : loud ? 0.004 : 0.03);

    this.recent = [...this.recent.slice(-(WINDOW - 1)), loud];
    if (this.active) {
      this.quiet = loud ? 0 : this.quiet + 1;
      if (this.quiet >= QUIET_FRAMES) this.active = false;
      return false;
    }
    if (this.recent.filter(Boolean).length < NEEDED) return false;
    this.active = true;
    this.quiet = 0;
    return true;
  }
}

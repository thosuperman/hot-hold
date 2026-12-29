import { describe, expect, it } from "vitest";
import { unheardSentences } from "../src/session/call-session.js";
import { VoiceDetector } from "../src/session/voice-detector.js";

/** Encodes a sine wave as mu-law, 8 kHz. */
function tone(ms: number, level: number): Buffer {
  return Buffer.from(
    Array.from({ length: ms * 8 }, (_, i) => {
      const pcm = Math.round(Math.sin((i * 2 * Math.PI * 200) / 8000) * level * 32767);
      const sign = pcm < 0 ? 0x80 : 0;
      const v = Math.min(Math.abs(pcm), 32635) + 0x84;
      let exp = 7;
      for (let mask = 0x4000; exp > 0 && !(v & mask); mask >>= 1) exp -= 1;
      return ~(sign | (exp << 4) | ((v >> (exp + 3)) & 0x0f)) & 0xff;
    })
  );
}

/** Milliseconds of audio until the detector fires, or null. */
function firesAt(d: VoiceDetector, audio: Buffer): number | null {
  for (let i = 0; i < audio.length; i += 160) if (d.push(audio.subarray(i, i + 160))) return i / 8 + 20;
  return null;
}

describe("voice detector", () => {
  it("notices speech within 120 ms", () => {
    const d = new VoiceDetector();
    expect(firesAt(d, tone(1000, 0.001))).toBeNull();
    expect(firesAt(d, tone(400, 0.2))).toBeLessThanOrEqual(120);
  });

  it("ignores a short click and a steady hum", () => {
    const d = new VoiceDetector();
    expect(firesAt(d, tone(1000, 0.004))).toBeNull();
    expect(firesAt(d, Buffer.concat([tone(40, 0.5), tone(500, 0.004)]))).toBeNull();
  });

  it("fires once for each stretch of speech", () => {
    const d = new VoiceDetector();
    const parts = [tone(500, 0.001), tone(600, 0.2), tone(600, 0.001), tone(600, 0.2)];
    expect(parts.map((p) => firesAt(d, p) !== null)).toEqual([false, true, false, true]);
  });
});

describe("picking a line up again", () => {
  it("starts from the sentence that was cut", () => {
    expect(unheardSentences("Hello there. How are you? Good. ", "Hello there. How a")).toBe("How are you? Good.");
    expect(unheardSentences("Hello there. How are you? ", "Hel")).toBe("Hello there. How are you?");
    expect(unheardSentences("Hello there. ", "Hello there. ")).toBe("");
  });
});

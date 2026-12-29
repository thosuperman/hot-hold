import crypto from "node:crypto";
import { Readable } from "node:stream";
import type { Response } from "express";

/** How the audio is handed to Twilio. WAV is made in full first, MP3 is passed on as it arrives. */
export type LineFormat = "wav" | "mp3";

/**
 * Speaks lines with Deepgram Aura-2. ConversationRelay has no Deepgram voices, so
 * each sentence becomes an audio address that Twilio is told to play. The request
 * to Deepgram starts when the address is made, before Twilio asks for it.
 */
export class DeepgramVoice {
  private readonly lines = new Map<string, { format: LineFormat; response: Promise<globalThis.Response>; startedAt: number }>();
  readonly timings: Array<{ format: LineFormat; chars: number; headersMs: number }> = [];

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string
  ) {}

  get ready(): boolean {
    return this.apiKey !== "";
  }

  urlFor(text: string, model: string, format: LineFormat): string {
    const id = crypto.randomBytes(18).toString("base64url");
    const query = new URLSearchParams(
      format === "wav"
        ? { model, encoding: "mulaw", sample_rate: "8000", container: "wav" }
        : { model, encoding: "mp3", bit_rate: "48000" }
    );
    const startedAt = Date.now();
    const response = fetch(`https://api.deepgram.com/v1/speak?${query}`, {
      method: "POST",
      headers: { authorization: `Token ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(8_000)
    });
    response.then(
      () => this.timings.push({ format, chars: text.length, headersMs: Date.now() - startedAt }),
      () => undefined
    );
    this.lines.set(id, { format, response, startedAt });
    setTimeout(() => this.lines.delete(id), 60_000).unref();
    return `${this.baseUrl}/audio/line/${id}.${format}`;
  }

  async serve(id: string, res: Response): Promise<void> {
    const line = this.lines.get(id);
    if (!line) {
      res.sendStatus(404);
      return;
    }
    try {
      const upstream = await line.response;
      if (!upstream.ok || !upstream.body) throw new Error(`Deepgram answered ${upstream.status}`);
      res.type(line.format === "wav" ? "audio/wav" : "audio/mpeg").set("cache-control", "no-store");
      if (line.format === "wav") {
        const audio = Buffer.from(await upstream.arrayBuffer());
        // The size is unknown while streaming, so the header has to be corrected.
        audio.writeUInt32LE(audio.length - 8, 4);
        const data = audio.indexOf("data");
        if (data > 0) audio.writeUInt32LE(audio.length - data - 8, data + 4);
        res.send(audio);
      } else {
        Readable.fromWeb(upstream.body as never).pipe(res);
      }
    } catch {
      if (!res.headersSent) res.sendStatus(502);
    } finally {
      this.lines.delete(id);
    }
  }
}

/** Speech recognition setups that test calls can compare. */
export interface SpeechOptions {
  provider: string;
  model?: string;
  /** How sure Flux must be that the caller has finished, 0.5 to 0.9. */
  endOfTurn?: number;
}

export const SPEECH_OPTIONS: Record<string, SpeechOptions> = {
  nova3: { provider: "deepgram", model: "nova-3-general" },
  nova2: { provider: "deepgram", model: "nova-2-general" },
  flux: { provider: "deepgram", model: "flux" },
  flux7: { provider: "deepgram", model: "flux", endOfTurn: 0.7 },
  flux6: { provider: "deepgram", model: "flux", endOfTurn: 0.6 },
  flux5: { provider: "deepgram", model: "flux", endOfTurn: 0.5 },
  google: { provider: "google", model: "telephony" }
};

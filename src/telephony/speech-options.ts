/** Speech recognition setups that test calls can compare. */
export interface SpeechOptions {
  provider: string;
  model?: string;
}

export const SPEECH_OPTIONS: Record<string, SpeechOptions> = {
  nova3: { provider: "deepgram", model: "nova-3-general" },
  nova2: { provider: "deepgram", model: "nova-2-general" },
  flux: { provider: "deepgram", model: "flux" },
  google: { provider: "google", model: "telephony" }
};

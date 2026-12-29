import { z } from "zod";

const booleanString = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === "boolean") return val;
    return val.toLowerCase() === "true" || val === "1";
  });

const DEFAULT_WS_SECRET = "dev-hot-hold-ws-secret-change-me";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(0).default(3000),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
  WS_AUTH_SECRET: z.string().min(8).default(DEFAULT_WS_SECRET),

  TWILIO_ACCOUNT_SID: z.string().default(""),
  TWILIO_AUTH_TOKEN: z.string().default(""),
  TWILIO_API_KEY: z.string().default(""),
  TWILIO_API_SECRET: z.string().default(""),
  TWILIO_TWIML_APP_SID: z.string().default(""),
  TWILIO_PHONE_NUMBER: z.string().default(""),

  VALIDATE_TWILIO_SIGNATURE: booleanString.default(true),
  AUDIO_ROUTING_MODE: z
    .enum(["single-relay", "conference", "media-streams-fallback"])
    .default("single-relay"),
  HOLD_CHIME_URL: z.string().default(""),

  REDIS_URL: z.string().default(""),

  CONVERSATION_RELAY_STT_PROVIDER: z.string().default("deepgram"),
  /** Empty uses the provider's default model. */
  CONVERSATION_RELAY_STT_MODEL: z.string().default("flux"),
  /** Flux only: how sure it must be that the caller has finished. Lower answers sooner. */
  FLUX_END_OF_TURN: z.coerce.number().min(0.5).max(0.9).default(0.6),
  CONVERSATION_RELAY_TTS_PROVIDER: z.string().default("ElevenLabs"),
  NPC_A_VOICE: z.string().default("NbkKnEAZ7Bqw4EAkVEaz-v4-0.4_0.8"),
  NPC_B_VOICE: z.string().default("DYkrAHD8iwork3YSUBbs-v4-0.4_0.8"),

  /** Listens to the caller's audio directly, to stop the characters sooner when the caller speaks. */
  FAST_BARGE_IN: booleanString.default(false),
  VOICE_SWITCH: z.enum(["language", "config"]).default("language"),
  NARRATOR_VOICE: z.string().default("MFZUKuGQUsGJPQjTS4wC-v4-0.5_0.8"),

  LLM_PROVIDER: z.enum(["scripted-poc", "anthropic"]).default("scripted-poc"),
  LLM_MODEL: z.string().default("claude-haiku-5-5"),
  ANTHROPIC_API_KEY: z.string().default(""),

  AI_LEG_STAGGER_MS: z.coerce.number().int().min(0).default(1100),
  MAX_CONCURRENT_SESSIONS: z.coerce.number().int().positive().default(2),
  MAX_CALLS_PER_CALLER_PER_HOUR: z.coerce.number().int().positive().default(10),
  LOG_TRANSCRIPTS: booleanString.default(false),
  RUN_REPORT_DIR: z.string().default("poc-runs"),
  /** Opens the browser test-call page at /test. Empty keeps it closed. */
  TEST_CALL_CODE: z.string().refine((v) => v === "" || v.length >= 12, "use at least 12 characters").default(""),
  POC_API_ENABLED: booleanString.default(false),
  MAX_CALL_DURATION_SECONDS: z.coerce.number().int().positive().default(360),
  DEEPGRAM_API_KEY: z.string().default(""),
  DAILY_SPEND_CAP_USD: z.coerce.number().positive().default(25),
  ESTIMATED_COST_PER_MIN_PSTN_USD: z.coerce.number().positive().default(0.0835),
  ESTIMATED_COST_PER_MIN_WEBRTC_USD: z.coerce.number().positive().default(0.079),

  MAX_HOLD_TURNS: z.coerce.number().int().min(1).max(10).default(5),
  HOLD_SAFETY_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30000),
  INTER_NPC_PAUSE_MS: z.coerce.number().int().min(0).default(700),
  SPEAKER_FALLBACK_TIMEOUT_MS: z.coerce.number().int().min(500).default(8000)
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const config = envSchema.parse({
    ...env,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY || env.CLAUDE_API_KEY
  });
  if (config.LLM_PROVIDER === "anthropic" && config.NODE_ENV === "production" && !config.ANTHROPIC_API_KEY) {
    throw new Error("LLM_PROVIDER=anthropic needs ANTHROPIC_API_KEY (or CLAUDE_API_KEY)");
  }
  if (config.NODE_ENV === "production") {
    if (config.WS_AUTH_SECRET === DEFAULT_WS_SECRET) {
      throw new Error("Set WS_AUTH_SECRET to a random value in production");
    }
    if (!config.VALIDATE_TWILIO_SIGNATURE) {
      throw new Error("VALIDATE_TWILIO_SIGNATURE cannot be off in production");
    }
  }
  return config;
}

export function hasTwilioCoreCredentials(config: AppConfig): boolean {
  return Boolean(
    config.TWILIO_ACCOUNT_SID &&
      config.TWILIO_AUTH_TOKEN &&
      config.TWILIO_TWIML_APP_SID &&
      config.TWILIO_PHONE_NUMBER
  );
}

export function hasTwilioWebRtcCredentials(config: AppConfig): boolean {
  return Boolean(
    config.TWILIO_ACCOUNT_SID &&
      config.TWILIO_API_KEY &&
      config.TWILIO_API_SECRET &&
      config.TWILIO_TWIML_APP_SID
  );
}

export function toWebSocketBaseUrl(publicBaseUrl: string): string {
  const normalized = publicBaseUrl.replace(/\/+$/, "");
  if (normalized.startsWith("https://")) {
    return `wss://${normalized.slice("https://".length)}`;
  }
  if (normalized.startsWith("http://")) {
    return `ws://${normalized.slice("http://".length)}`;
  }
  return normalized;
}

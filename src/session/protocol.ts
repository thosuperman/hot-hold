import { z } from "zod";

/** Messages from Twilio ConversationRelay. Unknown types are ignored, not fatal. */
export const inboundSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("setup"),
    sessionId: z.string().optional(),
    callSid: z.string().optional(),
    customParameters: z.record(z.string(), z.string()).optional()
  }),
  z.object({
    type: z.literal("prompt"),
    voicePrompt: z.string().max(4000),
    lang: z.string().optional(),
    last: z.boolean().optional()
  }),
  z.object({ type: z.literal("dtmf"), digit: z.string().max(4) }),
  z.object({
    type: z.literal("interrupt"),
    utteranceUntilInterrupt: z.string().optional(),
    durationUntilInterruptMs: z.coerce.number().optional()
  }),
  z.object({ type: z.literal("error"), description: z.string().optional() }),
  z.object({
    type: z.literal("info"),
    name: z.string().optional(),
    value: z.unknown().optional()
  })
]);

export type Inbound = z.infer<typeof inboundSchema>;

export type Interruptible = "none" | "speech" | "dtmf" | "any";

export type Outbound =
  | {
      type: "text";
      token: string;
      last: boolean;
      lang?: string;
      interruptible?: Interruptible;
      preemptible?: boolean;
    }
  | {
      type: "config";
      language?: { voice: string; ttsProvider: string };
      session?: {
        interruptible?: Interruptible;
        reportInputDuringAgentSpeech?: Interruptible;
        dtmfDetection?: boolean;
      };
    }
  | { type: "play"; source: string; loop?: number; interruptible?: boolean; preemptible?: boolean }
  | { type: "end"; handoffData?: string };

import type { NpcRole } from "../telephony/types.js";

export type TranscriptSpeaker = "human" | NpcRole;
export type TranscriptVisibility = "public" | "private_hold";

export interface TranscriptEntry {
  id: string;
  speaker: TranscriptSpeaker;
  text: string;
  visibility: TranscriptVisibility;
  timestampMs: number;
  truncated?: boolean;
}

export interface CharacterProfile {
  role: NpcRole;
  name: string;
  title: string;
  personaPrompt: string;
  privateGoals: string[];
  knownSecretIds: string[];
}

/**
 * Isolated per-character memory store.
 *
 * Separates public turns (caller unmuted) from private_hold turns
 * (caller on fake hold, explicitly tagged [CALLER ON HOLD — CALLER CANNOT HEAR THIS]).
 */
export class CharacterMemory {
  private readonly publicTranscript: TranscriptEntry[] = [];
  private readonly privateHoldTranscript: TranscriptEntry[] = [];
  private readonly privateKnowledge: Set<string>;

  constructor(public readonly profile: CharacterProfile) {
    this.privateKnowledge = new Set(profile.knownSecretIds);
  }

  recordPublicTurn(speaker: TranscriptSpeaker, text: string, timestampMs = Date.now()): TranscriptEntry {
    const entry: TranscriptEntry = {
      id: `pub-${this.publicTranscript.length + 1}`,
      speaker,
      text,
      visibility: "public",
      timestampMs
    };
    this.publicTranscript.push(entry);
    return entry;
  }

  recordPrivateHoldTurn(speaker: NpcRole, text: string, timestampMs = Date.now()): TranscriptEntry {
    const entry: TranscriptEntry = {
      id: `priv-${this.privateHoldTranscript.length + 1}`,
      speaker,
      text,
      visibility: "private_hold",
      timestampMs
    };
    this.privateHoldTranscript.push(entry);
    return entry;
  }

  /**
   * Truncates the character's most recent utterance when interrupted mid-sentence
   * via ConversationRelay's `utteranceUntilInterrupt` field.
   */
  truncateLastUtterance(
    utteranceUntilInterrupt: string,
    speaker: NpcRole = this.profile.role
  ): boolean {
    const lastPriv = this.privateHoldTranscript[this.privateHoldTranscript.length - 1];
    const lastPub = this.publicTranscript[this.publicTranscript.length - 1];

    const target =
      lastPriv && (!lastPub || lastPriv.timestampMs >= lastPub.timestampMs)
        ? lastPriv
        : lastPub;

    if (!target || target.speaker !== speaker) {
      return false;
    }

    target.text = utteranceUntilInterrupt;
    target.truncated = true;
    return true;
  }

  getPublicTranscript(): readonly TranscriptEntry[] {
    return this.publicTranscript;
  }

  getPrivateHoldTranscript(): readonly TranscriptEntry[] {
    return this.privateHoldTranscript;
  }

  knowsSecret(secretId: string): boolean {
    return this.privateKnowledge.has(secretId);
  }

  /**
   * Builds the prompt context for this character, strictly preserving the
   * "caller could not hear anything during hold" belief state unless suspicion >= 70.
   */
  buildPromptMessages(params: {
    inFakeHold: boolean;
    suspicionScore: number;
    secretDescriptions: Record<string, string>;
  }): Array<{ role: "system" | "user" | "assistant"; content: string }> {
    const knownSecretsText = Array.from(this.privateKnowledge)
      .map((id) => `- ${id}: ${params.secretDescriptions[id] ?? id}`)
      .join("\n");

    const suspicionDirective =
      params.suspicionScore >= 100
        ? "SUSPICION=100: You are now certain the candidate never put you on hold and was eavesdropping the entire time. Terminate the interview immediately."
        : params.suspicionScore >= 70
          ? "SUSPICION>=70: You are suspicious about how the candidate knows private details. Probe them sharply, but do not admit they heard your hold conversation unless proven."
          : "EPISTEMIC RULE: Whenever the candidate is on hold, you are 100% certain they CANNOT hear you. When they return from hold, assume they heard NOTHING spoken during hold. If they cite something you only said on hold, react with genuine shock or defensive denial.";

    const systemPrompt = [
      `You are ${this.profile.name} (${this.profile.title}).`,
      this.profile.personaPrompt,
      `Private goals: ${this.profile.privateGoals.join("; ")}`,
      knownSecretsText ? `Private facts you know:\n${knownSecretsText}` : "",
      suspicionDirective,
      params.inFakeHold
        ? "CURRENT STATE: [CALLER ON HOLD — CALLER CANNOT HEAR THIS]. Speak candidly to your colleague in 1-2 crisp sentences."
        : "CURRENT STATE: [CALLER LIVE]. Keep your professional facade up in 1-2 crisp sentences."
    ]
      .filter(Boolean)
      .join("\n\n");

    const merged = [...this.publicTranscript, ...this.privateHoldTranscript].sort(
      (a, b) => a.timestampMs - b.timestampMs
    );

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: systemPrompt }
    ];

    for (const entry of merged) {
      const prefix =
        entry.visibility === "private_hold"
          ? "[CALLER ON HOLD — CALLER CANNOT HEAR THIS] "
          : "";
      if (entry.speaker === this.profile.role) {
        messages.push({ role: "assistant", content: `${prefix}${entry.text}` });
      } else {
        const label = entry.speaker === "human" ? "Candidate" : entry.speaker;
        messages.push({ role: "user", content: `${prefix}${label}: ${entry.text}` });
      }
    }

    return messages;
  }
}

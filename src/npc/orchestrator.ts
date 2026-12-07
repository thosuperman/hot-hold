import type { TurnManager } from "../floor-control/turn-manager.js";
import type { GameStateMachine } from "../game/state-machine.js";
import type { Logger } from "../observability/logger.js";
import type { NpcRole } from "../telephony/types.js";
import type {
  ConversationRelayConnection,
  ConversationRelayInboundMessage
} from "./conversation-relay.js";
import { CharacterMemory } from "./memory.js";

export interface NpcResponder {
  generatePublicReply(params: {
    sessionId: string;
    role: NpcRole;
    playerUtterance: string;
    memory: CharacterMemory;
    game: GameStateMachine;
    matchedSecrets: string[];
  }): Promise<string>;

  generatePrivateHoldLine(params: {
    sessionId: string;
    role: NpcRole;
    turnIndex: number;
    memory: CharacterMemory;
    game: GameStateMachine;
  }): Promise<{ text: string; revealedSecretId?: string }>;
}

/**
 * Deterministic Phase 1 PoC responder for validating Gates H1-H6 without external LLM flakiness.
 * Uses the active scenario's randomized secrets so every PoC call still exercises real state transitions.
 */
export class ScriptedPocResponder implements NpcResponder {
  async generatePublicReply(params: {
    sessionId: string;
    role: NpcRole;
    playerUtterance: string;
    memory: CharacterMemory;
    game: GameStateMachine;
    matchedSecrets: string[];
  }): Promise<string> {
    if (params.game.getSuspicionScore() >= 100) {
      return params.role === "npc_a"
        ? "Wait a second... there was no hold music. You never put us on hold! This interview is over."
        : "Oh no, Victoria, they heard everything!";
    }

    if (params.matchedSecrets.length > 0) {
      const firstSecret = params.matchedSecrets[0];
      if (params.role === "npc_a") {
        return `Excuse me — where on earth did you hear about ${firstSecret?.replace(/_/g, " ")}? That is strictly internal. Fine, we can revisit the offer at $${params.game.getCurrentOfferUsd().toLocaleString()}.`;
      }
      return `Uh, Victoria, I didn't say anything! Wait — how do they know about ${firstSecret?.replace(/_/g, " ")}?`;
    }

    if (params.role === "npc_a") {
      return `Great to hear from you. Our opening offer is $${params.game.getCurrentOfferUsd().toLocaleString()} — feel free to press star if you need a quick moment on hold.`;
    }
    return "Yeah, take your time, we're right here on the line whenever you're ready.";
  }

  async generatePrivateHoldLine(params: {
    sessionId: string;
    role: NpcRole;
    turnIndex: number;
    memory: CharacterMemory;
    game: GameStateMachine;
  }): Promise<{ text: string; revealedSecretId?: string }> {
    const secrets = params.game.getActiveSecrets();
    const secretIdx = Math.floor(params.turnIndex / 2) % Math.max(1, secrets.length);
    const secret = secrets[secretIdx];
    const lineForSpeaker = secret?.holdDialogue.find((d) => d.speaker === params.role);

    if (secret && lineForSpeaker) {
      return {
        text: lineForSpeaker.line,
        revealedSecretId: secret.id
      };
    }

    return {
      text:
        params.role === "npc_a"
          ? "Okay, they're on hold. Keep smiling and do not mention the audit."
          : "I'm sweating here, Victoria, we have no backup candidate if they walk."
    };
  }
}

export interface NpcOrchestratorHooks {
  onPromptReceivedWhileMuted?: (sessionId: string, role: NpcRole, voicePrompt: string) => void;
  onAiLegDtmfObserved?: (sessionId: string, role: NpcRole, digit: string, humanMuted: boolean) => void;
  onInterruptObserved?: (params: {
    sessionId: string;
    role: NpcRole;
    utteranceUntilInterrupt: string;
    durationUntilInterruptMs: number;
    truncated: boolean;
  }) => void;
  onNpcResponseSent?: (params: {
    sessionId: string;
    role: NpcRole;
    text: string;
    visibility: "public" | "private_hold";
    latencyMs: number;
  }) => void;
}

interface SessionNpcRuntime {
  game: GameStateMachine;
  memories: Record<NpcRole, CharacterMemory>;
  connections: Partial<Record<NpcRole, ConversationRelayConnection>>;
  humanMuted: boolean;
  lastPublicResponder: NpcRole;
}

/**
 * Coordinates the two isolated AI NPCs across ConversationRelay WebSocket sessions,
 * enforcing:
 * - H1: Prompt gating while humanMuted=true (plus interruptible="none").
 * - H3: Re-enabling interruptible="speech" on unmute + accurate utteranceUntilInterrupt truncation.
 * - H4: Text-bus AI-to-AI turn dispatch during FAKE_HOLD (zero STT round-trip).
 * - H5: Strictly isolated CharacterMemory per NPC.
 */
export class NpcOrchestrator {
  private readonly sessions = new Map<string, SessionNpcRuntime>();

  constructor(
    private readonly turnManager: TurnManager,
    private readonly responder: NpcResponder,
    private readonly logger: Logger,
    private readonly hooks?: NpcOrchestratorHooks
  ) {}

  registerSession(sessionId: string, game: GameStateMachine): void {
    const memories: Record<NpcRole, CharacterMemory> = {
      npc_a: new CharacterMemory(game.scenario.characters.npc_a),
      npc_b: new CharacterMemory(game.scenario.characters.npc_b)
    };
    this.sessions.set(sessionId, {
      game,
      memories,
      connections: {},
      humanMuted: false,
      lastPublicResponder: "npc_b"
    });
  }

  attachConnection(
    sessionId: string,
    role: NpcRole,
    connection: ConversationRelayConnection
  ): void {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return;
    runtime.connections[role] = connection;
  }

  detachConnection(sessionId: string, role: NpcRole): void {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return;
    delete runtime.connections[role];
  }

  getMemory(sessionId: string, role: NpcRole): CharacterMemory | undefined {
    return this.sessions.get(sessionId)?.memories[role];
  }

  /**
   * Switches both ConversationRelay legs into/out of FAKE_HOLD mode.
   */
  async setFakeHoldMode(sessionId: string, muted: boolean): Promise<void> {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return;
    runtime.humanMuted = muted;

    for (const role of ["npc_a", "npc_b"] as const) {
      const conn = runtime.connections[role];
      if (!conn) continue;
      conn.send({
        type: "config",
        interruptible: muted ? "none" : "speech",
        reportInputDuringAgentSpeech: muted ? "none" : "speech",
        dtmfDetection: true
      });
    }

    if (muted) {
      await this.turnManager.startHoldWindow(sessionId, "npc_a");
    } else {
      await this.turnManager.stopHoldWindow(sessionId, "unmuted");
    }
  }

  /**
   * Invoked by TurnManager during FAKE_HOLD to route one NPC's generated text over
   * the backend text bus directly into both memories and out the speaking NPC's TTS leg.
   */
  async dispatchPrivateHoldTurn(
    sessionId: string,
    speaker: NpcRole,
    turnIndex: number
  ): Promise<void> {
    const runtime = this.sessions.get(sessionId);
    if (!runtime || !runtime.humanMuted) return;

    const started = Date.now();
    const result = await this.responder.generatePrivateHoldLine({
      sessionId,
      role: speaker,
      turnIndex,
      memory: runtime.memories[speaker],
      game: runtime.game
    });

    if (result.revealedSecretId) {
      runtime.game.recordSecretSpokenDuringHold(result.revealedSecretId);
    }

    // Share exact generated text over backend text bus (zero STT echo loop).
    runtime.memories.npc_a.recordPrivateHoldTurn(speaker, result.text);
    runtime.memories.npc_b.recordPrivateHoldTurn(speaker, result.text);

    const conn = runtime.connections[speaker];
    conn?.send({
      type: "text",
      token: result.text,
      last: true,
      interruptible: true,
      preemptible: true
    });

    this.hooks?.onNpcResponseSent?.({
      sessionId,
      role: speaker,
      text: result.text,
      visibility: "private_hold",
      latencyMs: Date.now() - started
    });
  }

  /**
   * Handles inbound ConversationRelay WebSocket frames from an AI leg.
   */
  async handleInboundMessage(
    sessionId: string,
    role: NpcRole,
    message: ConversationRelayInboundMessage
  ): Promise<void> {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return;

    switch (message.type) {
      case "setup": {
        this.logger.info("ConversationRelay leg setup", {
          sessionId,
          role,
          callSid: message.callSid
        });
        break;
      }
      case "dtmf": {
        // Control check for Gate H2: record whether AI legs ever observe DTMF while humanMuted=true.
        this.hooks?.onAiLegDtmfObserved?.(
          sessionId,
          role,
          message.digit,
          runtime.humanMuted
        );
        break;
      }
      case "interrupt": {
        const truncated = runtime.memories[role].truncateLastUtterance(
          message.utteranceUntilInterrupt,
          role
        );
        // Mirror truncation into the other NPC's memory so both agree on what was actually spoken.
        const peer: NpcRole = role === "npc_a" ? "npc_b" : "npc_a";
        runtime.memories[peer].truncateLastUtterance(
          message.utteranceUntilInterrupt,
          role
        );

        this.hooks?.onInterruptObserved?.({
          sessionId,
          role,
          utteranceUntilInterrupt: message.utteranceUntilInterrupt,
          durationUntilInterruptMs: message.durationUntilInterruptMs,
          truncated
        });
        break;
      }
      case "prompt": {
        if (runtime.humanMuted) {
          // Gate H1 critical check: if a prompt arrives while humanMuted=true, record bleed and discard.
          this.hooks?.onPromptReceivedWhileMuted?.(sessionId, role, message.voicePrompt);
          return;
        }

        // Only one AI leg responds per human turn (alternate or pick Victoria on confrontations)
        // to avoid both AI legs talking over each other in PUBLIC mode.
        const selectedSpeaker: NpcRole =
          runtime.lastPublicResponder === "npc_a" ? "npc_b" : "npc_a";
        if (role !== selectedSpeaker) {
          return;
        }
        runtime.lastPublicResponder = selectedSpeaker;

        const started = Date.now();
        runtime.memories.npc_a.recordPublicTurn("human", message.voicePrompt);
        runtime.memories.npc_b.recordPublicTurn("human", message.voicePrompt);

        const confrontation = runtime.game.evaluatePlayerUtterance(message.voicePrompt);

        const reply = await this.responder.generatePublicReply({
          sessionId,
          role,
          playerUtterance: message.voicePrompt,
          memory: runtime.memories[role],
          game: runtime.game,
          matchedSecrets: confrontation.matchedSecrets
        });

        runtime.memories.npc_a.recordPublicTurn(role, reply);
        runtime.memories.npc_b.recordPublicTurn(role, reply);

        runtime.connections[role]?.send({
          type: "text",
          token: reply,
          last: true,
          interruptible: true,
          preemptible: true
        });

        this.hooks?.onNpcResponseSent?.({
          sessionId,
          role,
          text: reply,
          visibility: "public",
          latencyMs: Date.now() - started
        });
        break;
      }
      case "error": {
        this.logger.error("ConversationRelay error frame received", {
          sessionId,
          role,
          description: message.description
        });
        break;
      }
    }
  }

  cleanupSession(sessionId: string): void {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return;
    runtime.connections.npc_a?.close();
    runtime.connections.npc_b?.close();
    this.sessions.delete(sessionId);
  }
}

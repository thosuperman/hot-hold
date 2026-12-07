import { describe, expect, it } from "vitest";
import { InMemoryFloorControlStore } from "../src/floor-control/store.js";
import { TurnManager } from "../src/floor-control/turn-manager.js";
import { GameStateMachine } from "../src/game/state-machine.js";
import type { ConversationRelayOutboundMessage } from "../src/npc/conversation-relay.js";
import { NpcOrchestrator, ScriptedPocResponder } from "../src/npc/orchestrator.js";
import { createLogger } from "../src/observability/logger.js";

describe("NpcOrchestrator & CharacterMemory (Gates H1, H3, H5)", () => {
  it("gates prompts while muted (H1), toggles interruptible config, truncates mid-sentence interrupts (H3), and preserves isolated belief state (H5)", async () => {
    const store = new InMemoryFloorControlStore();
    const sentA: ConversationRelayOutboundMessage[] = [];
    const sentB: ConversationRelayOutboundMessage[] = [];
    const mutedBleeds: string[] = [];
    const aiDtmfObserved: Array<{ digit: string; muted: boolean }> = [];
    let interruptCount = 0;

    let orchestrator!: NpcOrchestrator;
    const turnManager = new TurnManager(
      store,
      {
        maxTurns: 4,
        safetyTimeoutMs: 5000,
        interNpcPauseMs: 50,
        speakerFallbackTimeoutMs: 2000
      },
      createLogger("test", true),
      {
        onDispatchNpcTurn: async (sid, speaker, turnIdx) => {
          await orchestrator.dispatchPrivateHoldTurn(sid, speaker, turnIdx);
        }
      }
    );

    orchestrator = new NpcOrchestrator(
      turnManager,
      new ScriptedPocResponder(),
      createLogger("test", true),
      {
        onPromptReceivedWhileMuted: (_sid, _role, prompt) => mutedBleeds.push(prompt),
        onAiLegDtmfObserved: (_sid, _role, digit, humanMuted) =>
          aiDtmfObserved.push({ digit, muted: humanMuted }),
        onInterruptObserved: () => {
          interruptCount += 1;
        }
      }
    );

    const game = new GameStateMachine("s-cr", undefined, { rng: () => 0.1 });
    game.startCall();
    game.enterPublic();
    orchestrator.registerSession("s-cr", game);

    orchestrator.attachConnection("s-cr", "npc_a", {
      send: (m) => sentA.push(m),
      close: () => {}
    });
    orchestrator.attachConnection("s-cr", "npc_b", {
      send: (m) => sentB.push(m),
      close: () => {}
    });

    // Enter FAKE_HOLD -> both legs get interruptible="none" and npc_a speaks a private hold turn
    game.enterFakeHold();
    await orchestrator.setFakeHoldMode("s-cr", true);

    expect(sentA[0]).toMatchObject({ type: "config", interruptible: "none" });
    expect(sentB[0]).toMatchObject({ type: "config", interruptible: "none" });
    expect(sentA.some((m) => m.type === "text")).toBe(true);

    // Any prompt arriving while muted is recorded as H1 bleed and discarded (no public reply sent)
    const sentCountBefore = sentA.length;
    await orchestrator.handleInboundMessage("s-cr", "npc_a", {
      type: "prompt",
      voicePrompt: "Hello can you hear me"
    });
    expect(mutedBleeds).toEqual(["Hello can you hear me"]);
    expect(sentA.length).toBe(sentCountBefore);

    // Control check: AI leg DTMF observation is logged
    await orchestrator.handleInboundMessage("s-cr", "npc_a", {
      type: "dtmf",
      digit: "*"
    });
    expect(aiDtmfObserved).toEqual([{ digit: "*", muted: true }]);

    // Unmute -> interruptible="speech" restored
    game.exitFakeHold();
    await orchestrator.setFakeHoldMode("s-cr", false);
    expect(sentA[sentA.length - 1]).toMatchObject({
      type: "config",
      interruptible: "speech"
    });

    // Mid-sentence interrupt truncates the spoken secret in BOTH NPC memories
    await orchestrator.handleInboundMessage("s-cr", "npc_a", {
      type: "interrupt",
      utteranceUntilInterrupt: "Okay, they're on hold. Greg—",
      durationUntilInterruptMs: 1120
    });
    expect(interruptCount).toBe(1);
    const privA = orchestrator.getMemory("s-cr", "npc_a")?.getPrivateHoldTranscript();
    const privB = orchestrator.getMemory("s-cr", "npc_b")?.getPrivateHoldTranscript();
    expect(privA?.[0]?.text).toBe("Okay, they're on hold. Greg—");
    expect(privA?.[0]?.truncated).toBe(true);
    expect(privB?.[0]?.text).toBe("Okay, they're on hold. Greg—");

    // Verify isolated belief-state prompt tagging
    const promptMessages = orchestrator
      .getMemory("s-cr", "npc_a")!
      .buildPromptMessages({
        inFakeHold: false,
        suspicionScore: 10,
        secretDescriptions: game.getSecretDescriptions()
      });
    expect(promptMessages[0]?.content).toContain("EPISTEMIC RULE");
    expect(
      promptMessages.some((m) => m.content.includes("[CALLER ON HOLD — CALLER CANNOT HEAR THIS]"))
    ).toBe(true);

    await turnManager.cleanupSession("s-cr");
  });
});

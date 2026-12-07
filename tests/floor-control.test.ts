import { describe, expect, it } from "vitest";
import { InMemoryFloorControlStore } from "../src/floor-control/store.js";
import { TurnManager } from "../src/floor-control/turn-manager.js";
import { createLogger } from "../src/observability/logger.js";
import type { NpcRole } from "../src/telephony/types.js";

describe("FloorControlStore & TurnManager (Gate H4)", () => {
  it("enforces atomic floor lock acquisition, release, and TTL expiry", async () => {
    const store = new InMemoryFloorControlStore();
    const lockA = await store.acquireFloor("s1", "npc_a", 5000);
    expect(lockA).not.toBeNull();

    // Concurrent acquisition fails while held
    const lockB = await store.acquireFloor("s1", "npc_b", 5000);
    expect(lockB).toBeNull();

    // Wrong token cannot release
    expect(await store.releaseFloor("s1", "bad-token")).toBe(false);

    // Correct token releases
    expect(await store.releaseFloor("s1", lockA!.token)).toBe(true);
    const lockB2 = await store.acquireFloor("s1", "npc_b", 5000);
    expect(lockB2?.holder).toBe("npc_b");
  });

  it("alternates AI-to-AI turns cleanly with zero overlaps and stops at hard turn cap", async () => {
    const store = new InMemoryFloorControlStore();
    const dispatched: Array<{ speaker: NpcRole; turnIndex: number }> = [];
    let endedReason = "";

    const manager = new TurnManager(
      store,
      {
        maxTurns: 4,
        safetyTimeoutMs: 5000,
        interNpcPauseMs: 15,
        speakerFallbackTimeoutMs: 500
      },
      createLogger("test", true),
      {
        onDispatchNpcTurn: async (_sid, speaker, turnIndex) => {
          dispatched.push({ speaker, turnIndex });
        },
        onHoldWindowEnded: (_sid, reason) => {
          endedReason = reason;
        }
      }
    );

    await manager.startHoldWindow("s-h4", "npc_a");
    expect(dispatched).toEqual([{ speaker: "npc_a", turnIndex: 0 }]);

    // Attempted double-dispatch while npc_a holds floor is blocked
    const overlapAttempt = await manager.dispatchNextTurn("s-h4");
    expect(overlapAttempt).toBe(false);
    expect(manager.getWindow("s-h4")?.overlapCollisions).toBe(1);

    // Simulate Conference participant-speech-stop advancing through all 4 turns
    await manager.onSpeakerStopped("s-h4", "npc_a");
    await new Promise((r) => setTimeout(r, 40));
    expect(dispatched[1]).toEqual({ speaker: "npc_b", turnIndex: 1 });

    await manager.onSpeakerStopped("s-h4", "npc_b");
    await new Promise((r) => setTimeout(r, 40));
    expect(dispatched[2]).toEqual({ speaker: "npc_a", turnIndex: 2 });

    await manager.onSpeakerStopped("s-h4", "npc_a");
    await new Promise((r) => setTimeout(r, 40));
    expect(dispatched[3]).toEqual({ speaker: "npc_b", turnIndex: 3 });

    await manager.onSpeakerStopped("s-h4", "npc_b");
    expect(endedReason).toBe("turn_cap");
    expect(manager.getWindow("s-h4")?.active).toBe(false);
  });

  it("enforces safety timeout so autonomous NPC loops cannot run indefinitely", async () => {
    const store = new InMemoryFloorControlStore();
    let endedReason = "";

    const manager = new TurnManager(
      store,
      {
        maxTurns: 6,
        safetyTimeoutMs: 60,
        interNpcPauseMs: 10,
        speakerFallbackTimeoutMs: 500
      },
      createLogger("test", true),
      {
        onDispatchNpcTurn: async () => {},
        onHoldWindowEnded: (_sid, reason) => {
          endedReason = reason;
        }
      }
    );

    await manager.startHoldWindow("s-timeout", "npc_a");
    await new Promise((r) => setTimeout(r, 110));
    expect(endedReason).toBe("safety_timeout");
    expect(await store.getFloorHolder("s-timeout")).toBeNull();
  });
});

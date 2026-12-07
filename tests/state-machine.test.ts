import { describe, expect, it } from "vitest";
import { APEX_CORP_SCENARIO } from "../src/game/scenario-apex.js";
import { GameStateMachine, SessionGuardrails } from "../src/game/state-machine.js";

describe("GameStateMachine & SessionGuardrails", () => {
  it("initializes randomized secrets and hides undiscovered secrets from public snapshots", () => {
    const game = new GameStateMachine("g-1", APEX_CORP_SCENARIO, { rng: () => 0.25 });
    expect(game.getActiveSecrets()).toHaveLength(3);
    expect(game.toPublicSnapshot().discoveredSecrets).toHaveLength(0);

    // Cannot discover a secret while not in FAKE_HOLD
    game.startCall();
    game.enterPublic();
    const firstSecretId = game.getActiveSecrets()[0]!.id;
    expect(game.recordSecretSpokenDuringHold(firstSecretId)).toBe(false);

    // Entering FAKE_HOLD allows secret discovery
    game.enterFakeHold(1000);
    expect(game.recordSecretSpokenDuringHold(firstSecretId)).toBe(true);
    expect(game.toPublicSnapshot().discoveredSecrets).toHaveLength(1);
    expect(game.toPublicSnapshot().discoveredSecrets[0]?.id).toBe(firstSecretId);
  });

  it("rewards smooth confrontation with offer increase and reaches Dream Offer ending", () => {
    // Deterministic rng=0.99 keeps the original pool order: nepotism_hire, project_glasshouse, secret_480k_budget
    const game = new GameStateMachine("g-2", APEX_CORP_SCENARIO, { rng: () => 0.99 });
    game.startCall();
    game.enterPublic();
    game.enterFakeHold(1000);
    game.recordSecretSpokenDuringHold("nepotism_hire");
    game.recordSecretSpokenDuringHold("project_glasshouse");
    game.recordSecretSpokenDuringHold("secret_480k_budget");
    game.exitFakeHold(9000);

    const r1 = game.evaluatePlayerUtterance(
      "Let's discuss the Project Glasshouse audit and the $480k board approved budget."
    );
    expect(r1.matchedSecrets).toContain("project_glasshouse");
    expect(r1.matchedSecrets).toContain("secret_480k_budget");
    expect(game.getCurrentOfferUsd()).toBeGreaterThanOrEqual(420_000);
    expect(game.getSuspicionScore()).toBeLessThan(100);

    const r2 = game.evaluatePlayerUtterance("Great, we have a deal — I accept!");
    expect(r2.ending?.id).toBe("dream_offer");
    expect(game.getPhase()).toBe("ENDED");
  });

  it("spikes suspicion on long holds and verbatim eavesdropping admission, ending in Blacklisted at 100", () => {
    const game = new GameStateMachine("g-3", APEX_CORP_SCENARIO, { rng: () => 0.99 });
    game.startCall();
    game.enterPublic();

    // Long hold (>15s) adds +15 suspicion
    game.enterFakeHold(1000);
    const exit = game.exitFakeHold(25_000);
    expect(exit.suspicionDelta).toBe(15);

    // Repeated explicit eavesdropping admissions push suspicion to 100 -> blacklisted
    game.evaluatePlayerUtterance("Haha I heard you while you were on fake hold!");
    game.evaluatePlayerUtterance("Yes I was listening on mute the whole time!");
    const final = game.evaluatePlayerUtterance("I never put you on hold!");
    expect(game.getSuspicionScore()).toBe(100);
    expect(final.ending?.id).toBe("blacklisted");
  });

  it("supports Whistleblower Settlement and Hostile Takeover endings", () => {
    const gSettlement = new GameStateMachine("g-4", APEX_CORP_SCENARIO, { rng: () => 0.99 });
    gSettlement.startCall();
    gSettlement.enterPublic();
    gSettlement.enterFakeHold(1000);
    gSettlement.recordSecretSpokenDuringHold("project_glasshouse");
    gSettlement.exitFakeHold(5000);
    const res = gSettlement.evaluatePlayerUtterance(
      "About the Project Glasshouse audit — I'd like a consulting settlement and NDA."
    );
    expect(res.ending?.id).toBe("whistleblower_settlement");

    const gTakeover = new GameStateMachine("g-5", APEX_CORP_SCENARIO, { rng: () => 0.0 });
    gTakeover.startCall();
    gTakeover.enterPublic();
    gTakeover.enterFakeHold(1000);
    for (const s of gTakeover.getActiveSecrets()) {
      gTakeover.recordSecretSpokenDuringHold(s.id);
    }
    gTakeover.exitFakeHold(5000);
    gTakeover.evaluatePlayerUtterance(
      "Greg, she wrote a memo to blame Greg for the Glasshouse audit and the CEO's nephew deal!"
    );
    const takeoverRes = gTakeover.evaluatePlayerUtterance(
      "Greg, back me up — I'm going to take your job and report Victoria for a hostile takeover."
    );
    expect(takeoverRes.ending?.id).toBe("hostile_takeover");
  });

  it("enforces concurrent session limits, max call duration, and daily spend caps", () => {
    const guardrails = new SessionGuardrails({
      maxConcurrentSessions: 2,
      maxCallDurationSeconds: 180,
      dailySpendCapUsd: 0.5,
      costPerMinPstnUsd: 0.1589,
      costPerMinWebRtcUsd: 0.1544
    });

    expect(guardrails.canStartSession(1000).allowed).toBe(true);
    guardrails.registerSession("s1", "pstn", 1000);
    guardrails.registerSession("s2", "webrtc", 1000);

    // Concurrency cap reached
    expect(guardrails.canStartSession(2000).allowed).toBe(false);

    // Duration cap exceeded after 180s
    expect(guardrails.isDurationExceeded("s1", 1000 + 181_000)).toBe(true);

    // End s1 after 4 minutes -> ~$0.6356 > $0.50 daily cap
    const ended = guardrails.endSession("s1", 1000 + 240_000);
    expect(ended.estimatedCostUsd).toBeCloseTo(0.6356, 3);
    expect(guardrails.canStartSession(1000 + 241_000).allowed).toBe(false);
  });
});

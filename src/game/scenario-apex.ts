import type { CharacterProfile } from "../npc/memory.js";
import type { NpcRole } from "../telephony/types.js";

export interface SecretDefinition {
  id: string;
  label: string;
  description: string;
  keywords: string[];
  offerBoostUsd: number;
  knownBy: NpcRole[];
  unlockHoldIndex: number;
  holdDialogue: Array<{ speaker: NpcRole; line: string }>;
}

export type EndingId =
  | "dream_offer"
  | "hostile_takeover"
  | "whistleblower_settlement"
  | "blacklisted";

export interface EndingDefinition {
  id: EndingId;
  title: string;
  outcome: "win" | "loss";
  summary: string;
}

export interface ScenarioDefinition {
  id: string;
  title: string;
  companyName: string;
  roleTitle: string;
  startingOfferUsd: number;
  maxOfferUsd: number;
  characters: Record<NpcRole, CharacterProfile>;
  secretPool: SecretDefinition[];
  secretsPerRun: number;
  endings: Record<EndingId, EndingDefinition>;
}

export const APEX_CORP_SCENARIO: ScenarioDefinition = {
  id: "final-round-apex-corp",
  title: "Final Round at Apex Corp",
  companyName: "Apex Corp",
  roleTitle: "VP of Engineering",
  startingOfferUsd: 320_000,
  maxOfferUsd: 480_000,
  secretsPerRun: 3,
  characters: {
    npc_a: {
      role: "npc_a",
      name: "Victoria",
      title: "VP of Hiring",
      personaPrompt:
        "Slick, ruthless, hyper-polished executive. Warm and flattering when the caller is live, brutally candid when she believes the caller is on hold.",
      privateGoals: [
        "Close the interview quickly without raising the offer above $360K.",
        "Hide the Project Glasshouse audit and the CEO's nephew deal."
      ],
      knownSecretIds: [
        "nepotism_hire",
        "project_glasshouse",
        "secret_480k_budget",
        "blame_greg"
      ]
    },
    npc_b: {
      role: "npc_b",
      name: "Greg",
      title: "Principal Engineer",
      personaPrompt:
        "Nervous, overworked technical lead with conflicting interests. Loyal to Victoria on the surface, desperate for the CTO slot and terrified of being blamed.",
      privateGoals: [
        "Protect his promised CTO promotion.",
        "Avoid taking the fall for Project Glasshouse."
      ],
      knownSecretIds: ["nepotism_hire", "project_glasshouse", "secret_480k_budget"]
    }
  },
  secretPool: [
    {
      id: "nepotism_hire",
      label: "Nepotism Hire",
      description:
        "The CEO's nephew already signed a soft offer this morning; this interview is mostly theater unless the candidate proves irreplaceable.",
      keywords: ["nephew", "ceo", "already signed", "theater", "rigged"],
      offerBoostUsd: 55_000,
      knownBy: ["npc_a", "npc_b"],
      unlockHoldIndex: 1,
      holdDialogue: [
        {
          speaker: "npc_a",
          line: "Okay, they're on hold. Greg, smile and wrap this up in three minutes — the CEO's nephew already signed the offer this morning."
        },
        {
          speaker: "npc_b",
          line: "Wait, Victoria, you told me we actually needed a real VP to survive the board review!"
        }
      ]
    },
    {
      id: "project_glasshouse",
      label: "Project Glasshouse Audit",
      description:
        "An internal compliance audit on Project Glasshouse could expose Victoria and Greg if the incoming VP asks about it.",
      keywords: ["glasshouse", "audit", "compliance", "cover-up", "cover up"],
      offerBoostUsd: 60_000,
      knownBy: ["npc_a", "npc_b"],
      unlockHoldIndex: 1,
      holdDialogue: [
        {
          speaker: "npc_a",
          line: "Keep your voice down — if this candidate finds out about the Project Glasshouse audit, we're both toast."
        },
        {
          speaker: "npc_b",
          line: "Wait, you promised me the CTO slot if I covered for Project Glasshouse!"
        }
      ]
    },
    {
      id: "secret_480k_budget",
      label: "Hidden $480K Budget",
      description:
        "The board already approved up to $480,000 total compensation for this VP role, well above Victoria's $320K opening lowball.",
      keywords: ["480", "480k", "480,000", "board approved", "real budget", "ceiling"],
      offerBoostUsd: 45_000,
      knownBy: ["npc_a", "npc_b"],
      unlockHoldIndex: 2,
      holdDialogue: [
        {
          speaker: "npc_b",
          line: "Victoria, the board approved four hundred eighty thousand for this role. If they walk, we have zero backup candidates."
        },
        {
          speaker: "npc_a",
          line: "Relax, Greg. Nobody asks for four-eighty when you look them in the eye and say three-twenty is the ceiling."
        }
      ]
    },
    {
      id: "blame_greg",
      label: "Victoria Plans to Blame Greg",
      description:
        "Victoria secretly drafted a memo blaming Greg for the Project Glasshouse delays so she can keep her VP seat.",
      keywords: ["blame greg", "scapegoat", "memo", "throw greg", "fall guy", "under the bus"],
      offerBoostUsd: 40_000,
      knownBy: ["npc_a"],
      unlockHoldIndex: 2,
      holdDialogue: [
        {
          speaker: "npc_a",
          line: "Honestly, if the audit blows up Friday, my memo puts the entire Glasshouse timeline on Greg anyway."
        },
        {
          speaker: "npc_b",
          line: "Wait — what memo?! You're pinning Glasshouse on me?!"
        }
      ]
    }
  ],
  endings: {
    dream_offer: {
      id: "dream_offer",
      title: "Dream Offer ($480K Max Comp)",
      outcome: "win",
      summary:
        "You leveraged the hidden board budget and backroom secrets without blowing your cover, forcing Victoria to outbid the nepotism hire."
    },
    hostile_takeover: {
      id: "hostile_takeover",
      title: "Hostile Takeover",
      outcome: "win",
      summary:
        "You drove a wedge between Greg and Victoria, flipping Greg to expose her cover-up and taking Victoria's VP seat."
    },
    whistleblower_settlement: {
      id: "whistleblower_settlement",
      title: "Whistleblower Settlement",
      outcome: "win",
      summary:
        "You confronted Apex Corp with the Project Glasshouse audit and extracted a lucrative consulting and silence settlement."
    },
    blacklisted: {
      id: "blacklisted",
      title: "Blacklisted",
      outcome: "loss",
      summary:
        "Victoria realized the hold line was leaking (or time ran out) and abruptly terminated the interview."
    }
  }
};

export function selectRandomizedSecrets(
  scenario: ScenarioDefinition,
  rng: () => number = Math.random
): SecretDefinition[] {
  const pool = [...scenario.secretPool];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    const swap = pool[j];
    if (tmp && swap) {
      pool[i] = swap;
      pool[j] = tmp;
    }
  }
  return pool.slice(0, scenario.secretsPerRun);
}

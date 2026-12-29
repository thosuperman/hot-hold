export type NpcId = "victoria" | "greg";
export type Speaker = NpcId | "player";
export type VoiceId = NpcId | "narrator";

export const NPC_IDS: readonly NpcId[] = ["victoria", "greg"];

export function otherNpc(id: NpcId): NpcId {
  return id === "victoria" ? "greg" : "victoria";
}

/** Subjects the rules understand. Anything else is colour and never binds. */
export type Topic =
  | "salary"
  | "weekends"
  | "last_engineer"
  | "backup_candidate"
  | "product"
  | "greg_leaving"
  | "office"
  | "victoria_past"
  | "experience"
  | "other_offers"
  | "start_date"
  | "relocation"
  | "general";

export type StatementKind =
  | "fact"
  | "claim"
  | "offer"
  | "promise"
  | "opinion"
  | "conditional"
  | "question";

export type StatementStatus =
  | "stated"
  | "proposed"
  | "accepted"
  | "rejected"
  | "superseded";

export type StatementValue = string | number | boolean | null;

export type Visibility = "public" | "private";

export interface Statement {
  id: string;
  speaker: Speaker;
  recipients: Speaker[];
  /** Everyone who actually heard it. The player hears private talk; characters do not know that. */
  heardBy: Speaker[];
  kind: StatementKind;
  topic: Topic;
  value: StatementValue;
  condition: string | null;
  status: StatementStatus;
  /** Exact words, always a substring of what was said. */
  quote: string;
  source: "speech" | "engine";
  visibility: Visibility;
  turn: number;
  atMs: number;
  supersedes: string | null;
}

export type PlayerActType =
  | "claim"
  | "promise"
  | "opinion"
  | "conditional"
  | "question"
  | "demand"
  | "accept"
  | "reject"
  | "support"
  | "insult"
  | "leave"
  | "admit_listening"
  | "offer_to_help"
  /** Asks to go along with Greg. */
  | "join_greg";

/** One interpreted thing the player did with a sentence. */
export interface PlayerAct {
  type: PlayerActType;
  topic: Topic;
  value: StatementValue;
  condition: string | null;
  addressedTo: NpcId | "both";
  /** The player signalled a change of mind ("actually", "let me correct that"). */
  revision: boolean;
  quote: string;
}

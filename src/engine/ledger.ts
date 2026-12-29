import type { Speaker, Statement, StatementValue, Topic } from "./types.js";

export type Comparison =
  | "first_mention"
  | "paraphrase"
  | "conditional"
  | "revised"
  | "opinion"
  | "contradiction";

export interface Contradiction {
  id: string;
  speaker: Speaker;
  topic: Topic;
  earlier: Statement;
  later: Statement;
  /** Set when the speaker privately said the opposite of what they told the player. */
  deliberate: boolean;
}

/** Subjects with a value that can be compared. Free text is recorded but never judged. */
export const COMPARABLE: ReadonlySet<Topic> = new Set<Topic>([
  "weekends",
  "experience",
  "other_offers",
  "start_date",
  "relocation"
]);

const NON_BINDING = new Set(["opinion", "question"]);

function sameValue(topic: Topic, a: StatementValue, b: StatementValue): boolean {
  if (typeof a === "number" && typeof b === "number") {
    // "about ten years" and "eleven years" are the same story.
    const slack = topic === "experience" ? 1 : 0;
    return Math.abs(a - b) <= slack;
  }
  if (typeof a === "string" && typeof b === "string") {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return a === b;
}

export type NewStatement = Omit<Statement, "id" | "supersedes">;

/**
 * Append-only record of what was said, by whom, and who heard it.
 *
 * Statements are never edited except for their status, so any accusation made
 * later can be traced to an exact quote and turn.
 */
export class Ledger {
  private readonly entries: Statement[] = [];
  private readonly contradictions: Contradiction[] = [];

  add(
    input: NewStatement,
    options: { revision?: boolean } = {}
  ): { statement: Statement; comparison: Comparison; contradiction: Contradiction | null } {
    const previous = this.latestComparable(input.speaker, input.topic, input.visibility);
    const comparison = this.compare(previous, input, options.revision ?? false);
    const replaces =
      previous !== null && (comparison === "revised" || comparison === "contradiction");

    const statement: Statement = {
      ...input,
      id: `s${this.entries.length + 1}`,
      supersedes: replaces ? previous.id : null
    };
    this.entries.push(statement);

    let contradiction: Contradiction | null = null;
    if (comparison === "contradiction" && previous) {
      contradiction = this.recordContradiction(previous, statement, false);
    }
    if (replaces && previous) previous.status = "superseded";

    return { statement, comparison, contradiction };
  }

  /** The same speaker said opposite things to the player and behind the player's back. */
  linkDeliberate(publicStatement: Statement, privateStatement: Statement): Contradiction {
    const existing = this.contradictions.find(
      (c) => c.earlier.id === publicStatement.id && c.later.id === privateStatement.id
    );
    return existing ?? this.recordContradiction(publicStatement, privateStatement, true);
  }

  setStatus(id: string, status: Statement["status"]): void {
    const entry = this.entries.find((s) => s.id === id);
    if (!entry) throw new Error(`Unknown statement ${id}`);
    entry.status = status;
  }

  all(): readonly Statement[] {
    return this.entries;
  }

  allContradictions(): readonly Contradiction[] {
    return this.contradictions;
  }

  latest(filter: Partial<Pick<Statement, "speaker" | "topic" | "visibility" | "kind">>): Statement | null {
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const s = this.entries[i]!;
      const matches = Object.entries(filter).every(([k, v]) => s[k as keyof Statement] === v);
      if (matches && s.status !== "superseded") return s;
    }
    return null;
  }

  /** Records a contradiction on a subject that has no value to compare. */
  addClash(earlier: Statement, later: NewStatement): Contradiction {
    const statement: Statement = { ...later, id: `s${this.entries.length + 1}`, supersedes: earlier.id };
    this.entries.push(statement);
    earlier.status = "superseded";
    return this.recordContradiction(earlier, statement, false);
  }

  /** The earlier quote that this value would contradict, if any. */
  wouldContradict(speaker: Speaker, topic: Topic, value: Statement["value"]): string | null {
    const previous = this.latestComparable(speaker, topic, "public");
    const clash = previous && previous.condition === null && COMPARABLE.has(topic) && !sameValue(topic, previous.value, value);
    return clash ? previous.quote : null;
  }

  private latestComparable(
    speaker: Speaker,
    topic: Topic,
    visibility: Statement["visibility"]
  ): Statement | null {
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const s = this.entries[i]!;
      if (
        s.speaker === speaker &&
        s.topic === topic &&
        s.visibility === visibility &&
        s.status !== "superseded" &&
        s.value !== null &&
        !NON_BINDING.has(s.kind)
      ) {
        return s;
      }
    }
    return null;
  }

  private compare(previous: Statement | null, next: NewStatement, revision: boolean): Comparison {
    if (NON_BINDING.has(next.kind)) return "opinion";
    if (!previous || next.value === null || !COMPARABLE.has(next.topic)) return "first_mention";
    if (sameValue(next.topic, previous.value, next.value)) return "paraphrase";
    if (next.condition !== null || previous.condition !== null) return "conditional";
    if (next.kind === "offer") return "revised";
    if (revision) return "revised";
    return "contradiction";
  }

  private recordContradiction(earlier: Statement, later: Statement, deliberate: boolean): Contradiction {
    const c: Contradiction = {
      id: `c${this.contradictions.length + 1}`,
      speaker: later.speaker,
      topic: later.topic,
      earlier: { ...earlier },
      later: { ...later },
      deliberate
    };
    this.contradictions.push(c);
    return c;
  }
}

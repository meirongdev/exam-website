import { normalizeForSpeech } from "./normalize";
import { cardinal } from "./numbers";
import type { Block, ListeningScript, ScriptPart, Turn } from "./schema";

/**
 * From a transcript to what is to be recorded: for each Part an ordered list of cues, each either
 * something said (by the narrator or one of the speakers) or a pause. Pure, no IO. The narration is
 * our own wording, not a copy of any exam recording.
 *
 * The structure and every number below are a first guess from how such recordings usually run. They
 * have not been checked against real exam audio; they live in one place (`DEFAULT_TIMING`) so a
 * listen-through of the pilot test can change them without touching anything else. Bump PLAN_VERSION
 * when what a plan contains changes.
 */
export const PLAN_VERSION = 1;

export type RoleKey = "narrator" | "f1" | "f2" | "m1" | "m2";

export type Cue =
  | {
      kind: "say";
      role: RoleKey;
      /** As written in the transcript, for reports. */
      text: string;
      /** What is sent to the speech model: `text` after normalizeForSpeech. */
      spoken: string;
      /** Where it comes from, for reports: "open", "q3 play 2 turn 1". */
      tag: string;
    }
  | { kind: "pause"; seconds: number; tag: string };

export type PartPlan = { part: number; cues: Cue[] };

export type Timing = {
  /** Time to look at the questions, before the recording starts. */
  lookSeconds: { first: number; others: number };
  /** Between two speakers (and between chunks of a long turn). */
  turnGap: number;
  /** After each play of a recording, to answer. */
  afterPlay: number;
  /** Silence after the last play of a Part, to finish answering. */
  answerMargin: number;
  /** Silence at the very end, so the file does not stop on a word. */
  tail: number;
  /** A `[pause]` inside a turn. */
  inTurnPause: number;
  /** Longest stretch sent to the speech model in one request; longer turns are cut at sentence ends. */
  maxWords: number;
};

export const DEFAULT_TIMING: Timing = {
  lookSeconds: { first: 5, others: 20 },
  turnGap: 0.5,
  afterPlay: 3,
  answerMargin: 5,
  tail: 2,
  inTurnPause: 1,
  maxWords: 40,
};

export class PlanError extends Error {}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Cuts text at sentence ends into chunks of at most `maxWords` words (a single longer sentence stays whole). */
export function splitSentences(text: string, maxWords: number): string[] {
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim());
  const chunks: string[] = [];
  let current = "";
  for (const s of sentences) {
    if (current && words(current) + words(s) > maxWords) {
      chunks.push(current);
      current = s;
    } else {
      current = current ? `${current} ${s}` : s;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * One voice per speaker: the first woman is f1, a second (different) woman f2, likewise for men. More than two
 * of one sex in the same stretch of speech cannot be told apart by the voices we have, and is refused.
 */
function assignRoles(turns: Turn[], where: string): Map<string, RoleKey> {
  const roles = new Map<string, RoleKey>();
  const count = { f: 0, m: 0 };
  for (const t of turns) {
    const key = `${t.gender}:${t.speaker.trim().toLowerCase()}`;
    if (roles.has(key)) continue;
    if (count[t.gender] >= 2) throw new PlanError(`${where}: more than two ${t.gender === "f" ? "women" : "men"} speak; there are only two voices for each`);
    count[t.gender] += 1;
    roles.set(key, `${t.gender}${count[t.gender]}` as RoleKey);
  }
  return roles;
}

const roleOf = (roles: Map<string, RoleKey>, t: Turn): RoleKey => roles.get(`${t.gender}:${t.speaker.trim().toLowerCase()}`)!;

class Builder {
  readonly cues: Cue[] = [];

  constructor(private readonly timing: Timing) {}

  say(role: RoleKey, text: string, tag: string): void {
    const spoken = normalizeForSpeech(text);
    if (spoken) this.cues.push({ kind: "say", role, text, spoken, tag });
  }

  pause(seconds: number, tag: string): void {
    if (seconds > 0) this.cues.push({ kind: "pause", seconds, tag });
  }

  /** A turn: cut at `[pause]` and at sentence ends if it is long. */
  turn(role: RoleKey, text: string, tag: string): void {
    const segments = text.split(/\s*\[pause\]\s*/i).filter((s) => s.trim());
    segments.forEach((segment, si) => {
      if (si > 0) this.pause(this.timing.inTurnPause, `${tag} pause`);
      splitSentences(segment, this.timing.maxWords).forEach((chunk, ci) => {
        if (ci > 0) this.pause(this.timing.turnGap, `${tag} gap`);
        this.say(role, chunk, tag);
      });
    });
  }

  /** The speech of a stretch of turns, with a short gap between speakers. */
  speech(turns: Turn[], roles: Map<string, RoleKey>, tag: string): void {
    turns.forEach((t, i) => {
      if (i > 0) this.pause(this.timing.turnGap, `${tag} gap`);
      this.turn(roleOf(roles, t), t.text, `${tag} turn ${i + 1}`);
    });
  }
}

/** The plan of one Part. `context` is the Part's "You will hear …" line from the test, if it has one. */
export function planPart(part: ScriptPart, context: string | null, timing: Timing = DEFAULT_TIMING): PartPlan {
  const b = new Builder(timing);
  const n = part.number;
  const perQuestion = part.structure === "per-question";

  // Opening: which Part, what it is about, how often it plays, then time to look.
  b.say("narrator", `Part ${n}.`, "open");
  if (context?.trim()) b.say("narrator", context.trim(), "open context");
  b.say("narrator", perQuestion ? "You will hear each recording twice." : "You will hear the recording twice.", "open plays");
  const look = n === 1 ? timing.lookSeconds.first : timing.lookSeconds.others;
  b.say("narrator", `You now have ${cardinal(look)} seconds to look at Part ${n}.`, "open look");
  b.pause(look, "look");

  if (perQuestion) {
    // Every block is its own short recording, played twice in a row.
    for (const [i, block] of part.blocks.entries()) {
      const roles = assignRoles(block.turns, `Part ${n} block ${i + 1}`);
      const label = block.example ? "example" : `q${block.question ?? i + 1}`;
      b.say("narrator", block.example ? "Here is an example." : `Question ${block.question ?? i + 1}.`, `${label} intro`);
      b.speech(block.turns, roles, `${label} play 1`);
      b.pause(timing.afterPlay, `${label} after play 1`);
      if (!block.example) {
        b.say("narrator", "Now listen again.", `${label} again`);
        b.speech(block.turns, roles, `${label} play 2`);
        b.pause(timing.afterPlay, `${label} after play 2`);
      }
    }
  } else {
    // The blocks are one recording, played twice as a whole. The example, if there is one, comes once, first.
    const example = part.blocks.filter((x) => x.example);
    const body = part.blocks.filter((x) => !x.example);
    for (const block of example) {
      b.say("narrator", "Here is an example.", "example intro");
      b.speech(block.turns, assignRoles(block.turns, `Part ${n} example`), "example");
      b.pause(timing.afterPlay, "example after");
    }
    const roles = assignRoles(
      body.flatMap((x) => x.turns),
      `Part ${n}`,
    );
    const play = (round: number) => {
      body.forEach((block: Block, i) => {
        if (i > 0) b.pause(timing.turnGap, `play ${round} gap`);
        b.speech(block.turns, roles, `play ${round} block ${i + 1}`);
      });
    };
    play(1);
    b.pause(timing.afterPlay, "after play 1");
    b.say("narrator", "Now listen again.", "again");
    play(2);
  }

  b.pause(timing.answerMargin, "answer margin");
  b.say("narrator", `That is the end of Part ${n}.`, "end");
  b.pause(timing.tail, "tail");
  return { part: n, cues: b.cues };
}

/** All Parts of a transcript. `contexts` maps a Part number to its context line. */
export function planScript(script: ListeningScript, contexts: Record<number, string | null> = {}, timing: Timing = DEFAULT_TIMING): PartPlan[] {
  return [...script.parts].sort((a, b) => a.number - b.number).map((p) => planPart(p, contexts[p.number] ?? null, timing));
}

/** Words that will be spoken in a plan, for a rough length: at about 150 words a minute. */
export function spokenWords(plan: PartPlan): number {
  return plan.cues.reduce((sum, c) => (c.kind === "say" ? sum + words(c.spoken) : sum), 0);
}

/** Total length of the pauses in a plan, in seconds. */
export function pauseSeconds(plan: PartPlan): number {
  return plan.cues.reduce((sum, c) => (c.kind === "pause" ? sum + c.seconds : sum), 0);
}

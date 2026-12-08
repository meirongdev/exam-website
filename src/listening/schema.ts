import { z } from "zod";

/**
 * The listening transcript of one test, as read from the printed answer key and then checked by a
 * person (`script.json`). It is the single source for everything after it: the plan, the voices, the
 * audio. A wrong word here is a wrong recording, so the extract step only writes it after it has
 * passed this schema and matches the test's questions (see script-check.ts).
 *
 * Plain data, no exam content: the real transcripts live in `materials/<slug>/listening/` (git-ignored).
 */

export const Gender = z.enum(["f", "m"]);
export type Gender = z.infer<typeof Gender>;

export const Turn = z.object({
  /** As printed: "Woman", "Man", "Richard", "Barbara". Only used to tell speakers apart. */
  speaker: z.string().trim().min(1),
  gender: Gender,
  /** What is said, without stage directions. `[pause]` marks a pause inside a turn. */
  text: z.string().trim().min(1),
});
export type Turn = z.infer<typeof Turn>;

export const Block = z.object({
  /** The question this recording is for (Part 1 and similar: one short recording per question). Null when the block spans the whole Part. */
  question: z.number().int().positive().nullable(),
  /** The example that comes before question 1: played once, never repeated. */
  example: z.boolean().default(false),
  turns: z.array(Turn).min(1),
});
export type Block = z.infer<typeof Block>;

export const ScriptPart = z.object({
  number: z.number().int().min(1),
  /**
   * `per-question`: each block is a separate short recording (own question, played twice in a row).
   * `continuous`: the blocks together are one recording that is played twice as a whole.
   */
  structure: z.enum(["per-question", "continuous"]),
  blocks: z.array(Block).min(1),
});
export type ScriptPart = z.infer<typeof ScriptPart>;

export const ListeningScript = z.object({
  testNumber: z.number().int().positive().nullable(),
  parts: z.array(ScriptPart).min(1),
});
export type ListeningScript = z.infer<typeof ListeningScript>;

/** All words of a part as one string, in order (used to look for answers). */
export function partText(part: ScriptPart): string {
  return part.blocks.flatMap((b) => b.turns.map((t) => t.text)).join(" ");
}

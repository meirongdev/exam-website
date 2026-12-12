import { z } from "zod";
import { TextFormat } from "./content";

/**
 * Schema for listening study materials (Section 2 intensive dictation + Section 3 full audioscript
 * & vocabulary table). A single `scriptBlocks` structure is the source of truth for:
 *
 *  1. Offline TTS synthesis (joining segment text + blank answers -> plain spoken script)
 *  2. Student dictation practice (blank answers stripped on the server before sending to the UI)
 *  3. Post-submit transcript & key-word review (blank words highlighted alongside the vocabulary table)
 */

export const STUDY_COLLECTIONS = ["ket-listening-book"] as const;
export const StudyCollection = z.enum(STUDY_COLLECTIONS);
export type StudyCollection = z.infer<typeof StudyCollection>;

export const STUDY_COLLECTION_LABEL: Record<StudyCollection, string> = {
  "ket-listening-book": "听力专项",
};

export const StudySegment = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().min(1) }),
  z.object({
    kind: z.literal("blank"),
    /** Unique sequential blank number within the Part (1..N). */
    id: z.number().int().min(1),
    /** Printed target word or short phrase (underlined in the audioscript). */
    answer: z.string().trim().min(1),
    /** Optional additional accepted spellings/variants for auto-grading. */
    accepted: z.array(z.string().trim().min(1)).optional(),
    format: TextFormat.default("word"),
  }),
]);
export type StudySegment = z.infer<typeof StudySegment>;

export const StudyTurn = z.object({
  speaker: z.string().trim().min(1),
  gender: z.enum(["f", "m"]).default("f"),
  /** Optional audio cue range (seconds) populated from listening/audio.json. */
  startSec: z.number().nonnegative().nullable().default(null),
  endSec: z.number().nonnegative().nullable().default(null),
  segments: z.array(StudySegment).min(1),
});
export type StudyTurn = z.infer<typeof StudyTurn>;

export const StudyBlock = z.object({
  /** Display heading such as "Question 1" or "Example", or null for a single continuous Part. */
  label: z.string().trim().min(1).nullable().default(null),
  /** Question number when the Part has per-question recordings, else null. */
  question: z.number().int().positive().nullable().default(null),
  startSec: z.number().nonnegative().nullable().default(null),
  endSec: z.number().nonnegative().nullable().default(null),
  turns: z.array(StudyTurn).min(1),
});
export type StudyBlock = z.infer<typeof StudyBlock>;

export const VocabEntry = z.object({
  term: z.string().trim().min(1),
  translation: z.string().trim().min(1),
});
export type VocabEntry = z.infer<typeof VocabEntry>;

export const PartStudyMaterial = z
  .object({
    part: z.number().int().min(1),
    scriptBlocks: z.array(StudyBlock).min(1),
    vocabulary: z.array(VocabEntry).default([]),
  })
  .superRefine((part, ctx) => {
    const seen = new Set<number>();
    for (const [bi, block] of part.scriptBlocks.entries()) {
      for (const [ti, turn] of block.turns.entries()) {
        for (const [si, seg] of turn.segments.entries()) {
          if (seg.kind !== "blank") continue;
          if (seen.has(seg.id)) {
            ctx.addIssue({
              code: "custom",
              path: ["scriptBlocks", bi, "turns", ti, "segments", si, "id"],
              message: `duplicate blank id ${seg.id} in Part ${part.part}`,
            });
          }
          seen.add(seg.id);
        }
      }
    }
  });
export type PartStudyMaterial = z.infer<typeof PartStudyMaterial>;

/** Whole-test study file stored offline at `materials/<slug>/study.json`. */
export const StudyDocument = z
  .object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    collection: StudyCollection.nullable().default(null),
    order: z.number().int().positive().nullable().default(null),
    label: z.string().trim().min(1).nullable().default(null),
    parts: z.array(PartStudyMaterial).min(1),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<number>();
    for (const [i, p] of doc.parts.entries()) {
      if (seen.has(p.part)) {
        ctx.addIssue({ code: "custom", path: ["parts", i, "part"], message: `duplicate Part ${p.part}` });
      }
      seen.add(p.part);
    }
  });
export type StudyDocument = z.infer<typeof StudyDocument>;

/** Joins all segments of a turn back into plain spoken text (for TTS synthesis or comparison). */
export function plainTextOfTurn(turn: Pick<StudyTurn, "segments">): string {
  return turn.segments.map((s) => (s.kind === "text" ? s.text : s.answer)).join("");
}

/** Counts dictation blanks in a list of study blocks. */
export function countStudyBlanks(blocks: readonly StudyBlock[]): number {
  let n = 0;
  for (const b of blocks) {
    for (const t of b.turns) {
      for (const s of t.segments) if (s.kind === "blank") n++;
    }
  }
  return n;
}

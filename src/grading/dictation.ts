import type { StudyBlock, StudySegment, StudyTurn } from "@/schema/study";
import { normalizeAnswer } from "./normalize";

/**
 * Pure dictation stripping and grading logic (no UI or DB dependencies).
 *
 * `stripDictationAnswers` is the sole boundary turning `StudyBlock[]` into what a student sees
 * while filling in dictation blanks: no answer text or accepted variant ever leaves the server.
 */

export type StudentStudySegment =
  | { kind: "text"; text: string }
  | { kind: "blank"; id: number; lengthHint: number };

export type StudentStudyTurn = {
  speaker: string;
  gender: StudyTurn["gender"];
  startSec: number | null;
  endSec: number | null;
  segments: StudentStudySegment[];
};

export type StudentStudyBlock = {
  label: string | null;
  question: number | null;
  startSec: number | null;
  endSec: number | null;
  turns: StudentStudyTurn[];
};

export type DictationBlankResult = {
  id: number;
  status: "correct" | "incorrect" | "unanswered";
  yourAnswer: string | null;
  expected: string;
};

export type DictationGradeResult = {
  score: number;
  maxScore: number;
  percent: number | null;
  correct: number;
  incorrect: number;
  unanswered: number;
  blanks: Record<number, DictationBlankResult>;
};

const clampHint = (len: number) => Math.min(24, Math.max(4, len));

function stripSegment(s: StudySegment): StudentStudySegment {
  if (s.kind === "text") return { kind: "text", text: s.text };
  return { kind: "blank", id: s.id, lengthHint: clampHint(s.answer.length) };
}

/** Strips every dictation answer before sending blocks to the student UI. */
export function stripDictationAnswers(blocks: readonly StudyBlock[]): StudentStudyBlock[] {
  return blocks.map((b) => ({
    label: b.label,
    question: b.question,
    startSec: b.startSec,
    endSec: b.endSec,
    turns: b.turns.map((t) => ({
      speaker: t.speaker,
      gender: t.gender,
      startSec: t.startSec,
      endSec: t.endSec,
      segments: t.segments.map(stripSegment),
    })),
  }));
}

/** Collects every blank id in reading order. */
export function dictationBlankIds(blocks: readonly StudyBlock[]): number[] {
  const ids: number[] = [];
  for (const b of blocks) {
    for (const t of b.turns) {
      for (const s of t.segments) if (s.kind === "blank") ids.push(s.id);
    }
  }
  return ids;
}

/** Pure server-side grading of a student's dictation values for one Part. */
export function gradeDictation(
  blocks: readonly StudyBlock[],
  values: Record<string, string | null | undefined>,
): DictationGradeResult {
  const blanks: Record<number, DictationBlankResult> = {};
  let correct = 0;
  let incorrect = 0;
  let unanswered = 0;

  for (const b of blocks) {
    for (const t of b.turns) {
      for (const s of t.segments) {
        if (s.kind !== "blank") continue;
        const raw = values[String(s.id)];
        const trimmed = raw?.trim() ?? "";
        const candidates = [s.answer, ...(s.accepted ?? [])];
        if (!trimmed) {
          unanswered++;
          blanks[s.id] = { id: s.id, status: "unanswered", yourAnswer: null, expected: s.answer };
          continue;
        }
        const got = normalizeAnswer(trimmed, s.format);
        const matched = candidates.some((c) => normalizeAnswer(c, s.format) === got);
        if (matched) {
          correct++;
          blanks[s.id] = { id: s.id, status: "correct", yourAnswer: trimmed, expected: s.answer };
        } else {
          incorrect++;
          blanks[s.id] = { id: s.id, status: "incorrect", yourAnswer: trimmed, expected: s.answer };
        }
      }
    }
  }

  const maxScore = correct + incorrect + unanswered;
  const percent = maxScore > 0 ? Math.round((correct / maxScore) * 1000) / 10 : null;
  return { score: correct, maxScore, percent, correct, incorrect, unanswered, blanks };
}

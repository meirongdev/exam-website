import type { AnswerKey, Item } from "@/schema/content";
import { normalizeAnswer } from "./normalize";

/** A student's response: an option key for choice items, free text otherwise. */
export type ResponseValue = string | null | undefined;

export type ItemResult =
  | { status: "correct"; score: number; max: number }
  | { status: "incorrect"; score: 0; max: number }
  | { status: "unanswered"; score: 0; max: number }
  /** Writing: not auto-graded, excluded from the auto score. */
  | { status: "manual"; score: 0; max: 0 };

export class UngradableItemError extends Error {}

export function isBlank(value: ResponseValue): boolean {
  return value == null || value.trim() === "";
}

export function matchesKey(answer: AnswerKey, value: string): boolean {
  switch (answer.kind) {
    case "choice":
      return value.trim().toUpperCase() === answer.correct;
    case "text": {
      const got = normalizeAnswer(value, answer.format);
      return answer.accepted.some((a) => normalizeAnswer(a, answer.format) === got);
    }
    case "rubric":
      return false;
  }
}

/**
 * Pure grading of a single item. Throws if an auto-gradable item has no
 * answer key — such items must never reach students (publish is blocked).
 */
export function gradeItem(item: Pick<Item, "prompt" | "answer" | "points">, value: ResponseValue): ItemResult {
  if (item.prompt.type === "writing") return { status: "manual", score: 0, max: 0 };
  if (!item.answer) throw new UngradableItemError("item has no answer key");
  const max = item.points;
  if (isBlank(value)) return { status: "unanswered", score: 0, max };
  return matchesKey(item.answer, value!)
    ? { status: "correct", score: max, max }
    : { status: "incorrect", score: 0, max };
}

export type GradedItem = { number: number; result: ItemResult };

export type ScoreSummary = {
  score: number;
  max: number;
  /** 0–100, rounded to one decimal; null when nothing is auto-gradable. */
  percent: number | null;
  correct: number;
  incorrect: number;
  unanswered: number;
  manual: number;
};

export function summarize(results: ItemResult[]): ScoreSummary {
  const s: ScoreSummary = { score: 0, max: 0, percent: null, correct: 0, incorrect: 0, unanswered: 0, manual: 0 };
  for (const r of results) {
    s.score += r.score;
    s.max += r.max;
    s[r.status] += 1;
  }
  s.percent = s.max > 0 ? Math.round((s.score / s.max) * 1000) / 10 : null;
  return s;
}

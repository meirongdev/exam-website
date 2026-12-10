import type { AnswerKey, Item } from "@/schema/content";
import { isManualItemType } from "@/schema/item-types";
import { normalizeAnswer } from "./normalize";

/** A student's response: an option key for choice items, free text otherwise. */
export type ResponseValue = string | null | undefined;

export type ItemResult =
  | { status: "correct"; score: number; max: number }
  | { status: "incorrect"; score: 0; max: number }
  | { status: "unanswered"; score: 0; max: number }
  /** Writing: not auto-graded. The admin marks it later (see `summarize` for when it enters the total). */
  | { status: "manual"; score: 0; max: 0 };

/**
 * Writing items are imported with 0 points; marks are then out of this many. A2 Key Part 6 (email)
 * and Part 7 (picture story) are each out of 15: content, organisation and language, 0–5 each.
 */
export const DEFAULT_WRITING_POINTS = 15;

/** The most a writing item can be marked out of: its own points, or the default when it has none. */
export function writingMax(item: Pick<Item, "points">): number {
  return item.points > 0 ? item.points : DEFAULT_WRITING_POINTS;
}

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
  if (isManualItemType(item.prompt.type)) return { status: "manual", score: 0, max: 0 };
  if (!item.answer) throw new UngradableItemError("item has no answer key");
  const max = item.points;
  if (isBlank(value)) return { status: "unanswered", score: 0, max };
  return matchesKey(item.answer, value!)
    ? { status: "correct", score: max, max }
    : { status: "incorrect", score: 0, max };
}

export type GradedItem = { number: number; result: ItemResult };

/** One item as it enters the attempt's score. `graded` only matters for writing (`manual`) items. */
export type ScoredItem = { status: ItemResult["status"]; score: number; max: number; graded?: boolean };

export type ScoreSummary = {
  score: number;
  max: number;
  /** 0–100, rounded to one decimal; null when nothing is gradable. */
  percent: number | null;
  correct: number;
  incorrect: number;
  unanswered: number;
  /** All writing items, marked or not. */
  manual: number;
  /** Writing items still waiting for the admin's mark. */
  writingPending: number;
  /** Marks given so far, and what they were out of (only the marked items). */
  writingScore: number;
  writingMax: number;
};

/**
 * What an item adds to the total. Writing is left out while any writing item of the attempt is
 * still unmarked, so the total never moves twice (objective only, then objective plus writing).
 */
export function scoreCounted(r: ScoredItem, writingPending: number): { score: number; max: number } {
  return r.status === "manual" && writingPending > 0 ? { score: 0, max: 0 } : { score: r.score, max: r.max };
}

export function summarize(results: ScoredItem[]): ScoreSummary {
  const s: ScoreSummary = {
    score: 0,
    max: 0,
    percent: null,
    correct: 0,
    incorrect: 0,
    unanswered: 0,
    manual: 0,
    writingPending: 0,
    writingScore: 0,
    writingMax: 0,
  };
  for (const r of results) {
    s[r.status] += 1;
    if (r.status !== "manual") continue;
    if (r.graded) {
      s.writingScore += r.score;
      s.writingMax += r.max;
    } else {
      s.writingPending += 1;
    }
  }
  for (const r of results) {
    const c = scoreCounted(r, s.writingPending);
    s.score += c.score;
    s.max += c.max;
  }
  s.percent = s.max > 0 ? Math.round((s.score / s.max) * 1000) / 10 : null;
  return s;
}

import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { responses } from "@/db/schema";
import { loadStudyMaterialsByPartIds } from "@/content/study";
import type { ItemRow, LoadedPaper, PartRow } from "@/content/types";
import { scoreCounted, summarize, writingMax } from "@/grading/grade";
import { formatItemStem, formatOptionValue, isManualItemType } from "@/schema/item-types";
import { AttemptError } from "./errors";
import { checkResultOf, itemsInScope, loadPaper, ownAttempt, type AttemptRow, type ResponseRow } from "./helpers";
import type { AttemptResult, ResultItem, ResultStudyPart } from "./types";

/** Builds graded attempt results from frozen response snapshots. */

export function stemOf(item: ItemRow, part: PartRow): string | null {
  return formatItemStem(item.prompt, item.number, part.number);
}

export function displayValue(item: ItemRow, part: PartRow, value: string | null): string | null {
  return formatOptionValue(item.prompt, part.stimulus, value);
}

/** A student's own result. Other students' attempts are refused here; admins go through `buildAttemptResult`. */
export async function getAttemptResult(db: Db, studentId: number, attemptId: number): Promise<AttemptResult> {
  return buildAttemptResult(db, await ownAttempt(db, studentId, attemptId));
}

/**
 * Builds the result of a submitted attempt from the grading snapshots in `responses`. It does no
 * ownership check: callers must have authorised the read (the student's own attempt, or an admin).
 */
export async function buildAttemptResult(
  db: Db,
  a: AttemptRow,
  preloaded?: { loaded?: LoadedPaper; rows?: ResponseRow[] },
): Promise<AttemptResult> {
  if (!a.submittedAt) throw new AttemptError("尚未交卷", "not_submitted");
  const [{ test, paper }, rows] = await Promise.all([
    preloaded?.loaded ? Promise.resolve(preloaded.loaded) : loadPaper(db, a.paperId),
    preloaded?.rows ? Promise.resolve(preloaded.rows) : db.select().from(responses).where(eq(responses.attemptId, a.id)),
  ]);
  const byItem = new Map(rows.map((x) => [x.itemId, x]));

  const items: ResultItem[] = itemsInScope(paper, a.itemIds).map(({ item, part }) => {
    const r = byItem.get(item.id);
    const status = r?.status ?? "unanswered";
    const graded = checkResultOf(r, item, part, status);
    const manual = isManualItemType(item.prompt.type);
    return {
      itemId: item.id,
      number: item.number,
      part: part.number,
      type: item.prompt.type,
      stem: stemOf(item, part),
      value: r?.value ?? null,
      yourAnswer: displayValue(item, part, r?.value ?? null),
      status,
      score: r?.score ?? 0,
      max: r?.maxScore ?? (manual ? 0 : item.points),
      correctAnswer: graded.correctAnswer,
      explanation: graded.explanation,
      graded: manual && r?.gradedAt != null,
      feedback: manual ? (r?.feedback ?? null) : null,
      markMax: manual ? (r?.gradedAt != null && r.maxScore ? r.maxScore : writingMax(item)) : null,
    };
  });
  const partNumbers = [...new Set(items.map((i) => i.part))];
  const summary = summarize(items.map((i) => ({ status: i.status, score: i.score, max: i.max, graded: i.graded })));

  let studyParts: ResultStudyPart[] = [];
  if (paper.kind === "listening" && partNumbers.length > 0) {
    const scopeParts = paper.parts.filter((p) => partNumbers.includes(p.number));
    const studyMap = await loadStudyMaterialsByPartIds(
      db,
      scopeParts.map((p) => p.id),
    );
    studyParts = scopeParts
      .filter((p) => studyMap.has(p.id))
      .map((p) => {
        const m = studyMap.get(p.id)!;
        return {
          partId: p.id,
          number: p.number,
          audioAsset: p.audioAsset,
          scriptBlocks: m.scriptBlocks,
          vocabulary: m.vocabulary,
        };
      });
  }

  return {
    id: a.id,
    paperId: a.paperId,
    testTitle: test.title,
    kind: paper.kind,
    mode: a.mode,
    isRetry: a.retryOf != null,
    startedAt: a.startedAt,
    submittedAt: a.submittedAt,
    score: summary.score,
    max: summary.max,
    percent: summary.percent,
    counts: { correct: summary.correct, incorrect: summary.incorrect, unanswered: summary.unanswered, manual: summary.manual },
    writing: { total: summary.manual, pending: summary.writingPending, score: summary.writingScore, max: summary.writingMax },
    parts: partNumbers.map((n) => {
      const its = items.filter((i) => i.part === n).map((i) => scoreCounted(i, summary.writingPending));
      return { number: n, score: its.reduce((s, i) => s + i.score, 0), max: its.reduce((s, i) => s + i.max, 0) };
    }),
    items,
    studyParts,
  };
}

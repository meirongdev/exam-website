import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { attempts, responses } from "@/db/schema";
import { loadSinglePaper } from "@/content/repository";
import type { ItemRow, LoadedPaper, PaperRow, PartRow } from "@/content/types";
import type { ItemResult } from "@/grading/grade";
import { AttemptError } from "./errors";
import type { CheckResult } from "./types";
import { displayAnswer } from "./view";

/** Late saves within this window after the deadline are still accepted (network lag). */
export const DEADLINE_GRACE_MS = 30_000;

export type AttemptRow = typeof attempts.$inferSelect;
export type ResponseRow = typeof responses.$inferSelect;

export async function loadPaper(db: Db, paperId: number): Promise<LoadedPaper> {
  const loaded = await loadSinglePaper(db, paperId);
  if (!loaded) throw new AttemptError("试卷不存在", "not_found");
  return loaded;
}

export async function ownAttempt(db: Db, studentId: number, attemptId: number): Promise<AttemptRow> {
  const [a] = await db.select().from(attempts).where(eq(attempts.id, attemptId));
  if (!a || a.studentId !== studentId) throw new AttemptError("作答记录不存在", "not_found");
  return a;
}

export function itemsInScope(paper: PaperRow, itemIds: number[]): { item: ItemRow; part: PartRow }[] {
  const byId = new Map(paper.parts.flatMap((part) => part.items.map((item) => [item.id, { item, part }] as const)));
  return itemIds.map((id) => byId.get(id)).filter((x): x is { item: ItemRow; part: PartRow } => !!x);
}

export function isExpired(a: AttemptRow, now: Date): boolean {
  return a.deadlineAt != null && now.getTime() > a.deadlineAt.getTime() + DEADLINE_GRACE_MS;
}

/**
 * For submitted attempts: how many of their writing items still wait for the admin's mark.
 * Attempts with none are absent from the map. Counts only; carries no answers.
 */
export async function countPendingWriting(db: Db, attemptIds: number[]): Promise<Map<number, number>> {
  if (!attemptIds.length) return new Map();
  const rows = await db
    .select({ attemptId: responses.attemptId, n: sql<number>`count(*)::int` })
    .from(responses)
    .innerJoin(attempts, eq(attempts.id, responses.attemptId))
    .where(and(inArray(responses.attemptId, attemptIds), isNotNull(attempts.submittedAt), eq(responses.status, "manual"), isNull(responses.gradedAt)))
    .groupBy(responses.attemptId);
  return new Map(rows.map((r) => [r.attemptId, r.n]));
}

/** What gets frozen into a response when it is graded. */
export function gradedSnapshot(item: ItemRow, part: PartRow, result: ItemResult): Partial<ResponseRow> {
  return {
    status: result.status,
    score: result.score,
    maxScore: result.max,
    correctAnswer: displayAnswer(item, part),
    explanation: item.explanation,
  };
}

/**
 * Answer and explanation as they were when this response was graded. Rows graded before
 * snapshots existed (maxScore is null) fall back to the current item.
 */
export function checkResultOf(r: ResponseRow | undefined, item: ItemRow, part: PartRow, status: ItemResult["status"]): CheckResult {
  if (r && r.maxScore != null) return { status, correctAnswer: r.correctAnswer, explanation: r.explanation };
  return { status, correctAnswer: displayAnswer(item, part), explanation: item.explanation };
}

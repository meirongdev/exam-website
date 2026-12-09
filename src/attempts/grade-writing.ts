import "server-only";
import { eq, and } from "drizzle-orm";
import type { Db } from "@/db";
import { attempts, responses } from "@/db/schema";
import { isBlank, writingMax } from "@/grading/grade";
import { AttemptError } from "./errors";
import { buildAttemptResult, itemsInScope, loadPaper } from "./service";

/**
 * The admin's mark for a writing item (docs/writing-grading-plan.md). This is the only write path
 * for writing marks and has no ownership check: the caller must have passed `requireAdmin()`.
 * Nothing here is reachable from a student route.
 */

export const MAX_FEEDBACK_LENGTH = 2000;

export type WritingMark = { score: number; feedback: string | null };

export type WritingMarked = {
  /** What this item got, and what it is out of (fixed when it was first marked). */
  score: number;
  max: number;
  /** Writing items of the attempt still unmarked. While any is, the attempt's total excludes writing. */
  pending: number;
  /** The attempt's total as it now stands. */
  total: { score: number; max: number };
};

/**
 * Marks one writing response of a submitted attempt and brings `attempts.score / maxScore` (which
 * the lists read) in line with what the result page computes from the responses. Marking again
 * overwrites; the maximum is fixed by the first marking so a student never sees the denominator move.
 */
export async function gradeWriting(db: Db, attemptId: number, itemId: number, mark: WritingMark, now: Date): Promise<WritingMarked> {
  const [a] = await db.select().from(attempts).where(eq(attempts.id, attemptId));
  if (!a) throw new AttemptError("作答记录不存在", "not_found");
  if (!a.submittedAt) throw new AttemptError("这次作答还没有交卷，不能批改", "not_submitted");

  const [loaded, [row]] = await Promise.all([
    loadPaper(db, a.paperId),
    db.select().from(responses).where(and(eq(responses.attemptId, attemptId), eq(responses.itemId, itemId))),
  ]);
  const found = itemsInScope(loaded.paper, a.itemIds).find((x) => x.item.id === itemId);
  if (!found) throw new AttemptError("题目不在这次作答范围内");
  if (found.item.prompt.type !== "writing") throw new AttemptError("只有写作题需要批改");
  if (!row || isBlank(row.value)) throw new AttemptError("学生没有写这道题，无需批改");

  const max = row.gradedAt != null && row.maxScore != null && row.maxScore > 0 ? row.maxScore : writingMax(found.item);
  if (!Number.isInteger(mark.score) || mark.score < 0 || mark.score > max) throw new AttemptError(`得分必须是 0 到 ${max} 的整数`);
  const feedback = mark.feedback?.trim() || null;
  if (feedback && feedback.length > MAX_FEEDBACK_LENGTH) throw new AttemptError(`评语最多 ${MAX_FEEDBACK_LENGTH} 字`);

  return db.transaction(async (tx) => {
    await tx
      .update(responses)
      .set({ score: mark.score, maxScore: max, feedback, gradedAt: now, updatedAt: now })
      .where(and(eq(responses.attemptId, attemptId), eq(responses.itemId, itemId)));
    // The same function the result page uses, so the two cannot disagree.
    const result = await buildAttemptResult(tx as unknown as Db, a, { loaded });
    await tx.update(attempts).set({ score: result.score, maxScore: result.max }).where(eq(attempts.id, attemptId));
    return { score: mark.score, max, pending: result.writing.pending, total: { score: result.score, max: result.max } };
  });
}

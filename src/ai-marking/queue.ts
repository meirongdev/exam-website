import { and, asc, eq, isNotNull, lte, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { attempts, writingAiDrafts, type AiDraftStatus } from "@/db/schema";
import { MAX_TRIES, RETRY_DELAY_MS, STALE_RUNNING_MS } from "./config";

/**
 * The queue of writing answers waiting for an AI draft, and the drafts themselves. The table is the
 * queue: a worker that dies loses nothing. Admin-only data: a student route must never read it
 * (docs/writing-grading-plan.md §8.3).
 */

export type DraftRow = typeof writingAiDrafts.$inferSelect;
export type DraftKey = { attemptId: number; itemId: number };

const same = (k: DraftKey) => and(eq(writingAiDrafts.attemptId, k.attemptId), eq(writingAiDrafts.itemId, k.itemId));

/** Queues drafts for these answers (already known to be unmarked writing with text). Existing drafts are left alone. */
export async function enqueueDrafts(db: Db, attemptId: number, itemIds: number[], now: Date): Promise<void> {
  if (itemIds.length === 0) return;
  await db
    .insert(writingAiDrafts)
    .values(itemIds.map((itemId) => ({ attemptId, itemId, queuedAt: now })))
    .onConflictDoNothing();
}

/** Puts one answer back at the end of the queue, for the admin's "generate / try again": an earlier draft is cleared. */
export async function requeueDraft(db: Db, key: DraftKey, now: Date): Promise<void> {
  await db
    .insert(writingAiDrafts)
    .values({ ...key, queuedAt: now })
    .onConflictDoUpdate({
      target: [writingAiDrafts.attemptId, writingAiDrafts.itemId],
      set: {
        status: "pending",
        tries: 0,
        score: null,
        maxScore: null,
        feedback: null,
        details: null,
        model: null,
        promptVersion: null,
        error: null,
        queuedAt: now,
        startedAt: null,
        finishedAt: null,
      },
    });
}

/**
 * Takes the oldest draft that is due and marks it running, or returns null. The row lock with
 * SKIP LOCKED means two workers never take the same draft.
 */
export async function claimNext(db: Db, now: Date): Promise<DraftRow | null> {
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(writingAiDrafts)
      .where(and(eq(writingAiDrafts.status, "pending"), lte(writingAiDrafts.queuedAt, now)))
      .orderBy(asc(writingAiDrafts.queuedAt), asc(writingAiDrafts.attemptId), asc(writingAiDrafts.itemId))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) return null;
    const [claimed] = await tx
      .update(writingAiDrafts)
      .set({ status: "running", startedAt: now, tries: next.tries + 1 })
      .where(same(next))
      .returning();
    return claimed ?? null;
  });
}

export async function finishDraft(
  db: Db,
  key: DraftKey,
  draft: { score: number | null; maxScore: number; feedback: string; details: DraftRow["details"]; model: string; promptVersion: string },
  now: Date,
): Promise<void> {
  await db
    .update(writingAiDrafts)
    .set({ status: "done", ...draft, error: null, finishedAt: now })
    .where(same(key));
}

/** A try failed: wait and try again, or give up once the tries are used up. Returns the new status. */
export async function failDraft(db: Db, row: DraftRow, error: string, now: Date): Promise<AiDraftStatus> {
  const giveUp = row.tries >= MAX_TRIES;
  await db
    .update(writingAiDrafts)
    .set(
      giveUp
        ? { status: "failed", error, finishedAt: now }
        : { status: "pending", error, queuedAt: new Date(now.getTime() + RETRY_DELAY_MS * row.tries), startedAt: null },
    )
    .where(same(row));
  return giveUp ? "failed" : "pending";
}

/** The answer no longer needs a draft (the teacher marked it first, or it is gone). */
export async function dropDraft(db: Db, key: DraftKey): Promise<void> {
  await db.delete(writingAiDrafts).where(same(key));
}

/** Drafts left `running` by a process that died go back in the queue (or fail, if they keep killing it). */
export async function recoverStale(db: Db, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_RUNNING_MS);
  const stale = await db
    .select()
    .from(writingAiDrafts)
    .where(and(eq(writingAiDrafts.status, "running"), lte(writingAiDrafts.startedAt, cutoff)));
  for (const row of stale) {
    const giveUp = row.tries >= MAX_TRIES;
    await db
      .update(writingAiDrafts)
      .set(giveUp ? { status: "failed", error: "处理中断（服务重启或超时）", finishedAt: now } : { status: "pending", startedAt: null, queuedAt: now })
      .where(and(same(row), eq(writingAiDrafts.status, "running")));
  }
  return stale.length;
}

/** Drafts of one attempt, by item. */
export async function draftsOfAttempt(db: Db, attemptId: number): Promise<Map<number, DraftRow>> {
  const rows = await db.select().from(writingAiDrafts).where(eq(writingAiDrafts.attemptId, attemptId));
  return new Map(rows.map((r) => [r.itemId, r]));
}

/** For /api/metrics: current draft row count per status (`pending`, `running`, `done`, `failed`). */
export async function countDraftsByStatus(db: Db): Promise<Record<AiDraftStatus, number>> {
  const rows = await db
    .select({ status: writingAiDrafts.status, n: sql<number>`count(*)::int` })
    .from(writingAiDrafts)
    .groupBy(writingAiDrafts.status);
  const out: Record<AiDraftStatus, number> = { pending: 0, running: 0, done: 0, failed: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}

/** For the paper list: on each paper, how many submitted attempts have an answer with a finished draft that the teacher has not marked yet. */
export async function countAttemptsWithDraftReadyByPaper(db: Db): Promise<Map<number, number>> {
  const rows = await db
    .select({ paperId: attempts.paperId, n: sql<number>`count(distinct ${attempts.id})::int` })
    .from(writingAiDrafts)
    .innerJoin(attempts, eq(attempts.id, writingAiDrafts.attemptId))
    .where(
      and(
        isNotNull(attempts.submittedAt),
        eq(writingAiDrafts.status, "done"),
        sql`not exists (select 1 from responses r where r.attempt_id = ${writingAiDrafts.attemptId} and r.item_id = ${writingAiDrafts.itemId} and r.graded_at is not null)`,
      ),
    )
    .groupBy(attempts.paperId);
  return new Map(rows.map((r) => [r.paperId, r.n]));
}

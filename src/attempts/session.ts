import { and, eq, isNull, sql } from "drizzle-orm";
import { aiMarkingEnabled } from "@/ai-marking/config";
import { enqueueDrafts } from "@/ai-marking/queue";
import { answerBlockers } from "@/content/checks";
import type { PaperRow } from "@/content/types";
import type { Db } from "@/db";
import { isPgErrorCode } from "@/db/errors";
import { attempts, responses } from "@/db/schema";
import { gradeItem, isBlank, summarize, writingMax, type ItemResult, type ScoredItem } from "@/grading/grade";
import { logger, serializeError } from "@/lib/logger";
import { isManualItemType } from "@/schema/item-types";
import { AttemptError } from "./errors";
import { checkResultOf, gradedSnapshot, isExpired, itemsInScope, loadPaper, ownAttempt, type AttemptRow, type ResponseRow } from "./helpers";
import { getPaperContent } from "./paper-cache";
import type { AttemptState, CheckResult, Mode } from "./types";
import { restrictStudentPaper } from "./view";

/**
 * Active attempt lifecycle: starting, retrying, reading state, autosaving,
 * practice checks, and submission. Every entry point enforces student ownership.
 */

const MAX_ANSWER_LENGTH = 5000;

/** The student's unsubmitted exam on this paper, if any (at most one, enforced by a unique index). */
async function openExam(db: Db, studentId: number, paperId: number): Promise<AttemptRow | undefined> {
  const [a] = await db
    .select()
    .from(attempts)
    .where(and(eq(attempts.studentId, studentId), eq(attempts.paperId, paperId), eq(attempts.mode, "exam"), isNull(attempts.submittedAt)));
  return a;
}

/**
 * Creates an attempt. An exam never runs twice at once: if the student already has an
 * unfinished exam on this paper, that one is returned (same clock), unless it has expired,
 * in which case it is submitted first and a fresh exam starts.
 */
async function createAttempt(db: Db, studentId: number, paper: PaperRow, mode: Mode, itemIds: number[], retryOf: number | null, now: Date) {
  if (mode === "exam") {
    const open = await openExam(db, studentId, paper.id);
    if (open && !isExpired(open, now)) return open.id;
    if (open) await submitAttempt(db, studentId, open.id, now);
  }
  try {
    const [row] = await db
      .insert(attempts)
      .values({
        studentId,
        paperId: paper.id,
        mode,
        itemIds,
        retryOf,
        startedAt: now,
        deadlineAt: mode === "exam" ? new Date(now.getTime() + paper.durationMin * 60_000) : null,
      })
      .returning({ id: attempts.id });
    return row.id;
  } catch (e) {
    // Two starts raced; the other one won. Join it.
    const open = mode === "exam" && isPgErrorCode(e, "23505") ? await openExam(db, studentId, paper.id) : undefined;
    if (open) return open.id;
    throw e;
  }
}

export async function startAttempt(
  db: Db,
  studentId: number,
  input: { paperId: number; mode: Mode; partNumbers?: number[] },
  now: Date,
): Promise<number> {
  const { paper } = await loadPaper(db, input.paperId);
  if (paper.status !== "published") throw new AttemptError("试卷未发布", "unpublished");
  // Defence in depth: never let students answer a paper whose keys are not confirmed.
  if (answerBlockers(paper).length) throw new AttemptError("试卷暂不可用");

  const parts =
    input.mode === "practice" && input.partNumbers?.length
      ? paper.parts.filter((p) => input.partNumbers!.includes(p.number))
      : paper.parts;
  const itemIds = parts.flatMap((p) => p.items.map((i) => i.id));
  if (!itemIds.length) throw new AttemptError("没有可做的题目");
  return createAttempt(db, studentId, paper, input.mode, itemIds, null, now);
}

/** Start a new attempt from an earlier one: only the wrong items (practice), or everything again (same mode). */
export async function startRetry(db: Db, studentId: number, attemptId: number, which: "wrong" | "all", now: Date): Promise<number> {
  const prev = await ownAttempt(db, studentId, attemptId);
  if (!prev.submittedAt) throw new AttemptError("请先交卷", "not_submitted");
  const { paper } = await loadPaper(db, prev.paperId);
  if (paper.status !== "published") throw new AttemptError("试卷未发布", "unpublished");
  if (which === "all") return createAttempt(db, studentId, paper, prev.mode, prev.itemIds, prev.id, now);

  const rows = await db.select().from(responses).where(eq(responses.attemptId, prev.id));
  const wrong = new Set(rows.filter((r) => r.status === "incorrect" || r.status === "unanswered").map((r) => r.itemId));
  const itemIds = prev.itemIds.filter((id) => wrong.has(id));
  if (!itemIds.length) throw new AttemptError("没有错题，全部正确！");
  return createAttempt(db, studentId, paper, "practice", itemIds, prev.id, now);
}

/** Loads an attempt for answering. An exam past its deadline is submitted first. */
export async function getAttemptState(db: Db, studentId: number, attemptId: number, now: Date): Promise<AttemptState> {
  let a = await ownAttempt(db, studentId, attemptId);
  if (!a.submittedAt && isExpired(a, now)) {
    await submitAttempt(db, studentId, attemptId, now);
    a = await ownAttempt(db, studentId, attemptId);
  }
  const [rows, { testTitle, paper: whole }] = await Promise.all([
    db.select().from(responses).where(eq(responses.attemptId, a.id)),
    getPaperContent(db, a.paperId),
  ]);
  // The paper is the shared, cached student view narrowed to this attempt. The answer key is only
  // needed for checked responses graded before snapshots existed (maxScore null): load it then.
  const view = restrictStudentPaper(whole, a.itemIds);
  const inScope = new Set(view.parts.flatMap((pt) => pt.items.map((i) => i.id)));
  const legacy = rows.some((r) => r.checked && r.status && r.maxScore == null && inScope.has(r.itemId));
  const full = legacy ? new Map(itemsInScope((await loadPaper(db, a.paperId)).paper, a.itemIds).map((x) => [x.item.id, x])) : null;
  const out: AttemptState["responses"] = {};
  for (const r of rows) {
    let checked: CheckResult | null = null;
    if (r.checked && r.status && inScope.has(r.itemId)) {
      const x = full?.get(r.itemId);
      checked = r.maxScore != null || !x ? { status: r.status, correctAnswer: r.correctAnswer, explanation: r.explanation } : checkResultOf(r, x.item, x.part, r.status);
    }
    out[r.itemId] = { value: r.value, flagged: r.flagged, checked };
  }
  return {
    id: a.id,
    mode: a.mode,
    paper: { ...view, title: testTitle },
    startedAt: a.startedAt,
    deadlineAt: a.deadlineAt,
    submitted: !!a.submittedAt,
    isRetry: a.retryOf != null,
    responses: out,
  };
}

type GradedUpsert = {
  attemptId: number;
  itemId: number;
  checked?: boolean;
  status: ItemResult["status"];
  score: number;
  maxScore: number;
  correctAnswer: string | null;
  explanation: string | null;
  gradedAt?: Date | null;
  updatedAt: Date;
};

async function batchUpsertGradedResponses(db: Db, rows: GradedUpsert[], opts: { markChecked?: boolean; includeGradedAt?: boolean }, now: Date) {
  if (rows.length === 0) return;
  await db
    .insert(responses)
    .values(rows)
    .onConflictDoUpdate({
      target: [responses.attemptId, responses.itemId],
      set: {
        ...(opts.markChecked ? { checked: sql`excluded.checked` } : {}),
        status: sql`excluded.status`,
        score: sql`excluded.score`,
        maxScore: sql`excluded.max_score`,
        correctAnswer: sql`excluded.correct_answer`,
        explanation: sql`excluded.explanation`,
        ...(opts.includeGradedAt ? { gradedAt: sql`coalesce(excluded.graded_at, ${responses.gradedAt})` } : {}),
        updatedAt: now,
      },
    });
}

export async function saveResponse(
  db: Db,
  studentId: number,
  attemptId: number,
  itemId: number,
  patch: { value?: string | null; flagged?: boolean },
  now: Date,
): Promise<void> {
  const a = await ownAttempt(db, studentId, attemptId);
  if (a.submittedAt) throw new AttemptError("已交卷，不能再修改");
  if (isExpired(a, now)) throw new AttemptError("考试时间已到");
  if (!a.itemIds.includes(itemId)) throw new AttemptError("题目不在本次作答范围内");
  if (patch.value != null && patch.value.length > MAX_ANSWER_LENGTH) throw new AttemptError("答案过长");

  const set: Partial<ResponseRow> = {};
  if (patch.value !== undefined) set.value = patch.value === "" ? null : patch.value;
  if (patch.flagged !== undefined) set.flagged = patch.flagged;

  if (patch.value !== undefined) {
    // Reject edits to already-checked practice items atomically in one roundtrip.
    const saved = await db
      .insert(responses)
      .values({ attemptId, itemId, ...set, updatedAt: now })
      .onConflictDoUpdate({
        target: [responses.attemptId, responses.itemId],
        set: { ...set, updatedAt: now },
        setWhere: eq(responses.checked, false),
      })
      .returning({ itemId: responses.itemId });
    if (saved.length === 0) throw new AttemptError("这道题已经检查过，不能修改");
    return;
  }

  await db
    .insert(responses)
    .values({ attemptId, itemId, ...set, updatedAt: now })
    .onConflictDoUpdate({ target: [responses.attemptId, responses.itemId], set: { ...set, updatedAt: now } });
}

/** Practice mode: grade some items now and lock them. Returns their results. */
export async function checkItems(
  db: Db,
  studentId: number,
  attemptId: number,
  itemIds: number[],
  now: Date,
): Promise<Record<number, CheckResult>> {
  const a = await ownAttempt(db, studentId, attemptId);
  if (a.mode !== "practice") throw new AttemptError("考试模式交卷后才能看答案");
  if (a.submittedAt) throw new AttemptError("已交卷");
  const [{ paper }, rows] = await Promise.all([
    loadPaper(db, a.paperId),
    db.select().from(responses).where(eq(responses.attemptId, attemptId)),
  ]);
  const byItem = new Map(rows.map((x) => [x.itemId, x]));
  const scope = itemsInScope(paper, a.itemIds.filter((id) => itemIds.includes(id)));
  const out: Record<number, CheckResult> = {};
  const batch: GradedUpsert[] = [];
  for (const { item, part } of scope) {
    const r = byItem.get(item.id);
    const result = gradeItem(item, r?.value);
    const snap = gradedSnapshot(item, part, result);
    batch.push({
      attemptId,
      itemId: item.id,
      checked: true,
      status: result.status,
      score: result.score,
      maxScore: result.max,
      correctAnswer: snap.correctAnswer ?? null,
      explanation: snap.explanation ?? null,
      updatedAt: now,
    });
    out[item.id] = { status: result.status, correctAnswer: snap.correctAnswer ?? null, explanation: snap.explanation ?? null };
  }
  await batchUpsertGradedResponses(db, batch, { markChecked: true }, now);
  return out;
}

export async function submitAttempt(db: Db, studentId: number, attemptId: number, now: Date): Promise<void> {
  const start = performance.now();
  const a = await ownAttempt(db, studentId, attemptId);
  if (a.submittedAt) return;
  const [{ paper }, rows] = await Promise.all([
    loadPaper(db, a.paperId),
    db.select().from(responses).where(eq(responses.attemptId, attemptId)),
  ]);
  const byItem = new Map(rows.map((x) => [x.itemId, x]));
  const results: ScoredItem[] = [];
  const toDraft: number[] = [];
  const batch: GradedUpsert[] = [];
  for (const { item, part } of itemsInScope(paper, a.itemIds)) {
    const r = byItem.get(item.id);
    const result = gradeItem(item, r?.value);
    const snap = gradedSnapshot(item, part, result);
    // Nothing to mark in a blank writing answer: it scores 0 now and never waits in the admin's queue.
    const manual = isManualItemType(item.prompt.type);
    const blankWriting = manual && isBlank(r?.value);
    const score = blankWriting ? 0 : (snap.score ?? 0);
    const maxScore = blankWriting ? writingMax(item) : (snap.maxScore ?? 0);
    if (manual && !blankWriting) toDraft.push(item.id);
    results.push({ status: result.status, score, max: maxScore, graded: blankWriting });
    batch.push({
      attemptId,
      itemId: item.id,
      status: result.status,
      score,
      maxScore,
      correctAnswer: snap.correctAnswer ?? null,
      explanation: snap.explanation ?? null,
      gradedAt: blankWriting ? now : null,
      updatedAt: now,
    });
  }
  const summary = summarize(results);
  // An exam submitted late (auto-submit on load) is stamped at its deadline.
  const submittedAt = a.deadlineAt && now > a.deadlineAt ? a.deadlineAt : now;
  await db.transaction(async (tx) => {
    await batchUpsertGradedResponses(tx as unknown as Db, batch, { includeGradedAt: true }, now);
    await tx.update(attempts).set({ submittedAt, score: summary.score, maxScore: summary.max }).where(eq(attempts.id, attemptId));
  });
  logger.info("attempt_submitted", {
    attemptId,
    paperId: a.paperId,
    mode: a.mode,
    itemCount: a.itemIds.length,
    writingQueued: toDraft.length,
    score: summary.score,
    maxScore: summary.max,
    durationMs: Math.round(performance.now() - start),
  });
  // The AI's draft marks are the admin's convenience: queuing them must never fail a submit. A draft that
  // did not get queued can be asked for from the admin page.
  if (toDraft.length > 0 && aiMarkingEnabled()) {
    try {
      await enqueueDrafts(db, attemptId, toDraft, now);
    } catch (e) {
      logger.error("ai_draft_enqueue_failed", { attemptId, count: toDraft.length, ...serializeError(e) });
    }
  }
}

import "server-only";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { attempts, responses, students } from "@/db/schema";
import type { PaperKind } from "@/schema/content";
import { AttemptError } from "./errors";
import {
  buildAttemptResult,
  countPendingWriting,
  DEADLINE_GRACE_MS,
  displayValue,
  itemsInScope,
  loadPaper,
  stemOf,
  type AttemptResult,
  type AttemptRow,
  type Mode,
} from "./service";

/**
 * What an admin sees of the students' attempts (docs/admin-results-plan.md). Everything here is
 * read-only and has no ownership check: the caller must have passed `requireAdmin()`. These
 * results carry answer keys and student data, so they are read straight from the database and
 * never go through the shared caches (which may only hold the answer-free student view).
 */

/**
 * - `submitted`: graded, counts in the statistics.
 * - `expired`: an exam past its deadline that was never submitted. The system only submits and
 *   grades it when the student opens it again (or starts the same exam again), so it can sit
 *   in this state for good. Viewing it here must not grade it: reads never write.
 * - `open`: still in progress (or a practice attempt that was simply left).
 */
export type AttemptStatus = "submitted" | "expired" | "open";

export function attemptStatus(a: Pick<AttemptRow, "submittedAt" | "mode" | "deadlineAt">, now: Date): AttemptStatus {
  if (a.submittedAt) return "submitted";
  if (a.mode === "exam" && a.deadlineAt && now.getTime() > a.deadlineAt.getTime() + DEADLINE_GRACE_MS) return "expired";
  return "open";
}

function percentOf(score: number | null, max: number | null): number | null {
  return score != null && max != null && max > 0 ? Math.round((score / max) * 1000) / 10 : null;
}

/** Whole paper, as opposed to chosen parts or only the wrong items of an earlier attempt. */
function coversWholePaper(a: Pick<AttemptRow, "itemIds">, paperItemIds: ReadonlySet<number>): boolean {
  return a.itemIds.length === paperItemIds.size && a.itemIds.every((id) => paperItemIds.has(id));
}

export type StudentRef = { id: number; username: string; displayName: string; disabled: boolean };

export type AttemptBrief = {
  id: number;
  mode: Mode;
  status: AttemptStatus;
  isRetry: boolean;
  wholePaper: boolean;
  startedAt: Date;
  submittedAt: Date | null;
  score: number | null;
  maxScore: number | null;
  percent: number | null;
  /** Writing items still unmarked (submitted attempts only). Until they are marked, the score covers the objective items only. */
  writingPending: number;
};

function brief(a: AttemptRow, paperItemIds: ReadonlySet<number>, now: Date, writingPending: number): AttemptBrief {
  return {
    id: a.id,
    mode: a.mode,
    status: attemptStatus(a, now),
    isRetry: a.retryOf != null,
    wholePaper: coversWholePaper(a, paperItemIds),
    startedAt: a.startedAt,
    submittedAt: a.submittedAt,
    score: a.score,
    maxScore: a.maxScore,
    percent: percentOf(a.score, a.maxScore),
    writingPending,
  };
}

const bySubmittedDesc = (x: AttemptBrief, y: AttemptBrief) => (y.submittedAt?.getTime() ?? 0) - (x.submittedAt?.getTime() ?? 0) || y.id - x.id;
const byStartedDesc = (x: AttemptBrief, y: AttemptBrief) => y.startedAt.getTime() - x.startedAt.getTime() || y.id - x.id;

// ---------------------------------------------------------------------------
// Overview of one paper
// ---------------------------------------------------------------------------

export type PaperResultRow = {
  student: StudentRef;
  attemptCount: number;
  /** The attempt that counts: the latest submitted whole-paper one. */
  counted: AttemptBrief | null;
  /** Best percentage over all submitted whole-paper attempts. */
  bestPercent: number | null;
  /** The most recent attempt of any kind (what to show when nothing counts yet). */
  latest: AttemptBrief | null;
  /** The earliest submitted attempt with writing still to mark, if any (where "去批改" goes). */
  firstToMark: AttemptBrief | null;
  /** How many of this student's attempts have writing to mark. */
  attemptsToMark: number;
};

export type PaperResults = {
  paper: { id: number; kind: PaperKind; status: "draft" | "published"; testId: number; testTitle: string };
  summary: {
    /** Students who are not disabled. */
    activeStudents: number;
    /** Of those, how many have a counted attempt. */
    submittedStudents: number;
    averagePercent: number | null;
    maxPercent: number | null;
    minPercent: number | null;
    /** Attempts of active students with writing to mark, and how many of the counted ones are among them (their % has no writing yet). */
    attemptsToMark: number;
    countedToMark: number;
  };
  rows: PaperResultRow[];
};

/**
 * One row per student, including those who have not done the paper. Disabled students are only
 * listed when they have attempts, and never enter the statistics.
 */
async function countPendingWritingForPaper(db: Db, paperId: number): Promise<Map<number, number>> {
  const rows = await db
    .select({ attemptId: responses.attemptId, n: sql<number>`count(*)::int` })
    .from(responses)
    .innerJoin(attempts, eq(attempts.id, responses.attemptId))
    .where(and(eq(attempts.paperId, paperId), isNotNull(attempts.submittedAt), eq(responses.status, "manual"), isNull(responses.gradedAt)))
    .groupBy(responses.attemptId);
  return new Map(rows.map((r) => [r.attemptId, r.n]));
}

export async function listPaperResults(db: Db, paperId: number, now: Date): Promise<PaperResults> {
  const [{ test, paper }, attemptRows, studentRows, pending] = await Promise.all([
    loadPaper(db, paperId),
    db.select().from(attempts).where(eq(attempts.paperId, paperId)),
    db
      .select({ id: students.id, username: students.username, displayName: students.displayName, disabled: students.disabled })
      .from(students)
      .orderBy(asc(students.username)),
    countPendingWritingForPaper(db, paperId),
  ]);
  const paperItemIds = new Set(paper.parts.flatMap((p) => p.items.map((i) => i.id)));
  const byStudent = new Map<number, AttemptBrief[]>();
  for (const a of attemptRows) {
    const list = byStudent.get(a.studentId) ?? [];
    list.push(brief(a, paperItemIds, now, pending.get(a.id) ?? 0));
    byStudent.set(a.studentId, list);
  }

  const rows: PaperResultRow[] = [];
  for (const student of studentRows) {
    const mine = byStudent.get(student.id) ?? [];
    if (student.disabled && !mine.length) continue;
    const full = mine.filter((a) => a.status === "submitted" && a.wholePaper).sort(bySubmittedDesc);
    const percents = full.map((a) => a.percent).filter((p): p is number => p != null);
    rows.push({
      student,
      attemptCount: mine.length,
      counted: full[0] ?? null,
      bestPercent: percents.length ? Math.max(...percents) : null,
      latest: [...mine].sort(byStartedDesc)[0] ?? null,
      firstToMark: [...mine].filter((a) => a.writingPending > 0).sort((x, y) => bySubmittedDesc(y, x))[0] ?? null,
      attemptsToMark: mine.filter((a) => a.writingPending > 0).length,
    });
  }

  const active = rows.filter((r) => !r.student.disabled);
  const counted = active.filter((r) => r.counted);
  const scored = counted.map((r) => r.counted!.percent).filter((p): p is number => p != null);
  return {
    paper: { id: paper.id, kind: paper.kind, status: paper.status, testId: test.id, testTitle: test.title },
    summary: {
      activeStudents: active.length,
      submittedStudents: counted.length,
      averagePercent: scored.length ? Math.round((scored.reduce((s, p) => s + p, 0) / scored.length) * 10) / 10 : null,
      maxPercent: scored.length ? Math.max(...scored) : null,
      minPercent: scored.length ? Math.min(...scored) : null,
      attemptsToMark: active.reduce((n, r) => n + r.attemptsToMark, 0),
      countedToMark: counted.filter((r) => r.counted!.writingPending > 0).length,
    },
    rows,
  };
}

/** For the paper list: how many students have handed in anything on each paper. */
export async function countSubmittedStudentsByPaper(db: Db): Promise<Map<number, number>> {
  const rows = await db
    .select({ paperId: attempts.paperId, n: sql<number>`count(distinct ${attempts.studentId})::int` })
    .from(attempts)
    .where(isNotNull(attempts.submittedAt))
    .groupBy(attempts.paperId);
  return new Map(rows.map((r) => [r.paperId, r.n]));
}

/** For the paper list: how many submitted attempts on each paper have writing waiting to be marked. */
export async function countAttemptsToMarkByPaper(db: Db): Promise<Map<number, number>> {
  const rows = await db
    .select({ paperId: attempts.paperId, n: sql<number>`count(distinct ${attempts.id})::int` })
    .from(responses)
    .innerJoin(attempts, eq(attempts.id, responses.attemptId))
    .where(and(isNotNull(attempts.submittedAt), eq(responses.status, "manual"), isNull(responses.gradedAt)))
    .groupBy(attempts.paperId);
  return new Map(rows.map((r) => [r.paperId, r.n]));
}

// ---------------------------------------------------------------------------
// One attempt
// ---------------------------------------------------------------------------

export type SavedAnswer = { itemId: number; number: number; part: number; type: string; stem: string | null; value: string | null; yourAnswer: string | null };

export type AttemptDetail = {
  student: StudentRef;
  paper: { id: number; kind: PaperKind; status: "draft" | "published"; testId: number; testTitle: string };
  attempt: AttemptBrief & { deadlineAt: Date | null };
  /** Graded result; only for a submitted attempt. */
  result: AttemptResult | null;
  /** The answers saved so far, shown (ungraded) when the attempt was never submitted. */
  saved: SavedAnswer[];
  /** All of this student's attempts on the paper, newest first. */
  siblings: AttemptBrief[];
};

export async function getAttemptDetail(db: Db, attemptId: number, now: Date): Promise<AttemptDetail> {
  const [a] = await db.select().from(attempts).where(eq(attempts.id, attemptId));
  if (!a) throw new AttemptError("作答记录不存在", "not_found");

  const [[student], loaded, sameStudentSamePaper, rows] = await Promise.all([
    db
      .select({ id: students.id, username: students.username, displayName: students.displayName, disabled: students.disabled })
      .from(students)
      .where(eq(students.id, a.studentId)),
    loadPaper(db, a.paperId),
    db
      .select()
      .from(attempts)
      .where(and(eq(attempts.studentId, a.studentId), eq(attempts.paperId, a.paperId)))
      .orderBy(desc(attempts.startedAt), desc(attempts.id)),
    db.select().from(responses).where(eq(responses.attemptId, a.id)),
  ]);
  if (!student) throw new AttemptError("作答记录不存在", "not_found");
  const { test, paper } = loaded;
  const paperItemIds = new Set(paper.parts.flatMap((p) => p.items.map((i) => i.id)));
  const pending = await countPendingWriting(db, sameStudentSamePaper.map((x) => x.id));
  const siblings = sameStudentSamePaper.map((x) => brief(x, paperItemIds, now, pending.get(x.id) ?? 0));

  const self = brief(a, paperItemIds, now, pending.get(a.id) ?? 0);
  let result: AttemptResult | null = null;
  let saved: SavedAnswer[] = [];
  if (a.submittedAt) {
    result = await buildAttemptResult(db, a, { loaded, rows });
  } else {
    const byItem = new Map(rows.map((r) => [r.itemId, r]));
    saved = itemsInScope(paper, a.itemIds).map(({ item, part }) => {
      const value = byItem.get(item.id)?.value ?? null;
      return { itemId: item.id, number: item.number, part: part.number, type: item.prompt.type, stem: stemOf(item, part), value, yourAnswer: displayValue(item, part, value) };
    });
  }
  return {
    student,
    paper: { id: paper.id, kind: paper.kind, status: paper.status, testId: test.id, testTitle: test.title },
    attempt: { ...self, deadlineAt: a.deadlineAt },
    result,
    saved,
    siblings,
  };
}

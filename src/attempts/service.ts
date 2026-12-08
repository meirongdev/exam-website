import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { aiMarkingEnabled } from "@/ai-marking/config";
import { enqueueDrafts } from "@/ai-marking/queue";
import type { Db } from "@/db";
import { attempts, papers, responses, tests } from "@/db/schema";
import { answerBlockers } from "@/content/checks";
import { getPaperTestId, loadTest, type ItemRow, type PaperRow, type PartRow, type TestRow } from "@/content/repository";
import { gradeItem, isBlank, scoreCounted, summarize, writingMax, type ItemResult, type ScoredItem } from "@/grading/grade";
import type { PaperKind } from "@/schema/content";
import { AttemptError } from "./errors";
import { getPaperContent, publishedTestSlugs } from "./paper-cache";
import { displayAnswer, restrictStudentPaper, type StudentPaper } from "./view";

/**
 * Student attempts: start, autosave, practice checks, submit, results, retries.
 * Every function takes the acting student's id and refuses other students' data.
 * Time is passed in (`now`) so deadline rules are testable.
 */

export type Mode = "exam" | "practice";

/** Late saves within this window after the deadline are still accepted (network lag). */
export const DEADLINE_GRACE_MS = 30_000;

export { AttemptError };

export type AttemptRow = typeof attempts.$inferSelect;
type ResponseRow = typeof responses.$inferSelect;

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

export async function loadPaper(db: Db, paperId: number): Promise<{ test: TestRow; paper: PaperRow }> {
  const testId = await getPaperTestId(db, paperId);
  const test = testId == null ? null : await loadTest(db, testId);
  const paper = test?.papers.find((p) => p.id === paperId);
  if (!test || !paper) throw new AttemptError("试卷不存在");
  return { test, paper };
}

async function ownAttempt(db: Db, studentId: number, attemptId: number): Promise<AttemptRow> {
  const [a] = await db.select().from(attempts).where(eq(attempts.id, attemptId));
  if (!a || a.studentId !== studentId) throw new AttemptError("作答记录不存在");
  return a;
}

export function itemsInScope(paper: PaperRow, itemIds: number[]): { item: ItemRow; part: PartRow }[] {
  const byId = new Map(paper.parts.flatMap((part) => part.items.map((item) => [item.id, { item, part }] as const)));
  return itemIds.map((id) => byId.get(id)).filter((x): x is { item: ItemRow; part: PartRow } => !!x);
}

// ---------------------------------------------------------------------------
// Paper list for the student home page
// ---------------------------------------------------------------------------

export type PaperListing = {
  paperId: number;
  testTitle: string;
  kind: PaperKind;
  durationMin: number;
  itemCount: number;
  inProgressAttemptId: number | null;
  attempts: number;
  best: { score: number; max: number } | null;
  last: { score: number; max: number; submittedAt: Date } | null;
};

export async function listPublishedPapers(db: Db, studentId: number): Promise<PaperListing[]> {
  const rows = await db
    .select({ paperId: papers.id, kind: papers.kind, durationMin: papers.durationMin, testId: tests.id, title: tests.title })
    .from(papers)
    .innerJoin(tests, eq(papers.testId, tests.id))
    .where(eq(papers.status, "published"))
    .orderBy(tests.id, papers.id);
  if (!rows.length) return [];
  const mine = await db
    .select()
    .from(attempts)
    .where(and(eq(attempts.studentId, studentId), inArray(attempts.paperId, rows.map((r) => r.paperId))))
    .orderBy(desc(attempts.startedAt));

  const out: PaperListing[] = [];
  for (const r of rows) {
    const { paper } = await getPaperContent(db, r.paperId); // shared and cached: no per-student reload of the whole paper
    const itemCount = countItems(paper);
    const own = mine.filter((a) => a.paperId === r.paperId);
    const done = own.filter((a) => a.submittedAt && a.itemIds.length === itemCount);
    const best = done.reduce<{ score: number; max: number } | null>(
      (b, a) => (!b || (a.score ?? 0) / Math.max(1, a.maxScore ?? 1) > b.score / Math.max(1, b.max) ? { score: a.score ?? 0, max: a.maxScore ?? 0 } : b),
      null,
    );
    const last = own.find((a) => a.submittedAt);
    out.push({
      paperId: r.paperId,
      testTitle: r.title,
      kind: r.kind,
      durationMin: r.durationMin,
      itemCount,
      inProgressAttemptId: own.find((a) => !a.submittedAt)?.id ?? null,
      attempts: own.filter((a) => a.submittedAt).length,
      best,
      last: last ? { score: last.score ?? 0, max: last.maxScore ?? 0, submittedAt: last.submittedAt! } : null,
    });
  }
  return out;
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

function countItems(paper: StudentPaper): number {
  return paper.parts.reduce((n, p) => n + p.items.length, 0);
}

export type PaperOverview = {
  paperId: number;
  testTitle: string;
  kind: PaperKind;
  durationMin: number;
  parts: { number: number; from: number; to: number; count: number }[];
  history: {
    id: number;
    mode: Mode;
    startedAt: Date;
    submittedAt: Date | null;
    score: number | null;
    maxScore: number | null;
    itemCount: number;
    isRetry: boolean;
    /** Writing items not marked yet: the score then covers the objective items only. */
    writingPending: number;
  }[];
};

export async function getPaperOverview(db: Db, studentId: number, paperId: number): Promise<PaperOverview> {
  const content = await getPaperContent(db, paperId);
  if (content.status !== "published") throw new AttemptError("试卷未发布");
  const { paper } = content;
  const own = await db
    .select()
    .from(attempts)
    .where(and(eq(attempts.studentId, studentId), eq(attempts.paperId, paperId)))
    .orderBy(desc(attempts.startedAt));
  const pending = await countPendingWriting(db, own.map((a) => a.id));
  return {
    paperId,
    testTitle: content.testTitle,
    kind: paper.kind,
    durationMin: paper.durationMin,
    parts: paper.parts.map((p) => ({
      number: p.number,
      from: p.items[0]?.number ?? 0,
      to: p.items.at(-1)?.number ?? 0,
      count: p.items.length,
    })),
    history: own.map((a) => ({
      id: a.id,
      mode: a.mode,
      startedAt: a.startedAt,
      submittedAt: a.submittedAt,
      score: a.score,
      maxScore: a.maxScore,
      itemCount: a.itemIds.length,
      isRetry: a.retryOf != null,
      writingPending: pending.get(a.id) ?? 0,
    })),
  };
}

// ---------------------------------------------------------------------------
// Starting
// ---------------------------------------------------------------------------

export async function startAttempt(
  db: Db,
  studentId: number,
  input: { paperId: number; mode: Mode; partNumbers?: number[] },
  now: Date,
): Promise<number> {
  const { paper } = await loadPaper(db, input.paperId);
  if (paper.status !== "published") throw new AttemptError("试卷未发布");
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

/** The student's unsubmitted exam on this paper, if any (at most one, enforced by a unique index). */
async function openExam(db: Db, studentId: number, paperId: number): Promise<AttemptRow | undefined> {
  const [a] = await db
    .select()
    .from(attempts)
    .where(and(eq(attempts.studentId, studentId), eq(attempts.paperId, paperId), eq(attempts.mode, "exam"), isNull(attempts.submittedAt)));
  return a;
}

function isUniqueViolation(e: unknown): boolean {
  for (let x: unknown = e; x; x = (x as { cause?: unknown }).cause) {
    if ((x as { code?: unknown }).code === "23505") return true;
  }
  return false;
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
    const open = mode === "exam" && isUniqueViolation(e) ? await openExam(db, studentId, paper.id) : undefined;
    if (open) return open.id;
    throw e;
  }
}

/** Start a new attempt from an earlier one: only the wrong items (practice), or everything again (same mode). */
export async function startRetry(db: Db, studentId: number, attemptId: number, which: "wrong" | "all", now: Date): Promise<number> {
  const prev = await ownAttempt(db, studentId, attemptId);
  if (!prev.submittedAt) throw new AttemptError("请先交卷");
  const { paper } = await loadPaper(db, prev.paperId);
  if (paper.status !== "published") throw new AttemptError("试卷未发布");
  if (which === "all") return createAttempt(db, studentId, paper, prev.mode, prev.itemIds, prev.id, now);

  const rows = await db.select().from(responses).where(eq(responses.attemptId, prev.id));
  const wrong = new Set(rows.filter((r) => r.status === "incorrect" || r.status === "unanswered").map((r) => r.itemId));
  const itemIds = prev.itemIds.filter((id) => wrong.has(id));
  if (!itemIds.length) throw new AttemptError("没有错题，全部正确！");
  return createAttempt(db, studentId, paper, "practice", itemIds, prev.id, now);
}

// ---------------------------------------------------------------------------
// Answering
// ---------------------------------------------------------------------------

export type AttemptState = {
  id: number;
  mode: Mode;
  paper: StudentPaper;
  startedAt: Date;
  deadlineAt: Date | null;
  submitted: boolean;
  isRetry: boolean;
  responses: Record<number, { value: string | null; flagged: boolean; checked: CheckResult | null }>;
};

export type CheckResult = { status: ItemResult["status"]; correctAnswer: string | null; explanation: string | null };

function isExpired(a: AttemptRow, now: Date): boolean {
  return a.deadlineAt != null && now.getTime() > a.deadlineAt.getTime() + DEADLINE_GRACE_MS;
}

/** Loads an attempt for answering. An exam past its deadline is submitted first. */
export async function getAttemptState(db: Db, studentId: number, attemptId: number, now: Date): Promise<AttemptState> {
  let a = await ownAttempt(db, studentId, attemptId);
  if (!a.submittedAt && isExpired(a, now)) {
    await submitAttempt(db, studentId, attemptId, now);
    a = await ownAttempt(db, studentId, attemptId);
  }
  const rows = await db.select().from(responses).where(eq(responses.attemptId, a.id));
  // The paper is the shared, cached student view narrowed to this attempt. The answer key is only
  // needed for checked responses graded before snapshots existed (maxScore null): load it then.
  const { testTitle, paper: whole } = await getPaperContent(db, a.paperId);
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

/** What gets frozen into a response when it is graded. */
function gradedSnapshot(item: ItemRow, part: PartRow, result: ItemResult): Partial<ResponseRow> {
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
function checkResultOf(r: ResponseRow | undefined, item: ItemRow, part: PartRow, status: ItemResult["status"]): CheckResult {
  if (r && r.maxScore != null) return { status, correctAnswer: r.correctAnswer, explanation: r.explanation };
  return { status, correctAnswer: displayAnswer(item, part), explanation: item.explanation };
}

async function upsertResponse(db: Db, attemptId: number, itemId: number, patch: Partial<ResponseRow>, now: Date) {
  await db
    .insert(responses)
    .values({ attemptId, itemId, ...patch, updatedAt: now })
    .onConflictDoUpdate({ target: [responses.attemptId, responses.itemId], set: { ...patch, updatedAt: now } });
}

const MAX_ANSWER_LENGTH = 5000;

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

  if (patch.value !== undefined) {
    const [existing] = await db
      .select({ checked: responses.checked })
      .from(responses)
      .where(and(eq(responses.attemptId, attemptId), eq(responses.itemId, itemId)));
    if (existing?.checked) throw new AttemptError("这道题已经检查过，不能修改");
  }
  const set: Partial<ResponseRow> = {};
  if (patch.value !== undefined) set.value = patch.value === "" ? null : patch.value;
  if (patch.flagged !== undefined) set.flagged = patch.flagged;
  await upsertResponse(db, attemptId, itemId, set, now);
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
  const { paper } = await loadPaper(db, a.paperId);
  const scope = itemsInScope(paper, a.itemIds.filter((id) => itemIds.includes(id)));
  const rows = await db.select().from(responses).where(eq(responses.attemptId, attemptId));
  const out: Record<number, CheckResult> = {};
  for (const { item, part } of scope) {
    const r = rows.find((x) => x.itemId === item.id);
    const result = gradeItem(item, r?.value);
    const snap = gradedSnapshot(item, part, result);
    await upsertResponse(db, attemptId, item.id, { checked: true, ...snap }, now);
    out[item.id] = { status: result.status, correctAnswer: snap.correctAnswer ?? null, explanation: snap.explanation ?? null };
  }
  return out;
}

export async function submitAttempt(db: Db, studentId: number, attemptId: number, now: Date): Promise<void> {
  const a = await ownAttempt(db, studentId, attemptId);
  if (a.submittedAt) return;
  const { paper } = await loadPaper(db, a.paperId);
  const rows = await db.select().from(responses).where(eq(responses.attemptId, attemptId));
  const results: ScoredItem[] = [];
  const toDraft: number[] = [];
  for (const { item, part } of itemsInScope(paper, a.itemIds)) {
    const r = rows.find((x) => x.itemId === item.id);
    const result = gradeItem(item, r?.value);
    const snap = gradedSnapshot(item, part, result);
    // Nothing to mark in a blank writing answer: it scores 0 now and never waits in the admin's queue.
    const blankWriting = item.prompt.type === "writing" && isBlank(r?.value);
    if (blankWriting) Object.assign(snap, { score: 0, maxScore: writingMax(item), gradedAt: now });
    if (item.prompt.type === "writing" && !blankWriting) toDraft.push(item.id);
    results.push({ status: result.status, score: snap.score ?? 0, max: snap.maxScore ?? 0, graded: blankWriting });
    await upsertResponse(db, attemptId, item.id, snap, now);
  }
  const summary = summarize(results);
  // An exam submitted late (auto-submit on load) is stamped at its deadline.
  const submittedAt = a.deadlineAt && now > a.deadlineAt ? a.deadlineAt : now;
  await db.update(attempts).set({ submittedAt, score: summary.score, maxScore: summary.max }).where(eq(attempts.id, attemptId));
  // The AI's draft marks are the admin's convenience: queuing them must never fail a submit. A draft that
  // did not get queued can be asked for from the admin page.
  if (toDraft.length > 0 && aiMarkingEnabled()) {
    try {
      await enqueueDrafts(db, attemptId, toDraft, now);
    } catch (e) {
      console.error("[ai-marking] could not queue drafts for attempt", attemptId, e);
    }
  }
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type ResultItem = {
  itemId: number;
  number: number;
  part: number;
  type: ItemRow["prompt"]["type"];
  stem: string | null;
  value: string | null;
  yourAnswer: string | null;
  status: ItemResult["status"];
  score: number;
  max: number;
  correctAnswer: string | null;
  explanation: string | null;
  /** Writing only: the admin has marked it (a blank answer counts, scored 0). `score` and `max` are real from then on. */
  graded: boolean;
  /** Writing only: the admin's comment. */
  feedback: string | null;
  /** Writing only: what it is (or will be) marked out of. `max` stays 0 until it is marked. */
  markMax: number | null;
};

export type AttemptResult = {
  id: number;
  paperId: number;
  testTitle: string;
  kind: PaperKind;
  mode: Mode;
  isRetry: boolean;
  startedAt: Date;
  submittedAt: Date;
  score: number;
  max: number;
  percent: number | null;
  counts: { correct: number; incorrect: number; unanswered: number; manual: number };
  /**
   * Writing items of this attempt: how many are still unmarked and what the marked ones got.
   * While any is unmarked, `score` / `max` / `percent` cover the objective items only.
   */
  writing: { total: number; pending: number; score: number; max: number };
  parts: { number: number; score: number; max: number }[];
  items: ResultItem[];
};

export function stemOf(item: ItemRow, part: PartRow): string | null {
  const p = item.prompt;
  if (p.type === "mcq" || p.type === "mcq_image" || p.type === "matching") return p.stem;
  if (p.type === "gap_text") return p.label;
  if (p.type === "writing") return `写作（${p.minWords}+ 词）`;
  if (p.type === "cloze_select" || p.type === "cloze_text") return `Part ${part.number} 第 ${item.number} 空`;
  return null;
}

export function displayValue(item: ItemRow, part: PartRow, value: string | null): string | null {
  if (!value) return null;
  const p = item.prompt;
  const options =
    p.type === "mcq" || p.type === "cloze_select" ? p.options : p.type === "matching" && part.stimulus.kind === "options" ? part.stimulus.options : null;
  const text = options?.find((o) => o.key === value)?.text;
  return text ? `${value}  ${text}` : value;
}

/** A student's own result. Other students' attempts are refused here; admins go through `buildAttemptResult`. */
export async function getAttemptResult(db: Db, studentId: number, attemptId: number): Promise<AttemptResult> {
  return buildAttemptResult(db, await ownAttempt(db, studentId, attemptId));
}

/**
 * Builds the result of a submitted attempt from the grading snapshots in `responses`. It does no
 * ownership check: callers must have authorised the read (the student's own attempt, or an admin).
 */
export async function buildAttemptResult(db: Db, a: AttemptRow): Promise<AttemptResult> {
  if (!a.submittedAt) throw new AttemptError("尚未交卷");
  const attemptId = a.id;
  const { test, paper } = await loadPaper(db, a.paperId);
  const rows = await db.select().from(responses).where(eq(responses.attemptId, attemptId));

  const items: ResultItem[] = itemsInScope(paper, a.itemIds).map(({ item, part }) => {
    const r = rows.find((x) => x.itemId === item.id);
    const status = r?.status ?? "unanswered";
    const graded = checkResultOf(r, item, part, status);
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
      max: r?.maxScore ?? (item.prompt.type === "writing" ? 0 : item.points),
      correctAnswer: graded.correctAnswer,
      explanation: graded.explanation,
      graded: item.prompt.type === "writing" && r?.gradedAt != null,
      feedback: item.prompt.type === "writing" ? (r?.feedback ?? null) : null,
      markMax: item.prompt.type === "writing" ? (r?.gradedAt != null && r.maxScore ? r.maxScore : writingMax(item)) : null,
    };
  });
  const partNumbers = [...new Set(items.map((i) => i.part))];
  const summary = summarize(items.map((i) => ({ status: i.status, score: i.score, max: i.max, graded: i.graded })));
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
  };
}

/** Assets a student may load: picture crops and audio of published papers' tests. */
export async function studentCanReadAsset(db: Db, rel: string): Promise<boolean> {
  const m = /^tests\/([a-z0-9-]+)\/(crops|audio)\/[^/]+$/.exec(rel);
  if (!m) return false;
  return (await publishedTestSlugs(db)).has(m[1]);
}

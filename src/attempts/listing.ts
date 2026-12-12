import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/db";
import { attempts, dictationAttempts, parts, tests } from "@/db/schema";
import { getStudyPartsSummary, hasOpenExamAttempt } from "./dictation";
import { AttemptError } from "./errors";
import { countPendingWriting, type AttemptRow } from "./helpers";
import { getPaperContent, getPublishedPaperSummaries, publishedTestSlugs } from "./paper-cache";
import type { PaperListing, PaperOverview } from "./types";

/** Student paper catalogue, per-paper history overview, and student asset access check. */

export async function listPublishedPapers(db: Db, studentId: number): Promise<PaperListing[]> {
  const rows = await getPublishedPaperSummaries(db);
  if (!rows.length) return [];
  const studyPaperIds = rows.filter((r) => r.studyPartCount > 0).map((r) => r.paperId);
  const [mine, dictationDone] = await Promise.all([
    db
      .select()
      .from(attempts)
      .where(and(eq(attempts.studentId, studentId), inArray(attempts.paperId, rows.map((r) => r.paperId))))
      .orderBy(desc(attempts.startedAt)),
    studyPaperIds.length
      ? db
          .selectDistinct({ paperId: parts.paperId, partId: dictationAttempts.partId })
          .from(dictationAttempts)
          .innerJoin(parts, eq(dictationAttempts.partId, parts.id))
          .where(and(eq(dictationAttempts.studentId, studentId), inArray(parts.paperId, studyPaperIds), isNotNull(dictationAttempts.submittedAt)))
      : Promise.resolve([]),
  ]);

  const doneByPaper = new Map<number, number>();
  for (const d of dictationDone) doneByPaper.set(d.paperId, (doneByPaper.get(d.paperId) ?? 0) + 1);

  const byPaper = new Map<number, AttemptRow[]>();
  for (const a of mine) {
    let list = byPaper.get(a.paperId);
    if (!list) {
      list = [];
      byPaper.set(a.paperId, list);
    }
    list.push(a);
  }

  return rows.map((r) => {
    const own = byPaper.get(r.paperId) ?? [];
    const done = own.filter((a) => a.submittedAt && a.itemIds.length === r.itemCount);
    const best = done.reduce<{ score: number; max: number } | null>(
      (b, a) => (!b || (a.score ?? 0) / Math.max(1, a.maxScore ?? 1) > b.score / Math.max(1, b.max) ? { score: a.score ?? 0, max: a.maxScore ?? 0 } : b),
      null,
    );
    const last = own.find((a) => a.submittedAt);
    return {
      paperId: r.paperId,
      testId: r.testId,
      testTitle: r.testTitle,
      kind: r.kind,
      durationMin: r.durationMin,
      itemCount: r.itemCount,
      studyCollection: r.studyCollection,
      studyOrder: r.studyOrder,
      studyLabel: r.studyLabel,
      studyPartCount: r.studyPartCount,
      dictationDoneParts: doneByPaper.get(r.paperId) ?? 0,
      inProgressAttemptId: own.find((a) => !a.submittedAt)?.id ?? null,
      attempts: own.filter((a) => a.submittedAt).length,
      best,
      last: last ? { score: last.score ?? 0, max: last.maxScore ?? 0, submittedAt: last.submittedAt! } : null,
    };
  });
}

export async function getPaperOverview(db: Db, studentId: number, paperId: number): Promise<PaperOverview> {
  const [content, own] = await Promise.all([
    getPaperContent(db, paperId),
    db
      .select()
      .from(attempts)
      .where(and(eq(attempts.studentId, studentId), eq(attempts.paperId, paperId)))
      .orderBy(desc(attempts.startedAt)),
  ]);
  if (content.status !== "published") throw new AttemptError("试卷未发布", "unpublished");
  const { paper } = content;
  const [pending, studyParts, examInProgress, [testMeta]] = await Promise.all([
    countPendingWriting(db, own.map((a) => a.id)),
    paper.kind === "listening" ? getStudyPartsSummary(db, studentId, paperId, paper.parts.map((p) => ({ id: p.id, number: p.number }))) : Promise.resolve([]),
    paper.kind === "listening" ? hasOpenExamAttempt(db, studentId, paperId) : Promise.resolve(false),
    db.select({ studyCollection: tests.studyCollection, studyLabel: tests.studyLabel }).from(tests).where(eq(tests.id, content.testId)),
  ]);
  return {
    paperId,
    testTitle: content.testTitle,
    kind: paper.kind,
    durationMin: paper.durationMin,
    studyCollection: testMeta?.studyCollection ?? null,
    studyLabel: testMeta?.studyLabel ?? null,
    examInProgress,
    parts: paper.parts.map((p) => ({
      number: p.number,
      from: p.items[0]?.number ?? 0,
      to: p.items.at(-1)?.number ?? 0,
      count: p.items.length,
    })),
    studyParts,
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

/** Assets a student may load: picture crops and audio of published papers' tests. */
export async function studentCanReadAsset(db: Db, rel: string): Promise<boolean> {
  const m = /^tests\/([a-z0-9-]+)\/(crops|audio)\/[^/]+$/.exec(rel);
  if (!m) return false;
  return (await publishedTestSlugs(db)).has(m[1]);
}

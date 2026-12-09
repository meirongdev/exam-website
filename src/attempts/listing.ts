import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { attempts } from "@/db/schema";
import { AttemptError } from "./errors";
import { countPendingWriting, type AttemptRow } from "./helpers";
import { getPaperContent, getPublishedPaperSummaries, publishedTestSlugs } from "./paper-cache";
import type { PaperListing, PaperOverview } from "./types";

/** Student paper catalogue, per-paper history overview, and student asset access check. */

export async function listPublishedPapers(db: Db, studentId: number): Promise<PaperListing[]> {
  const rows = await getPublishedPaperSummaries(db);
  if (!rows.length) return [];
  const mine = await db
    .select()
    .from(attempts)
    .where(and(eq(attempts.studentId, studentId), inArray(attempts.paperId, rows.map((r) => r.paperId))))
    .orderBy(desc(attempts.startedAt));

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
      testTitle: r.testTitle,
      kind: r.kind,
      durationMin: r.durationMin,
      itemCount: r.itemCount,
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

/** Assets a student may load: picture crops and audio of published papers' tests. */
export async function studentCanReadAsset(db: Db, rel: string): Promise<boolean> {
  const m = /^tests\/([a-z0-9-]+)\/(crops|audio)\/[^/]+$/.exec(rel);
  if (!m) return false;
  return (await publishedTestSlugs(db)).has(m[1]);
}

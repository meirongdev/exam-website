import { asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { items, papers, parts, partStudyMaterials, tests } from "@/db/schema";
import { contentCaches, type PaperContent, type PublishedPaperSummary } from "@/content/cache";
import { loadSinglePaper } from "@/content/repository";
import { AttemptError } from "./errors";
import { toStudentPaper } from "./view";

/**
 * The shared, student-safe side of a paper. Everything the students of one paper see
 * is the same, so it is loaded once and served from memory (see content/cache.ts).
 * Drafts are never kept: they are read fresh until the admin publishes them.
 */

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

async function loadPaperContent(db: Db, paperId: number): Promise<PaperContent> {
  const loaded = await loadSinglePaper(db, paperId);
  if (!loaded) throw new AttemptError("试卷不存在", "not_found");
  const { test, paper } = loaded;
  const allItemIds = paper.parts.flatMap((pt) => pt.items.map((i) => i.id));
  return deepFreeze({
    testId: test.id,
    testSlug: test.slug,
    testTitle: test.title,
    status: paper.status,
    paper: toStudentPaper(test.title, paper, allItemIds),
  });
}

export function getPaperContent(db: Db, paperId: number): Promise<PaperContent> {
  return contentCaches(db).papers.get(paperId, () => loadPaperContent(db, paperId), (c) => c.status === "published");
}

/** Published papers with item counts, shared across students (answer-free metadata only). */
export function getPublishedPaperSummaries(db: Db): Promise<readonly PublishedPaperSummary[]> {
  return contentCaches(db).publishedPapers.get("all", async () => {
    const rows = await db
      .select({
        paperId: papers.id,
        kind: papers.kind,
        durationMin: papers.durationMin,
        testId: tests.id,
        testTitle: tests.title,
        itemCount: sql<number>`count(distinct ${items.id})::int`,
        studyCollection: tests.studyCollection,
        studyOrder: tests.studyOrder,
        studyLabel: tests.studyLabel,
        studyPartCount: sql<number>`count(distinct ${partStudyMaterials.partId})::int`,
      })
      .from(papers)
      .innerJoin(tests, eq(papers.testId, tests.id))
      .leftJoin(parts, eq(parts.paperId, papers.id))
      .leftJoin(items, eq(items.partId, parts.id))
      .leftJoin(partStudyMaterials, eq(partStudyMaterials.partId, parts.id))
      .where(eq(papers.status, "published"))
      .groupBy(papers.id, tests.id)
      .orderBy(asc(tests.id), asc(papers.id));
    return deepFreeze(rows);
  });
}

/** Slugs of tests that have at least one published paper: whose crops and audio students may read. */
export function publishedTestSlugs(db: Db): Promise<ReadonlySet<string>> {
  return contentCaches(db).publishedSlugs.get("all", async () => {
    const rows = await db
      .selectDistinct({ slug: tests.slug })
      .from(papers)
      .innerJoin(tests, eq(papers.testId, tests.id))
      .where(eq(papers.status, "published"));
    return new Set(rows.map((r) => r.slug));
  });
}

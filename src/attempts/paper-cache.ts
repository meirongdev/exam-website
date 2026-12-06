import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { papers, tests } from "@/db/schema";
import { contentCaches, type PaperContent } from "@/content/cache";
import { getPaperTestId, loadTest } from "@/content/repository";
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
  const testId = await getPaperTestId(db, paperId);
  const test = testId == null ? null : await loadTest(db, testId);
  const paper = test?.papers.find((p) => p.id === paperId);
  if (!test || !paper) throw new AttemptError("试卷不存在");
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

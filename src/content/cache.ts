import { TtlCache, type CacheStats } from "@/cache/ttl-cache";
import type { Db } from "@/db";
import type { StudentPaper } from "@/attempts/view";
import type { PaperKind } from "@/schema/content";
import type { StudyCollection } from "@/schema/study";

/**
 * Caches for content that is identical for every student. They hang off the Db
 * instance (not a module global) so an isolated test database never sees another
 * one's entries, and so the one production database has exactly one set.
 *
 * Only student-safe data goes in here: the paper view built by attempts/view.ts
 * (no answer keys), the published paper listing metadata, and the set of
 * published test slugs. Grading, starting an attempt and results always read
 * the database.
 */
export type PaperContent = {
  testId: number;
  testSlug: string;
  testTitle: string;
  status: "draft" | "published";
  /** The whole paper, answers stripped. Deeply frozen: it is shared by every request. */
  paper: StudentPaper;
};

export type PublishedPaperSummary = {
  paperId: number;
  kind: PaperKind;
  durationMin: number;
  testId: number;
  testTitle: string;
  itemCount: number;
  studyCollection: StudyCollection | null;
  studyOrder: number | null;
  studyLabel: string | null;
  studyPartCount: number;
};

export type ContentCaches = {
  papers: TtlCache<number, PaperContent>;
  publishedPapers: TtlCache<"all", readonly PublishedPaperSummary[]>;
  publishedSlugs: TtlCache<"all", ReadonlySet<string>>;
};

// Published content cannot be edited (the editor refuses it), so entries only change on
// publish / unpublish, which invalidate at once in the process that handled them. The ttl
// bounds how long another process (a second replica, the import CLI) can leave them stale.
const PAPER_TTL_MS = 5 * 60_000;
const PUBLISHED_TTL_MS = 30_000;

const registry = new WeakMap<Db, ContentCaches>();

export function contentCaches(db: Db): ContentCaches {
  let c = registry.get(db);
  if (!c) {
    c = {
      papers: new TtlCache({ ttlMs: PAPER_TTL_MS, maxEntries: 200 }),
      publishedPapers: new TtlCache({ ttlMs: PUBLISHED_TTL_MS }),
      publishedSlugs: new TtlCache({ ttlMs: PUBLISHED_TTL_MS }),
    };
    registry.set(db, c);
  }
  return c;
}

/** Call after any change to papers, parts, items or publish state. */
export function invalidateContent(db: Db): void {
  const c = registry.get(db);
  c?.papers.clear();
  c?.publishedPapers.clear();
  c?.publishedSlugs.clear();
}

export function getContentCacheStats(db: Db): { papers: CacheStats; publishedPapers: CacheStats; publishedSlugs: CacheStats } | null {
  const c = registry.get(db);
  if (!c) return null;
  return {
    papers: c.papers.stats(),
    publishedPapers: c.publishedPapers.stats(),
    publishedSlugs: c.publishedSlugs.stats(),
  };
}

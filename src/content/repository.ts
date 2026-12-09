import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { assets, items, papers, parts, tests } from "@/db/schema";
import { z } from "zod";
import { invalidateContent } from "./cache";
import { Item as ItemSchema, MAX_AUDIO_PLAYS, PartExample, Stimulus as StimulusSchema, type Stimulus, type AnswerKey, type AnswerSource, type ItemPrompt, type PaperKind, type TestDocument } from "@/schema/content";
import type { ItemRow, LoadedPaper, PageAsset, PaperRow, PartRow, TestRow, TestSummary } from "./types";

export type { ItemRow, LoadedPaper, PageAsset, PaperRow, PartRow, TestRow, TestSummary };

export class TestExistsError extends Error {}

export async function testSlugExists(db: Db, slug: string): Promise<boolean> {
  const rows = await db.select({ id: tests.id }).from(tests).where(eq(tests.slug, slug));
  return rows.length > 0;
}

/** Insert a freshly imported test. Refuses to overwrite: re-imports would discard review work. */
export async function insertTestDocument(db: Db, doc: TestDocument, pages: PageAsset[]): Promise<number> {
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: tests.id }).from(tests).where(eq(tests.slug, doc.slug));
    if (existing.length) throw new TestExistsError(`test "${doc.slug}" already exists (id ${existing[0].id})`);

    const [test] = await tx
      .insert(tests)
      .values({ slug: doc.slug, title: doc.title, sourceFile: doc.source.file, pageCount: doc.source.pageCount })
      .returning({ id: tests.id });

    if (pages.length) {
      await tx.insert(assets).values(pages.map((p) => ({ testId: test.id, kind: "page" as const, ...p })));
    }
    for (const paper of doc.papers) {
      const [pp] = await tx
        .insert(papers)
        .values({ testId: test.id, kind: paper.kind, durationMin: paper.durationMin })
        .returning({ id: papers.id });
      for (const part of paper.parts) {
        const [pt] = await tx
          .insert(parts)
          .values({
            paperId: pp.id,
            number: part.number,
            instructions: part.instructions,
            context: part.context,
            sourcePages: part.sourcePages,
            stimulus: part.stimulus,
            example: part.example,
            audioAsset: part.audioAsset,
            audioPlays: part.audioPlays,
          })
          .returning({ id: parts.id });
        await tx.insert(items).values(
          part.items.map((i) => ({
            partId: pt.id,
            number: i.number,
            type: i.prompt.type,
            prompt: i.prompt,
            answer: i.answer,
            answerSource: i.answerSource,
            points: i.points,
            needsReview: i.needsReview,
            reviewNote: i.reviewNote,
            sourcePage: i.sourcePage,
            explanation: i.explanation,
          })),
        );
      }
    }
    return test.id;
  });
}

// ---------------------------------------------------------------------------
// Read models (content plus DB ids, for the admin editor)
// ---------------------------------------------------------------------------

function assembleParts(
  partRows: (typeof parts.$inferSelect)[],
  itemRows: (typeof items.$inferSelect)[],
): PartRow[] {
  const itemsByPart = new Map<number, ItemRow[]>();
  for (const i of itemRows) {
    let list = itemsByPart.get(i.partId);
    if (!list) {
      list = [];
      itemsByPart.set(i.partId, list);
    }
    list.push({
      id: i.id,
      number: i.number,
      prompt: i.prompt,
      answer: i.answer,
      answerSource: i.answerSource,
      points: i.points,
      needsReview: i.needsReview,
      reviewNote: i.reviewNote,
      sourcePage: i.sourcePage,
      explanation: i.explanation,
    });
  }
  return partRows.map((pt) => ({
    id: pt.id,
    number: pt.number,
    instructions: pt.instructions,
    context: pt.context,
    sourcePages: pt.sourcePages,
    stimulus: pt.stimulus,
    example: pt.example,
    audioAsset: pt.audioAsset,
    audioPlays: pt.audioPlays,
    items: itemsByPart.get(pt.id) ?? [],
  }));
}

export async function listTests(db: Db) {
  const [rows, pp] = await Promise.all([
    db.select().from(tests).orderBy(asc(tests.id)),
    db.select().from(papers).orderBy(asc(papers.id)),
  ]);
  const papersByTest = new Map<number, (typeof papers.$inferSelect)[]>();
  for (const p of pp) {
    let list = papersByTest.get(p.testId);
    if (!list) {
      list = [];
      papersByTest.set(p.testId, list);
    }
    list.push(p);
  }
  return rows.map((t) => ({ ...t, papers: papersByTest.get(t.id) ?? [] }));
}

export async function loadTest(db: Db, testId: number): Promise<TestRow | null> {
  const [[test], pageRows, paperRows, partRows, itemRows] = await Promise.all([
    db.select().from(tests).where(eq(tests.id, testId)),
    db.select().from(assets).where(and(eq(assets.testId, testId), eq(assets.kind, "page"))).orderBy(asc(assets.page)),
    db.select().from(papers).where(eq(papers.testId, testId)).orderBy(asc(papers.id)),
    db
      .select({ part: parts })
      .from(parts)
      .innerJoin(papers, eq(parts.paperId, papers.id))
      .where(eq(papers.testId, testId))
      .orderBy(asc(parts.number)),
    db
      .select({ item: items })
      .from(items)
      .innerJoin(parts, eq(items.partId, parts.id))
      .innerJoin(papers, eq(parts.paperId, papers.id))
      .where(eq(papers.testId, testId))
      .orderBy(asc(items.number)),
  ]);
  if (!test) return null;

  const partsByPaper = new Map<number, (typeof parts.$inferSelect)[]>();
  for (const { part } of partRows) {
    let list = partsByPaper.get(part.paperId);
    if (!list) {
      list = [];
      partsByPaper.set(part.paperId, list);
    }
    list.push(part);
  }
  const allItems = itemRows.map((r) => r.item);

  return {
    id: test.id,
    slug: test.slug,
    title: test.title,
    pageCount: test.pageCount,
    pages: pageRows.map((p) => ({ page: p.page!, path: p.path, width: p.width!, height: p.height! })),
    papers: paperRows.map((p) => ({
      id: p.id,
      kind: p.kind,
      durationMin: p.durationMin,
      status: p.status,
      publishedAt: p.publishedAt,
      parts: assembleParts(partsByPaper.get(p.id) ?? [], allItems),
    })),
  };
}

/** Loads one paper with its parts, items, and parent test metadata (no page scans or sibling papers). */
export async function loadSinglePaper(db: Db, paperId: number): Promise<LoadedPaper | null> {
  const [[row], partRows, itemRows] = await Promise.all([
    db
      .select({ paper: papers, testId: tests.id, testSlug: tests.slug, testTitle: tests.title })
      .from(papers)
      .innerJoin(tests, eq(papers.testId, tests.id))
      .where(eq(papers.id, paperId)),
    db.select().from(parts).where(eq(parts.paperId, paperId)).orderBy(asc(parts.number)),
    db
      .select({ item: items })
      .from(items)
      .innerJoin(parts, eq(items.partId, parts.id))
      .where(eq(parts.paperId, paperId))
      .orderBy(asc(items.number)),
  ]);
  if (!row) return null;
  return {
    test: { id: row.testId, slug: row.testSlug, title: row.testTitle },
    paper: {
      id: row.paper.id,
      kind: row.paper.kind,
      durationMin: row.paper.durationMin,
      status: row.paper.status,
      publishedAt: row.paper.publishedAt,
      parts: assembleParts(partRows, itemRows.map((r) => r.item)),
    },
  };
}

export async function loadTestPages(db: Db, testId: number): Promise<PageAsset[]> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.testId, testId), eq(assets.kind, "page")))
    .orderBy(asc(assets.page));
  return rows.map((p) => ({ page: p.page!, path: p.path, width: p.width!, height: p.height! }));
}

export async function getItemEditContext(db: Db, itemId: number) {
  const [r] = await db
    .select({
      item: items,
      paperStatus: papers.status,
      testId: tests.id,
      testSlug: tests.slug,
    })
    .from(items)
    .innerJoin(parts, eq(items.partId, parts.id))
    .innerJoin(papers, eq(parts.paperId, papers.id))
    .innerJoin(tests, eq(papers.testId, tests.id))
    .where(eq(items.id, itemId));
  return r ?? null;
}

export async function getPartPaperStatus(db: Db, partId: number): Promise<"draft" | "published" | null> {
  const [r] = await db
    .select({ status: papers.status })
    .from(parts)
    .innerJoin(papers, eq(parts.paperId, papers.id))
    .where(eq(parts.id, partId));
  return r?.status ?? null;
}

export function findPaper(test: TestRow, kind: PaperKind): PaperRow | undefined {
  return test.papers.find((p) => p.kind === kind);
}

// ---------------------------------------------------------------------------
// Mutations used by the review editor
// ---------------------------------------------------------------------------

export type ItemPatch = {
  prompt?: ItemPrompt;
  answer?: AnswerKey | null;
  answerSource?: AnswerSource | null;
  needsReview?: boolean;
  reviewNote?: string | null;
  explanation?: string | null;
};

/** Validates the merged item against the schema before writing. */
export async function updateItem(db: Db, itemId: number, patch: ItemPatch): Promise<ItemRow> {
  const [row] = await db.select().from(items).where(eq(items.id, itemId));
  if (!row) throw new Error(`item ${itemId} not found`);
  if (patch.prompt && patch.prompt.type !== row.type) throw new Error("item type cannot change");
  const merged = ItemSchema.parse({
    number: row.number,
    prompt: patch.prompt ?? row.prompt,
    answer: patch.answer !== undefined ? patch.answer : row.answer,
    answerSource: patch.answerSource !== undefined ? patch.answerSource : row.answerSource,
    points: row.points,
    needsReview: patch.needsReview ?? row.needsReview,
    reviewNote: patch.reviewNote !== undefined ? patch.reviewNote : row.reviewNote,
    sourcePage: row.sourcePage,
    explanation: patch.explanation !== undefined ? patch.explanation : row.explanation,
  });
  await db
    .update(items)
    .set({
      prompt: merged.prompt,
      answer: merged.answer,
      answerSource: merged.answerSource,
      needsReview: merged.needsReview,
      reviewNote: merged.reviewNote,
      explanation: merged.explanation,
      updatedAt: new Date(),
    })
    .where(eq(items.id, itemId));
  invalidateContent(db);
  return { id: itemId, ...merged };
}

export type PartPatch = {
  instructions: string;
  context: string | null;
  stimulus: Stimulus;
  example: { text: string; answer: string } | null;
};

export async function updatePart(db: Db, partId: number, patch: PartPatch): Promise<void> {
  const value = {
    instructions: z.string().min(1).parse(patch.instructions),
    context: patch.context?.trim() ? patch.context.trim() : null,
    stimulus: StimulusSchema.parse(patch.stimulus),
    example: patch.example ? PartExample.parse(patch.example) : null,
  };
  await db.update(parts).set(value).where(eq(parts.id, partId));
  invalidateContent(db);
}

export type PartAudio = { partId: number; audioAsset: string; audioPlays: number };

/**
 * Points parts at their audio files, all or none. Used by `pnpm attach-audio` after the files are
 * in the store; the site itself never receives audio. Only draft papers are touched: a published
 * paper is read-only, and a student's browser may already hold the link it has.
 */
export async function setPartAudios(db: Db, updates: PartAudio[]): Promise<void> {
  if (updates.length === 0) return;
  await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: parts.id, status: papers.status })
      .from(parts)
      .innerJoin(papers, eq(parts.paperId, papers.id))
      .where(inArray(parts.id, updates.map((u) => u.partId)));
    const found = new Map(rows.map((r) => [r.id, r.status]));
    for (const u of updates) {
      const status = found.get(u.partId);
      if (status === undefined) throw new Error(`part ${u.partId} not found`);
      if (status === "published") throw new Error(`part ${u.partId} belongs to a published paper: unpublish it first`);
    }
    for (const u of updates) {
      await tx
        .update(parts)
        .set({ audioAsset: z.string().min(1).parse(u.audioAsset), audioPlays: z.number().int().min(1).max(MAX_AUDIO_PLAYS).parse(u.audioPlays) })
        .where(eq(parts.id, u.partId));
    }
  });
  invalidateContent(db);
}

export async function setPaperStatus(db: Db, paperId: number, status: "draft" | "published") {
  await db
    .update(papers)
    .set({ status, publishedAt: status === "published" ? new Date() : null })
    .where(eq(papers.id, paperId));
  invalidateContent(db);
}

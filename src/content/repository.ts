import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { assets, items, papers, parts, tests } from "@/db/schema";
import { z } from "zod";
import { invalidateContent } from "./cache";
import { Item as ItemSchema, MAX_AUDIO_PLAYS, PartExample, Stimulus as StimulusSchema, type Stimulus, type AnswerKey, type AnswerSource, type Item, type ItemPrompt, type Paper, type PaperKind, type Part, type TestDocument } from "@/schema/content";

export class TestExistsError extends Error {}

export type PageAsset = { page: number; path: string; width: number; height: number };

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

export type ItemRow = Item & { id: number };
export type PartRow = Omit<Part, "items"> & { id: number; items: ItemRow[] };
export type PaperRow = Omit<Paper, "parts"> & {
  id: number;
  status: "draft" | "published";
  publishedAt: Date | null;
  parts: PartRow[];
};
export type TestRow = {
  id: number;
  slug: string;
  title: string;
  pageCount: number;
  pages: PageAsset[];
  papers: PaperRow[];
};

export async function listTests(db: Db) {
  const rows = await db.select().from(tests).orderBy(asc(tests.id));
  const pp = await db.select().from(papers);
  return rows.map((t) => ({ ...t, papers: pp.filter((p) => p.testId === t.id) }));
}

export async function loadTest(db: Db, testId: number): Promise<TestRow | null> {
  const [test] = await db.select().from(tests).where(eq(tests.id, testId));
  if (!test) return null;
  const pageRows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.testId, testId), eq(assets.kind, "page")))
    .orderBy(asc(assets.page));
  const paperRows = await db.select().from(papers).where(eq(papers.testId, testId)).orderBy(asc(papers.id));
  const paperIds = paperRows.map((p) => p.id);
  const partRows = paperIds.length
    ? await db.select().from(parts).where(inArray(parts.paperId, paperIds)).orderBy(asc(parts.number))
    : [];
  const partIds = partRows.map((p) => p.id);
  const itemRows = partIds.length
    ? await db.select().from(items).where(inArray(items.partId, partIds)).orderBy(asc(items.number))
    : [];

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
      parts: partRows
        .filter((pt) => pt.paperId === p.id)
        .map((pt) => ({
          id: pt.id,
          number: pt.number,
          instructions: pt.instructions,
          context: pt.context,
          sourcePages: pt.sourcePages,
          stimulus: pt.stimulus,
          example: pt.example,
          audioAsset: pt.audioAsset,
          audioPlays: pt.audioPlays,
          items: itemRows
            .filter((i) => i.partId === pt.id)
            .map((i) => ({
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
            })),
        })),
    })),
  };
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

export async function getPartTestId(db: Db, partId: number): Promise<number | null> {
  const [r] = await db
    .select({ testId: papers.testId })
    .from(parts)
    .innerJoin(papers, eq(parts.paperId, papers.id))
    .where(eq(parts.id, partId));
  return r?.testId ?? null;
}

export async function setPaperStatus(db: Db, paperId: number, status: "draft" | "published") {
  await db
    .update(papers)
    .set({ status, publishedAt: status === "published" ? new Date() : null })
    .where(eq(papers.id, paperId));
  invalidateContent(db);
}

export async function getPaperTestId(db: Db, paperId: number): Promise<number | null> {
  const [p] = await db.select({ testId: papers.testId }).from(papers).where(eq(papers.id, paperId));
  return p?.testId ?? null;
}

export async function getItemTestId(db: Db, itemId: number): Promise<number | null> {
  const [r] = await db
    .select({ testId: papers.testId })
    .from(items)
    .innerJoin(parts, eq(items.partId, parts.id))
    .innerJoin(papers, eq(parts.paperId, papers.id))
    .where(eq(items.id, itemId));
  return r?.testId ?? null;
}

import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { papers, parts, partStudyMaterials, tests } from "@/db/schema";
import { invalidateContent } from "./cache";
import { countStudyBlanks, StudyDocument, type StudyBlock, type StudyCollection, type VocabEntry } from "@/schema/study";

/**
 * Persistence helpers for listening study materials (Section 2 dictation + Section 3 transcript
 * and vocabulary) and test study-collection metadata.
 */

export type PartStudyRow = {
  partId: number;
  scriptBlocks: StudyBlock[];
  vocabulary: VocabEntry[];
  updatedAt: Date;
};

export type StudyAttachPlan = {
  testId: number;
  slug: string;
  title: string;
  collection: StudyCollection | null;
  order: number | null;
  label: string | null;
  entries: {
    partNumber: number;
    partId: number;
    blanks: number;
    vocab: number;
    replacing: boolean;
  }[];
  problems: string[];
};

export async function loadStudyMaterialsByPartIds(db: Db, partIds: readonly number[]): Promise<Map<number, PartStudyRow>> {
  if (partIds.length === 0) return new Map();
  const rows = await db.select().from(partStudyMaterials).where(inArray(partStudyMaterials.partId, [...partIds]));
  return new Map(rows.map((r) => [r.partId, r]));
}

export async function loadStudyMaterialsForPaper(db: Db, paperId: number): Promise<Map<number, PartStudyRow>> {
  const rows = await db
    .select({ material: partStudyMaterials })
    .from(partStudyMaterials)
    .innerJoin(parts, eq(partStudyMaterials.partId, parts.id))
    .where(eq(parts.paperId, paperId))
    .orderBy(asc(parts.number));
  return new Map(rows.map((r) => [r.material.partId, r.material]));
}

/** Validates a StudyDocument against the target test's listening paper in DB without writing. */
export async function planStudyAttach(db: Db, rawDoc: StudyDocument): Promise<StudyAttachPlan> {
  const doc = StudyDocument.parse(rawDoc);
  const [test] = await db.select().from(tests).where(eq(tests.slug, doc.slug));
  if (!test) {
    return {
      testId: 0,
      slug: doc.slug,
      title: "",
      collection: doc.collection,
      order: doc.order,
      label: doc.label,
      entries: [],
      problems: [`test "${doc.slug}" does not exist in the database`],
    };
  }
  const [paper] = await db
    .select()
    .from(papers)
    .where(and(eq(papers.testId, test.id), eq(papers.kind, "listening")));
  if (!paper) {
    return {
      testId: test.id,
      slug: test.slug,
      title: test.title,
      collection: doc.collection,
      order: doc.order,
      label: doc.label,
      entries: [],
      problems: [`test "${doc.slug}" has no listening paper`],
    };
  }
  const partRows = await db.select().from(parts).where(eq(parts.paperId, paper.id)).orderBy(asc(parts.number));
  const byNum = new Map(partRows.map((p) => [p.number, p]));
  const existing = await loadStudyMaterialsByPartIds(
    db,
    partRows.map((p) => p.id),
  );

  const problems: string[] = [];
  const entries: StudyAttachPlan["entries"] = [];
  for (const sp of doc.parts) {
    const target = byNum.get(sp.part);
    if (!target) {
      problems.push(`listening Part ${sp.part} not found on "${doc.slug}"`);
      continue;
    }
    entries.push({
      partNumber: sp.part,
      partId: target.id,
      blanks: countStudyBlanks(sp.scriptBlocks),
      vocab: sp.vocabulary.length,
      replacing: existing.has(target.id),
    });
  }
  return {
    testId: test.id,
    slug: test.slug,
    title: test.title,
    collection: doc.collection,
    order: doc.order,
    label: doc.label,
    entries,
    problems,
  };
}

/**
 * Upserts study materials for a test's listening parts and updates the test's study collection
 * metadata in one transaction. Safe to run on published papers (questions and audio are untouched).
 */
export async function applyStudyAttach(db: Db, rawDoc: StudyDocument): Promise<StudyAttachPlan> {
  const doc = StudyDocument.parse(rawDoc);
  const plan = await planStudyAttach(db, doc);
  if (plan.problems.length > 0) throw new Error(plan.problems.join("; "));
  const byPartNum = new Map(plan.entries.map((e) => [e.partNumber, e.partId]));
  const now = new Date();

  await db.transaction(async (tx) => {
    for (const sp of doc.parts) {
      const partId = byPartNum.get(sp.part)!;
      await tx
        .insert(partStudyMaterials)
        .values({
          partId,
          scriptBlocks: sp.scriptBlocks,
          vocabulary: sp.vocabulary,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: partStudyMaterials.partId,
          set: {
            scriptBlocks: sp.scriptBlocks,
            vocabulary: sp.vocabulary,
            updatedAt: now,
          },
        });
    }
    if (doc.collection !== null || doc.order !== null || doc.label !== null) {
      await tx
        .update(tests)
        .set({
          studyCollection: doc.collection,
          studyOrder: doc.order,
          studyLabel: doc.label,
        })
        .where(eq(tests.id, plan.testId));
    }
  });
  invalidateContent(db);
  return plan;
}

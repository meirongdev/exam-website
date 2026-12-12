import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/db";
import { attempts, dictationAttempts, papers, parts, partStudyMaterials, tests } from "@/db/schema";
import { loadStudyMaterialsByPartIds, loadStudyMaterialsForPaper } from "@/content/study";
import { dictationBlankIds, gradeDictation, stripDictationAnswers } from "@/grading/dictation";
import { countStudyBlanks } from "@/schema/study";
import { AttemptError } from "./errors";
import { getPaperContent } from "./paper-cache";
import type { DictationPartState, DictationSubmissionResult, DictationWorkspaceState, StudyPartSummary } from "./types";

/**
 * Server-only listening intensive dictation & Section 3 study review logic.
 *
 * Anti-cheat rule: while a student has an unsubmitted exam-mode attempt on a listening paper,
 * dictation and full transcript/vocabulary review are refused so the student cannot open another
 * tab to read the script during a timed exam.
 */

const EXAM_BLOCK_MSG = "你有一场正在进行的考试，交卷后才能进入精听与原文词汇页面";

export async function hasOpenExamAttempt(db: Db, studentId: number, paperId: number): Promise<boolean> {
  const rows = await db
    .select({ id: attempts.id })
    .from(attempts)
    .where(and(eq(attempts.studentId, studentId), eq(attempts.paperId, paperId), eq(attempts.mode, "exam"), isNull(attempts.submittedAt)))
    .limit(1);
  return rows.length > 0;
}

export async function getStudyPartsSummary(db: Db, studentId: number, paperId: number, partRows: { id: number; number: number }[]): Promise<StudyPartSummary[]> {
  if (partRows.length === 0) return [];
  const materials = await loadStudyMaterialsByPartIds(
    db,
    partRows.map((p) => p.id),
  );
  if (materials.size === 0) return [];

  const studyPartIds = partRows.filter((p) => materials.has(p.id)).map((p) => p.id);
  const mine = await db
    .select()
    .from(dictationAttempts)
    .where(and(eq(dictationAttempts.studentId, studentId), inArray(dictationAttempts.partId, studyPartIds)))
    .orderBy(desc(dictationAttempts.startedAt));

  const byPart = new Map<number, (typeof dictationAttempts.$inferSelect)[]>();
  for (const row of mine) {
    let list = byPart.get(row.partId);
    if (!list) {
      list = [];
      byPart.set(row.partId, list);
    }
    list.push(row);
  }

  return partRows
    .filter((p) => materials.has(p.id))
    .map((p) => {
      const m = materials.get(p.id)!;
      const own = byPart.get(p.id) ?? [];
      const done = own.filter((a) => a.submittedAt != null);
      const best = done.reduce<{ score: number; maxScore: number } | null>(
        (b, a) => (!b || (a.score ?? 0) / Math.max(1, a.maxScore ?? 1) > b.score / Math.max(1, b.maxScore) ? { score: a.score ?? 0, maxScore: a.maxScore ?? 0 } : b),
        null,
      );
      return {
        partId: p.id,
        number: p.number,
        blankCount: countStudyBlanks(m.scriptBlocks),
        vocabCount: m.vocabulary.length,
        attempts: done.length,
        inProgress: own.some((a) => a.submittedAt == null && Object.values(a.values).some((v) => v.trim() !== "")),
        best,
      };
    });
}

/** Loads the full dictation & Section 3 study workspace for a published listening paper. */
export async function getDictationWorkspace(db: Db, studentId: number, paperId: number): Promise<DictationWorkspaceState> {
  const content = await getPaperContent(db, paperId);
  if (content.status !== "published") throw new AttemptError("试卷未发布", "unpublished");
  if (content.paper.kind !== "listening") throw new AttemptError("仅听力试卷支持精听练习", "not_found");
  if (await hasOpenExamAttempt(db, studentId, paperId)) {
    throw new AttemptError(EXAM_BLOCK_MSG, "exam_in_progress");
  }

  const [materials, [testMeta]] = await Promise.all([
    loadStudyMaterialsForPaper(db, paperId),
    db.select({ studyLabel: tests.studyLabel }).from(tests).where(eq(tests.id, content.testId)),
  ]);
  if (materials.size === 0) throw new AttemptError("这份试卷暂未配置精听资料", "not_found");

  const studyParts = content.paper.parts.filter((p) => materials.has(p.id));
  const mine = await db
    .select()
    .from(dictationAttempts)
    .where(and(eq(dictationAttempts.studentId, studentId), inArray(dictationAttempts.partId, studyParts.map((p) => p.id))))
    .orderBy(desc(dictationAttempts.startedAt));

  const byPart = new Map<number, (typeof dictationAttempts.$inferSelect)[]>();
  for (const row of mine) {
    let list = byPart.get(row.partId);
    if (!list) {
      list = [];
      byPart.set(row.partId, list);
    }
    list.push(row);
  }

  const out: DictationPartState[] = studyParts.map((p) => {
    const m = materials.get(p.id)!;
    const own = byPart.get(p.id) ?? [];
    const draft = own.find((a) => a.submittedAt == null);
    const submitted = own.filter((a) => a.submittedAt != null);
    const latest = submitted[0];
    return {
      partId: p.id,
      number: p.number,
      instructions: p.instructions,
      context: p.context,
      audioAsset: p.audioAsset,
      dictationBlocks: stripDictationAnswers(m.scriptBlocks),
      reviewBlocks: m.scriptBlocks,
      vocabulary: m.vocabulary,
      blankCount: countStudyBlanks(m.scriptBlocks),
      draftValues: draft?.values ?? {},
      latestSubmission: latest
        ? {
            attemptId: latest.id,
            submittedAt: latest.submittedAt!,
            result: gradeDictation(m.scriptBlocks, latest.values),
          }
        : null,
      history: submitted.slice(0, 10).map((a) => ({
        id: a.id,
        score: a.score ?? 0,
        maxScore: a.maxScore ?? countStudyBlanks(m.scriptBlocks),
        submittedAt: a.submittedAt!,
      })),
    };
  });

  return {
    paperId,
    testTitle: content.testTitle,
    studyLabel: testMeta?.studyLabel ?? null,
    parts: out,
  };
}

async function resolveAccessiblePart(db: Db, studentId: number, partId: number) {
  const [row] = await db
    .select({
      partId: parts.id,
      paperId: papers.id,
      paperStatus: papers.status,
      paperKind: papers.kind,
      scriptBlocks: partStudyMaterials.scriptBlocks,
    })
    .from(parts)
    .innerJoin(papers, eq(parts.paperId, papers.id))
    .innerJoin(partStudyMaterials, eq(partStudyMaterials.partId, parts.id))
    .where(eq(parts.id, partId));
  if (!row) throw new AttemptError("精听部分不存在", "not_found");
  if (row.paperStatus !== "published" || row.paperKind !== "listening") {
    throw new AttemptError("试卷未发布", "unpublished");
  }
  if (await hasOpenExamAttempt(db, studentId, row.paperId)) {
    throw new AttemptError(EXAM_BLOCK_MSG, "exam_in_progress");
  }
  return row;
}

function cleanValues(validIds: Set<number>, raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const id = Number(k);
    if (!Number.isInteger(id) || !validIds.has(id)) continue;
    if (typeof v !== "string") continue;
    const clipped = v.slice(0, 200);
    if (clipped !== "") out[String(id)] = clipped;
  }
  return out;
}

/** Autosaves in-progress dictation inputs for one Part. */
export async function saveDictationValues(
  db: Db,
  studentId: number,
  partId: number,
  values: Record<string, string>,
  now = new Date(),
): Promise<void> {
  const ctx = await resolveAccessiblePart(db, studentId, partId);
  const validIds = new Set(dictationBlankIds(ctx.scriptBlocks));
  const cleaned = cleanValues(validIds, values);

  const [open] = await db
    .select()
    .from(dictationAttempts)
    .where(and(eq(dictationAttempts.studentId, studentId), eq(dictationAttempts.partId, partId), isNull(dictationAttempts.submittedAt)))
    .orderBy(desc(dictationAttempts.startedAt))
    .limit(1);

  if (open) {
    await db.update(dictationAttempts).set({ values: cleaned, updatedAt: now }).where(eq(dictationAttempts.id, open.id));
  } else {
    await db.insert(dictationAttempts).values({ studentId, partId, values: cleaned, startedAt: now, updatedAt: now });
  }
}

/** Grades one Part's dictation strictly on the server and records the finished submission. */
export async function submitDictation(
  db: Db,
  studentId: number,
  partId: number,
  values: Record<string, string>,
  now = new Date(),
): Promise<DictationSubmissionResult> {
  const ctx = await resolveAccessiblePart(db, studentId, partId);
  const validIds = new Set(dictationBlankIds(ctx.scriptBlocks));
  const cleaned = cleanValues(validIds, values);
  const result = gradeDictation(ctx.scriptBlocks, cleaned);

  const [open] = await db
    .select()
    .from(dictationAttempts)
    .where(and(eq(dictationAttempts.studentId, studentId), eq(dictationAttempts.partId, partId), isNull(dictationAttempts.submittedAt)))
    .orderBy(desc(dictationAttempts.startedAt))
    .limit(1);

  let attemptId: number;
  if (open) {
    await db
      .update(dictationAttempts)
      .set({
        values: cleaned,
        score: result.score,
        maxScore: result.maxScore,
        submittedAt: now,
        updatedAt: now,
      })
      .where(eq(dictationAttempts.id, open.id));
    attemptId = open.id;
  } else {
    const [inserted] = await db
      .insert(dictationAttempts)
      .values({
        studentId,
        partId,
        values: cleaned,
        score: result.score,
        maxScore: result.maxScore,
        startedAt: now,
        submittedAt: now,
        updatedAt: now,
      })
      .returning({ id: dictationAttempts.id });
    attemptId = inserted.id;
  }

  return { attemptId, submittedAt: now, result };
}

/**
 * Starts a fresh dictation round on one Part:
 *  - "all": clears every blank.
 *  - "wrong": preserves blanks answered correctly in the latest submitted round, clearing wrong/unanswered blanks.
 */
export async function resetDictation(
  db: Db,
  studentId: number,
  partId: number,
  which: "all" | "wrong",
  now = new Date(),
): Promise<{ values: Record<string, string> }> {
  const ctx = await resolveAccessiblePart(db, studentId, partId);
  const nextValues: Record<string, string> = {};

  if (which === "wrong") {
    const [latest] = await db
      .select()
      .from(dictationAttempts)
      .where(and(eq(dictationAttempts.studentId, studentId), eq(dictationAttempts.partId, partId)))
      .orderBy(desc(dictationAttempts.submittedAt), desc(dictationAttempts.startedAt))
      .limit(1);
    if (latest?.submittedAt) {
      const graded = gradeDictation(ctx.scriptBlocks, latest.values);
      for (const [idStr, r] of Object.entries(graded.blanks)) {
        if (r.status === "correct" && r.yourAnswer) nextValues[idStr] = r.yourAnswer;
      }
    }
  }

  const [open] = await db
    .select()
    .from(dictationAttempts)
    .where(and(eq(dictationAttempts.studentId, studentId), eq(dictationAttempts.partId, partId), isNull(dictationAttempts.submittedAt)))
    .orderBy(desc(dictationAttempts.startedAt))
    .limit(1);

  if (open) {
    await db.update(dictationAttempts).set({ values: nextValues, updatedAt: now }).where(eq(dictationAttempts.id, open.id));
  } else {
    await db.insert(dictationAttempts).values({ studentId, partId, values: nextValues, startedAt: now, updatedAt: now });
  }
  return { values: nextValues };
}

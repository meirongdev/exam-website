"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { aiMarkingEnabled } from "@/ai-marking/config";
import { requestDraft } from "@/ai-marking/request";
import { kickAiMarking } from "@/ai-marking/runtime";
import { checkPassword, endSession, startSession } from "@/auth/admin";
import { publishBlockers } from "@/content/checks";
import { cropAssetPath, promptCrops, renderCrop } from "@/content/crops";
import {
  getItemEditContext,
  getPartPaperStatus,
  loadSinglePaper,
  loadTestPages,
  setPaperStatus,
  updateItem,
  updatePart,
} from "@/content/repository";
import { gradeWriting, MAX_FEEDBACK_LENGTH } from "@/attempts/grade-writing";
import { createStudent, setStudentDisabled, setStudentPassword, unlockStudent } from "@/attempts/students";
import { adminAction, type ActionResult } from "@/lib/action";
import { logger, serializeError } from "@/lib/logger";
import { metrics } from "@/lib/metrics";
import { getRequestId } from "@/lib/request-id";
import { AnswerKey, ItemPrompt, PartExample, Stimulus } from "@/schema/content";

export type { ActionResult };

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export async function login(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  if (!process.env.ADMIN_PASSWORD) {
    metrics.authEvents.inc({ actor: "admin", outcome: "error" });
    return { ok: false, error: "服务器未设置 ADMIN_PASSWORD", retryable: false };
  }
  try {
    if (!checkPassword(String(form.get("password") ?? ""))) {
      metrics.authEvents.inc({ actor: "admin", outcome: "invalid" });
      logger.warn("auth_admin_login_failed", { requestId: await getRequestId() });
      return { ok: false, error: "密码错误", retryable: false };
    }
    await startSession();
    metrics.authEvents.inc({ actor: "admin", outcome: "ok" });
    logger.info("auth_admin_login_ok", { requestId: await getRequestId() });
    redirect("/admin");
  } catch (e) {
    unstable_rethrow(e);
    metrics.authEvents.inc({ actor: "admin", outcome: "error" });
    logger.error("auth_admin_login_error", { requestId: await getRequestId(), ...serializeError(e) });
    return { ok: false, error: e instanceof Error ? e.message : "出错了，请稍后再试", retryable: true };
  }
}

export async function logout(): Promise<void> {
  await endSession();
  redirect("/admin/login");
}

// ---------------------------------------------------------------------------
// Review editor
// ---------------------------------------------------------------------------

const SaveItemInput = z.object({
  prompt: ItemPrompt,
  answer: AnswerKey.nullable(),
  needsReview: z.boolean(),
  reviewNote: z.string().nullable(),
  explanation: z.string().nullable(),
  /** The admin explicitly confirmed the answer as correct. */
  confirm: z.boolean(),
});
export type SaveItemInput = z.input<typeof SaveItemInput>;

export async function saveItem(itemId: number, input: SaveItemInput): Promise<ActionResult> {
  return adminAction(
    async (db) => {
      const data = SaveItemInput.parse(input);
      const ctx = await getItemEditContext(db, itemId);
      if (!ctx) return { ok: false, error: "题目不存在" };
      if (ctx.paperStatus === "published") return { ok: false, error: "已发布的试卷不能修改，请先取消发布" };

      // Re-render any picture crop whose box changed (only load page metadata when needed).
      const changedCrops = promptCrops(data.prompt).filter((c) => c.asset !== cropAssetPath(ctx.testSlug, c));
      if (changedCrops.length > 0) {
        const pages = await loadTestPages(db, ctx.testId);
        for (const c of changedCrops) await renderCrop(ctx.testSlug, pages, c);
      }

      const answerChanged = JSON.stringify(data.answer) !== JSON.stringify(ctx.item.answer);
      const answerSource =
        data.answer == null ? null : data.confirm || answerChanged ? ("admin" as const) : ctx.item.answerSource;

      await updateItem(db, itemId, {
        prompt: data.prompt,
        answer: data.answer,
        answerSource,
        needsReview: data.needsReview,
        reviewNote: data.reviewNote?.trim() || null,
        explanation: data.explanation?.trim() || null,
      });
      return answerSource === "admin" && (data.confirm || answerChanged) ? "已保存并确认答案" : "已保存";
    },
    { name: "save_item", refresh: true, showZodPath: true },
  );
}

const SavePartInput = z.object({
  instructions: z.string().min(1),
  context: z.string().nullable(),
  stimulus: Stimulus,
  example: PartExample.nullable(),
});

export async function savePart(partId: number, input: z.input<typeof SavePartInput>): Promise<ActionResult> {
  return adminAction(
    async (db) => {
      const data = SavePartInput.parse(input);
      const status = await getPartPaperStatus(db, partId);
      if (status == null) return { ok: false, error: "Part 不存在" };
      if (status === "published") return { ok: false, error: "已发布的试卷不能修改，请先取消发布" };
      await updatePart(db, partId, data);
      return "已保存";
    },
    { name: "save_part", refresh: true, showZodPath: true },
  );
}

export async function publishPaper(paperId: number): Promise<ActionResult> {
  return adminAction(
    async (db) => {
      const loaded = await loadSinglePaper(db, paperId);
      if (!loaded) return { ok: false, error: "试卷不存在" };
      const blockers = publishBlockers(loaded.paper);
      if (blockers.length) return { ok: false, error: `还有 ${blockers.length} 个问题未解决，不能发布` };
      await setPaperStatus(db, paperId, "published");
      return "已发布";
    },
    { name: "publish_paper", refresh: true },
  );
}

export async function unpublishPaper(paperId: number): Promise<ActionResult> {
  return adminAction(
    async (db) => {
      await setPaperStatus(db, paperId, "draft");
      return "已取消发布";
    },
    { name: "unpublish_paper", refresh: true },
  );
}

// ---------------------------------------------------------------------------
// Student accounts
// ---------------------------------------------------------------------------

export async function createStudentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  return adminAction(
    async (db) => {
      await createStudent(db, {
        username: String(form.get("username") ?? ""),
        displayName: String(form.get("displayName") ?? ""),
        password: String(form.get("password") ?? ""),
      });
      return "已创建";
    },
    { name: "create_student", refresh: true },
  );
}

export async function resetStudentPasswordAction(studentId: number, password: string): Promise<ActionResult> {
  return adminAction(
    async (db) => {
      await setStudentPassword(db, studentId, password);
      return "密码已重置";
    },
    { name: "reset_student_password" },
  );
}

export async function unlockStudentAction(studentId: number): Promise<ActionResult> {
  return adminAction(
    async (db) => {
      await unlockStudent(db, studentId);
      return "已解除锁定";
    },
    { name: "unlock_student", refresh: true },
  );
}

export async function setStudentDisabledAction(studentId: number, disabled: boolean): Promise<ActionResult> {
  return adminAction(
    async (db) => {
      await setStudentDisabled(db, studentId, disabled);
      return disabled ? "已停用" : "已启用";
    },
    { name: "set_student_disabled", refresh: true },
  );
}

// ---------------------------------------------------------------------------
// Writing marks
// ---------------------------------------------------------------------------

const WritingMarkInput = z.object({
  score: z.number().int("得分必须是整数").min(0, "得分不能为负"),
  feedback: z.string().max(MAX_FEEDBACK_LENGTH, `评语最多 ${MAX_FEEDBACK_LENGTH} 字`).nullable(),
});

/** Marks one writing item of a submitted attempt. The range of the score is checked against the item's maximum in `gradeWriting`. */
export async function gradeWritingAction(attemptId: number, itemId: number, input: z.input<typeof WritingMarkInput>): Promise<ActionResult> {
  return adminAction(
    async (db, now) => {
      const mark = WritingMarkInput.parse(input);
      const r = await gradeWriting(db, attemptId, itemId, mark, now);
      return r.pending > 0 ? `已保存 ${r.score}/${r.max}，还有 ${r.pending} 道写作题未批改` : `已保存 ${r.score}/${r.max}，总分 ${r.total.score}/${r.total.max}`;
    },
    { name: "grade_writing", refresh: true },
  );
}

/** Queues (or re-queues) the AI draft for one writing answer. Only ever a draft: the teacher's mark is what counts. */
export async function requestAiDraftAction(attemptId: number, itemId: number): Promise<ActionResult> {
  return adminAction(
    async (db, now) => {
      if (!aiMarkingEnabled()) return { ok: false, error: "AI 预批没有启用" };
      const ids = z.object({ attemptId: z.number().int(), itemId: z.number().int() }).parse({ attemptId, itemId });
      await requestDraft(db, ids, now);
      kickAiMarking();
      return "已加入队列";
    },
    { name: "request_ai_draft", refresh: true, showZodPath: true },
  );
}

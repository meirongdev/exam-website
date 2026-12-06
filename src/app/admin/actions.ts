"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { checkPassword, endSession, requireAdmin, startSession } from "@/auth/admin";
import { publishBlockers } from "@/content/checks";
import { cropAssetPath, promptCrops, renderCrop } from "@/content/crops";
import {
  getItemTestId,
  getPartTestId,
  getPaperTestId,
  loadTest,
  setPaperStatus,
  updateItem,
  updatePart,
} from "@/content/repository";
import { getDb } from "@/db";
import { createStudent, DuplicateUsernameError, setStudentDisabled, setStudentPassword, unlockStudent } from "@/attempts/students";
import { AnswerKey, ItemPrompt, PartExample, Stimulus } from "@/schema/content";

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

function errorMessage(e: unknown): string {
  if (e instanceof z.ZodError) return e.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export async function login(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  if (!process.env.ADMIN_PASSWORD) return { ok: false, error: "服务器未设置 ADMIN_PASSWORD" };
  if (!checkPassword(String(form.get("password") ?? ""))) return { ok: false, error: "密码错误" };
  await startSession();
  redirect("/admin");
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
  await requireAdmin();
  try {
    const data = SaveItemInput.parse(input);
    const db = await getDb();
    const testId = await getItemTestId(db, itemId);
    if (testId == null) return { ok: false, error: "题目不存在" };
    const test = (await loadTest(db, testId))!;
    const current = test.papers.flatMap((p) => p.parts.flatMap((pt) => pt.items)).find((i) => i.id === itemId)!;
    const paper = test.papers.find((p) => p.parts.some((pt) => pt.items.some((i) => i.id === itemId)))!;
    if (paper.status === "published") return { ok: false, error: "已发布的试卷不能修改，请先取消发布" };

    // Re-render any picture crop whose box changed.
    for (const c of promptCrops(data.prompt)) {
      if (c.asset !== cropAssetPath(test.slug, c)) await renderCrop(test.slug, test.pages, c);
    }

    const answerChanged = JSON.stringify(data.answer) !== JSON.stringify(current.answer);
    const answerSource =
      data.answer == null ? null : data.confirm || answerChanged ? ("admin" as const) : current.answerSource;

    await updateItem(db, itemId, {
      prompt: data.prompt,
      answer: data.answer,
      answerSource,
      needsReview: data.needsReview,
      reviewNote: data.reviewNote?.trim() || null,
      explanation: data.explanation?.trim() || null,
    });
    refresh();
    return { ok: true, message: answerSource === "admin" && (data.confirm || answerChanged) ? "已保存并确认答案" : "已保存" };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

const SavePartInput = z.object({
  instructions: z.string().min(1),
  context: z.string().nullable(),
  stimulus: Stimulus,
  example: PartExample.nullable(),
});

export async function savePart(partId: number, input: z.input<typeof SavePartInput>): Promise<ActionResult> {
  await requireAdmin();
  try {
    const data = SavePartInput.parse(input);
    const db = await getDb();
    const testId = await getPartTestId(db, partId);
    if (testId == null) return { ok: false, error: "Part 不存在" };
    const test = (await loadTest(db, testId))!;
    const paper = test.papers.find((p) => p.parts.some((pt) => pt.id === partId))!;
    if (paper.status === "published") return { ok: false, error: "已发布的试卷不能修改，请先取消发布" };
    await updatePart(db, partId, data);
    refresh();
    return { ok: true, message: "已保存" };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

export async function publishPaper(paperId: number): Promise<ActionResult> {
  await requireAdmin();
  const db = await getDb();
  const testId = await getPaperTestId(db, paperId);
  if (testId == null) return { ok: false, error: "试卷不存在" };
  const paper = (await loadTest(db, testId))!.papers.find((p) => p.id === paperId)!;
  const blockers = publishBlockers(paper);
  if (blockers.length) return { ok: false, error: `还有 ${blockers.length} 个问题未解决，不能发布` };
  await setPaperStatus(db, paperId, "published");
  refresh();
  return { ok: true, message: "已发布" };
}

export async function unpublishPaper(paperId: number): Promise<ActionResult> {
  await requireAdmin();
  const db = await getDb();
  await setPaperStatus(db, paperId, "draft");
  refresh();
  return { ok: true, message: "已取消发布" };
}

// ---------------------------------------------------------------------------
// Student accounts
// ---------------------------------------------------------------------------

export async function createStudentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  await requireAdmin();
  try {
    await createStudent(await getDb(), {
      username: String(form.get("username") ?? ""),
      displayName: String(form.get("displayName") ?? ""),
      password: String(form.get("password") ?? ""),
    });
    refresh();
    return { ok: true, message: "已创建" };
  } catch (e) {
    if (e instanceof DuplicateUsernameError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues.map((i) => i.message).join("；") };
    return { ok: false, error: errorMessage(e) };
  }
}

export async function resetStudentPasswordAction(studentId: number, password: string): Promise<ActionResult> {
  await requireAdmin();
  try {
    await setStudentPassword(await getDb(), studentId, password);
    return { ok: true, message: "密码已重置" };
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: e.issues.map((i) => i.message).join("；") };
    return { ok: false, error: errorMessage(e) };
  }
}

export async function unlockStudentAction(studentId: number): Promise<ActionResult> {
  await requireAdmin();
  await unlockStudent(await getDb(), studentId);
  refresh();
  return { ok: true, message: "已解除锁定" };
}

export async function setStudentDisabledAction(studentId: number, disabled: boolean): Promise<ActionResult> {
  await requireAdmin();
  await setStudentDisabled(await getDb(), studentId, disabled);
  refresh();
  return { ok: true, message: disabled ? "已停用" : "已启用" };
}

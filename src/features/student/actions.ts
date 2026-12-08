"use server";

import { after } from "next/server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { kickAiMarking } from "@/ai-marking/runtime";
import { endStudentSession, requireStudent, startStudentSession } from "@/auth/student";
import {
  AttemptError,
  checkItems,
  saveResponse,
  startAttempt,
  startRetry,
  submitAttempt,
  type CheckResult,
} from "@/attempts/service";
import { authenticateStudent } from "@/attempts/students";
import { getDb } from "@/db";
import { t } from "./copy";

export type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

function fail(e: unknown): { ok: false; error: string } {
  if (e instanceof AttemptError) return { ok: false, error: e.message };
  if (e instanceof z.ZodError) return { ok: false, error: "输入无效" };
  console.error(e);
  return { ok: false, error: "出错了，请稍后再试" };
}

export async function studentLogin(_prev: Result | null, form: FormData): Promise<Result> {
  const res = await authenticateStudent(await getDb(), String(form.get("username") ?? ""), String(form.get("password") ?? ""), new Date());
  if (!res.ok) return { ok: false, error: res.reason === "locked" ? t.locked(Math.max(1, Math.ceil((res.until.getTime() - Date.now()) / 60_000))) : t.loginFailed };
  await startStudentSession(res.id);
  redirect("/");
}

export async function studentLogout(): Promise<void> {
  await endStudentSession();
  redirect("/login");
}

const Start = z.object({
  paperId: z.number().int().positive(),
  mode: z.enum(["exam", "practice"]),
  partNumbers: z.array(z.number().int().positive()).optional(),
});

export async function startAttemptAction(input: z.input<typeof Start>): Promise<Result> {
  const me = await requireStudent();
  let id: number;
  try {
    id = await startAttempt(await getDb(), me.id, Start.parse(input), new Date());
  } catch (e) {
    return fail(e);
  }
  redirect(`/attempts/${id}`);
}

const Save = z.object({
  value: z.string().max(5000).nullable().optional(),
  flagged: z.boolean().optional(),
});

export async function saveResponseAction(attemptId: number, itemId: number, patch: z.input<typeof Save>): Promise<Result> {
  const me = await requireStudent();
  try {
    await saveResponse(await getDb(), me.id, attemptId, itemId, Save.parse(patch), new Date());
    return { ok: true, data: undefined };
  } catch (e) {
    return fail(e);
  }
}

export async function checkItemsAction(attemptId: number, itemIds: number[]): Promise<Result<Record<number, CheckResult>>> {
  const me = await requireStudent();
  try {
    return { ok: true, data: await checkItems(await getDb(), me.id, attemptId, z.array(z.number().int()).parse(itemIds), new Date()) };
  } catch (e) {
    return fail(e);
  }
}

export async function submitAttemptAction(attemptId: number): Promise<Result> {
  const me = await requireStudent();
  try {
    await submitAttempt(await getDb(), me.id, attemptId, new Date());
  } catch (e) {
    return fail(e);
  }
  // Wakes the AI-marking worker (a no-op unless it is configured). Best effort: the queue is in the
  // database and the worker polls it anyway, so nothing is lost if this does not run.
  after(() => kickAiMarking());
  redirect(`/attempts/${attemptId}/result`);
}

export async function retryAction(attemptId: number, which: "wrong" | "all"): Promise<Result> {
  const me = await requireStudent();
  let id: number;
  try {
    id = await startRetry(await getDb(), me.id, attemptId, z.enum(["wrong", "all"]).parse(which), new Date());
  } catch (e) {
    return fail(e);
  }
  redirect(`/attempts/${id}`);
}

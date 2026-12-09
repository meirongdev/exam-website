"use server";

import { after } from "next/server";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { kickAiMarking } from "@/ai-marking/runtime";
import { endStudentSession, startStudentSession } from "@/auth/student";
import { checkItems, saveResponse, startAttempt, startRetry, submitAttempt } from "@/attempts/service";
import type { CheckResult } from "@/attempts/types";
import { authenticateStudent } from "@/attempts/students";
import { getDb } from "@/db";
import { STUDENT_UNEXPECTED_ERROR, studentAction, type Result } from "@/lib/action";
import { t } from "./copy";

export type { Result };

export async function studentLogin(_prev: Result | null, form: FormData): Promise<Result> {
  try {
    const res = await authenticateStudent(await getDb(), String(form.get("username") ?? ""), String(form.get("password") ?? ""), new Date());
    if (!res.ok) return { ok: false, error: res.reason === "locked" ? t.locked(Math.max(1, Math.ceil((res.until.getTime() - Date.now()) / 60_000))) : t.loginFailed, retryable: false };
    await startStudentSession(res.id);
    redirect("/");
  } catch (e) {
    unstable_rethrow(e);
    console.error("[studentLogin] unexpected error", e);
    return { ok: false, error: STUDENT_UNEXPECTED_ERROR, retryable: true };
  }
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
  return studentAction(async ({ student, db, now }) => {
    const id = await startAttempt(db, student.id, Start.parse(input), now);
    redirect(`/attempts/${id}`);
  });
}

const Save = z.object({
  value: z.string().max(5000).nullable().optional(),
  flagged: z.boolean().optional(),
});

export async function saveResponseAction(attemptId: number, itemId: number, patch: z.input<typeof Save>): Promise<Result> {
  return studentAction(async ({ student, db, now }) => {
    await saveResponse(db, student.id, attemptId, itemId, Save.parse(patch), now);
    return undefined;
  });
}

export async function checkItemsAction(attemptId: number, itemIds: number[]): Promise<Result<Record<number, CheckResult>>> {
  return studentAction(({ student, db, now }) =>
    checkItems(db, student.id, attemptId, z.array(z.number().int()).parse(itemIds), now),
  );
}

export async function submitAttemptAction(attemptId: number): Promise<Result> {
  return studentAction(async ({ student, db, now }) => {
    await submitAttempt(db, student.id, attemptId, now);
    // Wakes the AI-marking worker (a no-op unless it is configured). Best effort: the queue is in the
    // database and the worker polls it anyway, so nothing is lost if this does not run.
    after(() => kickAiMarking());
    redirect(`/attempts/${attemptId}/result`);
  });
}

export async function retryAction(attemptId: number, which: "wrong" | "all"): Promise<Result> {
  return studentAction(async ({ student, db, now }) => {
    const id = await startRetry(db, student.id, attemptId, z.enum(["wrong", "all"]).parse(which), now);
    redirect(`/attempts/${id}`);
  });
}

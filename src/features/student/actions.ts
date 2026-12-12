"use server";

import { after } from "next/server";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { kickAiMarking } from "@/ai-marking/runtime";
import { endStudentSession, startStudentSession } from "@/auth/student";
import {
  checkItems,
  resetDictation,
  saveDictationValues,
  saveResponse,
  startAttempt,
  startRetry,
  submitAttempt,
  submitDictation,
} from "@/attempts/service";
import type { CheckResult, DictationSubmissionResult } from "@/attempts/types";
import { authenticateStudent } from "@/attempts/students";
import { getDb } from "@/db";
import { STUDENT_UNEXPECTED_ERROR, studentAction, type Result } from "@/lib/action";
import { logger, serializeError } from "@/lib/logger";
import { metrics } from "@/lib/metrics";
import { getRequestId } from "@/lib/request-id";
import { t } from "./copy";

export type { Result };

export async function studentLogin(_prev: Result | null, form: FormData): Promise<Result> {
  const rawUsername = String(form.get("username") ?? "");
  const username = rawUsername.trim().toLowerCase().slice(0, 64);
  try {
    const res = await authenticateStudent(await getDb(), rawUsername, String(form.get("password") ?? ""), new Date());
    if (!res.ok) {
      if (res.reason === "locked") {
        metrics.authEvents.inc({ actor: "student", outcome: "locked" });
        logger.warn("auth_student_locked", { requestId: await getRequestId(), username, until: res.until.toISOString() });
        return { ok: false, error: t.locked(Math.max(1, Math.ceil((res.until.getTime() - Date.now()) / 60_000))), retryable: false };
      }
      metrics.authEvents.inc({ actor: "student", outcome: "invalid" });
      logger.warn("auth_student_login_failed", { requestId: await getRequestId(), username });
      return { ok: false, error: t.loginFailed, retryable: false };
    }
    await startStudentSession(res.id);
    metrics.authEvents.inc({ actor: "student", outcome: "ok" });
    redirect("/");
  } catch (e) {
    unstable_rethrow(e);
    metrics.authEvents.inc({ actor: "student", outcome: "error" });
    logger.error("auth_student_login_error", { requestId: await getRequestId(), ...serializeError(e) });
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
  return studentAction(
    async ({ student, db, now }) => {
      const id = await startAttempt(db, student.id, Start.parse(input), now);
      redirect(`/attempts/${id}`);
    },
    { name: "start_attempt" },
  );
}

const Save = z.object({
  value: z.string().max(5000).nullable().optional(),
  flagged: z.boolean().optional(),
});

export async function saveResponseAction(attemptId: number, itemId: number, patch: z.input<typeof Save>): Promise<Result> {
  return studentAction(
    async ({ student, db, now }) => {
      await saveResponse(db, student.id, attemptId, itemId, Save.parse(patch), now);
      return undefined;
    },
    { name: "save_response" },
  );
}

export async function checkItemsAction(attemptId: number, itemIds: number[]): Promise<Result<Record<number, CheckResult>>> {
  return studentAction(
    ({ student, db, now }) => checkItems(db, student.id, attemptId, z.array(z.number().int()).parse(itemIds), now),
    { name: "check_items" },
  );
}

export async function submitAttemptAction(attemptId: number): Promise<Result> {
  return studentAction(
    async ({ student, db, now }) => {
      await submitAttempt(db, student.id, attemptId, now);
      // Wakes the AI-marking worker (a no-op unless it is configured). Best effort: the queue is in the
      // database and the worker polls it anyway, so nothing is lost if this does not run.
      after(() => kickAiMarking());
      redirect(`/attempts/${attemptId}/result`);
    },
    { name: "submit_attempt" },
  );
}

export async function retryAction(attemptId: number, which: "wrong" | "all"): Promise<Result> {
  return studentAction(
    async ({ student, db, now }) => {
      const id = await startRetry(db, student.id, attemptId, z.enum(["wrong", "all"]).parse(which), now);
      redirect(`/attempts/${id}`);
    },
    { name: "retry_attempt" },
  );
}

const DictationValues = z.record(z.string().regex(/^\d+$/), z.string().max(200));

export async function saveDictationAction(partId: number, values: Record<string, string>): Promise<Result> {
  return studentAction(
    async ({ student, db, now }) => {
      await saveDictationValues(db, student.id, z.number().int().positive().parse(partId), DictationValues.parse(values), now);
      return undefined;
    },
    { name: "save_dictation" },
  );
}

export async function submitDictationAction(partId: number, values: Record<string, string>): Promise<Result<DictationSubmissionResult>> {
  return studentAction(
    ({ student, db, now }) => submitDictation(db, student.id, z.number().int().positive().parse(partId), DictationValues.parse(values), now),
    { name: "submit_dictation" },
  );
}

export async function resetDictationAction(partId: number, which: "all" | "wrong"): Promise<Result<{ values: Record<string, string> }>> {
  return studentAction(
    ({ student, db, now }) => resetDictation(db, student.id, z.number().int().positive().parse(partId), z.enum(["all", "wrong"]).parse(which), now),
    { name: "reset_dictation" },
  );
}

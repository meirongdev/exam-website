import "server-only";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/auth/admin";
import { requireStudent, type CurrentStudent } from "@/auth/student";
import { AttemptError } from "@/attempts/errors";
import { DuplicateUsernameError } from "@/attempts/students";
import { getDb, type Db } from "@/db";

/**
 * Shared Server Action wrappers enforcing auth, uniform error formatting,
 * cache refresh, and safe propagation of Next.js navigation interrupts
 * (`redirect`, `notFound`) via `unstable_rethrow`.
 */

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string; retryable?: boolean };
export type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string; retryable?: boolean };

/** Generic fallback message when a student action fails with an unexpected server error. */
export const STUDENT_UNEXPECTED_ERROR = "出错了，请稍后再试";

function formatZod(e: z.ZodError, showPath: boolean): string {
  if (showPath) return e.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
  return e.issues.map((i) => i.message).join("；");
}

export async function adminAction(
  fn: (db: Db, now: Date) => Promise<string | ActionResult | void>,
  opts: { refresh?: boolean; showZodPath?: boolean } = {},
): Promise<ActionResult> {
  await requireAdmin();
  try {
    const out = await fn(await getDb(), new Date());
    if (out && typeof out === "object") {
      if (out.ok && opts.refresh) refresh();
      return out;
    }
    if (opts.refresh) refresh();
    return { ok: true, message: out ?? undefined };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof AttemptError || e instanceof DuplicateUsernameError) return { ok: false, error: e.message, retryable: false };
    if (e instanceof z.ZodError) return { ok: false, error: formatZod(e, opts.showZodPath ?? false), retryable: false };
    console.error("[adminAction] unexpected error", e);
    return { ok: false, error: e instanceof Error ? e.message : String(e), retryable: true };
  }
}

export async function studentAction<T = undefined>(
  fn: (ctx: { student: CurrentStudent; db: Db; now: Date }) => Promise<T>,
): Promise<Result<T>> {
  const student = await requireStudent();
  try {
    const data = await fn({ student, db: await getDb(), now: new Date() });
    return { ok: true, data };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof AttemptError) return { ok: false, error: e.message, retryable: false };
    if (e instanceof z.ZodError) return { ok: false, error: "输入无效", retryable: false };
    console.error("[studentAction] unexpected error", e);
    return { ok: false, error: STUDENT_UNEXPECTED_ERROR, retryable: true };
  }
}

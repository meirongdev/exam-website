import "server-only";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/auth/admin";
import { requireStudent, type CurrentStudent } from "@/auth/student";
import { AttemptError } from "@/attempts/errors";
import { DuplicateUsernameError } from "@/attempts/students";
import { getDb, type Db } from "@/db";
import { logger, serializeError } from "./logger";
import { metrics } from "./metrics";
import { getRequestId } from "./request-id";

/**
 * Shared Server Action wrappers enforcing auth, uniform error formatting,
 * cache refresh, structured logging, metrics, and safe propagation of Next.js
 * navigation interrupts (`redirect`, `notFound`) via `unstable_rethrow`.
 */

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string; retryable?: boolean };
export type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string; retryable?: boolean };

/** Generic fallback message when a student action fails with an unexpected server error. */
export const STUDENT_UNEXPECTED_ERROR = "出错了，请稍后再试";

/** Actions exceeding this threshold emit a slow-action warning for latency triage. */
const SLOW_ACTION_MS = 1000;

type ActionOutcome = "ok" | "client_error" | "server_error";

function formatZod(e: z.ZodError, showPath: boolean): string {
  if (showPath) return e.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
  return e.issues.map((i) => i.message).join("；");
}

async function finishActionTelemetry(
  role: "admin" | "student",
  action: string,
  outcome: ActionOutcome,
  startMs: number,
): Promise<void> {
  const elapsedMs = Math.max(0, performance.now() - startMs);
  metrics.actionTotal.inc({ role, action, outcome });
  metrics.actionDuration.observe({ role, action }, elapsedMs / 1000);
  if (outcome !== "server_error" && elapsedMs >= SLOW_ACTION_MS) {
    logger.warn("action_slow", {
      role,
      action,
      outcome,
      durationMs: Math.round(elapsedMs),
      requestId: await getRequestId(),
    });
  }
}

export async function adminAction(
  fn: (db: Db, now: Date) => Promise<string | ActionResult | void>,
  opts: { name?: string; refresh?: boolean; showZodPath?: boolean } = {},
): Promise<ActionResult> {
  await requireAdmin();
  const action = opts.name ?? "unknown";
  const start = performance.now();
  let outcome: ActionOutcome = "ok";
  try {
    const out = await fn(await getDb(), new Date());
    if (out && typeof out === "object") {
      if (!out.ok) outcome = out.retryable ? "server_error" : "client_error";
      if (out.ok && opts.refresh) refresh();
      return out;
    }
    if (opts.refresh) refresh();
    return { ok: true, message: out ?? undefined };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof AttemptError || e instanceof DuplicateUsernameError) {
      outcome = "client_error";
      return { ok: false, error: e.message, retryable: false };
    }
    if (e instanceof z.ZodError) {
      outcome = "client_error";
      return { ok: false, error: formatZod(e, opts.showZodPath ?? false), retryable: false };
    }
    outcome = "server_error";
    logger.error("action_failed", {
      role: "admin",
      action,
      requestId: await getRequestId(),
      durationMs: Math.round(performance.now() - start),
      ...serializeError(e),
    });
    return { ok: false, error: e instanceof Error ? e.message : String(e), retryable: true };
  } finally {
    await finishActionTelemetry("admin", action, outcome, start);
  }
}

export async function studentAction<T = undefined>(
  fn: (ctx: { student: CurrentStudent; db: Db; now: Date }) => Promise<T>,
  opts: { name?: string } = {},
): Promise<Result<T>> {
  const student = await requireStudent();
  const action = opts.name ?? "unknown";
  const start = performance.now();
  let outcome: ActionOutcome = "ok";
  try {
    const data = await fn({ student, db: await getDb(), now: new Date() });
    return { ok: true, data };
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof AttemptError) {
      outcome = "client_error";
      return { ok: false, error: e.message, retryable: false };
    }
    if (e instanceof z.ZodError) {
      outcome = "client_error";
      return { ok: false, error: "输入无效", retryable: false };
    }
    outcome = "server_error";
    logger.error("action_failed", {
      role: "student",
      action,
      requestId: await getRequestId(),
      durationMs: Math.round(performance.now() - start),
      ...serializeError(e),
    });
    return { ok: false, error: STUDENT_UNEXPECTED_ERROR, retryable: true };
  } finally {
    await finishActionTelemetry("student", action, outcome, start);
  }
}

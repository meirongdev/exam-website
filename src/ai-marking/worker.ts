import { and, eq } from "drizzle-orm";
import { itemsInScope, loadPaper } from "@/attempts/service";
import type { Db } from "@/db";
import { attempts, responses } from "@/db/schema";
import { isBlank, writingMax } from "@/grading/grade";
import { DraftOutput, MARK_SYSTEM, PROMPT_VERSION, draftRequest, draftTotal, scaleScore, type DraftRequestInput } from "@/grading/prompts/mark-writing";
import { logger, serializeError } from "@/lib/logger";
import { metrics } from "@/lib/metrics";
import type { LlmClient } from "@/llm/client";
import { MARK_MAX_TOKENS, POLL_MS } from "./config";
import { claimNext, dropDraft, failDraft, finishDraft, recoverStale, type DraftKey } from "./queue";

/**
 * Produces the AI drafts, one answer at a time. Admin-only machinery: nothing here is reachable from a
 * student route except `kickAiMarking`, which only wakes the worker (docs/writing-grading-plan.md §8.3).
 */

type Loaded =
  | { kind: "skip" }
  | {
      kind: "ready";
      input: DraftRequestInput;
      /** What the item is out of. */
      max: number;
      /** False when the model cannot judge the content (the task has pictures and the teacher gave no notes): the draft carries a comment but no score. */
      scored: boolean;
    };

/** Reads what the model needs. "skip" when there is nothing left to draft: the teacher marked it already, or it is gone. */
export async function loadDraftInput(db: Db, key: DraftKey): Promise<Loaded> {
  const [a] = await db.select().from(attempts).where(eq(attempts.id, key.attemptId));
  if (!a?.submittedAt) return { kind: "skip" };
  const [row] = await db.select().from(responses).where(and(eq(responses.attemptId, key.attemptId), eq(responses.itemId, key.itemId)));
  if (!row || row.gradedAt != null || isBlank(row.value)) return { kind: "skip" };
  const { paper } = await loadPaper(db, a.paperId);
  const found = itemsInScope(paper, a.itemIds).find((x) => x.item.id === key.itemId);
  if (!found || found.item.prompt.type !== "writing") return { kind: "skip" };
  const { item } = found;
  const prompt = item.prompt;
  if (prompt.type !== "writing") return { kind: "skip" };
  const rubric = item.answer?.kind === "rubric" ? item.answer : null;
  const notes = rubric?.notes ?? null;
  return {
    kind: "ready",
    input: { task: prompt.task, minWords: prompt.minWords, notes, modelAnswer: rubric?.modelAnswer ?? null, answer: row.value ?? "" },
    max: writingMax(item),
    scored: !(prompt.images.length > 0 && !notes?.trim()),
  };
}

/** A reason that is safe to keep and show: short, and without the student's text should a server echo the request. */
function reasonOf(e: unknown, answer: string): string {
  const message = e instanceof Error ? e.message : String(e);
  return (answer ? message.split(answer).join("[作文]") : message).slice(0, 200);
}

/** Takes the next due draft and processes it. False when there was nothing to do. */
export async function processOne(db: Db, client: LlmClient, clock: () => Date = () => new Date()): Promise<boolean> {
  const row = await claimNext(db, clock());
  if (!row) return false;
  const start = performance.now();
  let answerForRedaction = "";
  try {
    const loaded = await loadDraftInput(db, row);
    if (loaded.kind === "skip") {
      await dropDraft(db, row);
      metrics.aiDraftTotal.inc({ outcome: "skipped" });
      logger.info("ai_draft_skipped", { attemptId: row.attemptId, itemId: row.itemId });
      return true;
    }
    answerForRedaction = loaded.input.answer;
    const out = await client.parse(DraftOutput, MARK_SYSTEM, draftRequest(loaded.input), { reasoningEffort: "none", maxTokens: MARK_MAX_TOKENS });
    await finishDraft(
      db,
      row,
      {
        score: loaded.scored ? scaleScore(draftTotal(out), loaded.max) : null,
        maxScore: loaded.max,
        feedback: out.feedback,
        details: {
          coveredPoints: out.coveredPoints,
          // A "fix" that changes nothing is noise the model sometimes adds.
          errors: out.errors.filter((e) => e.text.trim() !== e.fix.trim()),
          // Without the pictures or notes the model cannot judge content, so that mark is not kept.
          criteria: { content: loaded.scored ? out.content : null, organisation: out.organisation, language: out.language },
        },
        model: client.model,
        promptVersion: PROMPT_VERSION,
      },
      clock(),
    );
    const elapsedMs = Math.max(0, performance.now() - start);
    metrics.aiDraftTotal.inc({ outcome: "done" });
    metrics.aiDraftDuration.observe({}, elapsedMs / 1000);
    logger.info("ai_draft_done", {
      attemptId: row.attemptId,
      itemId: row.itemId,
      model: client.model,
      scored: loaded.scored,
      tries: row.tries,
      durationMs: Math.round(elapsedMs),
    });
  } catch (e) {
    const reason = reasonOf(e, answerForRedaction);
    const nextStatus = await failDraft(db, row, reason, clock());
    const durationMs = Math.round(Math.max(0, performance.now() - start));
    const outcome = nextStatus === "failed" ? "failed" : "retry";
    metrics.aiDraftTotal.inc({ outcome });
    const fields = { attemptId: row.attemptId, itemId: row.itemId, tries: row.tries, nextStatus, durationMs, reason };
    if (nextStatus === "failed") logger.error("ai_draft_failed", fields);
    else logger.warn("ai_draft_retry", fields);
  }
  return true;
}

export type Worker = {
  /** Starts the loops. Calling it again does nothing. */
  start(): void;
  /** Looks at the queue now instead of waiting for the next poll. */
  wake(): void;
  stop(): void;
};

export function createWorker(opts: {
  getDb: () => Promise<Db>;
  client: LlmClient;
  concurrency: number;
  pollMs?: number;
  clock?: () => Date;
  log?: (message: string, e?: unknown) => void;
}): Worker {
  const pollMs = opts.pollMs ?? POLL_MS;
  const clock = opts.clock ?? (() => new Date());
  const log =
    opts.log ??
    ((message, e) => logger.error("ai_worker_pass_failed", { message, ...(e !== undefined ? serializeError(e) : {}) }));
  let started = false;
  let stopped = false;
  const sleepers = new Set<() => void>();

  const wake = () => {
    for (const resolve of [...sleepers]) resolve();
  };
  const sleep = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        sleepers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, pollMs);
      timer.unref?.();
      sleepers.add(done);
    });

  async function runner(index: number) {
    while (!stopped) {
      let worked = false;
      try {
        const db = await opts.getDb();
        if (index === 0) {
          const recovered = await recoverStale(db, clock());
          if (recovered > 0) logger.warn("ai_draft_recovered", { count: recovered });
        }
        worked = await processOne(db, opts.client, clock);
      } catch (e) {
        log("a pass failed", e);
      }
      // Keep going while there is work; a failed pass waits a poll so a broken database is not hammered.
      if (!worked) await sleep();
    }
  }

  return {
    start() {
      if (started) return;
      started = true;
      for (let i = 0; i < opts.concurrency; i++) void runner(i);
    },
    wake,
    stop() {
      stopped = true;
      wake();
    },
  };
}

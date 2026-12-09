import "server-only";
import { getDb } from "@/db";
import { logger, serializeError } from "@/lib/logger";
import { createLlmClient } from "@/llm/client";
import { aiMarkingConfig, aiMarkingEnabled } from "./config";
import { createWorker, type Worker } from "./worker";

/** The one worker of this process (one per server; production runs a single replica). Survives hot reloads in dev. */
const holder = globalThis as typeof globalThis & { __examAiWorker?: Worker };

/** Starts the worker if AI marking is configured. Called once when the server boots, and safe to call again. */
export function startAiMarking(): void {
  // `next build` imports the server code; only a running server should work the queue.
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const config = aiMarkingConfig();
  if (!config) return;
  if (!holder.__examAiWorker) {
    const client = createLlmClient(config.llm);
    holder.__examAiWorker = createWorker({ getDb, client, concurrency: config.concurrency });
    logger.info(
      "ai_worker_started",
      { model: client.description, concurrency: config.concurrency },
      `[ai-marking] worker started: ${client.description}, ${config.concurrency} at a time`,
    );
  }
  holder.__examAiWorker.start();
}

/** Tells the worker there is something new in the queue. Does nothing when AI marking is not configured; never throws. */
export function kickAiMarking(): void {
  try {
    if (!aiMarkingEnabled()) return;
    startAiMarking();
    holder.__examAiWorker?.wake();
  } catch (e) {
    logger.error("ai_worker_wake_failed", serializeError(e));
  }
}

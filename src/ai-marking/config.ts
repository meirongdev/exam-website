import { llmConfigFromEnv, type LlmConfig } from "@/llm/client";

/**
 * AI pre-marking runs when an LLM endpoint is configured (LLM_BASE_URL and LLM_MODEL, the same
 * variables the ingest scripts use) and not otherwise. Unconfigured, nothing is queued, the admin
 * pages show no AI controls, and marking by hand works exactly as before.
 */

/** Model calls started for one draft before it is given up on (the client retries a request itself, too). */
export const MAX_TRIES = 2;
/** After a failed try, how long (times the tries so far) the draft waits before the next one. */
export const RETRY_DELAY_MS = 20_000;
/** A `running` draft older than this was left behind by a process that died. */
export const STALE_RUNNING_MS = 5 * 60_000;
/** How often an idle worker looks at the queue (a submit wakes it at once). */
export const POLL_MS = 15_000;
/** Output limit of one marking call: the reply is a short JSON object. */
export const MARK_MAX_TOKENS = 800;

export type AiMarkingConfig = { llm: LlmConfig; concurrency: number };

type Env = Record<string, string | undefined>;

export function aiMarkingEnabled(env: Env = process.env): boolean {
  return Boolean(env.LLM_BASE_URL?.trim() && env.LLM_MODEL?.trim());
}

function positiveInt(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return n;
}

export function aiMarkingConfig(env: Env = process.env): AiMarkingConfig | null {
  if (!aiMarkingEnabled(env)) return null;
  return {
    // A marking call is one short answer: a minute is plenty, and a hung upstream must not hold the queue.
    llm: { ...llmConfigFromEnv(env), timeoutMs: positiveInt(env, "AI_MARKING_TIMEOUT_MS", 60_000) },
    // One at a time keeps the load on the model small; a draft takes a second or two anyway.
    concurrency: positiveInt(env, "AI_MARKING_CONCURRENCY", 1),
  };
}

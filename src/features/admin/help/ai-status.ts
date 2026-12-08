import { aiMarkingEnabled } from "@/ai-marking/config";

export type AiMarkingStatus = { enabled: boolean; model: string | null };

/**
 * Whether AI pre-marking is on, from the same check the admin pages and the worker use, plus the
 * model name for the manual to show. Only the model name leaves here: not the endpoint, not the key.
 * Reads the environment, so call it at request time (after `requireAdmin()`), never at build time.
 */
export function aiMarkingStatus(env: Record<string, string | undefined> = process.env): AiMarkingStatus {
  const enabled = aiMarkingEnabled(env);
  return { enabled, model: enabled ? (env.LLM_MODEL?.trim() ?? null) : null };
}

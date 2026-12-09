import "server-only";
import { AttemptError } from "@/attempts/errors";
import type { Db } from "@/db";
import { requeueDraft, type DraftKey } from "./queue";
import { loadDraftInput } from "./worker";

/**
 * The admin asks for a draft: for an answer that has none yet (queued before AI marking was switched
 * on, or the queueing failed) or to try again after a failure. An earlier draft is replaced.
 * The caller must have passed `requireAdmin()`.
 */
export async function requestDraft(db: Db, key: DraftKey, now: Date): Promise<void> {
  const loaded = await loadDraftInput(db, key);
  if (loaded.kind === "skip") throw new AttemptError("这道题没有可预批的作答（还没交卷、没写，或已经批改）");
  await requeueDraft(db, key, now);
}

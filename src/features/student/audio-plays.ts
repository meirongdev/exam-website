/**
 * How many times a student has played a Part's recording to the end in an exam, kept in localStorage
 * so a refresh, a switch to another Part or a closed tab does not hand out the plays again. It is a
 * convenience for the student, not a rule the server enforces: nobody here has anything to gain by
 * cheating a practice paper, and enforcing it would need a table of its own. A play only counts
 * when the recording ends; one that was cut off (a phone call, a reload) can be started again.
 *
 * Plain functions over a Storage-like object, like pending.ts; every one tolerates missing or blocked storage.
 */
import type { StorageLike } from "./pending";

const keyOf = (attemptId: number, partId: number) => `exam:audio:${attemptId}:${partId}`;

export function readPlaysUsed(storage: StorageLike | null, attemptId: number, partId: number): number {
  if (!storage) return 0;
  try {
    const n = Number(storage.getItem(keyOf(attemptId, partId)));
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Counts one finished play and returns the new total. */
export function recordPlayFinished(storage: StorageLike | null, attemptId: number, partId: number): number {
  const next = readPlaysUsed(storage, attemptId, partId) + 1;
  try {
    storage?.setItem(keyOf(attemptId, partId), String(next));
  } catch {
    // Full or blocked: the count then lives only in memory, and a reload gives the plays back.
  }
  return next;
}

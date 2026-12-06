/**
 * Answers the browser has not yet got onto the server, kept in localStorage so a closed tab,
 * a refresh or a dropped connection does not lose them. An entry exists only between "the
 * student changed something" and "the server accepted it"; the server stays the source of truth.
 *
 * Plain functions over a Storage-like object so they can be tested without a browser.
 * Every function tolerates missing, full or blocked storage (private mode): it just does nothing.
 */

export type PendingEntry = { value?: string; flagged?: boolean };
export type PendingMap = Record<number, PendingEntry>;
export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const keyOf = (attemptId: number) => `exam:pending:${attemptId}`;

/** localStorage, or null where it is unavailable (server render, blocked by the browser). */
export function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readPending(storage: StorageLike | null, attemptId: number): PendingMap {
  if (!storage) return {};
  try {
    const raw = JSON.parse(storage.getItem(keyOf(attemptId)) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: PendingMap = {};
    for (const [k, v] of Object.entries(raw)) {
      const id = Number(k);
      if (!Number.isInteger(id) || !v || typeof v !== "object") continue;
      const e = v as Record<string, unknown>;
      const entry: PendingEntry = {};
      if (typeof e.value === "string") entry.value = e.value;
      if (typeof e.flagged === "boolean") entry.flagged = e.flagged;
      if (entry.value !== undefined || entry.flagged !== undefined) out[id] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

function write(storage: StorageLike | null, attemptId: number, map: PendingMap): void {
  if (!storage) return;
  try {
    if (Object.keys(map).length === 0) storage.removeItem(keyOf(attemptId));
    else storage.setItem(keyOf(attemptId), JSON.stringify(map));
  } catch {
    // Quota exceeded or blocked: autosave to the server still works.
  }
}

/** Remember a change before it is sent. Later changes to the same field overwrite earlier ones. */
export function recordPending(storage: StorageLike | null, attemptId: number, itemId: number, patch: PendingEntry): void {
  const map = readPending(storage, attemptId);
  map[itemId] = { ...map[itemId], ...patch };
  write(storage, attemptId, map);
}

/**
 * The server accepted (or permanently rejected) `sent`. Forget those fields, but only where the
 * stored value is still what was sent: a newer change made meanwhile must stay pending.
 */
export function settlePending(storage: StorageLike | null, attemptId: number, itemId: number, sent: PendingEntry): void {
  const map = readPending(storage, attemptId);
  const entry = map[itemId];
  if (!entry) return;
  if (sent.value !== undefined && entry.value === sent.value) delete entry.value;
  if (sent.flagged !== undefined && entry.flagged === sent.flagged) delete entry.flagged;
  if (entry.value === undefined && entry.flagged === undefined) delete map[itemId];
  write(storage, attemptId, map);
}

export function clearPending(storage: StorageLike | null, attemptId: number): void {
  write(storage, attemptId, {});
}

type ServerResponse = { value: string | null; flagged: boolean; checked: unknown };

/**
 * What still needs sending after a page load: pending fields that differ from what the server has.
 * A value for an item already checked in practice mode is dropped (the server would refuse it).
 */
export function unsynced(pending: PendingMap, server: Record<number, ServerResponse>): PendingMap {
  const out: PendingMap = {};
  for (const [k, entry] of Object.entries(pending)) {
    const id = Number(k);
    const s = server[id];
    const next: PendingEntry = {};
    if (entry.value !== undefined && !s?.checked && entry.value !== (s?.value ?? "")) next.value = entry.value;
    if (entry.flagged !== undefined && entry.flagged !== (s?.flagged ?? false)) next.flagged = entry.flagged;
    if (next.value !== undefined || next.flagged !== undefined) out[id] = next;
  }
  return out;
}

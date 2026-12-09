"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AttemptState } from "@/attempts/types";
import { callAction } from "@/lib/client-action";
import { saveResponseAction } from "./actions";
import { browserStorage, clearPending, readPending, recordPending, settlePending, unsynced, type PendingEntry } from "./pending";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

const TEXT_DEBOUNCE_MS = 700;

/**
 * Manages answer/flag state, debounced autosave, retry with backoff, and
 * offline localStorage persistence for one attempt.
 */
export function useAutosave(
  attemptId: number,
  initialResponses: AttemptState["responses"],
  onError: (message: string) => void,
) {
  const [values, setValues] = useState<Record<number, string>>(() =>
    Object.fromEntries(Object.entries(initialResponses).map(([k, r]) => [k, r.value ?? ""])),
  );
  const [flags, setFlags] = useState<Record<number, boolean>>(() =>
    Object.fromEntries(Object.entries(initialResponses).map(([k, r]) => [k, r.flagged])),
  );
  const flagsRef = useRef<Record<number, boolean>>(flags);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");

  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const inflight = useRef(0);
  const onErrorRef = useRef(onError);
  /**
   * The newest value/flag per item. A retry or flush sends this rather than a
   * stale closure value, so slow retries never overwrite newer keystrokes.
   */
  const latest = useRef(new Map<number, PendingEntry>());

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const remember = useCallback(
    (itemId: number, patch: PendingEntry) => {
      latest.current.set(itemId, { ...latest.current.get(itemId), ...patch });
      recordPending(browserStorage(), attemptId, itemId, patch); // survives a closed tab or dead connection
    },
    [attemptId],
  );

  const persist = useCallback(
    async (itemId: number, patch: PendingEntry): Promise<void> => {
      inflight.current += 1;
      setSaveStatus("saving");
      let saved = false;
      try {
        // Retryable failures (network drop, unexpected server error) are retried with backoff;
        // permanent rule rejections (time up, item locked) are surfaced at once and never replayed.
        for (let attempt = 0; ; attempt++) {
          const l = latest.current.get(itemId);
          const send: PendingEntry = {};
          if (patch.value !== undefined) send.value = l?.value ?? patch.value;
          if (patch.flagged !== undefined) send.flagged = l?.flagged ?? patch.flagged;
          const res = await callAction(() => saveResponseAction(attemptId, itemId, send));
          if (res.ok) {
            settlePending(browserStorage(), attemptId, itemId, send);
            saved = true;
            return;
          }
          if (!res.retryable) {
            // The server refused this change for good (time up, item locked): do not replay it later.
            settlePending(browserStorage(), attemptId, itemId, send);
            onErrorRef.current(res.error);
            setSaveStatus("error");
            return;
          }
          if (attempt >= 3) {
            // Still offline: the answer stays in local storage and is re-sent on reconnect or reload.
            onErrorRef.current(res.error);
            setSaveStatus("error");
            return;
          }
          setSaveStatus("error");
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      } finally {
        inflight.current -= 1;
        // Only report "saved" when nothing else is in flight or waiting for its debounce.
        if (inflight.current === 0 && timers.current.size === 0) setSaveStatus(saved ? "saved" : "error");
      }
    },
    [attemptId],
  );

  const setValue = useCallback(
    (itemId: number, value: string, immediate: boolean) => {
      setValues((v) => ({ ...v, [itemId]: value }));
      remember(itemId, { value });
      const prev = timers.current.get(itemId);
      if (prev) clearTimeout(prev);
      if (immediate) {
        void persist(itemId, { value });
      } else {
        setSaveStatus("saving");
        timers.current.set(
          itemId,
          setTimeout(() => {
            timers.current.delete(itemId);
            void persist(itemId, { value });
          }, TEXT_DEBOUNCE_MS),
        );
      }
    },
    [remember, persist],
  );

  const toggleFlag = useCallback(
    (itemId: number) => {
      const next = !flagsRef.current[itemId];
      flagsRef.current = { ...flagsRef.current, [itemId]: next };
      setFlags(flagsRef.current);
      remember(itemId, { flagged: next });
      void persist(itemId, { flagged: next });
    },
    [remember, persist],
  );

  const flushPending = useCallback(async () => {
    const pending = [...timers.current.entries()];
    timers.current.clear();
    for (const [itemId, timer] of pending) {
      clearTimeout(timer);
      await persist(itemId, { value: latest.current.get(itemId)?.value ?? "" });
    }
  }, [persist]);

  // Warn before leaving while answers are not yet on the server.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (timers.current.size > 0 || inflight.current > 0) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // Answers left over from an earlier visit that never reached the server (closed tab, no connection):
  // put them back on screen and send them now.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const storage = browserStorage();
    const todo = unsynced(readPending(storage, attemptId), initialResponses);
    clearPending(storage, attemptId); // drops entries the server already has
    const ids = Object.keys(todo).map(Number);
    if (ids.length === 0) return;
    for (const id of ids) {
      latest.current.set(id, todo[id]);
      recordPending(storage, attemptId, id, todo[id]);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage only exists in the browser, so this cannot run during render
    setValues((v) => ({ ...v, ...Object.fromEntries(ids.filter((id) => todo[id].value !== undefined).map((id) => [id, todo[id].value as string])) }));
    const restoredFlags = Object.fromEntries(ids.filter((id) => todo[id].flagged !== undefined).map((id) => [id, todo[id].flagged as boolean]));
    flagsRef.current = { ...flagsRef.current, ...restoredFlags };
    setFlags(flagsRef.current);
    for (const id of ids) void persist(id, todo[id]);
  }, [attemptId, initialResponses, persist]);

  // Back online: send whatever is still waiting.
  useEffect(() => {
    const onOnline = () => {
      for (const [k, entry] of Object.entries(readPending(browserStorage(), attemptId))) void persist(Number(k), entry);
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [attemptId, persist]);

  return { values, flags, saveStatus, setValue, toggleFlag, flushPending };
}

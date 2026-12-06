"use client";

import { useEffect } from "react";
import { browserStorage, clearPending } from "./pending";

/** Rendered on the result page: once an attempt is submitted, nothing of it should linger in the browser. */
export function ClearPending({ attemptId }: { attemptId: number }) {
  useEffect(() => {
    clearPending(browserStorage(), attemptId);
  }, [attemptId]);
  return null;
}

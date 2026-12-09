"use client";

import { useState, useTransition } from "react";
import { callAction } from "@/lib/client-action";
import { retryAction } from "./actions";

export function RetryButtons({ attemptId, hasWrong }: { attemptId: number; hasWrong: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (which: "wrong" | "all") =>
    start(async () => {
      const res = await callAction(() => retryAction(attemptId, which));
      if (res && !res.ok) setError(res.error);
    });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {hasWrong && (
        <button type="button" disabled={pending} onClick={() => run("wrong")} className="rounded-md bg-slate-900 px-4 py-2 text-white disabled:opacity-50">
          只重做错题
        </button>
      )}
      <button type="button" disabled={pending} onClick={() => run("all")} className="rounded-md border border-slate-300 bg-white px-4 py-2 disabled:opacity-50">
        全部重做
      </button>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

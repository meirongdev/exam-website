"use client";

import Link from "next/link";
import { useEffect } from "react";

export function ErrorFallback({
  error,
  reset,
  homeHref,
  homeLabel,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  homeHref: string;
  homeLabel: string;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-4 p-6">
      <div role="alert" className="rounded-lg border border-red-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold text-slate-900">页面出错了</h1>
        <p className="mt-2 text-sm text-slate-600">加载这个页面时发生了意外错误，请重试或返回上级页面。</p>
        {error.digest && <p className="mt-2 font-mono text-xs text-slate-400">错误编号：{error.digest}</p>}
        <div className="mt-4 flex items-center gap-3">
          <button
            type="button"
            onClick={reset}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
          >
            重试
          </button>
          <Link href={homeHref} className="rounded-md border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">
            {homeLabel}
          </Link>
        </div>
      </div>
    </main>
  );
}

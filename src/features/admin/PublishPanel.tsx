"use client";

import { useState, useTransition } from "react";
import { publishPaper, unpublishPaper, type ActionResult } from "@/app/admin/actions";
import { callAction } from "@/lib/client-action";

export type Blocker = { itemId: number | null; label: string; message: string };

export function PublishPanel({
  paperId,
  status,
  blockers,
  stats,
}: {
  paperId: number;
  status: "draft" | "published";
  blockers: Blocker[];
  stats: { items: number; confirmed: number; pending: number; missing: number };
}) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: (id: number) => Promise<ActionResult>) => start(async () => setResult(await callAction(() => fn(paperId))));

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-4">
        <span className={`rounded-full px-3 py-1 text-sm ${status === "published" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>
          {status === "published" ? "已发布" : "草稿"}
        </span>
        <span className="text-sm text-slate-600">
          共 {stats.items} 题 · 已确认 {stats.confirmed} · 待确认 {stats.pending} · 无答案 {stats.missing}
        </span>
        <span className="ml-auto flex gap-2">
          {status === "published" ? (
            <button disabled={pending} onClick={() => run(unpublishPaper)} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50">
              取消发布
            </button>
          ) : (
            <button
              disabled={pending || blockers.length > 0}
              onClick={() => run(publishPaper)}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
            >
              发布
            </button>
          )}
        </span>
      </div>
      {result && !pending && (
        <p role="status" className={`mt-2 text-sm ${result.ok ? "text-emerald-700" : "text-red-700"}`}>
          {result.ok ? result.message : result.error}
        </p>
      )}
      {status === "draft" && blockers.length > 0 && (
        <details className="mt-3" open={blockers.length <= 8}>
          <summary className="cursor-pointer text-sm text-red-700">发布前需要解决 {blockers.length} 个问题</summary>
          <ul className="mt-2 max-h-60 overflow-auto text-sm">
            {blockers.map((b, i) => (
              <li key={i}>
                {b.itemId ? (
                  <a href={`#item-${b.itemId}`} className="text-slate-700 hover:underline">
                    {b.label}：{b.message}
                  </a>
                ) : (
                  <span>{b.label}：{b.message}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

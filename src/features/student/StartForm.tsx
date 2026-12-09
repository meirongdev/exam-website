"use client";

import { useState, useTransition } from "react";
import { callAction } from "@/lib/client-action";
import { startAttemptAction } from "./actions";
import { t } from "./copy";

type PartInfo = { number: number; from: number; to: number; count: number };

export function StartForm({ paperId, durationMin, parts }: { paperId: number; durationMin: number; parts: PartInfo[] }) {
  const [mode, setMode] = useState<"exam" | "practice">("exam");
  const [selected, setSelected] = useState<number[]>(parts.map((p) => p.number));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const toggle = (n: number) => setSelected((s) => (s.includes(n) ? s.filter((x) => x !== n) : [...s, n].sort((a, b) => a - b)));

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await callAction(() => startAttemptAction({ paperId, mode, partNumbers: mode === "practice" ? selected : undefined }));
          if (res && !res.ok) setError(res.error);
        });
      }}
    >
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="mb-2 font-semibold">选择模式</legend>
        {(["exam", "practice"] as const).map((m) => (
          <label key={m} className={`flex cursor-pointer flex-col gap-1 rounded-md border p-3 ${mode === m ? "border-slate-900 ring-1 ring-slate-900" : "border-slate-200"}`}>
            <span className="flex items-center gap-2 font-medium">
              <input type="radio" name={`mode-${paperId}`} checked={mode === m} onChange={() => setMode(m)} />
              {t.mode[m]}
              {m === "exam" && <span className="text-sm font-normal text-slate-500">（{durationMin} 分钟）</span>}
            </span>
            <span className="text-sm text-slate-600">{t.modeHint[m]}</span>
          </label>
        ))}
      </fieldset>

      {mode === "practice" && (
        <fieldset>
          <legend className="mb-2 font-semibold">练习哪些部分</legend>
          <div className="flex flex-wrap gap-2">
            {parts.map((p) => (
              <label key={p.number} className={`flex cursor-pointer items-center gap-1 rounded-md border px-3 py-1.5 text-sm ${selected.includes(p.number) ? "border-slate-900 bg-slate-50" : "border-slate-200"}`}>
                <input type="checkbox" checked={selected.includes(p.number)} onChange={() => toggle(p.number)} />
                Part {p.number}
                <span className="text-slate-500">
                  （{p.from === p.to ? `第 ${p.from} 题` : `${p.from}–${p.to}`}）
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button disabled={pending || (mode === "practice" && selected.length === 0)} className="self-start rounded-md bg-slate-900 px-5 py-2 text-white disabled:opacity-50">
        {pending ? "…" : "开始"}
      </button>
    </form>
  );
}

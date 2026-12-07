"use client";

import { useId, useState, useTransition } from "react";
import { gradeWritingAction, type ActionResult } from "@/app/admin/actions";

/** The admin's mark and comment for one writing answer. Saving again overwrites; the maximum is fixed once marked. */
export function GradeWritingForm({
  attemptId,
  itemId,
  max,
  score,
  feedback,
}: {
  attemptId: number;
  itemId: number;
  max: number;
  /** The mark given so far, null when not marked yet. */
  score: number | null;
  feedback: string | null;
}) {
  const id = useId();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="mt-2 flex flex-col gap-2 rounded-md border border-sky-200 bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const raw = String(form.get("score") ?? "").trim();
        const text = String(form.get("feedback") ?? "");
        start(async () => setResult(await gradeWritingAction(attemptId, itemId, { score: raw === "" ? Number.NaN : Number(raw), feedback: text.trim() === "" ? null : text })));
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor={`${id}-score`} className="flex flex-col gap-1 text-sm">
          得分（0–{max}）
          <input
            id={`${id}-score`}
            name="score"
            type="number"
            inputMode="numeric"
            min={0}
            max={max}
            step={1}
            required
            defaultValue={score ?? ""}
            className="w-24 rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <button disabled={pending} className="rounded-md bg-slate-900 px-4 py-1.5 text-sm text-white disabled:opacity-50">
          {score == null ? "保存批改" : "更新批改"}
        </button>
      </div>
      <label htmlFor={`${id}-feedback`} className="flex flex-col gap-1 text-sm">
        评语（学生交卷后能在成绩页看到，可不填）
        <textarea id={`${id}-feedback`} name="feedback" rows={3} maxLength={2000} defaultValue={feedback ?? ""} className="rounded border border-slate-300 px-2 py-1.5 text-sm" />
      </label>
      {result && (
        <p role="status" className={`text-sm ${result.ok ? "text-emerald-700" : "text-red-700"}`}>
          {result.ok ? result.message : result.error}
        </p>
      )}
    </form>
  );
}

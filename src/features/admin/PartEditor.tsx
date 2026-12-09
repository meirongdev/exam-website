"use client";

import { useState, useTransition } from "react";
import { savePart, type ActionResult } from "@/app/admin/actions";
import type { PartRow } from "@/content/types";
import { callAction } from "@/lib/client-action";

const input = "w-full rounded border border-slate-300 px-2 py-1 text-sm disabled:bg-slate-50";

/** Edits the part's instructions, context, shared text (as JSON) and example. */
export function PartEditor({ part, locked }: { part: PartRow; locked: boolean }) {
  const [instructions, setInstructions] = useState(part.instructions);
  const [context, setContext] = useState(part.context ?? "");
  const [stimulus, setStimulus] = useState(JSON.stringify(part.stimulus, null, 2));
  const [exText, setExText] = useState(part.example?.text ?? "");
  const [exAnswer, setExAnswer] = useState(part.example?.answer ?? "");
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  const disabled = locked || pending;

  const submit = () =>
    start(async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(stimulus);
      } catch {
        setResult({ ok: false, error: "共享材料不是有效的 JSON" });
        return;
      }
      setResult(
        await callAction(() =>
          savePart(part.id, {
            instructions,
            context: context || null,
            stimulus: parsed as never,
            example: exText.trim() && exAnswer.trim() ? { text: exText, answer: exAnswer } : null,
          }),
        ),
      );
    });

  return (
    <details className="rounded-lg border border-slate-200 bg-white p-3">
      <summary className="cursor-pointer text-sm font-medium">编辑 Part {part.number} 的说明与材料</summary>
      <div className="mt-3 flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          说明
          <input disabled={disabled} className={input} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          情境（听力 “You will hear…”）
          <input disabled={disabled} className={input} value={context} onChange={(e) => setContext(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          共享材料（JSON；文中空格写作 {"{{题号}}"}）
          <textarea rows={12} spellCheck={false} disabled={disabled} className={`${input} font-mono text-xs`} value={stimulus} onChange={(e) => setStimulus(e.target.value)} />
        </label>
        <div className="grid grid-cols-[1fr_8rem] gap-2">
          <label className="flex flex-col gap-1 text-sm">
            例题（0）显示
            <input disabled={disabled} className={input} value={exText} onChange={(e) => setExText(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            例题答案
            <input disabled={disabled} className={input} value={exAnswer} onChange={(e) => setExAnswer(e.target.value)} />
          </label>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" disabled={disabled} onClick={submit} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50">
            保存
          </button>
          {result && !pending && (
            <span role="status" className={`text-sm ${result.ok ? "text-emerald-700" : "text-red-700"}`}>
              {result.ok ? result.message : result.error}
            </span>
          )}
        </div>
      </div>
    </details>
  );
}

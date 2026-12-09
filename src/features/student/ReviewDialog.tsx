"use client";

import type { CheckResult } from "@/attempts/types";
import type { StudentItem, StudentPart } from "@/attempts/view";
import { t } from "./copy";
import { ReviewClock } from "./ExamTimer";
import { QuestionTile } from "./QuestionViews";

/** Full-screen overview modal shown before confirming submission. */
export function ReviewDialog({
  parts,
  allItems,
  values,
  flags,
  checked,
  deadline,
  serverNow,
  submitting,
  onClose,
  onJump,
  onConfirm,
}: {
  parts: StudentPart[];
  allItems: StudentItem[];
  values: Record<number, string>;
  flags: Record<number, boolean>;
  checked: Record<number, CheckResult>;
  deadline: number | null;
  serverNow: number;
  submitting: boolean;
  onClose: () => void;
  onJump: (partIndex: number, itemId: number) => void;
  onConfirm: () => void;
}) {
  const answered = (i: StudentItem) => (values[i.id] ?? "").trim() !== "";
  const unanswered = allItems.filter((i) => !answered(i));
  const flaggedItems = allItems.filter((i) => flags[i.id]);
  const answeredCount = allItems.length - unanswered.length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="review-title"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      className="fixed inset-0 z-30 flex flex-col bg-slate-100"
    >
      <header className="flex shrink-0 items-center gap-4 bg-slate-900 px-4 py-3 text-white">
        <h2 id="review-title" className="text-lg font-semibold">
          {t.reviewTitle}
        </h2>
        {deadline != null && <ReviewClock deadline={deadline} serverNow={serverNow} />}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 p-4">
          <div className="bg-white p-4 shadow-sm">
            <p className="text-sm">
              {t.answered} <strong>{answeredCount}</strong> / {allItems.length}
            </p>
            {unanswered.length === 0 && flaggedItems.length === 0 && <p className="mt-1 text-sm text-slate-700">{t.allAnswered}</p>}
            {unanswered.length > 0 && (
              <p className="mt-1 text-sm">
                {t.unanswered}（{unanswered.length}）：{unanswered.map((i) => i.number).join("、")}
              </p>
            )}
            {flaggedItems.length > 0 && (
              <p className="mt-1 text-sm">
                {t.flagged}（{flaggedItems.length}）：{flaggedItems.map((i) => i.number).join("、")}
              </p>
            )}
            <p className="mt-2 text-xs text-slate-500">{t.reviewHint}</p>
          </div>
          {parts.map((p, pi) => (
            <section key={p.id} className="bg-white p-4 shadow-sm">
              <h3 className="mb-2 font-semibold">
                Part {p.number}
                <span className="ml-2 text-sm font-normal text-slate-500 tabular-nums">
                  {p.items.filter(answered).length}/{p.items.length}
                </span>
              </h3>
              <div className="flex flex-wrap gap-2">
                {p.items.map((i) => (
                  <QuestionTile
                    key={i.id}
                    size="lg"
                    partIndex={pi}
                    itemId={i.id}
                    number={i.number}
                    answered={answered(i)}
                    flagged={!!flags[i.id]}
                    result={checked[i.id]}
                    current={false}
                    onSelect={(partIdx, id) => {
                      onClose();
                      onJump(partIdx, id);
                    }}
                  />
                ))}
              </div>
            </section>
          ))}
          <ul aria-label="图例" className="flex flex-wrap gap-4 text-xs text-slate-600">
            <li className="flex items-center gap-1">
              <span aria-hidden className="inline-block h-4 w-4 border border-slate-300 bg-white" /> {t.unanswered}
            </li>
            <li className="flex items-center gap-1">
              <span aria-hidden className="inline-block h-4 w-4 border border-slate-500 border-b-4 border-b-slate-800 bg-slate-200" /> {t.answered}
            </li>
            <li className="flex items-center gap-1">
              <span aria-hidden className="relative inline-block h-4 w-4 border border-slate-300 bg-white">
                <span className="absolute right-0 top-0 h-0 w-0 border-l-[8px] border-t-[8px] border-l-transparent border-t-amber-500" />
              </span>{" "}
              {t.flagged}
            </li>
          </ul>
        </div>
      </div>
      <footer className="flex shrink-0 justify-end gap-2 border-t border-slate-300 bg-white px-4 py-3">
        <button type="button" autoFocus onClick={onClose} className="rounded-sm border border-slate-300 px-4 py-2 text-sm hover:bg-slate-100">
          {t.keepWorking}
        </button>
        <button type="button" disabled={submitting} onClick={onConfirm} className="rounded-sm bg-slate-900 px-4 py-2 text-sm text-white hover:bg-slate-700 disabled:opacity-50">
          {submitting ? "…" : t.confirmSubmit}
        </button>
      </footer>
    </div>
  );
}

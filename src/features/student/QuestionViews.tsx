"use client";

import { memo, type ReactNode } from "react";
import { countWords } from "@/grading/words";
import type { CheckResult } from "@/attempts/types";
import type { StudentItem, StudentPart } from "@/attempts/view";
import { AssetImage } from "@/components/AssetImage";
import { statusLabel, t } from "./copy";
import { Passage } from "./Passage";

export type NavState = { answered: boolean; flagged: boolean; result?: CheckResult; current: boolean };

export function ResultNote({ result }: { result: CheckResult }) {
  const ok = result.status === "correct";
  return (
    <div role="status" className={`mt-2 rounded-md px-3 py-2 text-sm ${ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"}`}>
      <span className="font-semibold">{ok ? "✓" : "✗"} {statusLabel[result.status]}</span>
      {!ok && result.correctAnswer && (
        <span>
          {" "}· {t.correctAnswer}：<strong>{result.correctAnswer}</strong>
        </span>
      )}
      {result.explanation && (
        <p className="mt-1 text-slate-700">
          {t.explanation}：{result.explanation}
        </p>
      )}
    </div>
  );
}

export function FlagButton({ flagged, onToggle, number }: { flagged: boolean; onToggle: () => void; number: number }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={flagged}
      aria-label={`${flagged ? t.unflag : t.flag} 第 ${number} 题`}
      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium ${
        flagged ? "border-amber-600 bg-amber-100 text-amber-900" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
      }`}
    >
      <span aria-hidden>⚑</span> {flagged ? t.flagged : t.flag}
    </button>
  );
}

/**
 * One question number in the navigator / review grid. State is shown by shape as well as
 * colour: a thick underline for answered, a folded corner for flagged, a ring for current,
 * ✓ / ✗ after a practice check.
 */
export const QuestionTile = memo(function QuestionTile({
  partIndex,
  itemId,
  number,
  answered,
  flagged,
  result,
  current,
  onSelect,
  size = "sm",
}: {
  partIndex: number;
  itemId: number;
  number: number;
  answered: boolean;
  flagged: boolean;
  result?: CheckResult;
  current: boolean;
  onSelect: (partIndex: number, itemId: number) => void;
  size?: "sm" | "lg";
}) {
  const label = [
    `第 ${number} 题`,
    answered ? t.answered : t.unanswered,
    flagged ? t.flagged : null,
    result ? statusLabel[result.status] : null,
    current ? t.current : null,
  ]
    .filter(Boolean)
    .join("，");
  const tone = result
    ? result.status === "correct"
      ? "border-emerald-700 bg-emerald-50 text-emerald-900"
      : "border-red-700 bg-red-50 text-red-900"
    : answered
      ? "border-slate-500 bg-slate-200 text-slate-900"
      : "border-slate-300 bg-white text-slate-700";
  return (
    <button
      type="button"
      onClick={() => onSelect(partIndex, itemId)}
      aria-label={label}
      aria-current={current ? "step" : undefined}
      data-answered={answered || undefined}
      data-flagged={flagged || undefined}
      className={`relative shrink-0 rounded-sm border text-center tabular-nums ${size === "lg" ? "h-10 min-w-10 text-sm" : "h-8 min-w-8 text-xs"} ${tone} ${
        answered ? "border-b-4 border-b-slate-800" : ""
      } ${current ? "font-bold ring-2 ring-blue-600 ring-offset-1" : ""}`}
    >
      {number}
      {result && <span aria-hidden className="ml-0.5">{result.status === "correct" ? "✓" : "✗"}</span>}
      {flagged && (
        <span aria-hidden className="absolute right-0 top-0 h-0 w-0 border-l-[10px] border-t-[10px] border-l-transparent border-t-amber-500" />
      )}
    </button>
  );
});

const optionRow = (selected: boolean) =>
  `flex cursor-pointer items-start gap-3 rounded-sm border px-3 py-2 ${selected ? "border-blue-700 bg-blue-50" : "border-slate-200 bg-white hover:border-slate-400"}`;

/**
 * Renders one non-inline question card. Memoized on its own slice of state so
 * typing in one question (e.g. a writing textarea) does not re-render siblings.
 */
export const QuestionItem = memo(function QuestionItem({
  attemptId,
  part,
  item,
  value,
  flagged,
  result,
  isCurrent,
  locked,
  onFocusItem,
  onChangeValue,
  onToggleFlag,
}: {
  attemptId: number;
  part: StudentPart;
  item: StudentItem;
  value: string;
  flagged: boolean;
  result: CheckResult | undefined;
  isCurrent: boolean;
  locked: boolean;
  onFocusItem: (itemId: number) => void;
  onChangeValue: (itemId: number, value: string, immediate: boolean) => void;
  onToggleFlag: (itemId: number) => void;
}) {
  const prompt = item.prompt;
  // Unique per attempt: Next.js keeps earlier pages mounted (hidden), and same-named radios form one group.
  const name = `attempt-${attemptId}-item-${item.id}`;
  return (
    <fieldset
      id={`q-${item.id}`}
      onFocusCapture={() => onFocusItem(item.id)}
      className={`scroll-mt-4 border-l-4 bg-white p-4 shadow-sm ${isCurrent ? "border-l-blue-600" : "border-l-transparent"}`}
    >
      <legend className="sr-only">第 {item.number} 题</legend>
      <div className="mb-3 flex items-start gap-3">
        <span className="grid h-7 min-w-7 place-items-center rounded-sm bg-slate-800 px-1 text-sm font-semibold text-white">{item.number}</span>
        <div className="flex-1 pt-0.5">{"stem" in prompt && prompt.stem && <p className="whitespace-pre-line">{prompt.stem}</p>}</div>
        <FlagButton number={item.number} flagged={flagged} onToggle={() => onToggleFlag(item.id)} />
      </div>

      {prompt.type === "mcq" && (
        <div className={prompt.image ? "grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : ""}>
          {prompt.image && (
            <AssetImage path={prompt.image.asset} alt={prompt.imageText ?? `第 ${item.number} 题图片`} className="max-h-72 w-auto rounded-sm border border-slate-200" />
          )}
          <div className="flex flex-col gap-2">
            {prompt.options.map((o) => (
              <label key={o.key} className={optionRow(value === o.key)}>
                <input type="radio" name={name} className="mt-1 accent-blue-700" disabled={locked} checked={value === o.key} onChange={() => onChangeValue(item.id, o.key, true)} />
                <span className="font-semibold">{o.key}</span>
                <span>{o.text}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {prompt.type === "mcq_image" && (
        <div className="grid grid-cols-3 gap-2">
          {prompt.options.map((o) => (
            <label key={o.key} className={`flex cursor-pointer flex-col items-center gap-1 rounded-sm border p-2 ${value === o.key ? "border-blue-700 bg-blue-50 ring-2 ring-blue-700" : "border-slate-200"}`}>
              <AssetImage path={o.image.asset} alt={`选项 ${o.key}`} className="w-full rounded-sm" />
              <span className="flex items-center gap-1">
                <input type="radio" name={name} className="accent-blue-700" disabled={locked} checked={value === o.key} onChange={() => onChangeValue(item.id, o.key, true)} />
                <span className="font-semibold">{o.key}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      {prompt.type === "matching" && part.stimulus.kind === "options" && (
        <select aria-label={`第 ${item.number} 题`} disabled={locked} value={value} onChange={(e) => onChangeValue(item.id, e.target.value, true)} className="rounded-sm border border-slate-500 bg-white px-2 py-1">
          <option value="">{t.choose}</option>
          {part.stimulus.options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.key} {o.text}
            </option>
          ))}
        </select>
      )}

      {prompt.type === "writing" && (
        <div className="flex flex-col gap-2">
          <Passage body={prompt.task} />
          {prompt.images.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {prompt.images.map((c, i) => (
                <AssetImage key={i} path={c.asset} alt={`图 ${i + 1}`} className="w-full rounded-sm border border-slate-200" />
              ))}
            </div>
          )}
          <textarea
            aria-label={`第 ${item.number} 题作答`}
            rows={8}
            disabled={locked}
            className="w-full rounded-sm border border-slate-400 p-3 focus:outline-none focus:ring-2 focus:ring-blue-600"
            value={value}
            onChange={(e) => onChangeValue(item.id, e.target.value, false)}
          />
          <p className={`text-sm ${countWords(value) >= prompt.minWords ? "text-emerald-700" : "text-slate-500"}`}>{t.words(countWords(value), prompt.minWords)}</p>
        </div>
      )}

      {result && <ResultNote result={result} />}
    </fieldset>
  );
});

export function GapControl({
  item,
  n,
  value,
  flagged,
  result,
  locked,
  onFocusItem,
  onChangeValue,
}: {
  item: StudentItem | undefined;
  n: number;
  value: string;
  flagged: boolean;
  result: CheckResult | undefined;
  locked: boolean;
  onFocusItem: (itemId: number) => void;
  onChangeValue: (itemId: number, value: string, immediate: boolean) => void;
}) {
  if (!item) return <span className="mx-1 rounded bg-slate-100 px-2 text-slate-500">({n})</span>;
  const mark = result ? (result.status === "correct" ? "✓" : "✗") : null;
  const cls = `mx-1 inline-block rounded-sm border bg-white px-2 py-0.5 align-baseline text-[0.95em] focus:outline-none focus:ring-2 focus:ring-blue-600 ${
    result ? (result.status === "correct" ? "border-emerald-600 bg-emerald-50" : "border-red-600 bg-red-50") : flagged ? "border-amber-500" : "border-slate-500"
  }`;
  const label = `第 ${n} 题`;
  const onFocus = () => onFocusItem(item.id);
  if (item.prompt.type === "cloze_select") {
    return (
      <span id={`q-${item.id}`} className="scroll-mt-4 whitespace-nowrap">
        <span className="font-semibold">({n})</span>
        <select aria-label={label} disabled={locked} className={cls} value={value} onFocus={onFocus} onChange={(e) => onChangeValue(item.id, e.target.value, true)}>
          <option value="">{t.choose}</option>
          {item.prompt.options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.key} {o.text}
            </option>
          ))}
        </select>
        {mark}
      </span>
    );
  }
  return (
    <span id={`q-${item.id}`} className="scroll-mt-4 whitespace-nowrap">
      <span className="font-semibold">({n})</span>
      <input
        aria-label={label}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={locked}
        className={`${cls} w-32`}
        value={value}
        onFocus={onFocus}
        onChange={(e) => onChangeValue(item.id, e.target.value, false)}
      />
      {mark}
    </span>
  );
}

/**
 * Renders the stimulus (reading passage, multi-text set, or matching options).
 * Memoized so non-inline passages stay completely static while answering.
 */
export const StimulusPanel = memo(function StimulusPanel({
  stimulus,
  renderGap,
}: {
  stimulus: StudentPart["stimulus"];
  renderGap?: (n: number) => ReactNode;
}) {
  if (stimulus.kind === "none") return null;
  return (
    <div className="bg-white p-5 shadow-sm">
      {stimulus.kind === "text" && (
        <>
          {stimulus.title && <h3 className="mb-2 text-center text-lg font-semibold">{stimulus.title}</h3>}
          <Passage body={stimulus.body} renderGap={renderGap} />
        </>
      )}
      {stimulus.kind === "texts" &&
        stimulus.texts.map((x) => (
          <section key={x.key} className="mb-5 last:mb-0">
            <h3 className="mb-1 font-semibold">
              {x.key} · {x.title}
            </h3>
            <Passage body={x.body} />
          </section>
        ))}
      {stimulus.kind === "options" && (
        <div>
          <p className="mb-2 font-semibold">{stimulus.rightHeading}</p>
          <ul className="grid grid-cols-2 gap-1">
            {stimulus.options.map((o) => (
              <li key={o.key}>
                <span className="font-semibold">{o.key}</span> {o.text}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
});

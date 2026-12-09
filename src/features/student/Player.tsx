"use client";

import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import type { AttemptState, CheckResult } from "@/attempts/types";
import type { StudentItem, StudentPart } from "@/attempts/view";
import { isInlineItemType } from "@/schema/item-types";
import { callAction } from "@/lib/client-action";
import { checkItemsAction, submitAttemptAction } from "./actions";
import { t } from "./copy";
import { ExamTimer } from "./ExamTimer";
import { ListeningAudio } from "./ListeningAudio";
import { FlagButton, GapControl, QuestionItem, QuestionTile, ResultNote, StimulusPanel } from "./QuestionViews";
import { ReviewDialog } from "./ReviewDialog";
import { useAutosave } from "./useAutosave";

const clampSplit = (v: number) => Math.min(75, Math.max(25, v));

export function Player({ state, serverNow }: { state: AttemptState; serverNow: number }) {
  const parts = state.paper.parts;
  const allItems = useMemo(() => parts.flatMap((p) => p.items), [parts]);
  const [partIndex, setPartIndex] = useState(0);
  const [checked, setChecked] = useState<Record<number, CheckResult>>(() =>
    Object.fromEntries(Object.entries(state.responses).flatMap(([k, r]) => (r.checked ? [[k, r.checked]] : []))),
  );
  const [error, setError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [submitting, startSubmit] = useTransition();
  const [checking, startCheck] = useTransition();
  const [fontScale, setFontScale] = useState(1);
  const deadline = state.deadlineAt ? new Date(state.deadlineAt).getTime() : null;
  const [timeUp, setTimeUp] = useState(() => deadline != null && deadline - serverNow <= 0);

  const { values, flags, saveStatus, setValue, toggleFlag, flushPending } = useAutosave(state.id, state.responses, setError);

  const submit = useCallback(() => {
    startSubmit(async () => {
      await flushPending();
      const res = await callAction(() => submitAttemptAction(state.id));
      if (res && !res.ok) setError(res.error);
    });
  }, [state.id, flushPending]);

  const handleExpire = useCallback(() => {
    setTimeUp(true);
    submit();
  }, [submit]);

  const part = parts[partIndex];
  const checkPart = (p: StudentPart) =>
    startCheck(async () => {
      await flushPending();
      const ids = p.items.filter((i) => !checked[i.id]).map((i) => i.id);
      const res = await callAction(() => checkItemsAction(state.id, ids));
      if (res.ok) setChecked((c) => ({ ...c, ...res.data }));
      else setError(res.error);
    });

  const [current, setCurrent] = useState<number>(allItems[0]?.id ?? 0);
  const goTo = useCallback(
    (pi: number, itemId?: number) => {
      setPartIndex(pi);
      setCurrent((prev) => itemId ?? parts[pi].items[0]?.id ?? prev);
      requestAnimationFrame(() => {
        const el = itemId ? document.getElementById(`q-${itemId}`) : document.getElementById("part-top");
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
        (el?.querySelector("input, select, textarea") as HTMLElement | null)?.focus({ preventScroll: true });
      });
    },
    [parts],
  );
  const currentIndex = Math.max(0, allItems.findIndex((i) => i.id === current));
  const stepQuestion = (delta: number) => {
    const next = allItems[currentIndex + delta];
    if (!next) return;
    goTo(parts.findIndex((p) => p.items.some((i) => i.id === next.id)), next.id);
  };

  // ----- layout state -----
  const [split, setSplit] = useState(50);
  const [passageOpen, setPassageOpen] = useState(true);
  const splitRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const onDividerMove = (e: React.PointerEvent) => {
    if (!dragging.current || !splitRef.current) return;
    const r = splitRef.current.getBoundingClientRect();
    setSplit(clampSplit(((e.clientX - r.left) / r.width) * 100));
  };

  const inlinePart = part.items.every((i) => isInlineItemType(i.prompt.type));
  const hasStimulus = part.stimulus.kind !== "none" && !inlinePart;
  const partChecked = part.items.every((i) => checked[i.id]);
  const answered = (i: StudentItem) => (values[i.id] ?? "").trim() !== "";
  const answeredCount = allItems.filter(answered).length;
  const isLocked = (id: number) => !!checked[id] || state.submitted || submitting;

  const partItemsByNumber = useMemo(() => new Map(part.items.map((i) => [i.number, i])), [part.items]);
  const renderGap = useCallback(
    (n: number) => {
      const item = partItemsByNumber.get(n);
      return (
        <GapControl
          item={item}
          n={n}
          value={item ? (values[item.id] ?? "") : ""}
          flagged={item ? !!flags[item.id] : false}
          result={item ? checked[item.id] : undefined}
          locked={item ? !!checked[item.id] || state.submitted || submitting : false}
          onFocusItem={setCurrent}
          onChangeValue={setValue}
        />
      );
    },
    [partItemsByNumber, values, flags, checked, state.submitted, submitting, setValue],
  );

  const partHeader = (
    <div className="border-b border-slate-200 bg-white px-4 py-3 lg:px-6">
      <h2 className="text-lg font-semibold">Part {part.number}</h2>
      <p className="text-slate-700">{part.instructions}</p>
      {part.context && <p className="mt-1 italic text-slate-700">{part.context}</p>}
      {part.example && (
        <p className="mt-1 text-sm text-slate-600">
          {t.example}：{part.example.text} → <strong>{part.example.answer}</strong>
        </p>
      )}
      {state.paper.kind === "listening" && <ListeningAudio parts={parts} currentId={part.id} attemptId={state.id} mode={state.mode} />}
    </div>
  );

  const questions = (
    <div className="flex flex-col gap-3">
      {inlinePart ? (
        <div className="bg-white p-3 shadow-sm">
          <ul className="flex flex-col gap-2">
            {part.items.map((i) => (
              <li key={i.id} className="flex flex-col">
                <div className="flex items-center gap-2 text-sm">
                  <span className="font-semibold">{i.number}</span>
                  {i.prompt.type === "gap_text" && i.prompt.label && <span className="text-slate-600">{i.prompt.label}</span>}
                  <span className={answered(i) ? "text-slate-700" : "text-slate-400"}>{answered(i) ? t.answered : t.unanswered}</span>
                  <span className="ml-auto">
                    <FlagButton number={i.number} flagged={!!flags[i.id]} onToggle={() => toggleFlag(i.id)} />
                  </span>
                </div>
                {checked[i.id] && <ResultNote result={checked[i.id]} />}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        part.items.map((i) => (
          <QuestionItem
            key={i.id}
            attemptId={state.id}
            part={part}
            item={i}
            value={values[i.id] ?? ""}
            flagged={!!flags[i.id]}
            result={checked[i.id]}
            isCurrent={i.id === current}
            locked={isLocked(i.id)}
            onFocusItem={setCurrent}
            onChangeValue={setValue}
            onToggleFlag={toggleFlag}
          />
        ))
      )}
      {state.mode === "practice" && !partChecked && (
        <button type="button" disabled={checking} onClick={() => checkPart(part)} className="self-start rounded-sm bg-emerald-700 px-4 py-2 text-white hover:bg-emerald-600 disabled:opacity-50">
          {checking ? "…" : t.check}
        </button>
      )}
    </div>
  );

  return (
    <div data-player className="fixed inset-0 z-10 flex flex-col bg-slate-100 text-slate-900">
      {/* ---------- top bar ---------- */}
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 bg-slate-900 px-4 py-2 text-sm text-white">
        <span className="font-semibold">{state.paper.title}</span>
        <span className="text-slate-300">{t.paperKind[state.paper.kind]}</span>
        <span className="rounded-sm bg-white/10 px-2 py-0.5 text-xs">{t.mode[state.mode]}</span>
        {state.isRetry && <span className="rounded-sm bg-amber-300 px-2 py-0.5 text-xs text-amber-950">{t.retryBadge}</span>}
        <span className="ml-auto text-xs text-slate-300" aria-live="polite">
          {saveStatus === "saving" ? t.saving : saveStatus === "saved" ? t.saved : saveStatus === "error" ? t.saveFailed : ""}
        </span>
        <span className="flex items-center gap-1 text-xs text-slate-300">
          {t.fontSize}
          <button type="button" aria-label="缩小字号" className="rounded-sm border border-white/30 px-1.5 hover:bg-white/10" onClick={() => setFontScale((s) => Math.max(0.875, s - 0.125))}>
            A-
          </button>
          <button type="button" aria-label="放大字号" className="rounded-sm border border-white/30 px-1.5 hover:bg-white/10" onClick={() => setFontScale((s) => Math.min(1.375, s + 0.125))}>
            A+
          </button>
        </span>
        {deadline != null && <ExamTimer deadline={deadline} serverNow={serverNow} onExpire={handleExpire} />}
      </header>

      {error && (
        <div role="alert" className="shrink-0 bg-red-50 px-4 py-2 text-sm text-red-800">
          {error}
          <button type="button" className="ml-3 underline" onClick={() => setError(null)}>
            关闭
          </button>
        </div>
      )}
      {timeUp && <p className="shrink-0 bg-red-50 px-4 py-2 text-sm text-red-700">{t.timeUp}</p>}

      {/* ---------- part ---------- */}
      <main id="part-top" className="flex min-h-0 flex-1 flex-col overflow-auto lg:overflow-hidden" style={{ fontSize: `${fontScale}rem` }}>
        <div className="shrink-0">{partHeader}</div>
        {hasStimulus ? (
          <div ref={splitRef} className="flex flex-col lg:min-h-0 lg:flex-1 lg:flex-row" style={{ ["--split" as string]: `${split}%` }}>
            <section aria-label="阅读材料" className="lg:h-full lg:w-[var(--split)] lg:shrink-0 lg:overflow-auto">
              <button
                type="button"
                aria-expanded={passageOpen}
                onClick={() => setPassageOpen((o) => !o)}
                className="flex w-full items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm font-medium text-slate-700 lg:hidden"
              >
                {passageOpen ? t.hidePassage : t.showPassage}
                <span aria-hidden>{passageOpen ? "▲" : "▼"}</span>
              </button>
              <div className={`p-4 lg:block lg:p-6 ${passageOpen ? "" : "hidden"}`}>
                <StimulusPanel stimulus={part.stimulus} />
              </div>
            </section>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t.resizePanes}
              aria-valuemin={25}
              aria-valuemax={75}
              aria-valuenow={Math.round(split)}
              tabIndex={0}
              onPointerDown={(e) => {
                dragging.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={onDividerMove}
              onPointerUp={() => (dragging.current = false)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setSplit((v) => clampSplit(v - 5));
                if (e.key === "ArrowRight") setSplit((v) => clampSplit(v + 5));
              }}
              className="group hidden w-2 shrink-0 cursor-col-resize items-center justify-center bg-slate-200 hover:bg-blue-200 focus:bg-blue-300 focus:outline-none lg:flex"
            >
              <span aria-hidden className="h-10 w-0.5 rounded bg-slate-500 group-hover:bg-blue-700" />
            </div>
            <section aria-label="题目" className="p-4 lg:h-full lg:min-w-0 lg:flex-1 lg:overflow-auto lg:p-6">
              {questions}
            </section>
          </div>
        ) : (
          <div className="lg:min-h-0 lg:flex-1 lg:overflow-auto">
            <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 lg:p-6">
              {inlinePart && <StimulusPanel stimulus={part.stimulus} renderGap={renderGap} />}
              {questions}
            </div>
          </div>
        )}
      </main>

      {/* ---------- bottom navigator ---------- */}
      <nav aria-label={t.questionNav} className="shrink-0 border-t border-slate-300 bg-white px-2 py-2">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-1">
            {parts.map((p, pi) => {
              const done = p.items.filter(answered).length;
              const active = pi === partIndex;
              return (
                <div key={p.id} className={`flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-1 ${active ? "bg-blue-50 ring-1 ring-blue-200" : ""}`}>
                  <button
                    type="button"
                    onClick={() => goTo(pi)}
                    aria-current={active ? "true" : undefined}
                    className={`whitespace-nowrap px-1 text-xs ${active ? "font-bold text-blue-900" : "font-semibold text-slate-600 hover:text-slate-900"}`}
                  >
                    Part {p.number}
                  </button>
                  {active ? (
                    p.items.map((i) => (
                      <QuestionTile
                        key={i.id}
                        partIndex={pi}
                        itemId={i.id}
                        number={i.number}
                        answered={answered(i)}
                        flagged={!!flags[i.id]}
                        result={checked[i.id]}
                        current={i.id === current}
                        onSelect={goTo}
                      />
                    ))
                  ) : (
                    <span className="text-xs text-slate-500 tabular-nums" aria-hidden>
                      {done}/{p.items.length}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <span className="hidden text-xs text-slate-500 tabular-nums sm:inline">
            {answeredCount}/{allItems.length}
          </span>
          <button
            type="button"
            aria-label={t.prevQuestion}
            disabled={currentIndex === 0}
            onClick={() => stepQuestion(-1)}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-sm border border-slate-300 text-lg hover:bg-slate-100 disabled:opacity-30"
          >
            ‹
          </button>
          <button
            type="button"
            aria-label={t.nextQuestion}
            disabled={currentIndex >= allItems.length - 1}
            onClick={() => stepQuestion(1)}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-sm border border-slate-300 text-lg hover:bg-slate-100 disabled:opacity-30"
          >
            ›
          </button>
          <button type="button" disabled={submitting} onClick={() => setReviewOpen(true)} className="shrink-0 rounded-sm bg-slate-900 px-4 py-2 text-sm text-white hover:bg-slate-700 disabled:opacity-50">
            {t.submit}
          </button>
        </div>
      </nav>

      {/* ---------- overview before submit ---------- */}
      {reviewOpen && (
        <ReviewDialog
          parts={parts}
          allItems={allItems}
          values={values}
          flags={flags}
          checked={checked}
          deadline={deadline}
          serverNow={serverNow}
          submitting={submitting}
          onClose={() => setReviewOpen(false)}
          onJump={goTo}
          onConfirm={submit}
        />
      )}
    </div>
  );
}

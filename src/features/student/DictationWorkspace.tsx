"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { DictationGradeResult } from "@/grading/dictation";
import type { DictationPartState, DictationWorkspaceState } from "@/attempts/types";
import { assetUrl } from "@/components/AssetImage";
import { AudioSpeedBar } from "@/components/AudioSpeedBar";
import { callAction } from "@/lib/client-action";
import { resetDictationAction, saveDictationAction, submitDictationAction } from "./actions";
import { applyPlaybackRate, DEFAULT_PLAYBACK_RATE, readPlaybackRate, writePlaybackRate, type PlaybackRate } from "./audio-rate";
import { t } from "./copy";
import { browserStorage } from "./pending";
import { StudyReviewPanel } from "./StudyReviewPanel";

type ActiveTab = "dictation" | "study";
type SaveState = "idle" | "saving" | "saved" | "error";

export function DictationWorkspace({
  workspace,
  initialTab = "dictation",
  initialPart,
}: {
  workspace: DictationWorkspaceState;
  initialTab?: ActiveTab;
  initialPart?: number;
}) {
  const initialIndex = useMemo(() => {
    if (!initialPart) return 0;
    const idx = workspace.parts.findIndex((p) => p.number === initialPart);
    return idx >= 0 ? idx : 0;
  }, [workspace.parts, initialPart]);

  const [partIdx, setPartIdx] = useState(initialIndex);
  const [tab, setTab] = useState<ActiveTab>(initialTab);
  const [rate, setRate] = useState<PlaybackRate>(DEFAULT_PLAYBACK_RATE);

  const [valuesByPart, setValuesByPart] = useState<Record<number, Record<string, string>>>(() =>
    Object.fromEntries(workspace.parts.map((p) => [p.partId, { ...p.draftValues }])),
  );
  const [resultsByPart, setResultsByPart] = useState<Record<number, DictationGradeResult | null>>(() =>
    Object.fromEntries(
      workspace.parts.map((p) => [
        p.partId,
        // Show the latest graded result right away only when there is no fresh in-progress draft.
        Object.keys(p.draftValues).length > 0 ? null : (p.latestSubmission?.result ?? null),
      ]),
    ),
  );
  const [donePartIds, setDonePartIds] = useState<Set<number>>(
    () => new Set(workspace.parts.filter((p) => p.history.length > 0).map((p) => p.partId)),
  );
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopAtRef = useRef<number | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<{ partId: number; values: Record<string, string> } | null>(null);
  const inputRefs = useRef(new Map<string, HTMLInputElement>());

  const part: DictationPartState = workspace.parts[partIdx];
  const values = valuesByPart[part.partId] ?? {};
  const graded = resultsByPart[part.partId] ?? null;

  const blankOrder = useMemo(() => {
    const ids: number[] = [];
    for (const b of part.dictationBlocks) {
      for (const turn of b.turns) {
        for (const seg of turn.segments) if (seg.kind === "blank") ids.push(seg.id);
      }
    }
    return ids;
  }, [part]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage only available after mount
    setRate(readPlaybackRate(browserStorage()));
  }, []);

  useEffect(() => {
    applyPlaybackRate(audioRef.current, rate);
  }, [rate, part.partId]);

  const flushSave = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const todo = pendingSaveRef.current;
    if (!todo) return;
    pendingSaveRef.current = null;
    setSaveState("saving");
    const res = await callAction(() => saveDictationAction(todo.partId, todo.values));
    if (res.ok) setSaveState("saved");
    else {
      setSaveState("error");
      setError(res.error);
    }
  }, []);

  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  }, []);

  const changeRate = (next: PlaybackRate) => {
    setRate(next);
    writePlaybackRate(browserStorage(), next);
    applyPlaybackRate(audioRef.current, next);
  };

  const seekDelta = (seconds: number) => {
    const el = audioRef.current;
    if (!el) return;
    stopAtRef.current = null;
    const max = Number.isFinite(el.duration) ? el.duration : Infinity;
    el.currentTime = Math.min(max, Math.max(0, el.currentTime + seconds));
  };

  const playSegment = (startSec: number, endSec: number | null) => {
    const el = audioRef.current;
    if (!el) return;
    stopAtRef.current = endSec;
    el.currentTime = startSec;
    applyPlaybackRate(el, rate);
    void el.play().catch(() => {});
  };

  const switchPart = async (idx: number) => {
    await flushSave();
    stopAtRef.current = null;
    audioRef.current?.pause();
    setPartIdx(idx);
    setError(null);
  };

  const onBlankChange = (blankId: number, nextVal: string) => {
    const partId = part.partId;
    const nextMap = { ...(valuesByPart[partId] ?? {}), [String(blankId)]: nextVal };
    setValuesByPart((prev) => ({ ...prev, [partId]: nextMap }));
    if (resultsByPart[partId]) {
      setResultsByPart((prev) => ({ ...prev, [partId]: null }));
    }
    pendingSaveRef.current = { partId, values: nextMap };
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setSaveState("saving");
    saveTimerRef.current = setTimeout(() => {
      void flushSave();
    }, 800);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingSaveRef.current = null;
      const currentValues = valuesByPart[part.partId] ?? {};
      const res = await callAction(() => submitDictationAction(part.partId, currentValues));
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setResultsByPart((prev) => ({ ...prev, [part.partId]: res.data.result }));
      setDonePartIds((prev) => new Set(prev).add(part.partId));
      setSaveState("saved");
    });
  };

  const handleReset = (which: "all" | "wrong") => {
    setError(null);
    startTransition(async () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingSaveRef.current = null;
      const res = await callAction(() => resetDictationAction(part.partId, which));
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setValuesByPart((prev) => ({ ...prev, [part.partId]: res.data.values }));
      setResultsByPart((prev) => ({ ...prev, [part.partId]: null }));
      setSaveState("saved");
    });
  };

  const filledCount = blankOrder.filter((id) => (values[String(id)] ?? "").trim() !== "").length;
  const hasWrong = graded ? graded.incorrect + graded.unanswered > 0 : false;

  return (
    <div className="flex flex-col gap-4">
      {/* Part selector: single scrollable row */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="切换 Part">
        {workspace.parts.map((p, idx) => {
          const active = idx === partIdx;
          const done = donePartIds.has(p.partId);
          return (
            <button
              key={p.partId}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => void switchPart(idx)}
              className={`relative shrink-0 rounded-md border px-3 py-1.5 text-sm transition-colors ${
                active
                  ? "border-slate-900 bg-slate-900 font-semibold text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              Part {p.number}
              <span className={`ml-1.5 text-xs ${active ? "text-slate-300" : "text-slate-500"}`}>{p.blankCount}空</span>
              {done && (
                <span aria-label="已完成" className={`ml-1 text-xs ${active ? "text-emerald-300" : "text-emerald-700"}`}>
                  ✓
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Mode tabs: Section 2 Dictation vs Section 3 Study Review */}
      <div className="flex items-center gap-2 border-b border-slate-200" role="tablist" aria-label="精听模式切换">
        {(
          [
            ["dictation", `${t.dictationTab}（Section 2）`],
            ["study", `${t.studyTab}（Section 3）`],
          ] as const
        ).map(([k, label]) => {
          const active = tab === k;
          return (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(k)}
              className={`relative shrink-0 px-3 py-2 text-sm font-medium ${
                active
                  ? "text-slate-950 after:absolute after:inset-x-0 after:bottom-0 after:border-b-[3px] after:border-slate-900"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              {label}
            </button>
          );
        })}
        <span className="ml-auto text-xs text-slate-500" role="status" aria-live="polite">
          {saveState === "saving" ? t.saving : saveState === "saved" ? t.saved : saveState === "error" ? t.saveFailed : ""}
        </span>
      </div>

      {/* Shared sticky-friendly Audio Bar for the active Part */}
      <section className="sticky top-0 z-10 flex flex-col gap-2 rounded-lg border border-slate-200 bg-white/95 p-3 shadow-xs backdrop-blur">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold text-slate-900">
            Part {part.number}
            {part.context && <span className="ml-2 text-sm font-normal italic text-slate-600">{part.context}</span>}
          </h2>
          {tab === "dictation" && (
            <span className="text-xs text-slate-500 tabular-nums">
              已填 {filledCount}/{part.blankCount}
            </span>
          )}
        </div>
        {part.audioAsset ? (
          <>
            <audio
              key={part.partId}
              ref={audioRef}
              controls
              preload="auto"
              src={assetUrl(part.audioAsset)}
              onLoadedMetadata={(e) => applyPlaybackRate(e.currentTarget, rate)}
              onPlay={(e) => applyPlaybackRate(e.currentTarget, rate)}
              onTimeUpdate={(e) => {
                if (stopAtRef.current != null && e.currentTarget.currentTime >= stopAtRef.current) {
                  stopAtRef.current = null;
                  e.currentTarget.pause();
                }
              }}
              className="w-full"
            />
            <AudioSpeedBar rate={rate} onChange={changeRate} onSeekDelta={seekDelta} />
          </>
        ) : (
          <p className="text-sm text-slate-500">{t.noAudio}</p>
        )}
      </section>

      {error && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      )}

      {tab === "dictation" ? (
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {graded && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950"
            >
              <div>
                <p className="text-base font-semibold">
                  Part {part.number} 精听得分：{graded.score} / {graded.maxScore}
                  {graded.percent != null ? `（${graded.percent}%）` : ""}
                </p>
                <p className="text-xs text-emerald-800">
                  ✓ 正确 {graded.correct} · ✗ 错误 {graded.incorrect} · — 未填 {graded.unanswered}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {hasWrong && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => handleReset("wrong")}
                    className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
                  >
                    {t.retryWrongBlanks}
                  </button>
                )}
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => handleReset("all")}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                >
                  {t.retryAllBlanks}
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-4">
            {part.dictationBlocks.map((block, bi) => (
              <div key={bi} className="flex flex-col gap-2 border-b border-slate-100 pb-4 last:border-b-0 last:pb-0">
                {(block.label || (part.audioAsset && block.startSec != null)) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {block.label && <span className="text-sm font-semibold text-slate-800">{block.label}</span>}
                    {part.audioAsset && block.startSec != null && (
                      <button
                        type="button"
                        onClick={() => playSegment(block.startSec!, block.endSec)}
                        className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100"
                      >
                        ▶ {t.playSegment}
                      </button>
                    )}
                  </div>
                )}
                <div className="flex flex-col gap-2 text-base leading-9 text-slate-800">
                  {block.turns.map((turn, ti) => (
                    <p key={ti}>
                      <strong className="mr-1.5 font-semibold text-slate-900">{turn.speaker}:</strong>
                      {turn.segments.map((seg, si) => {
                        if (seg.kind === "text") return <span key={si}>{seg.text}</span>;
                        const val = values[String(seg.id)] ?? "";
                        const res = graded?.blanks[seg.id];
                        const orderIdx = blankOrder.indexOf(seg.id);
                        const isLast = orderIdx === blankOrder.length - 1;
                        const inputKey = `${part.partId}:${seg.id}`;
                        const tone = res
                          ? res.status === "correct"
                            ? "border-emerald-600 bg-emerald-50 text-emerald-950"
                            : "border-red-600 bg-red-50 text-red-950"
                          : "border-slate-400 bg-white text-slate-900";
                        return (
                          <span key={si} className="mx-1 inline-flex items-baseline gap-1 align-baseline">
                            <input
                              ref={(node) => {
                                if (node) inputRefs.current.set(inputKey, node);
                                else inputRefs.current.delete(inputKey);
                              }}
                              type="text"
                              name={`blank-${part.partId}-${seg.id}`}
                              aria-label={`Part ${part.number} 第 ${seg.id} 空`}
                              aria-invalid={res ? res.status !== "correct" : undefined}
                              autoComplete="off"
                              autoCorrect="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              enterKeyHint={isLast ? "done" : "next"}
                              disabled={pending}
                              value={val}
                              onChange={(e) => onBlankChange(seg.id, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.nativeEvent.isComposing && !isLast) {
                                  e.preventDefault();
                                  const nextId = blankOrder[orderIdx + 1];
                                  inputRefs.current.get(`${part.partId}:${nextId}`)?.focus();
                                }
                              }}
                              style={{ width: `${Math.min(20, Math.max(6, seg.lengthHint + 2))}ch` }}
                              className={`inline-block rounded border px-1.5 py-0.5 text-[max(1rem,1em)] leading-snug focus:outline-none focus:ring-2 focus:ring-blue-600 ${tone}`}
                            />
                            {res && (
                              <span className={`text-xs font-semibold ${res.status === "correct" ? "text-emerald-700" : "text-red-700"}`}>
                                {res.status === "correct" ? "✓" : `✗ ${res.expected}`}
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </p>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={pending}
              className="rounded-md bg-slate-900 px-5 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
            >
              {pending ? "判分中…" : t.submitDictation}
            </button>
            {!graded && filledCount > 0 && (
              <button
                type="button"
                disabled={pending}
                onClick={() => handleReset("all")}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                清空重填
              </button>
            )}
          </div>
        </form>
      ) : (
        <StudyReviewPanel
          blocks={part.reviewBlocks}
          vocabulary={part.vocabulary}
          onPlaySegment={part.audioAsset ? playSegment : undefined}
        />
      )}
    </div>
  );
}

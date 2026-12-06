"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { AttemptState, CheckResult } from "@/attempts/service";
import type { StudentItem, StudentPart } from "@/attempts/view";
import { AssetImage, assetUrl } from "@/components/AssetImage";
import { checkItemsAction, saveResponseAction, submitAttemptAction } from "./actions";
import { statusLabel, t } from "./copy";
import { Passage } from "./Passage";
import { browserStorage, readPending, recordPending, settlePending, unsynced, clearPending, type PendingEntry } from "./pending";

type SaveStatus = "idle" | "saving" | "saved" | "error";
const INLINE_TYPES = new Set(["cloze_select", "cloze_text", "gap_text"]);
const TEXT_DEBOUNCE_MS = 700;
/** Error text the server uses for unexpected failures (worth retrying). */
const TRANSIENT = "出错了，请稍后再试";

function wordCount(s: string): number {
  return s.trim() ? s.trim().split(/\s+/).length : 0;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

function ResultNote({ result }: { result: CheckResult }) {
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

function FlagButton({ flagged, onToggle, number }: { flagged: boolean; onToggle: () => void; number: number }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={flagged}
      aria-label={`${flagged ? t.unflag : t.flag} 第 ${number} 题`}
      className={`rounded-md border px-2 py-0.5 text-xs ${flagged ? "border-amber-500 bg-amber-100 text-amber-900" : "border-slate-300 text-slate-500 hover:bg-slate-50"}`}
    >
      🚩 {flagged ? t.flagged : t.flag}
    </button>
  );
}

function ExamAudio({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [plays, setPlays] = useState(0);
  const [playing, setPlaying] = useState(false);
  const left = 2 - plays;
  return (
    <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-3">
      <audio ref={ref} src={src} preload="auto" onEnded={() => setPlaying(false)} />
      <button
        type="button"
        disabled={playing || left <= 0}
        onClick={() => {
          setPlays((p) => p + 1);
          setPlaying(true);
          ref.current!.currentTime = 0;
          void ref.current!.play();
        }}
        className="rounded-md bg-slate-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
      >
        ▶ {left > 0 ? t.playAudio(left) : t.audioDone}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Player
// ---------------------------------------------------------------------------

export function Player({ state, serverNow }: { state: AttemptState; serverNow: number }) {
  const parts = state.paper.parts;
  const allItems = useMemo(() => parts.flatMap((p) => p.items), [parts]);
  const [partIndex, setPartIndex] = useState(0);
  const [values, setValues] = useState<Record<number, string>>(() =>
    Object.fromEntries(Object.entries(state.responses).map(([k, r]) => [k, r.value ?? ""])),
  );
  const [flags, setFlags] = useState<Record<number, boolean>>(() =>
    Object.fromEntries(Object.entries(state.responses).map(([k, r]) => [k, r.flagged])),
  );
  const [checked, setChecked] = useState<Record<number, CheckResult>>(() =>
    Object.fromEntries(Object.entries(state.responses).flatMap(([k, r]) => (r.checked ? [[k, r.checked]] : []))),
  );
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [submitting, startSubmit] = useTransition();
  const [checking, startCheck] = useTransition();
  const [fontScale, setFontScale] = useState(1);

  // ----- autosave -----
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const inflight = useRef(0);
  /**
   * The newest value/flag per item. A retry sends this rather than the value it started with,
   * so a slow retry can never overwrite what the student typed afterwards.
   */
  const latest = useRef(new Map<number, PendingEntry>());
  const remember = (itemId: number, patch: PendingEntry) => {
    latest.current.set(itemId, { ...latest.current.get(itemId), ...patch });
    recordPending(browserStorage(), state.id, itemId, patch); // survives a closed tab or a dead connection
  };

  const persist = useCallback(
    async (itemId: number, patch: PendingEntry): Promise<void> => {
      inflight.current += 1;
      setSaveStatus("saving");
      let saved = false;
      try {
        // Transient failures are retried with backoff; rule violations (time up, locked) are shown at once.
        for (let attempt = 0; ; attempt++) {
          const l = latest.current.get(itemId);
          const send: PendingEntry = {};
          if (patch.value !== undefined) send.value = l?.value ?? patch.value;
          if (patch.flagged !== undefined) send.flagged = l?.flagged ?? patch.flagged;
          const res = await saveResponseAction(state.id, itemId, send).catch(() => ({ ok: false as const, error: TRANSIENT }));
          if (res.ok) {
            settlePending(browserStorage(), state.id, itemId, send);
            saved = true;
            return;
          }
          if (res.error !== TRANSIENT) {
            // The server refused this change for good (time up, item locked): do not replay it later.
            settlePending(browserStorage(), state.id, itemId, send);
            setError(res.error);
            setSaveStatus("error");
            return;
          }
          if (attempt >= 3) {
            // Still offline: the answer stays in local storage and is re-sent on reconnect or reload.
            setError(res.error);
            setSaveStatus("error");
            return;
          }
          setSaveStatus("error");
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      } finally {
        inflight.current -= 1;
        // Only report "saved" when nothing else is in flight or waiting for its debounce.
        if (inflight.current === 0 && timers.current.size === 0) setSaveStatus(saved ? "saved" : "error");
      }
    },
    [state.id],
  );

  const setValue = (itemId: number, value: string, immediate: boolean) => {
    setValues((v) => ({ ...v, [itemId]: value }));
    remember(itemId, { value });
    const prev = timers.current.get(itemId);
    if (prev) clearTimeout(prev);
    if (immediate) {
      void persist(itemId, { value });
    } else {
      setSaveStatus("saving");
      timers.current.set(itemId, setTimeout(() => {
        timers.current.delete(itemId);
        void persist(itemId, { value });
      }, TEXT_DEBOUNCE_MS));
    }
  };

  const flushPending = async () => {
    const pending = [...timers.current.entries()];
    timers.current.clear();
    for (const [itemId, timer] of pending) {
      clearTimeout(timer);
      await persist(itemId, { value: values[itemId] ?? "" });
    }
  };

  // Warn before leaving while answers are not yet on the server.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (timers.current.size > 0 || inflight.current > 0) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const toggleFlag = (itemId: number) => {
    const next = !flags[itemId];
    setFlags((f) => ({ ...f, [itemId]: next }));
    remember(itemId, { flagged: next });
    void persist(itemId, { flagged: next });
  };

  // Answers left over from an earlier visit that never reached the server (closed tab, no connection):
  // put them back on screen and send them now.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const storage = browserStorage();
    const todo = unsynced(readPending(storage, state.id), state.responses);
    clearPending(storage, state.id); // drops entries the server already has
    const ids = Object.keys(todo).map(Number);
    if (ids.length === 0) return;
    for (const id of ids) {
      latest.current.set(id, todo[id]);
      recordPending(storage, state.id, id, todo[id]);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage only exists in the browser, so this cannot run during render
    setValues((v) => ({ ...v, ...Object.fromEntries(ids.filter((id) => todo[id].value !== undefined).map((id) => [id, todo[id].value as string])) }));
    setFlags((f) => ({ ...f, ...Object.fromEntries(ids.filter((id) => todo[id].flagged !== undefined).map((id) => [id, todo[id].flagged as boolean])) }));
    for (const id of ids) void persist(id, todo[id]);
  }, [state.id, state.responses, persist]);

  // Back online: send whatever is still waiting.
  useEffect(() => {
    const onOnline = () => {
      for (const [k, entry] of Object.entries(readPending(browserStorage(), state.id))) void persist(Number(k), entry);
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [state.id, persist]);

  // ----- submit / timer -----
  const submit = useCallback(() => {
    startSubmit(async () => {
      await flushPending();
      const res = await submitAttemptAction(state.id);
      if (res && !res.ok) setError(res.error);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.id, values]);

  /** Server clock minus browser clock, measured after mount. */
  const skew = useRef(0);
  useEffect(() => {
    skew.current = serverNow - Date.now();
  }, [serverNow]);
  const deadline = state.deadlineAt ? new Date(state.deadlineAt).getTime() : null;
  const [remaining, setRemaining] = useState<number | null>(deadline ? deadline - serverNow : null);
  const autoSubmitted = useRef(false);
  useEffect(() => {
    if (!deadline) return;
    const id = setInterval(() => {
      const left = deadline - (Date.now() + skew.current);
      setRemaining(left);
      if (left <= 0 && !autoSubmitted.current) {
        autoSubmitted.current = true;
        submit();
      }
    }, 1000);
    return () => clearInterval(id);
  }, [deadline, submit]);

  // ----- practice check -----
  const part = parts[partIndex];
  const checkPart = (p: StudentPart) =>
    startCheck(async () => {
      await flushPending();
      const ids = p.items.filter((i) => !checked[i.id]).map((i) => i.id);
      const res = await checkItemsAction(state.id, ids);
      if (res.ok) setChecked((c) => ({ ...c, ...res.data }));
      else setError(res.error);
    });

  const answered = (i: StudentItem) => (values[i.id] ?? "").trim() !== "";
  const unanswered = allItems.filter((i) => !answered(i));
  const flaggedItems = allItems.filter((i) => flags[i.id]);

  const goTo = (pi: number, itemId?: number) => {
    setPartIndex(pi);
    requestAnimationFrame(() => {
      const el = itemId ? document.getElementById(`q-${itemId}`) : document.getElementById("part-top");
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
      (el?.querySelector("input, select, textarea") as HTMLElement | null)?.focus({ preventScroll: true });
    });
  };

  // ----- item renderers -----
  const locked = (id: number) => !!checked[id] || state.submitted || submitting;

  const gapControl = (p: StudentPart, n: number) => {
    const item = p.items.find((i) => i.number === n);
    if (!item) return <span className="mx-1 rounded bg-slate-100 px-2 text-slate-500">({n})</span>;
    const result = checked[item.id];
    const mark = result ? (result.status === "correct" ? "✓" : "✗") : null;
    const cls = `mx-1 inline-block rounded border px-2 py-0.5 align-baseline text-[0.95em] ${
      result ? (result.status === "correct" ? "border-emerald-500 bg-emerald-50" : "border-red-500 bg-red-50") : flags[item.id] ? "border-amber-500" : "border-slate-400"
    }`;
    const label = `第 ${n} 题`;
    if (item.prompt.type === "cloze_select") {
      return (
        <span id={`q-${item.id}`} className="scroll-mt-28 whitespace-nowrap">
          <span className="font-semibold">({n})</span>
          <select aria-label={label} disabled={locked(item.id)} className={cls} value={values[item.id] ?? ""} onChange={(e) => setValue(item.id, e.target.value, true)}>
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
      <span id={`q-${item.id}`} className="scroll-mt-28 whitespace-nowrap">
        <span className="font-semibold">({n})</span>
        <input
          aria-label={label}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={locked(item.id)}
          className={`${cls} w-32`}
          value={values[item.id] ?? ""}
          onChange={(e) => setValue(item.id, e.target.value, false)}
        />
        {mark}
      </span>
    );
  };

  const renderItem = (p: StudentPart, item: StudentItem) => {
    const prompt = item.prompt;
    const value = values[item.id] ?? "";
    const result = checked[item.id];
    // Unique per attempt: Next.js keeps earlier pages mounted (hidden), and same-named radios form one group.
    const name = `attempt-${state.id}-item-${item.id}`;
    return (
      <fieldset key={item.id} id={`q-${item.id}`} className="scroll-mt-28 rounded-lg border border-slate-200 bg-white p-4">
        <legend className="sr-only">第 {item.number} 题</legend>
        <div className="mb-2 flex items-start gap-3">
          <span className="text-lg font-semibold">{item.number}</span>
          <div className="flex-1">
            {"stem" in prompt && prompt.stem && <p className="whitespace-pre-line">{prompt.stem}</p>}
          </div>
          <FlagButton number={item.number} flagged={!!flags[item.id]} onToggle={() => toggleFlag(item.id)} />
        </div>

        {prompt.type === "mcq" && (
          <>
            {prompt.image && (
              <AssetImage path={prompt.image.asset} alt={prompt.imageText ?? `第 ${item.number} 题图片`} className="mb-3 max-h-72 w-auto rounded border border-slate-200" />
            )}
            <div className="flex flex-col gap-2">
              {prompt.options.map((o) => (
                <label key={o.key} className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 ${value === o.key ? "border-slate-900 bg-slate-50" : "border-slate-200 hover:bg-slate-50"}`}>
                  <input type="radio" name={name} className="mt-1" disabled={locked(item.id)} checked={value === o.key} onChange={() => setValue(item.id, o.key, true)} />
                  <span className="font-semibold">{o.key}</span>
                  <span>{o.text}</span>
                </label>
              ))}
            </div>
          </>
        )}

        {prompt.type === "mcq_image" && (
          <div className="grid grid-cols-3 gap-2">
            {prompt.options.map((o) => (
              <label key={o.key} className={`flex cursor-pointer flex-col items-center gap-1 rounded-md border p-2 ${value === o.key ? "border-slate-900 ring-2 ring-slate-900" : "border-slate-200"}`}>
                <AssetImage path={o.image.asset} alt={`选项 ${o.key}`} className="w-full rounded" />
                <span className="flex items-center gap-1">
                  <input type="radio" name={name} disabled={locked(item.id)} checked={value === o.key} onChange={() => setValue(item.id, o.key, true)} />
                  <span className="font-semibold">{o.key}</span>
                </span>
              </label>
            ))}
          </div>
        )}

        {prompt.type === "matching" && p.stimulus.kind === "options" && (
          <select aria-label={`第 ${item.number} 题`} disabled={locked(item.id)} value={value} onChange={(e) => setValue(item.id, e.target.value, true)} className="rounded border border-slate-400 px-2 py-1">
            <option value="">{t.choose}</option>
            {p.stimulus.options.map((o) => (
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
                  <AssetImage key={i} path={c.asset} alt={`图 ${i + 1}`} className="w-full rounded border border-slate-200" />
                ))}
              </div>
            )}
            <textarea
              aria-label={`第 ${item.number} 题作答`}
              rows={8}
              disabled={locked(item.id)}
              className="w-full rounded-md border border-slate-300 p-3"
              value={value}
              onChange={(e) => setValue(item.id, e.target.value, false)}
            />
            <p className={`text-sm ${wordCount(value) >= prompt.minWords ? "text-emerald-700" : "text-slate-500"}`}>{t.words(wordCount(value), prompt.minWords)}</p>
          </div>
        )}

        {result && <ResultNote result={result} />}
      </fieldset>
    );
  };

  const renderStimulus = (p: StudentPart, inline: boolean) => {
    const s = p.stimulus;
    if (s.kind === "none") return null;
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        {s.kind === "text" && (
          <>
            {s.title && <h3 className="mb-2 text-center text-lg font-semibold">{s.title}</h3>}
            <Passage body={s.body} renderGap={inline ? (n) => gapControl(p, n) : undefined} />
          </>
        )}
        {s.kind === "texts" &&
          s.texts.map((x) => (
            <section key={x.key} className="mb-4 last:mb-0">
              <h3 className="font-semibold">
                {x.key} · {x.title}
              </h3>
              <Passage body={x.body} />
            </section>
          ))}
        {s.kind === "options" && (
          <div>
            <p className="mb-2 font-semibold">{s.rightHeading}</p>
            <ul className="grid grid-cols-2 gap-1">
              {s.options.map((o) => (
                <li key={o.key}>
                  <span className="font-semibold">{o.key}</span> {o.text}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  };

  const inlinePart = part.items.every((i) => INLINE_TYPES.has(i.prompt.type));
  const hasStimulus = part.stimulus.kind !== "none" && !inlinePart;
  const partChecked = part.items.every((i) => checked[i.id]);

  return (
    <div data-player className="flex min-h-full flex-1 flex-col" style={{ fontSize: `${fontScale}rem` }}>
      {/* ---------- top bar ---------- */}
      <header className="sticky top-0 z-20 flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-200 bg-white px-4 py-2 text-sm">
        <span className="font-semibold">{state.paper.title}</span>
        <span className="text-slate-500">{t.paperKind[state.paper.kind]}</span>
        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs">{t.mode[state.mode]}</span>
        {state.isRetry && <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900">{t.retryBadge}</span>}
        <span className="ml-auto text-xs text-slate-500" aria-live="polite">
          {saveStatus === "saving" ? t.saving : saveStatus === "saved" ? t.saved : saveStatus === "error" ? t.saveFailed : ""}
        </span>
        <span className="flex items-center gap-1 text-xs text-slate-500">
          {t.fontSize}
          <button type="button" aria-label="缩小字号" className="rounded border px-1.5" onClick={() => setFontScale((s) => Math.max(0.875, s - 0.125))}>A-</button>
          <button type="button" aria-label="放大字号" className="rounded border px-1.5" onClick={() => setFontScale((s) => Math.min(1.375, s + 0.125))}>A+</button>
        </span>
        {remaining != null && (
          <span
            role="timer"
            aria-label={t.timeLeft}
            className={`rounded px-2 py-0.5 font-mono text-base ${remaining < 5 * 60_000 ? "bg-red-100 text-red-800" : "bg-slate-100"}`}
          >
            ⏱ {formatClock(remaining)}
          </span>
        )}
      </header>

      {error && (
        <div role="alert" className="mx-4 mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
          <button type="button" className="ml-3 underline" onClick={() => setError(null)}>
            关闭
          </button>
        </div>
      )}
      {remaining != null && remaining <= 0 && <p className="mx-4 mt-3 text-sm text-red-700">{t.timeUp}</p>}

      {/* ---------- part ---------- */}
      <main id="part-top" className="mx-auto w-full max-w-6xl flex-1 scroll-mt-16 px-4 pb-40 pt-4">
        <h2 className="text-lg font-semibold">Part {part.number}</h2>
        <p className="text-slate-700">{part.instructions}</p>
        {part.context && <p className="mt-1 italic text-slate-700">{part.context}</p>}
        {part.example && (
          <p className="mt-1 text-sm text-slate-600">
            {t.example}：{part.example.text} → <strong>{part.example.answer}</strong>
          </p>
        )}
        {state.paper.kind === "listening" && (
          <div className="mt-3">
            {part.audioAsset ? (
              state.mode === "exam" ? <ExamAudio key={part.id} src={assetUrl(part.audioAsset)} /> : <audio key={part.id} controls src={assetUrl(part.audioAsset)} className="w-full" />
            ) : (
              <p className="text-sm text-slate-500">{t.noAudio}</p>
            )}
          </div>
        )}

        <div className={`mt-4 grid gap-4 ${hasStimulus ? "lg:grid-cols-2" : ""}`}>
          {(hasStimulus || inlinePart) && <div className={hasStimulus ? "lg:sticky lg:top-16 lg:max-h-[calc(100vh-12rem)] lg:self-start lg:overflow-auto" : ""}>{renderStimulus(part, inlinePart)}</div>}
          <div className="flex flex-col gap-3">
            {inlinePart ? (
              <div className="rounded-lg border border-slate-200 bg-white p-3">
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
              part.items.map((i) => renderItem(part, i))
            )}
            {state.mode === "practice" && !partChecked && (
              <button type="button" disabled={checking} onClick={() => checkPart(part)} className="self-start rounded-md bg-emerald-700 px-4 py-2 text-white hover:bg-emerald-600 disabled:opacity-50">
                {checking ? "…" : t.check}
              </button>
            )}
          </div>
        </div>
      </main>

      {/* ---------- bottom navigation ---------- */}
      <nav aria-label="题目导航" className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 px-3 py-2 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-col gap-2">
          <div className="flex gap-3 overflow-x-auto pb-1">
            {parts.map((p, pi) => (
              <div key={p.id} className={`flex shrink-0 items-center gap-1 rounded-md px-2 py-1 ${pi === partIndex ? "bg-slate-100" : ""}`}>
                <button type="button" onClick={() => goTo(pi)} className="text-xs font-semibold text-slate-600">
                  P{p.number}
                </button>
                {p.items.map((i) => {
                  const r = checked[i.id];
                  return (
                    <button
                      key={i.id}
                      type="button"
                      onClick={() => goTo(pi, i.id)}
                      aria-label={`第 ${i.number} 题${answered(i) ? "，已作答" : "，未作答"}${flags[i.id] ? "，已标记" : ""}${r ? `，${statusLabel[r.status]}` : ""}`}
                      className={`relative h-7 min-w-7 rounded border px-1 text-xs ${
                        r ? (r.status === "correct" ? "border-emerald-600 bg-emerald-600 text-white" : "border-red-600 bg-red-600 text-white") : answered(i) ? "border-slate-800 bg-slate-800 text-white" : "border-slate-300 bg-white"
                      }`}
                    >
                      {i.number}
                      {flags[i.id] && <span aria-hidden className="absolute -right-1 -top-1.5 text-[10px]">🚩</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={partIndex === 0} onClick={() => goTo(partIndex - 1)} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40">
              ◀ {t.prevPart}
            </button>
            <button type="button" disabled={partIndex === parts.length - 1} onClick={() => goTo(partIndex + 1)} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40">
              {t.nextPart} ▶
            </button>
            <span className="text-xs text-slate-500">
              {allItems.length - unanswered.length}/{allItems.length}
            </span>
            <button type="button" disabled={submitting} onClick={() => setReviewOpen(true)} className="ml-auto rounded-md bg-slate-900 px-4 py-1.5 text-sm text-white disabled:opacity-50">
              {t.submit}
            </button>
          </div>
        </div>
      </nav>

      {/* ---------- review before submit ---------- */}
      {reviewOpen && (
        <div role="dialog" aria-modal="true" aria-labelledby="review-title" className="fixed inset-0 z-30 grid place-items-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-xl">
            <h2 id="review-title" className="mb-3 text-lg font-semibold">
              {t.reviewTitle}
            </h2>
            {unanswered.length === 0 && flaggedItems.length === 0 && <p className="text-sm text-slate-700">{t.allAnswered}</p>}
            {unanswered.length > 0 && (
              <p className="mb-2 text-sm">
                {t.unanswered}（{unanswered.length}）：{unanswered.map((i) => i.number).join("、")}
              </p>
            )}
            {flaggedItems.length > 0 && (
              <p className="mb-2 text-sm">
                {t.flagged}（{flaggedItems.length}）：{flaggedItems.map((i) => i.number).join("、")}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" autoFocus onClick={() => setReviewOpen(false)} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm">
                {t.keepWorking}
              </button>
              <button type="button" disabled={submitting} onClick={submit} className="rounded-md bg-slate-900 px-3 py-1.5 text-sm text-white disabled:opacity-50">
                {submitting ? "…" : t.confirmSubmit}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

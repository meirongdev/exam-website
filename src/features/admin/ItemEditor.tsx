"use client";

import { useId, useState, useTransition } from "react";
import { saveItem, type ActionResult } from "@/app/admin/actions";
import { AssetImage } from "@/components/AssetImage";
import type { ItemRow } from "@/content/types";
import { callAction } from "@/lib/client-action";
import { TEXT_FORMATS, type AnswerKey, type Crop, type ItemPrompt, type TextFormat } from "@/schema/content";
import { itemTypeSpec } from "@/schema/item-types";

const FORMAT_LABEL: Record<TextFormat, string> = { word: "单词", number: "数字", time: "时间", date: "日期" };
const input = "w-full rounded border border-slate-300 px-2 py-1 text-sm disabled:bg-slate-50";

function SourceBadge({ item }: { item: Pick<ItemRow, "answer" | "answerSource" | "prompt"> }) {
  if (item.prompt.type === "writing") return <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">人工批改</span>;
  if (!item.answer) return <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-800">无答案</span>;
  if (item.answerSource === "ai_suggested")
    return <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900">AI 建议 · 待确认</span>;
  if (item.answerSource === "answer_key")
    return <span className="rounded bg-sky-100 px-2 py-0.5 text-xs text-sky-900">答案键</span>;
  return <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">已确认</span>;
}

function CropEditor({ crop, onChange, disabled, label }: { crop: Crop; onChange: (c: Crop) => void; disabled: boolean; label: string }) {
  const field = (k: "x" | "y" | "w" | "h") => (
    <label key={k} className="flex items-center gap-1 text-xs text-slate-500">
      {k}
      <input
        type="number"
        step={0.5}
        min={0}
        max={100}
        disabled={disabled}
        value={Math.round(crop[k] * 1000) / 10}
        onChange={(e) => onChange({ ...crop, [k]: Number(e.target.value) / 100 })}
        className="w-16 rounded border border-slate-300 px-1 py-0.5 text-right"
      />
      %
    </label>
  );
  return (
    <div className="flex flex-col gap-1">
      <AssetImage path={crop.asset} alt={label} className="max-h-48 w-auto self-start rounded border border-slate-200 bg-white" />
      <div className="flex flex-wrap gap-2">
        <span className="text-xs text-slate-500">第 {crop.page} 页</span>
        {(["x", "y", "w", "h"] as const).map(field)}
      </div>
    </div>
  );
}

function PromptFields({
  itemNumber,
  prompt,
  disabled,
  onPatch,
}: {
  itemNumber: number;
  prompt: ItemPrompt;
  disabled: boolean;
  onPatch: (patch: Partial<ItemPrompt>) => void;
}) {
  return (
    <>
      {(prompt.type === "mcq" || prompt.type === "mcq_image" || prompt.type === "matching") && (
        <label className="flex flex-col gap-1 text-sm">
          题干
          <textarea
            rows={2}
            disabled={disabled}
            className={input}
            value={prompt.stem ?? ""}
            onChange={(e) => onPatch({ stem: e.target.value || (prompt.type === "mcq" ? null : "") })}
          />
        </label>
      )}

      {prompt.type === "mcq" && prompt.image && (
        <>
          <CropEditor crop={prompt.image} label={`第 ${itemNumber} 题图片`} disabled={disabled} onChange={(image) => onPatch({ image })} />
          <label className="flex flex-col gap-1 text-sm">
            图片文字（转写）
            <textarea rows={3} disabled={disabled} className={input} value={prompt.imageText ?? ""} onChange={(e) => onPatch({ imageText: e.target.value || null })} />
          </label>
        </>
      )}

      {(prompt.type === "mcq" || prompt.type === "cloze_select") && (
        <div className="flex flex-col gap-1">
          <span className="text-sm">选项</span>
          {prompt.options.map((o, idx) => (
            <div key={o.key} className="flex items-center gap-2">
              <span className="w-5 font-semibold">{o.key}</span>
              <input
                disabled={disabled}
                className={input}
                value={o.text}
                onChange={(e) => onPatch({ options: prompt.options.map((x, i) => (i === idx ? { ...x, text: e.target.value } : x)) })}
              />
            </div>
          ))}
        </div>
      )}

      {prompt.type === "mcq_image" && (
        <div className="grid gap-3 sm:grid-cols-3">
          {prompt.options.map((o, idx) => (
            <div key={o.key} className="flex flex-col gap-1">
              <span className="font-semibold">{o.key}</span>
              <CropEditor
                crop={o.image}
                label={`选项 ${o.key}`}
                disabled={disabled}
                onChange={(image) => onPatch({ options: prompt.options.map((x, i) => (i === idx ? { ...x, image } : x)) })}
              />
            </div>
          ))}
        </div>
      )}

      {prompt.type === "gap_text" && (
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-sm">
            标签
            <input disabled={disabled} className={input} value={prompt.label ?? ""} onChange={(e) => onPatch({ label: e.target.value || null })} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            空后文字
            <input disabled={disabled} className={input} value={prompt.suffix ?? ""} onChange={(e) => onPatch({ suffix: e.target.value || null })} />
          </label>
        </div>
      )}

      {prompt.type === "writing" && (
        <>
          <label className="flex flex-col gap-1 text-sm">
            写作任务（Markdown）
            <textarea rows={8} disabled={disabled} className={input} value={prompt.task} onChange={(e) => onPatch({ task: e.target.value })} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            最少词数
            <input
              type="number"
              min={1}
              disabled={disabled}
              className="w-20 rounded border border-slate-300 px-2 py-1"
              value={prompt.minWords}
              onChange={(e) => onPatch({ minWords: Number(e.target.value) })}
            />
          </label>
          {prompt.images.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-3">
              {prompt.images.map((c, idx) => (
                <CropEditor
                  key={idx}
                  crop={c}
                  label={`图 ${idx + 1}`}
                  disabled={disabled}
                  onChange={(n) => onPatch({ images: prompt.images.map((x, i) => (i === idx ? n : x)) })}
                />
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

function AnswerFields({
  promptType,
  answer,
  choiceKeys,
  radioGroup,
  disabled,
  onChange,
}: {
  promptType: ItemPrompt["type"];
  answer: AnswerKey | null;
  choiceKeys: string[];
  radioGroup: string;
  disabled: boolean;
  onChange: (next: AnswerKey | null) => void;
}) {
  const answerKind = itemTypeSpec(promptType).answerKind;
  return (
    <fieldset className="rounded-md bg-slate-50 p-3">
      <legend className="px-1 text-sm font-medium">{answerKind === "rubric" ? "评分要点" : "答案"}</legend>
      {answer?.kind === "rubric" || answerKind === "rubric" ? (
        <div className="flex flex-col gap-2">
          <textarea
            rows={2}
            disabled={disabled}
            className={input}
            placeholder="评分要点"
            value={answer?.kind === "rubric" ? (answer.notes ?? "") : ""}
            onChange={(e) => onChange({ kind: "rubric", notes: e.target.value || null, modelAnswer: answer?.kind === "rubric" ? answer.modelAnswer : null })}
          />
          <textarea
            rows={3}
            disabled={disabled}
            className={input}
            placeholder="范文（可选）"
            value={answer?.kind === "rubric" ? (answer.modelAnswer ?? "") : ""}
            onChange={(e) => onChange({ kind: "rubric", notes: answer?.kind === "rubric" ? answer.notes : null, modelAnswer: e.target.value || null })}
          />
        </div>
      ) : answerKind === "text" ? (
        <div className="flex flex-col gap-2">
          <textarea
            rows={2}
            disabled={disabled}
            className={input}
            placeholder="每行一个可接受答案"
            value={answer?.kind === "text" ? answer.accepted.join("\n") : ""}
            onChange={(e) => {
              const accepted = e.target.value.split("\n");
              const format = answer?.kind === "text" ? answer.format : "word";
              onChange(accepted.some((a) => a.trim()) ? { kind: "text", accepted, format } : null);
            }}
          />
          <label className="flex items-center gap-2 text-sm">
            格式
            <select
              disabled={disabled || answer?.kind !== "text"}
              className="rounded border border-slate-300 px-2 py-1"
              value={answer?.kind === "text" ? answer.format : "word"}
              onChange={(e) => answer?.kind === "text" && onChange({ ...answer, format: e.target.value as TextFormat })}
            >
              {TEXT_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {FORMAT_LABEL[f]}
                </option>
              ))}
            </select>
            <span className="text-xs text-slate-500">比较时忽略大小写、空格、全角；拼写必须正确，变体请逐行列出</span>
          </label>
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          {choiceKeys.map((k) => (
            <label key={k} className="flex items-center gap-1">
              <input
                type="radio"
                name={radioGroup}
                disabled={disabled}
                checked={answer?.kind === "choice" && answer.correct === k}
                onChange={() => onChange({ kind: "choice", correct: k })}
              />
              <span className="font-semibold">{k}</span>
            </label>
          ))}
          {answer && (
            <button type="button" disabled={disabled} className="text-xs text-slate-500 underline" onClick={() => onChange(null)}>
              清除
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}

export function ItemEditor({ item, choiceKeys, locked }: { item: ItemRow; choiceKeys: string[]; locked: boolean }) {
  const [prompt, setPrompt] = useState<ItemPrompt>(item.prompt);
  const [answer, setAnswer] = useState<AnswerKey | null>(item.answer);
  const [needsReview, setNeedsReview] = useState(item.needsReview);
  const [reviewNote, setReviewNote] = useState(item.reviewNote ?? "");
  const [explanation, setExplanation] = useState(item.explanation ?? "");
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  const disabled = locked || pending;
  const radioGroup = useId(); // unique even if Next.js keeps an earlier copy of this page mounted

  const patchPrompt = (patch: Partial<ItemPrompt>) => setPrompt((p) => ({ ...p, ...patch }) as ItemPrompt);

  const submit = (confirm: boolean) =>
    start(async () => {
      const cleaned: AnswerKey | null =
        answer?.kind === "text"
          ? answer.accepted.some((a) => a.trim())
            ? { ...answer, accepted: answer.accepted.map((a) => a.trim()).filter(Boolean) }
            : null
          : answer;
      setResult(await callAction(() => saveItem(item.id, { prompt, answer: cleaned, needsReview, reviewNote, explanation, confirm })));
    });

  const pendingConfirm = item.answer && item.answerSource === "ai_suggested";
  const spec = itemTypeSpec(prompt.type);

  return (
    <article
      id={`item-${item.id}`}
      className={`scroll-mt-24 rounded-lg border bg-white p-4 ${needsReview ? "border-amber-400" : pendingConfirm ? "border-amber-200" : "border-slate-200"}`}
    >
      <header className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-lg font-semibold">{item.number}</span>
        <span className="text-xs text-slate-500">{spec.label}</span>
        <SourceBadge item={item} />
        {item.needsReview && <span className="rounded bg-amber-200 px-2 py-0.5 text-xs text-amber-900">需复核</span>}
        {item.sourcePage && <span className="ml-auto text-xs text-slate-400">原卷第 {item.sourcePage} 页</span>}
      </header>

      <div className="flex flex-col gap-3">
        <PromptFields itemNumber={item.number} prompt={prompt} disabled={disabled} onPatch={patchPrompt} />
        <AnswerFields promptType={prompt.type} answer={answer} choiceKeys={choiceKeys} radioGroup={radioGroup} disabled={disabled} onChange={setAnswer} />

        <label className="flex flex-col gap-1 text-sm">
          解析（可选，学生交卷后可见）
          <textarea rows={2} disabled={disabled} className={input} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1 text-sm">
            <input type="checkbox" disabled={disabled} checked={needsReview} onChange={(e) => setNeedsReview(e.target.checked)} />
            需复核
          </label>
          <input disabled={disabled} className={`${input} max-w-sm flex-1`} placeholder="复核备注" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} />
        </div>

        <footer className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={disabled} onClick={() => submit(false)} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50">
            保存
          </button>
          {!spec.manual && (
            <button
              type="button"
              disabled={disabled || !answer}
              onClick={() => submit(true)}
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-sm text-white hover:bg-emerald-600 disabled:opacity-50"
            >
              保存并确认答案
            </button>
          )}
          {pending && <span className="text-sm text-slate-500">保存中…</span>}
          {result && !pending && (
            <span role="status" className={`text-sm ${result.ok ? "text-emerald-700" : "text-red-700"}`}>
              {result.ok ? result.message : result.error}
            </span>
          )}
        </footer>
      </div>
    </article>
  );
}

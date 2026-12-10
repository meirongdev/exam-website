"use client";

import { useId, useState, useTransition } from "react";
import { gradeWritingAction, requestAiDraftAction, type ActionResult } from "@/app/admin/actions";
import type { AiDraftView } from "@/ai-marking/view";
import { callAction } from "@/lib/client-action";

const ai = {
  title: "AI 草稿",
  private: "只有你看得到。要你确认保存后，学生才会看到分数和评语。",
  pending: "排队中，马上开始…",
  running: "正在生成…",
  failed: (reason: string | null) => `这次没有生成成功${reason ? `：${reason}` : ""}。你可以直接批改，或再试一次。`,
  retry: "再试一次",
  generate: "生成 AI 草稿",
  apply: "套用到表单",
  applyNote: "只填进下面的表单，不会保存。",
  graded: "已经批改，这份草稿只供对照。",
  suggested: (score: number, max: number) => `建议分 ${score}/${max}`,
  noScore: "这道题有图、又没有填评分要点，模型看不到图，所以内容分和总分要你来定，下面只给逻辑和拼写语法的分。",
  criteria: [
    ["content", "内容"],
    ["organisation", "逻辑"],
    ["language", "拼写语法"],
  ] as const,
  contentByTeacher: "要你看图判断",
  outdated: (old: number, now: number) => `这份草稿是按满分 ${old} 打的，现在这道题满分 ${now}，所以「套用到表单」只填评语、不填分数。可以重新生成。`,
  regenerate: "重新生成",
  covered: "覆盖的内容要点",
  errors: "主要的语言错误",
};

/**
 * The admin's mark and comment for one writing answer, with the AI's draft above it when there is one.
 * Saving again overwrites; the maximum is fixed once marked. "套用到表单" only fills the form: nothing
 * the AI says reaches a student until the admin saves.
 */
export function GradeWritingForm({
  attemptId,
  itemId,
  max,
  score,
  feedback,
  draft,
  aiEnabled,
}: {
  attemptId: number;
  itemId: number;
  max: number;
  /** The mark given so far, null when not marked yet. */
  score: number | null;
  feedback: string | null;
  draft: AiDraftView | null;
  aiEnabled: boolean;
}) {
  const id = useId();
  const [scoreText, setScoreText] = useState(score == null ? "" : String(score));
  const [comment, setComment] = useState(feedback ?? "");
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  const [asking, startAsking] = useTransition();
  const [askResult, setAskResult] = useState<ActionResult | null>(null);
  const marked = score != null;
  // A draft made when the item was out of a different maximum (before Part 6/7 became out of 15).
  const outdated = draft?.status === "done" && draft.maxScore != null && draft.maxScore !== max;

  const ask = () =>
    startAsking(async () => {
      setAskResult(await callAction(() => requestAiDraftAction(attemptId, itemId)));
    });

  return (
    <div className="mt-2 flex flex-col gap-2">
      {(draft || (aiEnabled && !marked)) && (
        <section aria-label={ai.title} className="flex flex-col gap-2 rounded-md border border-violet-200 bg-violet-50 p-3 text-sm">
          <p className="font-medium text-violet-950">
            {ai.title} <span className="font-normal text-violet-800">（{ai.private}）</span>
          </p>
          {!draft && (
            <div>
              <button type="button" disabled={asking} onClick={ask} className="rounded-md border border-violet-300 bg-white px-3 py-1 text-violet-900 disabled:opacity-50">
                {ai.generate}
              </button>
            </div>
          )}
          {draft?.status === "pending" && <p role="status">{ai.pending}</p>}
          {draft?.status === "running" && <p role="status">{ai.running}</p>}
          {draft?.status === "failed" && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="status" className="text-red-800">
                {ai.failed(draft.error)}
              </p>
              {aiEnabled && (
                <button type="button" disabled={asking} onClick={ask} className="rounded-md border border-violet-300 bg-white px-3 py-1 text-violet-900 disabled:opacity-50">
                  {ai.retry}
                </button>
              )}
            </div>
          )}
          {draft?.status === "done" && (
            <>
              <p>
                <strong>{draft.score != null && draft.maxScore != null ? ai.suggested(draft.score, draft.maxScore) : ai.noScore}</strong>
              </p>
              {draft.criteria && (
                <p className="text-slate-700">
                  {ai.criteria
                    .map(([key, label]) => {
                      const mark = draft.criteria![key];
                      return mark == null ? `${label} ${ai.contentByTeacher}` : `${label} ${mark}/${draft.criteria!.outOf}`;
                    })
                    .join(" · ")}
                </p>
              )}
              <p className="whitespace-pre-wrap">{draft.feedback}</p>
              {draft.coveredPoints.length > 0 && (
                <p className="text-slate-700">
                  {ai.covered}：{draft.coveredPoints.join("；")}
                </p>
              )}
              {draft.errors.length > 0 && (
                <div className="text-slate-700">
                  <p>{ai.errors}：</p>
                  <ul className="list-disc pl-5">
                    {draft.errors.map((e, n) => (
                      <li key={n}>
                        {e.text} → {e.fix}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-xs text-slate-500">
                {[draft.model, draft.promptVersion, draft.finishedAt].filter(Boolean).join(" · ")}
              </p>
              {marked ? (
                <p className="text-slate-600">{ai.graded}</p>
              ) : (
                <>
                  {outdated && <p className="text-amber-800">{ai.outdated(draft.maxScore!, max)}</p>}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (draft.score != null && !outdated) setScoreText(String(draft.score));
                        if (draft.feedback) setComment(draft.feedback);
                      }}
                      className="rounded-md bg-violet-700 px-3 py-1 text-white"
                    >
                      {ai.apply}
                    </button>
                    {outdated && aiEnabled && (
                      <button type="button" disabled={asking} onClick={ask} className="rounded-md border border-violet-300 bg-white px-3 py-1 text-violet-900 disabled:opacity-50">
                        {ai.regenerate}
                      </button>
                    )}
                    <span className="text-xs text-slate-600">{ai.applyNote}</span>
                  </div>
                </>
              )}
            </>
          )}
          {askResult && !askResult.ok && (
            <p role="status" className="text-red-700">
              {askResult.error}
            </p>
          )}
        </section>
      )}

      <form
        className="flex flex-col gap-2 rounded-md border border-sky-200 bg-white p-3"
        onSubmit={(e) => {
          e.preventDefault();
          const raw = scoreText.trim();
          start(async () =>
            setResult(
              await callAction(() =>
                gradeWritingAction(attemptId, itemId, { score: raw === "" ? Number.NaN : Number(raw), feedback: comment.trim() === "" ? null : comment }),
              ),
            ),
          );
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
              value={scoreText}
              onChange={(e) => setScoreText(e.target.value)}
              className="w-24 rounded border border-slate-300 px-2 py-1.5 text-sm"
            />
          </label>
          <button disabled={pending} className="rounded-md bg-slate-900 px-4 py-1.5 text-sm text-white disabled:opacity-50">
            {marked ? "更新批改" : "保存批改"}
          </button>
        </div>
        <label htmlFor={`${id}-feedback`} className="flex flex-col gap-1 text-sm">
          评语（学生交卷后能在成绩页看到，可不填）
          <textarea
            id={`${id}-feedback`}
            name="feedback"
            rows={3}
            maxLength={2000}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        {result && (
          <p role="status" className={`text-sm ${result.ok ? "text-emerald-700" : "text-red-700"}`}>
            {result.ok ? result.message : result.error}
          </p>
        )}
      </form>
    </div>
  );
}

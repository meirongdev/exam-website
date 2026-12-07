import type { ReactNode } from "react";
import type { AttemptResult } from "@/attempts/service";
import { statusLabel, t } from "@/features/student/copy";

/**
 * The score card and the item-by-item list of a graded attempt, shared by the student's result
 * page and the admin's view of a student's attempt. Both only render what `AttemptResult` holds;
 * which attempts a viewer may open is decided by the page that loads it.
 */

const ICON = { correct: "✓", incorrect: "✗", unanswered: "—", manual: "✎" } as const;
const TONE = {
  correct: "border-emerald-200 bg-emerald-50",
  incorrect: "border-red-200 bg-red-50",
  unanswered: "border-slate-200 bg-slate-50",
  manual: "border-sky-200 bg-sky-50",
} as const;

export function ScoreCard({ r }: { r: AttemptResult }) {
  return (
    <section className="flex flex-wrap items-end gap-6 rounded-lg border border-slate-200 bg-white p-5">
      <div>
        <p className="text-4xl font-bold">
          {r.score}
          <span className="text-xl font-normal text-slate-500"> / {r.max}</span>
        </p>
        {r.percent != null && <p className="text-slate-600">{r.percent}%</p>}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <dt>✓ {t.correct}</dt>
        <dd>{r.counts.correct}</dd>
        <dt>✗ {t.incorrect}</dt>
        <dd>{r.counts.incorrect}</dd>
        <dt>— {t.blank}</dt>
        <dd>{r.counts.unanswered}</dd>
        {r.writing.total > 0 && (
          <>
            <dt>✎ {t.writingMarks}</dt>
            <dd>{r.writing.pending > 0 ? t.writingPending : `${r.writing.score}/${r.writing.max}`}</dd>
          </>
        )}
      </dl>
      <table className="text-sm">
        <tbody>
          {r.parts.filter((p) => p.max > 0).map((p) => (
            <tr key={p.number}>
              <th className="pr-3 text-left font-normal text-slate-600">Part {p.number}</th>
              <td>
                {p.score}/{p.max}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {r.writing.pending > 0 && (
        <p role="status" className="w-full rounded-md border border-sky-200 bg-sky-50 p-2 text-sm text-sky-900">
          {t.writingPendingNote(r.writing.pending)}
        </p>
      )}
    </section>
  );
}

/** The label at the right of an item: right / wrong / blank, or for writing where its marking stands. */
function itemLabel(i: AttemptResult["items"][number]): string {
  if (i.type !== "writing") return statusLabel[i.status];
  if (!i.graded) return t.writingPending;
  return i.value ? `${i.score}/${i.max}` : t.blank;
}

/**
 * `viewer` only changes the wording of the answer label ("你的答案" for the student, "学生答案" for
 * the admin). `renderExtra` lets the admin page put the marking form under a writing answer; the
 * student page passes nothing.
 */
export function ItemResultList({
  items,
  viewer,
  renderExtra,
}: {
  items: AttemptResult["items"];
  viewer: "student" | "admin";
  renderExtra?: (item: AttemptResult["items"][number]) => ReactNode;
}) {
  const answerLabel = viewer === "admin" ? "学生答案" : "你的答案";
  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-semibold">逐题结果</h2>
      {items.map((i) => (
        <article key={i.itemId} className={`rounded-lg border p-3 text-sm ${TONE[i.status]}`}>
          <div className="flex items-start gap-2">
            <span className="w-6 font-semibold">{i.number}</span>
            <span className="flex-1">{i.stem && <span className="text-slate-700">{i.stem}</span>}</span>
            <span className="whitespace-nowrap font-medium">
              {ICON[i.status]} {itemLabel(i)}
            </span>
          </div>
          <div className="ml-8 mt-1 flex flex-col gap-0.5">
            {i.type === "writing" ? (
              <>
                <p className="whitespace-pre-wrap text-slate-800">{i.value ?? "（未作答）"}</p>
                {i.feedback && (
                  <p className="whitespace-pre-wrap rounded-md bg-white/70 p-2 text-slate-800">
                    <span className="font-medium">{t.teacherComment}：</span>
                    {i.feedback}
                  </p>
                )}
                {renderExtra?.(i)}
              </>
            ) : (
              <>
                <p>
                  {answerLabel}：<span className="font-medium">{i.yourAnswer ?? "（未作答）"}</span>
                </p>
                {i.status !== "correct" && i.correctAnswer && (
                  <p>
                    {t.correctAnswer}：<span className="font-semibold">{i.correctAnswer}</span>
                  </p>
                )}
              </>
            )}
            {i.explanation && (
              <p className="text-slate-700">
                {t.explanation}：{i.explanation}
              </p>
            )}
          </div>
        </article>
      ))}
    </section>
  );
}

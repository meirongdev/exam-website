import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { requireStudent } from "@/auth/student";
import { AttemptError, getAttemptResult } from "@/attempts/service";
import { getDb } from "@/db";
import { ClearPending } from "@/features/student/ClearPending";
import { statusLabel, t } from "@/features/student/copy";
import { RetryButtons } from "@/features/student/RetryButtons";

export const metadata: Metadata = { title: "成绩" };

const ICON = { correct: "✓", incorrect: "✗", unanswered: "—", manual: "✎" } as const;
const TONE = {
  correct: "border-emerald-200 bg-emerald-50",
  incorrect: "border-red-200 bg-red-50",
  unanswered: "border-slate-200 bg-slate-50",
  manual: "border-sky-200 bg-sky-50",
} as const;

async function Result({ params }: Pick<PageProps<"/attempts/[attemptId]/result">, "params">) {
  const me = await requireStudent();
  const id = Number((await params).attemptId);
  if (!Number.isInteger(id)) notFound();
  let r;
  try {
    r = await getAttemptResult(await getDb(), me.id, id);
  } catch (e) {
    if (e instanceof AttemptError) notFound();
    throw e;
  }
  const wrong = r.counts.incorrect + r.counts.unanswered;
  return (
    <>
      <ClearPending attemptId={r.id} />
      <header className="flex flex-col gap-1">
        <Link href={`/papers/${r.paperId}`} className="text-sm text-slate-500 hover:text-slate-800">
          ← {r.testTitle} · {t.paperKind[r.kind]}
        </Link>
        <h1 className="text-xl font-semibold">
          成绩 <span className="text-sm font-normal text-slate-500">{t.mode[r.mode]}{r.isRetry ? ` · ${t.retryBadge}` : ""}</span>
        </h1>
      </header>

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
          {r.counts.manual > 0 && (
            <>
              <dt>✎ {t.manual}</dt>
              <dd>{r.counts.manual}</dd>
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
      </section>

      <RetryButtons attemptId={r.id} hasWrong={wrong > 0} />

      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">逐题结果</h2>
        {r.items.map((i) => (
          <article key={i.itemId} className={`rounded-lg border p-3 text-sm ${TONE[i.status]}`}>
            <div className="flex items-start gap-2">
              <span className="w-6 font-semibold">{i.number}</span>
              <span className="flex-1">
                {i.stem && <span className="text-slate-700">{i.stem}</span>}
              </span>
              <span className="whitespace-nowrap font-medium">
                {ICON[i.status]} {statusLabel[i.status]}
              </span>
            </div>
            <div className="ml-8 mt-1 flex flex-col gap-0.5">
              {i.type === "writing" ? (
                <p className="whitespace-pre-wrap text-slate-800">{i.value ?? "（未作答）"}</p>
              ) : (
                <>
                  <p>
                    你的答案：<span className="font-medium">{i.yourAnswer ?? "（未作答）"}</span>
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
    </>
  );
}

export default function ResultPage(props: PageProps<"/attempts/[attemptId]/result">) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-6">
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <Result params={props.params} />
      </Suspense>
    </main>
  );
}

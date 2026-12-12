import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { requireStudent } from "@/auth/student";
import { AttemptError, getPaperOverview } from "@/attempts/service";
import { getDb } from "@/db";
import { parsePgId } from "@/lib/params";
import { t } from "@/features/student/copy";
import { StartForm } from "@/features/student/StartForm";
import { formatDateTime } from "@/time";

export const metadata: Metadata = { title: "开始练习" };

async function Overview({ params }: Pick<PageProps<"/papers/[paperId]">, "params">) {
  const me = await requireStudent();
  const paperId = parsePgId((await params).paperId);
  if (paperId == null) notFound();
  let o;
  try {
    o = await getPaperOverview(await getDb(), me.id, paperId);
  } catch (e) {
    if (e instanceof AttemptError) notFound();
    throw e;
  }
  const inProgress = o.history.find((h) => !h.submittedAt);
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-2">
        <h1 className="text-xl font-semibold">
          {o.testTitle} · {t.paperKind[o.kind]}
        </h1>
        {o.studyLabel && <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-800">{o.studyLabel}</span>}
      </div>
      {inProgress && (
        <Link href={`/attempts/${inProgress.id}`} className="block rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-900">
          继续未完成的作答（{t.mode[inProgress.mode]}，{formatDateTime(inProgress.startedAt)} 开始）→
        </Link>
      )}
      <StartForm paperId={o.paperId} durationMin={o.durationMin} parts={o.parts} />
      {o.studyParts.length > 0 && (
        <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold text-slate-900">{t.dictationTitle}</h2>
            <span className="text-xs text-slate-500">
              共 {o.studyParts.length} 个 Part · {o.studyParts.reduce((n, p) => n + p.blankCount, 0)} 个听写空 ·{" "}
              {o.studyParts.reduce((n, p) => n + p.vocabCount, 0)} 个重点词
            </span>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            {o.studyParts.map((sp) => (
              <span
                key={sp.partId}
                className={`rounded-md border px-2.5 py-1 ${
                  sp.best ? "border-emerald-200 bg-emerald-50 text-emerald-900" : sp.inProgress ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-slate-50 text-slate-600"
                }`}
              >
                Part {sp.number} · {sp.best ? `最高 ${sp.best.score}/${sp.best.maxScore}` : sp.inProgress ? "听写中" : `${sp.blankCount} 空`}
              </span>
            ))}
          </div>
          {o.examInProgress ? (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{t.examLocksStudy}</p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href={`/papers/${o.paperId}/dictation`}
                className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
              >
                进入精听听写
              </Link>
              <Link
                href={`/papers/${o.paperId}/dictation?tab=study`}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100"
              >
                查看原文与重点词
              </Link>
            </div>
          )}
        </section>
      )}
      {o.history.some((h) => h.submittedAt) && (
        <section>
          <h2 className="mb-2 font-semibold">历次成绩</h2>
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
            {o.history
              .filter((h) => h.submittedAt)
              .map((h) => (
                <li key={h.id}>
                  <Link href={`/attempts/${h.id}/result`} className="flex items-center gap-3 px-4 py-2 text-sm hover:bg-slate-50">
                    <span>{formatDateTime(h.submittedAt)}</span>
                    <span className="text-slate-500">
                      {t.mode[h.mode]}
                      {h.isRetry ? ` · ${t.retryBadge}` : ""} · {h.itemCount} 题
                    </span>
                    <span className="ml-auto font-semibold">
                      {h.writingPending > 0 && <span className="mr-2 text-xs font-normal text-slate-500">{t.writingPendingShort}</span>}
                      {h.score}/{h.maxScore}
                    </span>
                  </Link>
                </li>
              ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function PaperPage(props: PageProps<"/papers/[paperId]">) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-6">
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <Overview params={props.params} />
      </Suspense>
    </main>
  );
}

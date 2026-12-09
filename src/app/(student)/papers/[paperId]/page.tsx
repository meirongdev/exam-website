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
      <h1 className="text-xl font-semibold">
        {o.testTitle} · {t.paperKind[o.kind]}
      </h1>
      {inProgress && (
        <Link href={`/attempts/${inProgress.id}`} className="block rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-900">
          继续未完成的作答（{t.mode[inProgress.mode]}，{formatDateTime(inProgress.startedAt)} 开始）→
        </Link>
      )}
      <StartForm paperId={o.paperId} durationMin={o.durationMin} parts={o.parts} />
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

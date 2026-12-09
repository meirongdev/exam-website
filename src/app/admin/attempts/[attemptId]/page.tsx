import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { io } from "next/cache";
import { Suspense } from "react";
import { aiMarkingEnabled } from "@/ai-marking/config";
import { draftsOfAttempt } from "@/ai-marking/queue";
import { draftView } from "@/ai-marking/view";
import { requireAdmin } from "@/auth/admin";
import { getAttemptDetail, type AttemptBrief } from "@/attempts/admin-results";
import { AttemptError } from "@/attempts/service";
import { getDb } from "@/db";
import { parsePgId } from "@/lib/params";
import { AutoRefresh } from "@/features/admin/AutoRefresh";
import { GradeWritingForm } from "@/features/admin/GradeWritingForm";
import { PageHelp } from "@/features/admin/help/PageHelp";
import { ItemResultList, ScoreCard } from "@/features/results/AttemptResultView";
import { adminResultsCopy as c, elapsedMinutes } from "@/features/results/format";
import { formatDateTime } from "@/time";
import { t } from "@/features/student/copy";

export const metadata: Metadata = { title: "学生作答" };

function briefLine(a: AttemptBrief): string {
  const score = a.status === "submitted" && a.score != null ? `${a.score}/${a.maxScore}${a.percent != null ? `（${a.percent}%）` : ""}` : c.status[a.status];
  return `${formatDateTime(a.startedAt)} · ${c.mode[a.mode]}${a.isRetry ? ` · ${c.retry}` : ""}${a.wholePaper ? "" : ` · ${c.partial}`} · ${score}${a.writingPending > 0 ? ` · ${c.writingToMark}` : ""}`;
}

async function Detail({ params }: Pick<PageProps<"/admin/attempts/[attemptId]">, "params">) {
  await requireAdmin();
  const id = parsePgId((await params).attemptId);
  if (id == null) notFound();
  await io(); // whether an exam has expired reads the clock
  const db = await getDb();
  let d;
  try {
    d = await getAttemptDetail(db, id, new Date());
  } catch (e) {
    if (e instanceof AttemptError) notFound();
    throw e;
  }
  // The AI's drafts: admin-only, never part of what `getAttemptDetail` (or any student page) returns.
  const aiEnabled = aiMarkingEnabled();
  const drafts = d.result ? await draftsOfAttempt(db, id) : new Map();
  const working = [...drafts.values()].some((x) => x.status === "pending" || x.status === "running");
  const a = d.attempt;
  const minutes = a.mode === "exam" ? elapsedMinutes(a.startedAt, a.submittedAt) : null;
  return (
    <>
      <header className="flex flex-col gap-1">
        <Link href={`/admin/papers/${d.paper.id}/results`} className="text-sm text-slate-500 hover:text-slate-800">
          ← {d.paper.testTitle} · {t.paperKind[d.paper.kind]} · {c.title}
        </Link>
        <h1 className="text-xl font-semibold">
          {d.student.displayName} <span className="font-mono text-sm font-normal text-slate-500">{d.student.username}</span>
          {d.student.disabled && <span className="ml-2 text-sm font-normal text-red-700">{c.disabled}</span>}
        </h1>
        <p className="text-sm text-slate-600">
          {c.mode[a.mode]}
          {a.isRetry ? ` · ${c.retry}` : ""}
          {a.wholePaper ? "" : ` · ${c.partial}`} · {c.status[a.status]} · 开始 {formatDateTime(a.startedAt)}
          {a.submittedAt ? ` · 交卷 ${formatDateTime(a.submittedAt)}` : ""}
          {minutes != null ? ` · 用时 ${minutes} 分钟` : ""}
        </p>
      </header>

      <PageHelp page="attempt" />

      {working && <AutoRefresh />}
      {d.result ? (
        <>
          <ScoreCard r={d.result} />
          <ItemResultList
            items={d.result.items}
            viewer="admin"
            renderExtra={(i) =>
              i.type === "writing" && i.value ? (
                <GradeWritingForm
                  attemptId={a.id}
                  itemId={i.itemId}
                  max={i.markMax ?? i.max}
                  score={i.graded ? i.score : null}
                  feedback={i.feedback}
                  aiEnabled={aiEnabled}
                  draft={drafts.has(i.itemId) ? draftView(drafts.get(i.itemId)!, formatDateTime) : null}
                />
              ) : null
            }
          />
        </>
      ) : (
        <>
          <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {a.status === "expired" ? c.expiredNote : c.openNote}
          </p>
          <section className="flex flex-col gap-2">
            <h2 className="font-semibold">{c.savedAnswers}</h2>
            {d.saved.map((s) => (
              <article key={s.itemId} className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
                <div className="flex items-start gap-2">
                  <span className="w-6 font-semibold">{s.number}</span>
                  <span className="flex-1 text-slate-700">{s.stem}</span>
                </div>
                <p className="ml-8 mt-1 whitespace-pre-wrap">{s.type === "writing" ? (s.value ?? "（未作答）") : `学生答案：${s.yourAnswer ?? "（未作答）"}`}</p>
              </article>
            ))}
          </section>
        </>
      )}

      {d.siblings.length > 1 && (
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold">{c.attemptsOfStudent}</h2>
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white text-sm">
            {d.siblings.map((s) => (
              <li key={s.id}>
                {s.id === a.id ? (
                  <span aria-current="page" className="block bg-slate-50 px-3 py-2 font-medium">
                    {briefLine(s)}（当前）
                  </span>
                ) : (
                  <Link href={`/admin/attempts/${s.id}`} className="block px-3 py-2 hover:bg-slate-50">
                    {briefLine(s)}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function AttemptDetailPage(props: PageProps<"/admin/attempts/[attemptId]">) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-6">
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <Detail params={props.params} />
      </Suspense>
    </main>
  );
}

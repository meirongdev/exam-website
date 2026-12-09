import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { io } from "next/cache";
import { Suspense } from "react";
import { requireAdmin } from "@/auth/admin";
import { listPaperResults, type PaperResultRow } from "@/attempts/admin-results";
import { AttemptError } from "@/attempts/service";
import { getDb } from "@/db";
import { parsePgId } from "@/lib/params";
import { PageHelp } from "@/features/admin/help/PageHelp";
import { adminResultsCopy as c } from "@/features/results/format";
import { formatDateTime } from "@/time";
import { t } from "@/features/student/copy";

export const metadata: Metadata = { title: "试卷成绩" };

function Pct({ value }: { value: number | null }) {
  return value == null ? "—" : `${value}%`;
}

function ResultCells({ row }: { row: PaperResultRow }) {
  const { counted, latest } = row;
  if (counted) {
    return (
      <>
        <td className="px-3 py-2">{formatDateTime(counted.submittedAt)}</td>
        <td className="px-3 py-2">{c.mode[counted.mode]}{counted.isRetry ? ` · ${c.retry}` : ""}</td>
        <td className="px-3 py-2 font-medium">
          {counted.score}/{counted.maxScore} <span className="font-normal text-slate-600"><Pct value={counted.percent} /></span>
          {counted.writingPending > 0 && <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-xs font-normal text-sky-900">{c.writingToMark}</span>}
        </td>
        <td className="px-3 py-2"><Pct value={row.bestPercent} /></td>
      </>
    );
  }
  const note = !latest
    ? c.notDone
    : latest.status === "submitted"
      ? `${c.partialOnly}（${formatDateTime(latest.submittedAt)}）`
      : `${c.status[latest.status]}（${formatDateTime(latest.startedAt)} 开始）`;
  return (
    <td colSpan={4} className="px-3 py-2 text-slate-600">
      {note}
    </td>
  );
}

async function Results({ params }: Pick<PageProps<"/admin/papers/[paperId]/results">, "params">) {
  await requireAdmin();
  const paperId = parsePgId((await params).paperId);
  if (paperId == null) notFound();
  await io(); // whether an exam has expired reads the clock
  let r;
  try {
    r = await listPaperResults(await getDb(), paperId, new Date());
  } catch (e) {
    if (e instanceof AttemptError) notFound();
    throw e;
  }
  const s = r.summary;
  return (
    <>
      <header className="flex flex-col gap-2">
        <Link href={`/admin/tests/${r.paper.testId}?paper=${r.paper.kind}`} className="text-sm text-slate-500 hover:text-slate-800">
          {c.backToTest}
        </Link>
        <h1 className="text-xl font-semibold">
          {r.paper.testTitle} · {t.paperKind[r.paper.kind]}
          <span className="ml-2 text-sm font-normal text-slate-500">{c.title}</span>
        </h1>
        {r.paper.status !== "published" && <p className="text-sm text-amber-700">{c.unpublishedNote}</p>}
      </header>

      <PageHelp page="results" />

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["已交卷", `${s.submittedStudents} / ${s.activeStudents} 人`],
          ["平均", s.averagePercent == null ? "—" : `${s.averagePercent}%`],
          ["最高", s.maxPercent == null ? "—" : `${s.maxPercent}%`],
          ["最低", s.minPercent == null ? "—" : `${s.minPercent}%`],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
            <dt className="text-xs text-slate-500">{k}</dt>
            <dd className="text-lg font-semibold">{v}</dd>
          </div>
        ))}
      </dl>
      {s.attemptsToMark > 0 && (
        <p role="status" className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
          {c.toMarkNote(s.attemptsToMark, s.countedToMark)}
        </p>
      )}
      <p className="text-xs text-slate-500">成绩取每个学生最近一次已交卷的整卷作答；只做部分题的练习和“只重做错题”不计入。平均、最高、最低不含已停用的学生。</p>

      {r.rows.length === 0 ? (
        <p className="text-slate-600">{c.noStudents}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] overflow-hidden rounded-lg border border-slate-200 bg-white text-sm">
            <thead className="bg-slate-50 text-left text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">学生</th>
                <th className="px-3 py-2 font-medium">作答次数</th>
                <th className="px-3 py-2 font-medium">最近一次交卷</th>
                <th className="px-3 py-2 font-medium">模式</th>
                <th className="px-3 py-2 font-medium">得分</th>
                <th className="px-3 py-2 font-medium">最高分</th>
                <th className="px-3 py-2 font-medium">
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {r.rows.map((row) => {
                const target = row.counted ?? row.latest;
                return (
                  <tr key={row.student.id} className={row.student.disabled ? "text-slate-500" : undefined}>
                    <td className="px-3 py-2">
                      {row.student.displayName} <span className="font-mono text-xs text-slate-500">{row.student.username}</span>
                      {row.student.disabled && <span className="ml-2 text-xs text-red-700">{c.disabled}</span>}
                    </td>
                    <td className="px-3 py-2">{row.attemptCount || "—"}</td>
                    <ResultCells row={row} />
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-x-3">
                        {target && (
                          <Link href={`/admin/attempts/${target.id}`} className="text-slate-900 underline">
                            {c.viewAttempt}
                            <span className="sr-only"> {row.student.displayName} 的作答</span>
                          </Link>
                        )}
                        {row.firstToMark && (
                          <Link href={`/admin/attempts/${row.firstToMark.id}`} className="font-medium text-sky-800 underline">
                            {c.goMark}
                            <span className="sr-only"> {row.student.displayName} 的写作</span>
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default function PaperResultsPage(props: PageProps<"/admin/papers/[paperId]/results">) {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-6">
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <Results params={props.params} />
      </Suspense>
    </main>
  );
}

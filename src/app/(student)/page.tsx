import Link from "next/link";
import { Suspense } from "react";
import { requireStudent } from "@/auth/student";
import { listPublishedPapers } from "@/attempts/service";
import { getDb } from "@/db";
import { t } from "@/features/student/copy";

async function PaperList() {
  const me = await requireStudent();
  const papers = await listPublishedPapers(await getDb(), me.id);
  if (!papers.length) return <p className="text-slate-600">还没有可以练习的试卷。</p>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {papers.map((p) => (
        <li key={p.paperId}>
          <Link href={`/papers/${p.paperId}`} className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-white p-4 hover:border-slate-400">
            <span className="font-semibold">{p.testTitle}</span>
            <span className="text-sm text-slate-600">
              {t.paperKind[p.kind]} · {p.itemCount} 题 · {p.durationMin} 分钟
            </span>
            <span className="mt-1 text-sm">
              {p.inProgressAttemptId ? (
                <span className="text-amber-800">有未完成的作答</span>
              ) : p.best ? (
                <span className="text-slate-700">
                  最好成绩 {p.best.score}/{p.best.max} · 已完成 {p.attempts} 次
                </span>
              ) : (
                <span className="text-slate-500">尚未练习</span>
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-3xl p-4 sm:p-6">
      <h1 className="mb-4 text-xl font-semibold">选择试卷</h1>
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <PaperList />
      </Suspense>
    </main>
  );
}

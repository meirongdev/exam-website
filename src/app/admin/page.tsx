import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireAdmin } from "@/auth/admin";
import { countAttemptsWithDraftReadyByPaper } from "@/ai-marking/queue";
import { countAttemptsToMarkByPaper, countSubmittedStudentsByPaper } from "@/attempts/admin-results";
import { listTests } from "@/content/repository";
import { getDb } from "@/db";
import { PageHelp } from "@/features/admin/help/PageHelp";

export const metadata: Metadata = { title: "题库" };

const PAPER_LABEL = { reading_writing: "Reading & Writing", listening: "Listening" } as const;

async function TestList() {
  await requireAdmin();
  const db = await getDb();
  const tests = await listTests(db);
  const submitted = await countSubmittedStudentsByPaper(db);
  const toMark = await countAttemptsToMarkByPaper(db);
  const draftReady = await countAttemptsWithDraftReadyByPaper(db);
  if (!tests.length) {
    return (
      <p className="text-slate-600">
        还没有导入试卷。运行 <code className="rounded bg-slate-100 px-1">pnpm ingest --pdf …</code> 导入。
      </p>
    );
  }
  return (
    <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
      {tests.map((t) => (
        <li key={t.id} className="flex items-center hover:bg-slate-50">
          <Link href={`/admin/tests/${t.id}`} className="flex flex-1 items-center gap-4 px-4 py-3">
            <span className="font-medium">{t.title}</span>
            <span className="text-sm text-slate-500">{t.sourceFile}</span>
            <span className="ml-auto flex gap-2">
              {t.papers.map((p) => (
                <span
                  key={p.id}
                  className={`rounded-full px-2 py-0.5 text-xs ${p.status === "published" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}
                >
                  {PAPER_LABEL[p.kind]} · {p.status === "published" ? "已发布" : "草稿"}
                </span>
              ))}
            </span>
          </Link>
          <span className="flex gap-3 pr-4 text-sm">
            {t.papers.filter((p) => p.status === "published").map((p) => (
              <Link key={p.id} href={`/admin/papers/${p.id}/results`} className="text-slate-700 underline">
                成绩 · {PAPER_LABEL[p.kind]}（{submitted.get(p.id) ?? 0} 人已交卷
                {(toMark.get(p.id) ?? 0) > 0 && (
                  <span className="font-medium text-sky-800">
                    ，{toMark.get(p.id)} 份写作待批改{(draftReady.get(p.id) ?? 0) > 0 && `（${draftReady.get(p.id)} 份已有 AI 草稿）`}
                  </span>
                )}）
              </Link>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function AdminHome() {
  return (
    <main className="mx-auto w-full max-w-4xl p-6">
      <h1 className="mb-4 text-xl font-semibold">题库</h1>
      <div className="mb-4">
        <PageHelp page="library" />
      </div>
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <TestList />
      </Suspense>
    </main>
  );
}

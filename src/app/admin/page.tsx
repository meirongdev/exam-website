import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireAdmin } from "@/auth/admin";
import { listTests } from "@/content/repository";
import { getDb } from "@/db";

export const metadata: Metadata = { title: "题库" };

const PAPER_LABEL = { reading_writing: "Reading & Writing", listening: "Listening" } as const;

async function TestList() {
  await requireAdmin();
  const tests = await listTests(await getDb());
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
        <li key={t.id}>
          <Link href={`/admin/tests/${t.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-slate-50">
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
        </li>
      ))}
    </ul>
  );
}

export default function AdminHome() {
  return (
    <main className="mx-auto w-full max-w-4xl p-6">
      <h1 className="mb-4 text-xl font-semibold">题库</h1>
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <TestList />
      </Suspense>
    </main>
  );
}

import { Suspense } from "react";
import { requireStudent } from "@/auth/student";
import { listPublishedPapers } from "@/attempts/service";
import { getDb } from "@/db";
import { PaperCatalogue } from "@/features/student/PaperCatalogue";

async function PaperList() {
  const me = await requireStudent();
  const papers = await listPublishedPapers(await getDb(), me.id);
  if (!papers.length) return <p className="text-slate-600">还没有可以练习的试卷。</p>;
  return <PaperCatalogue papers={papers} />;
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

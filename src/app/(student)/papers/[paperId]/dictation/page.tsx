import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { requireStudent } from "@/auth/student";
import { AttemptError, getDictationWorkspace } from "@/attempts/service";
import { getDb } from "@/db";
import { DictationWorkspace } from "@/features/student/DictationWorkspace";
import { t } from "@/features/student/copy";
import { parsePgId } from "@/lib/params";

export const metadata: Metadata = { title: "精听听写与原文词汇" };

async function DictationContent({
  params,
  searchParams,
}: Pick<PageProps<"/papers/[paperId]/dictation">, "params" | "searchParams">) {
  const me = await requireStudent();
  const paperId = parsePgId((await params).paperId);
  if (paperId == null) notFound();
  const sp = await searchParams;
  const initialTab = sp.tab === "study" ? "study" : "dictation";
  const initialPart = typeof sp.part === "string" && /^\d+$/.test(sp.part) ? Number(sp.part) : undefined;

  let ws;
  try {
    ws = await getDictationWorkspace(await getDb(), me.id, paperId);
  } catch (e) {
    if (e instanceof AttemptError) {
      if (e.code === "exam_in_progress") {
        return (
          <div className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-5 text-amber-950">
            <h1 className="text-lg font-semibold">{t.dictationTitle}</h1>
            <p className="text-sm">{e.message}</p>
            <Link href={`/papers/${paperId}`} className="self-start rounded-md bg-slate-900 px-4 py-2 text-sm text-white hover:bg-slate-700">
              返回试卷页
            </Link>
          </div>
        );
      }
      notFound();
    }
    throw e;
  }

  return (
    <>
      <header className="flex flex-col gap-1">
        <Link href={`/papers/${ws.paperId}`} className="text-sm text-slate-500 hover:text-slate-800">
          ← 返回 {ws.testTitle}
        </Link>
        <div className="flex flex-wrap items-baseline gap-2">
          <h1 className="text-xl font-semibold">{ws.testTitle}</h1>
          {ws.studyLabel && <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-800">{ws.studyLabel}</span>}
        </div>
      </header>
      <DictationWorkspace workspace={ws} initialTab={initialTab} initialPart={initialPart} />
    </>
  );
}

export default function DictationPage(props: PageProps<"/papers/[paperId]/dictation">) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-6">
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <DictationContent params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

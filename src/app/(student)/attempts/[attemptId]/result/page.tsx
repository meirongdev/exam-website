import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { requireStudent } from "@/auth/student";
import { AttemptError, getAttemptResult } from "@/attempts/service";
import { getDb } from "@/db";
import { parsePgId } from "@/lib/params";
import { ClearPending } from "@/features/student/ClearPending";
import { ItemResultList, ScoreCard } from "@/features/results/AttemptResultView";
import { t } from "@/features/student/copy";
import { RetryButtons } from "@/features/student/RetryButtons";
import { ResultStudySection } from "@/features/student/StudyReviewPanel";

export const metadata: Metadata = { title: "成绩" };

async function Result({ params }: Pick<PageProps<"/attempts/[attemptId]/result">, "params">) {
  const me = await requireStudent();
  const id = parsePgId((await params).attemptId);
  if (id == null) notFound();
  let r;
  try {
    r = await getAttemptResult(await getDb(), me.id, id);
  } catch (e) {
    if (e instanceof AttemptError) {
      if (e.code === "not_submitted") redirect(`/attempts/${id}`);
      notFound();
    }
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

      <ScoreCard r={r} />

      <RetryButtons attemptId={r.id} hasWrong={wrong > 0} />

      <ItemResultList items={r.items} viewer="student" />

      <ResultStudySection studyParts={r.studyParts} />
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

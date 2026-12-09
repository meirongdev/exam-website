import type { Metadata } from "next";
import { io } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { requireStudent } from "@/auth/student";
import { AttemptError, getAttemptState } from "@/attempts/service";
import { getDb } from "@/db";
import { parsePgId } from "@/lib/params";
import { Player } from "@/features/student/Player";

export const metadata: Metadata = { title: "作答" };

async function Attempt({ params }: Pick<PageProps<"/attempts/[attemptId]">, "params">) {
  const me = await requireStudent();
  const id = parsePgId((await params).attemptId);
  if (id == null) notFound();
  await io();
  const now = new Date();
  let state;
  try {
    state = await getAttemptState(await getDb(), me.id, id, now);
  } catch (e) {
    if (e instanceof AttemptError) notFound();
    throw e;
  }
  if (state.submitted) redirect(`/attempts/${id}/result`);
  return <Player state={state} serverNow={now.getTime()} />;
}

export default function AttemptPage(props: PageProps<"/attempts/[attemptId]">) {
  return (
    <Suspense fallback={<p className="p-6 text-slate-500">加载中…</p>}>
      <Attempt params={props.params} />
    </Suspense>
  );
}

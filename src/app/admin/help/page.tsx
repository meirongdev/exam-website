import type { Metadata } from "next";
import { Suspense } from "react";
import { requireAdmin } from "@/auth/admin";
import { aiMarkingStatus } from "@/features/admin/help/ai-status";
import { Manual } from "@/features/admin/help/Manual";

export const metadata: Metadata = { title: "使用说明" };

async function Help() {
  await requireAdmin();
  // The environment is read here, after the cookie check, so it is the running server's and not the build's.
  return <Manual ai={aiMarkingStatus()} />;
}

export default function HelpPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 p-4 pb-24 sm:p-6 sm:pb-24">
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <Help />
      </Suspense>
    </main>
  );
}

import Link from "next/link";
import { Suspense } from "react";
import { getCurrentStudent } from "@/auth/student";
import { studentLogout } from "@/features/student/actions";
import { t } from "@/features/student/copy";

async function Who() {
  const me = await getCurrentStudent();
  if (!me) return null;
  return (
    <span className="ml-auto flex items-center gap-3 text-sm">
      <span className="text-slate-600">{me.displayName}</span>
      <form action={studentLogout}>
        <button className="text-slate-500 hover:text-slate-900">退出</button>
      </form>
    </span>
  );
}

/** Shared chrome for student pages. The answering screen has its own full-screen bar. */
export default function StudentLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex flex-1 flex-col">
      <header className="flex items-center gap-4 border-b border-slate-200 bg-white px-4 py-3 [body:has([data-player])_&]:hidden">
        <Link href="/" className="font-semibold">
          {t.appName}
        </Link>
        <Suspense>
          <Who />
        </Suspense>
      </header>
      {children}
    </div>
  );
}

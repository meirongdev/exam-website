import type { Metadata } from "next";
import Link from "next/link";
import { StudentLoginForm } from "@/features/student/LoginForm";
import { t } from "@/features/student/copy";

export const metadata: Metadata = { title: "登录" };

export default function StudentLoginPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">{t.appName}</h1>
      <StudentLoginForm />
      <Link href="/admin/login" className="text-center text-xs text-slate-400 hover:text-slate-600">
        管理员入口
      </Link>
    </main>
  );
}

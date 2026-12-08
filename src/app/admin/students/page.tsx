import type { Metadata } from "next";
import { io } from "next/cache";
import { Suspense } from "react";
import { requireAdmin } from "@/auth/admin";
import { listStudents } from "@/attempts/students";
import { getDb } from "@/db";
import { PageHelp } from "@/features/admin/help/PageHelp";
import { CreateStudentForm, StudentRowActions } from "@/features/admin/StudentForms";

export const metadata: Metadata = { title: "学生账号" };

async function StudentList() {
  await requireAdmin();
  const rows = await listStudents(await getDb());
  await io(); // lock expiry reads the clock
  const now = new Date();
  if (!rows.length) return <p className="text-slate-600">还没有学生账号。</p>;
  return (
    <table className="w-full overflow-hidden rounded-lg border border-slate-200 bg-white text-sm">
      <thead className="bg-slate-50 text-left text-slate-600">
        <tr>
          <th className="px-3 py-2 font-medium">用户名</th>
          <th className="px-3 py-2 font-medium">姓名</th>
          <th className="px-3 py-2 font-medium">状态</th>
          <th className="px-3 py-2 font-medium">操作</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200">
        {rows.map((s) => (
          <tr key={s.id}>
            <td className="px-3 py-2 font-mono">{s.username}</td>
            <td className="px-3 py-2">{s.displayName}</td>
            <td className="px-3 py-2">{s.disabled ? (
                <span className="text-red-700">已停用</span>
              ) : s.lockedUntil && s.lockedUntil > now ? (
                <span className="text-amber-700">已锁定（登录失败过多）</span>
              ) : (
                "正常"
              )}</td>
            <td className="px-3 py-2">
              <StudentRowActions id={s.id} disabled={s.disabled} locked={!!s.lockedUntil && s.lockedUntil > now} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function StudentsPage() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-6">
      <h1 className="text-xl font-semibold">学生账号</h1>
      <PageHelp page="students" />
      <CreateStudentForm />
      <Suspense fallback={<p className="text-slate-500">加载中…</p>}>
        <StudentList />
      </Suspense>
    </main>
  );
}

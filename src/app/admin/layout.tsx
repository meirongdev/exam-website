import Link from "next/link";
import { logout } from "./actions";

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <div className="flex flex-1 flex-col">
      <header className="sticky top-0 z-20 flex items-center gap-4 border-b border-slate-200 bg-white px-6 py-3">
        <Link href="/admin" className="font-semibold">KET 练习 · 管理后台</Link>
        <nav className="flex gap-3 text-sm text-slate-600">
          <Link href="/admin" className="hover:text-slate-900">题库</Link>
          <Link href="/admin/students" className="hover:text-slate-900">学生</Link>
          <Link href="/admin/help" className="hover:text-slate-900">使用说明</Link>
        </nav>
        <form action={logout} className="ml-auto">
          <button className="text-sm text-slate-600 hover:text-slate-900">退出</button>
        </form>
      </header>
      {children}
    </div>
  );
}

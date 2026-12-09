import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-4 p-6">
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold text-slate-900">找不到这个页面</h1>
        <p className="mt-2 text-sm text-slate-600">链接可能已失效，或对应的试卷与记录不存在。</p>
        <div className="mt-4">
          <Link href="/" className="inline-block rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700">
            返回首页
          </Link>
        </div>
      </div>
    </main>
  );
}

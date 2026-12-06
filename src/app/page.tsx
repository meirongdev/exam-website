import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-6 p-8">
      <h1 className="text-3xl font-semibold">KET 练习</h1>
      <p className="text-slate-600">学生练习入口将在下一阶段（M2）上线。</p>
      <Link href="/admin" className="w-fit rounded-md bg-slate-900 px-4 py-2 text-white hover:bg-slate-700">
        管理后台
      </Link>
    </main>
  );
}

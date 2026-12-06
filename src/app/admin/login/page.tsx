import type { Metadata } from "next";
import { LoginForm } from "@/features/admin/LoginForm";

export const metadata: Metadata = { title: "管理员登录" };

export default function LoginPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-8">
      <h1 className="text-2xl font-semibold">管理员登录</h1>
      <LoginForm />
    </main>
  );
}

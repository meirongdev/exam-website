"use client";

import { useActionState } from "react";
import { studentLogin } from "./actions";

export function StudentLoginForm() {
  const [state, action, pending] = useActionState(studentLogin, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        用户名
        <input name="username" required autoFocus autoCapitalize="none" autoComplete="username" className="rounded-md border border-slate-300 px-3 py-2 text-base" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        密码
        <input name="password" type="password" required autoComplete="current-password" className="rounded-md border border-slate-300 px-3 py-2 text-base" />
      </label>
      {state && !state.ok && (
        <p role="alert" className="text-sm text-red-700">
          {state.error}
        </p>
      )}
      <button disabled={pending} className="rounded-md bg-slate-900 px-4 py-2 text-white disabled:opacity-50">
        {pending ? "登录中…" : "登录"}
      </button>
    </form>
  );
}

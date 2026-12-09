"use client";

import { useActionState, useState, useTransition } from "react";
import { createStudentAction, resetStudentPasswordAction, setStudentDisabledAction, unlockStudentAction, type ActionResult } from "@/app/admin/actions";
import { callAction } from "@/lib/client-action";

const input = "rounded border border-slate-300 px-2 py-1.5 text-sm";

export function CreateStudentForm() {
  const [state, action, pending] = useActionState(createStudentAction, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4">
      <label className="flex flex-col gap-1 text-sm">
        用户名
        <input name="username" required autoCapitalize="none" className={input} placeholder="例如 xiaoming" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        姓名
        <input name="displayName" required className={input} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        初始密码
        <input name="password" required minLength={6} className={input} />
      </label>
      <button disabled={pending} className="rounded-md bg-slate-900 px-4 py-1.5 text-sm text-white disabled:opacity-50">
        创建学生
      </button>
      {state && (
        <p role="status" className={`w-full text-sm ${state.ok ? "text-emerald-700" : "text-red-700"}`}>
          {state.ok ? state.message : state.error}
        </p>
      )}
    </form>
  );
}

export function StudentRowActions({ id, disabled, locked }: { id: number; disabled: boolean; locked: boolean }) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        className="text-sm text-slate-700 underline"
        onClick={() => {
          const pw = window.prompt("新密码（至少 6 位）");
          if (pw) start(async () => setResult(await callAction(() => resetStudentPasswordAction(id, pw))));
        }}
      >
        重置密码
      </button>
      <button type="button" disabled={pending} className="text-sm text-slate-700 underline" onClick={() => start(async () => setResult(await callAction(() => setStudentDisabledAction(id, !disabled))))}>
        {disabled ? "启用" : "停用"}
      </button>
      {locked && (
        <button type="button" disabled={pending} className="text-sm text-slate-700 underline" onClick={() => start(async () => setResult(await callAction(() => unlockStudentAction(id))))}>
          解除锁定
        </button>
      )}
      {result && <span className={`text-xs ${result.ok ? "text-emerald-700" : "text-red-700"}`}>{result.ok ? result.message : result.error}</span>}
    </div>
  );
}

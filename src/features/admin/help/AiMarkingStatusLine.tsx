import type { AiMarkingStatus } from "./ai-status";

/** One line at the top of the "AI 预批" section: on or off, and with which model. */
export function AiMarkingStatusLine({ status }: { status: AiMarkingStatus }) {
  return status.enabled ? (
    <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
      <strong>已启用</strong>
      {status.model && (
        <>
          ，模型：<code className="rounded bg-white/70 px-1">{status.model}</code>
        </>
      )}
      。学生交卷后，有内容的写作题会自动生成 AI 草稿。
    </p>
  ) : (
    <p role="status" className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800">
      <strong>未启用</strong>。现在作答页里没有 AI 草稿，也没有生成草稿的按钮，这是正常的，不是坏了；写作照常手动批改。怎么启用见下面的“怎么启用 / 关闭”。
    </p>
  );
}

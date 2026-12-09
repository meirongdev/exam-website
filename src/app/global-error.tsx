"use client";

import Link from "next/link";
import { useEffect } from "react";

/**
 * Root-level fallback for errors thrown inside `src/app/layout.tsx`, which
 * `src/app/error.tsx` cannot catch. Must render its own `<html>` and `<body>`.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif", background: "#f8fafc", color: "#0f172a" }}>
        <main style={{ maxWidth: 480, margin: "80px auto", padding: 24 }}>
          <div role="alert" style={{ background: "#fff", border: "1px solid #fecaca", borderRadius: 8, padding: 24 }}>
            <h1 style={{ margin: 0, fontSize: 18 }}>页面出错了</h1>
            <p style={{ marginTop: 8, fontSize: 14, color: "#475569" }}>服务暂时遇到了意外错误，请点击重试或返回首页。</p>
            {error.digest && <p style={{ fontFamily: "monospace", fontSize: 12, color: "#94a3b8" }}>错误编号：{error.digest}</p>}
            <div style={{ marginTop: 16, display: "flex", gap: 12 }}>
              <button
                type="button"
                onClick={reset}
                style={{ background: "#0f172a", color: "#fff", border: 0, borderRadius: 6, padding: "8px 16px", fontSize: 14, cursor: "pointer" }}
              >
                重试
              </button>
              <Link
                href="/"
                style={{ border: "1px solid #cbd5e1", color: "#334155", borderRadius: 6, padding: "8px 16px", fontSize: 14, textDecoration: "none" }}
              >
                返回首页
              </Link>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}

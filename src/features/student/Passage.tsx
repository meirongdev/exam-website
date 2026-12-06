"use client";

import type { ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Renders exam Markdown with each `{{n}}` gap replaced by `renderGap(n)`
 * (an inline select or input), or by a numbered blank when no renderer is given.
 */
export function Passage({ body, renderGap }: { body: string; renderGap?: (n: number) => ReactNode }) {
  const text = body.replace(/\{\{(\d+)\}\}/g, "`§$1`");
  return (
    <div className="prose-exam">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          code: ({ children }) => {
            const m = /^§(\d+)$/.exec(String(children));
            if (m && renderGap) return <>{renderGap(Number(m[1]))}</>;
            return <span className="mx-0.5 rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">{m ? `(${m[1]}) ________` : children}</span>;
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

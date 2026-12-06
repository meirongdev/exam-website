"use client";

import { createContext, useContext, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

type RenderGap = (n: number) => ReactNode;

/**
 * The gap renderer reaches the Markdown `code` component through context, so that component
 * keeps one identity across renders. A component defined inline would be a new type on every
 * render, and React would remount the gap inputs: a student typing in a gap would lose focus
 * (and the keystroke) whenever the player re-rendered.
 */
const GapContext = createContext<RenderGap | undefined>(undefined);

function Code({ children }: { children?: ReactNode }) {
  const renderGap = useContext(GapContext);
  const m = /^§(\d+)$/.exec(String(children));
  if (m && renderGap) return <>{renderGap(Number(m[1]))}</>;
  return <span className="mx-0.5 rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">{m ? `(${m[1]}) ________` : children}</span>;
}

const components: Components = { code: Code };
const remarkPlugins = [remarkGfm];

/**
 * Renders exam Markdown with each `{{n}}` gap replaced by `renderGap(n)`
 * (an inline select or input), or by a numbered blank when no renderer is given.
 */
export function Passage({ body, renderGap }: { body: string; renderGap?: RenderGap }) {
  const text = body.replace(/\{\{(\d+)\}\}/g, "`§$1`");
  return (
    <GapContext value={renderGap}>
      <div className="prose-exam">
        <Markdown remarkPlugins={remarkPlugins} components={components}>
          {text}
        </Markdown>
      </div>
    </GapContext>
  );
}

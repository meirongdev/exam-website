import { Fragment, type ReactNode } from "react";

/** A piece of help text: plain text, a screen label (「…」) or code (`…`). */
export type HelpPiece = { kind: "text" | "label" | "code"; text: string };

const PIECES = /(「[^」]*」|`[^`]*`)/;

/** Splits a help string. Exported for the tests; the markup is in `HelpText`. */
export function parseHelp(source: string): HelpPiece[] {
  return source
    .split(PIECES)
    .filter((s) => s !== "")
    .map((s): HelpPiece => {
      if (s.startsWith("「") && s.endsWith("」")) return { kind: "label", text: s.slice(1, -1) };
      if (s.startsWith("`") && s.endsWith("`") && s.length >= 2) return { kind: "code", text: s.slice(1, -1) };
      return { kind: "text", text: s };
    });
}

/**
 * Renders help text: a 「button name」 becomes a small tag that looks like a button, `code` is
 * monospaced, everything else is text. No Markdown, no HTML from the string.
 */
export function HelpText({ children }: { children: string }): ReactNode {
  return parseHelp(children).map((p, i) => (
    <Fragment key={i}>
      {p.kind === "label" ? (
        <span className="mx-0.5 inline-block rounded border border-slate-300 bg-slate-50 px-1.5 py-px text-[0.85em] font-medium text-slate-800">{p.text}</span>
      ) : p.kind === "code" ? (
        <code className="rounded bg-slate-100 px-1 py-px text-[0.85em]">{p.text}</code>
      ) : (
        p.text
      )}
    </Fragment>
  ));
}

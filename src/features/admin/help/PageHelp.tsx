import Link from "next/link";
import { HelpText } from "./HelpText";
import { PAGE_HELP, type PageKey } from "./content";

/**
 * "这个页面怎么用": a fold under the page heading, closed by default. What the page is for, the usual
 * steps with the real button names, and what affects students. Nothing is stored about whether it
 * was opened: the admin account is shared, so there is no "seen by" to keep.
 */
export function PageHelp({ page }: { page: PageKey }) {
  const h = PAGE_HELP[page];
  return (
    <details className="rounded-lg border border-slate-200 bg-white text-sm">
      <summary className="cursor-pointer select-none px-4 py-2 font-medium text-slate-700">这个页面怎么用</summary>
      <div className="flex flex-col gap-3 border-t border-slate-200 px-4 py-3 text-slate-800">
        <p>
          <HelpText>{h.does}</HelpText>
        </p>
        <ol className="list-decimal space-y-1.5 pl-5">
          {h.steps.map((s, i) => (
            <li key={i}>
              <HelpText>{s}</HelpText>
            </li>
          ))}
        </ol>
        {h.notes.length > 0 && (
          <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-950">
            <p className="font-medium">注意</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {h.notes.map((n, i) => (
                <li key={i}>
                  <HelpText>{n}</HelpText>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p>
          <Link href={`/admin/help#page-${page}`} className="text-slate-700 underline">
            完整说明 →
          </Link>
        </p>
      </div>
    </details>
  );
}

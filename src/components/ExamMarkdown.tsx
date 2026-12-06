import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Renders exam Markdown; gaps written as {{n}} are shown as numbered blanks. */
export function ExamMarkdown({ children }: { children: string }) {
  const text = children.replace(/\{\{(\d+)\}\}/g, "`($1) ________`");
  return (
    <div className="prose-exam">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          code: ({ children }) => (
            <span className="mx-0.5 rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">{children}</span>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

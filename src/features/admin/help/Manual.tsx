import type { ReactNode } from "react";
import { AiMarkingStatusLine } from "./AiMarkingStatusLine";
import { HelpText } from "./HelpText";
import type { AiMarkingStatus } from "./ai-status";
import { AI_MARKING, BLOCKERS, FAQ, FLOW, GLOSSARY, PAGE_HELP, TASKS, type PageKey } from "./content";

/** The order PAGE_HELP is written in. */
const PAGE_ORDER = Object.keys(PAGE_HELP) as PageKey[];

const TOC = [
  ["flow", "一份卷子的全流程"],
  ["tasks", "我想……"],
  ["pages", "各页面说明"],
  ["ai-marking", "AI 预批"],
  ["glossary", "名词解释"],
  ["faq", "常见问题"],
] as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 flex flex-col gap-3">
      <h2 className="border-b border-slate-200 pb-1 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Steps({ items }: { items: readonly string[] }) {
  return (
    <ol className="list-decimal space-y-1.5 pl-5">
      {items.map((s, i) => (
        <li key={i}>
          <HelpText>{s}</HelpText>
        </li>
      ))}
    </ol>
  );
}

function Bullets({ items }: { items: readonly string[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5">
      {items.map((s, i) => (
        <li key={i}>
          <HelpText>{s}</HelpText>
        </li>
      ))}
    </ul>
  );
}

/** The full manual. Static text, except the status line, which the page computes at request time. */
export function Manual({ ai }: { ai: AiMarkingStatus }) {
  return (
    <>
      <header className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">使用说明</h1>
        <p className="text-sm text-slate-600">管理后台每个页面是做什么的、下一步点哪里、哪些操作会影响学生。每个页面标题下面也有一份简短的“这个页面怎么用”。</p>
        <nav aria-label="目录" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {TOC.map(([id, label]) => (
            <a key={id} href={`#${id}`} className="text-slate-700 underline">
              {label}
            </a>
          ))}
        </nav>
      </header>

      <Section id="flow" title="一份卷子的全流程">
        <ol className="flex flex-col gap-2">
          {FLOW.map((s, i) => (
            <li key={s.title} className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
              <p className="font-medium">
                {i + 1}. {s.title}
                <span className="ml-2 font-normal text-slate-500">
                  {s.who} · {s.where}
                </span>
              </p>
              <p className="mt-1 text-slate-800">
                <HelpText>{s.text}</HelpText>
              </p>
            </li>
          ))}
        </ol>
      </Section>

      <Section id="tasks" title="我想……">
        <div className="flex flex-col gap-5">
          {TASKS.map((t) => (
            <article key={t.id} id={`task-${t.id}`} className="scroll-mt-20 flex flex-col gap-2 text-sm">
              <h3 className="font-semibold">{t.title}</h3>
              <Steps items={t.steps} />
              {t.id === "cannot-publish" && (
                <dl className="flex flex-col divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                  {BLOCKERS.map((b) => (
                    <div key={b.shows} className="grid gap-1 px-3 py-2 sm:grid-cols-[14rem_1fr]">
                      <dt>
                        <code className="rounded bg-slate-100 px-1 text-xs">{b.shows}</code>
                      </dt>
                      <dd>
                        <HelpText>{b.meaning}</HelpText>
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              {t.notes && <Bullets items={t.notes} />}
            </article>
          ))}
        </div>
      </Section>

      <Section id="pages" title="各页面说明">
        <div className="flex flex-col gap-5">
          {PAGE_ORDER.map((key) => {
            const h = PAGE_HELP[key];
            return (
              <article key={key} id={`page-${key}`} className="scroll-mt-20 flex flex-col gap-2 text-sm">
                <h3 className="font-semibold">
                  {h.name} <code className="rounded bg-slate-100 px-1 text-xs font-normal">{h.route}</code>
                </h3>
                <p>
                  <HelpText>{h.does}</HelpText>
                </p>
                <Steps items={h.steps} />
                <p className="font-medium">注意</p>
                <Bullets items={h.notes} />
              </article>
            );
          })}
        </div>
      </Section>

      <Section id="ai-marking" title="AI 预批">
        <AiMarkingStatusLine status={ai} />
        <p className="text-sm">
          <HelpText>{AI_MARKING.what}</HelpText>
        </p>
        <div className="flex flex-col gap-2 text-sm">
          <h3 className="font-semibold">老师怎么用</h3>
          <Steps items={AI_MARKING.teacher} />
          <h3 className="mt-2 font-semibold">要知道的几件事</h3>
          <Bullets items={AI_MARKING.facts} />
        </div>
        <details id="ai-marking-enable" className="scroll-mt-20 rounded-lg border border-slate-200 bg-white text-sm">
          <summary className="cursor-pointer select-none px-4 py-2 font-medium">技术人员：怎么启用 / 关闭</summary>
          <div className="flex flex-col gap-3 border-t border-slate-200 px-4 py-3">
            <p>
              <HelpText>{AI_MARKING.requirement}</HelpText>
            </p>
            <h4 className="font-semibold">环境变量</h4>
            <table className="w-full text-left">
              <thead className="text-slate-600">
                <tr>
                  <th className="py-1 pr-3 font-medium">变量</th>
                  <th className="py-1 pr-3 font-medium whitespace-nowrap">是否必须</th>
                  <th className="py-1 font-medium">说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 align-top">
                {AI_MARKING.env.map((v) => (
                  <tr key={v.name}>
                    <td className="py-1.5 pr-3">
                      <code className="rounded bg-slate-100 px-1 text-xs">{v.name}</code>
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{v.required}</td>
                    <td className="py-1.5">
                      <HelpText>{v.text}</HelpText>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              <HelpText>{AI_MARKING.rule}</HelpText>
            </p>
            <h4 className="font-semibold">启用</h4>
            <Steps items={AI_MARKING.enableSteps} />
            <h4 className="font-semibold">怎么确认生效</h4>
            <Steps items={AI_MARKING.verify} />
            <h4 className="font-semibold">关闭</h4>
            <p>
              <HelpText>{AI_MARKING.disable}</HelpText>
            </p>
            <p className="text-slate-600">
              <HelpText>{AI_MARKING.more}</HelpText>
            </p>
          </div>
        </details>
      </Section>

      <Section id="glossary" title="名词解释">
        <dl className="flex flex-col divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white text-sm">
          {GLOSSARY.map((g) => (
            <div key={g.term} className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_1fr]">
              <dt className="font-medium">{g.term}</dt>
              <dd>
                <HelpText>{g.meaning}</HelpText>
              </dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section id="faq" title="常见问题">
        <dl className="flex flex-col gap-3 text-sm">
          {FAQ.map((f) => (
            <div key={f.q}>
              <dt className="font-medium">{f.q}</dt>
              <dd className="mt-0.5 text-slate-800">
                <HelpText>{f.a}</HelpText>
              </dd>
            </div>
          ))}
        </dl>
      </Section>
    </>
  );
}

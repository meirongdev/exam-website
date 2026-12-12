import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { requireAdmin } from "@/auth/admin";
import { publishBlockers } from "@/content/checks";
import { loadTest, type PartRow, type TestRow } from "@/content/repository";
import { loadStudyMaterialsForPaper, type PartStudyRow } from "@/content/study";
import { getDb } from "@/db";
import { parsePgId } from "@/lib/params";
import { AdminAudioPlayer } from "@/components/AdminAudioPlayer";
import { AssetImage, assetUrl } from "@/components/AssetImage";
import { ExamMarkdown } from "@/components/ExamMarkdown";
import { countStudyBlanks } from "@/schema/study";
import { PageHelp } from "@/features/admin/help/PageHelp";
import { ItemEditor } from "@/features/admin/ItemEditor";
import { PartEditor } from "@/features/admin/PartEditor";
import { PublishPanel, type Blocker } from "@/features/admin/PublishPanel";
import type { PaperKind } from "@/schema/content";

export const metadata: Metadata = { title: "审核试卷" };

const PAPER_LABEL: Record<PaperKind, string> = { reading_writing: "Reading & Writing", listening: "Listening" };

function choiceKeys(part: PartRow, item: PartRow["items"][number]): string[] {
  const p = item.prompt;
  if (p.type === "mcq" || p.type === "cloze_select" || p.type === "mcq_image") return p.options.map((o) => o.key);
  if (p.type === "matching" && part.stimulus.kind === "options") return part.stimulus.options.map((o) => o.key);
  return [];
}

function Stimulus({ part }: { part: PartRow }) {
  const s = part.stimulus;
  if (s.kind === "none") return null;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
      {s.kind === "text" && (
        <>
          {s.title && <h3 className="mb-2 text-center font-semibold">{s.title}</h3>}
          <ExamMarkdown>{s.body}</ExamMarkdown>
        </>
      )}
      {s.kind === "texts" &&
        s.texts.map((t) => (
          <section key={t.key} className="mb-3">
            <h3 className="font-semibold">
              {t.key} · {t.title}
            </h3>
            <ExamMarkdown>{t.body}</ExamMarkdown>
          </section>
        ))}
      {s.kind === "options" && (
        <div>
          <p className="mb-1 font-semibold">{s.rightHeading ?? "选项"}</p>
          <ul className="grid grid-cols-2 gap-1">
            {s.options.map((o) => (
              <li key={o.key}>
                <span className="font-semibold">{o.key}</span> {o.text}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function PartSection({ test, part, locked, study }: { test: TestRow; part: PartRow; locked: boolean; study?: PartStudyRow }) {
  const pages = test.pages.filter((p) => part.sourcePages.includes(p.page));
  return (
    <section id={`part-${part.id}`} className="grid gap-6 border-t border-slate-200 pt-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <aside className="flex flex-col gap-3 lg:sticky lg:top-28 lg:max-h-[calc(100vh-8rem)] lg:self-start lg:overflow-auto">
        <p className="text-xs text-slate-500">原卷 · 第 {part.sourcePages.join("、")} 页</p>
        {pages.map((p) => (
          <AssetImage key={p.page} path={p.path} alt={`原卷第 ${p.page} 页`} className="w-full rounded border border-slate-200 bg-white" />
        ))}
      </aside>
      <div className="flex flex-col gap-4">
        <header>
          <h2 className="text-lg font-semibold">Part {part.number}</h2>
          <p className="text-sm text-slate-600">{part.instructions}</p>
          {part.context && <p className="mt-1 text-sm italic text-slate-600">{part.context}</p>}
          {part.example && (
            <p className="mt-1 text-sm text-slate-600">
              例题：{part.example.text} → <strong>{part.example.answer}</strong>
            </p>
          )}
          {test.papers.some((pp) => pp.kind === "listening" && pp.parts.some((x) => x.id === part.id)) &&
            (part.audioAsset ? (
              <div className="mt-2 flex flex-col gap-1">
                <p className="text-sm text-slate-600">
                  听力录音 · 考试模式可播 {part.audioPlays} 次 · <code className="text-xs">{part.audioAsset.split("/").pop()}</code>
                </p>
                <AdminAudioPlayer src={assetUrl(part.audioAsset)} />
              </div>
            ) : (
              <p className="mt-1 text-sm text-red-700">未关联音频（听力发布前需要）</p>
            ))}
          {study && (
            <details className="mt-2 rounded-lg border border-slate-200 bg-white text-sm">
              <summary className="cursor-pointer px-3 py-2 font-medium text-slate-700 hover:bg-slate-50">
                精听资料 · {countStudyBlanks(study.scriptBlocks)} 个听写空 · {study.vocabulary.length} 个重点词
              </summary>
              <div className="flex flex-col gap-3 border-t border-slate-200 p-3">
                <div className="flex flex-col gap-2 text-xs leading-6 text-slate-800">
                  {study.scriptBlocks.map((b, bi) => (
                    <div key={bi} className="flex flex-col gap-1">
                      {b.label && <p className="font-semibold text-slate-900">{b.label}</p>}
                      {b.turns.map((turn, ti) => (
                        <p key={ti}>
                          <strong className="mr-1">{turn.speaker}:</strong>
                          {turn.segments.map((seg, si) =>
                            seg.kind === "text" ? (
                              <span key={si}>{seg.text}</span>
                            ) : (
                              <mark key={si} className="mx-0.5 rounded bg-amber-100 px-1 underline">
                                {seg.answer}
                              </mark>
                            ),
                          )}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
                {study.vocabulary.length > 0 && (
                  <div className="border-t border-slate-100 pt-2">
                    <p className="mb-1 text-xs font-semibold text-slate-700">重点词汇</p>
                    <ul className="grid gap-1 text-xs sm:grid-cols-2">
                      {study.vocabulary.map((v, i) => (
                        <li key={i} className="text-slate-700">
                          <span className="font-medium text-slate-900">{v.term}</span> — {v.translation}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </details>
          )}
        </header>
        <Stimulus part={part} />
        <PartEditor part={part} locked={locked} />
        {part.items.map((item) => (
          <ItemEditor key={item.id} item={item} choiceKeys={choiceKeys(part, item)} locked={locked} />
        ))}
      </div>
    </section>
  );
}

async function Editor({ params, searchParams }: Pick<PageProps<"/admin/tests/[id]">, "params" | "searchParams">) {
  await requireAdmin();
  const { id } = await params;
  const testId = parsePgId(id);
  if (testId == null) notFound();
  const sp = await searchParams;
  const db = await getDb();
  const test = await loadTest(db, testId);
  if (!test) notFound();

  const kind: PaperKind = sp.paper === "listening" ? "listening" : "reading_writing";
  const paper = test.papers.find((p) => p.kind === kind) ?? test.papers[0];
  const locked = paper.status === "published";
  const studyMap = paper.kind === "listening" ? await loadStudyMaterialsForPaper(db, paper.id) : new Map<number, PartStudyRow>();

  const itemIdOf = (part?: number, number?: number) =>
    paper.parts.find((p) => p.number === part)?.items.find((i) => i.number === number)?.id ?? null;
  const blockers: Blocker[] = publishBlockers(paper).map((b) => ({
    itemId: itemIdOf(b.part, b.item),
    label: `Part ${b.part ?? "-"}${b.item ? ` 第 ${b.item} 题` : ""}`,
    message: b.message,
  }));
  const all = paper.parts.flatMap((p) => p.items).filter((i) => i.prompt.type !== "writing");
  const stats = {
    items: all.length,
    confirmed: all.filter((i) => i.answer && i.answerSource !== "ai_suggested").length,
    pending: all.filter((i) => i.answer && i.answerSource === "ai_suggested").length,
    missing: all.filter((i) => !i.answer).length,
  };

  return (
    <>
      <div className="sticky top-[49px] z-10 -mx-6 flex flex-col gap-3 border-b border-slate-200 bg-slate-50/95 px-6 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">{test.title}</h1>
          <nav className="flex gap-1">
            {test.papers.map((p) => (
              <Link
                key={p.id}
                href={`/admin/tests/${test.id}?paper=${p.kind}`}
                className={`rounded-md px-3 py-1 text-sm ${p.id === paper.id ? "bg-slate-900 text-white" : "bg-white text-slate-700 hover:bg-slate-100"}`}
              >
                {PAPER_LABEL[p.kind]}
              </Link>
            ))}
          </nav>
          {paper.status === "published" && (
            <Link href={`/admin/papers/${paper.id}/results`} className="rounded-md border border-slate-300 bg-white px-3 py-1 text-sm text-slate-700 hover:bg-slate-100">
              查看成绩
            </Link>
          )}
          <nav className="flex flex-wrap gap-1 text-sm">
            {paper.parts.map((p) => (
              <a key={p.id} href={`#part-${p.id}`} className="rounded px-2 py-0.5 text-slate-600 hover:bg-white">
                P{p.number}
              </a>
            ))}
          </nav>
        </div>
        <PublishPanel paperId={paper.id} status={paper.status} blockers={blockers} stats={stats} />
        {locked && <p className="text-sm text-slate-600">已发布的试卷为只读；如需修改请先取消发布。</p>}
      </div>
      <div className="pt-4">
        <PageHelp page="review" />
      </div>
      <div className="flex flex-col gap-8 pt-6">
        {paper.parts.map((part) => (
          <PartSection key={part.id} test={test} part={part} locked={locked} study={studyMap.get(part.id)} />
        ))}
      </div>
    </>
  );
}

export default function TestEditorPage(props: PageProps<"/admin/tests/[id]">) {
  return (
    <main className="w-full px-6 pb-24">
      <Suspense fallback={<p className="p-6 text-slate-500">加载中…</p>}>
        <Editor params={props.params} searchParams={props.searchParams} />
      </Suspense>
    </main>
  );
}

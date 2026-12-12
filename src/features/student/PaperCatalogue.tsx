"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { PaperListing } from "@/attempts/types";
import type { PaperKind } from "@/schema/content";
import { t } from "./copy";

type Shelf = "all" | "exam_set" | "ket-listening-book";
type KindFilter = "all" | PaperKind;

/**
 * Student paper catalogue with shelf tabs (全部 / 完整套题 / 听力专项) and paper-kind filter.
 * Keeps tabs on a single horizontal row with aria-selected + underline indicator.
 */
export function PaperCatalogue({ papers }: { papers: PaperListing[] }) {
  const [shelf, setShelf] = useState<Shelf>("all");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");

  const hasListeningBook = useMemo(() => papers.some((p) => p.studyCollection === "ket-listening-book"), [papers]);
  const fullExamTestIds = useMemo(() => {
    const ids = new Set<number>();
    for (const p of papers) {
      if (p.kind === "reading_writing" || p.studyCollection === null) ids.add(p.testId);
    }
    return ids;
  }, [papers]);

  const visible = useMemo(() => {
    let list = papers;
    if (shelf === "exam_set") {
      list = list.filter((p) => fullExamTestIds.has(p.testId));
    } else if (shelf === "ket-listening-book") {
      list = list
        .filter((p) => p.studyCollection === "ket-listening-book" && p.kind === "listening")
        .toSorted((a, b) => (a.studyOrder ?? 9999) - (b.studyOrder ?? 9999));
    }
    if (shelf !== "ket-listening-book" && kindFilter !== "all") {
      list = list.filter((p) => p.kind === kindFilter);
    }
    return list;
  }, [papers, shelf, kindFilter, fullExamTestIds]);

  const shelves: { id: Shelf; label: string; count: number }[] = [
    { id: "all", label: "全部", count: papers.length },
    { id: "exam_set", label: "完整套题", count: papers.filter((p) => fullExamTestIds.has(p.testId)).length },
    ...(hasListeningBook
      ? [
          {
            id: "ket-listening-book" as const,
            label: "听力专项 · 满分一本通",
            count: papers.filter((p) => p.studyCollection === "ket-listening-book" && p.kind === "listening").length,
          },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200" role="tablist" aria-label="试卷分类">
          {shelves.map((s) => {
            const active = s.id === shelf;
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setShelf(s.id)}
                className={`relative shrink-0 px-3 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "text-slate-950 after:absolute after:inset-x-0 after:bottom-0 after:border-b-[3px] after:border-slate-900"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                {s.label}
                <span className="ml-1 text-xs text-slate-400 tabular-nums">{s.count}</span>
              </button>
            );
          })}
        </div>

        {shelf !== "ket-listening-book" && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label="按科目筛选">
            {(
              [
                ["all", "全部科目"],
                ["reading_writing", "Reading & Writing"],
                ["listening", "Listening"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={kindFilter === k}
                onClick={() => setKindFilter(k)}
                className={`rounded-full border px-3 py-1 transition-colors ${
                  kindFilter === k
                    ? "border-slate-900 bg-slate-900 font-medium text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-slate-500">当前分类下还没有试卷。</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {visible.map((p) => (
            <li key={p.paperId}>
              <Link
                href={`/papers/${p.paperId}`}
                className="flex h-full flex-col gap-1 rounded-lg border border-slate-200 bg-white p-4 hover:border-slate-400"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  {shelf === "ket-listening-book" && p.studyLabel && (
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-800">{p.studyLabel}</span>
                  )}
                  <span className="font-semibold text-slate-900">{p.testTitle}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-sm text-slate-600">
                  <span>
                    {t.paperKind[p.kind]} · {p.itemCount} 题 · {p.durationMin} 分钟
                  </span>
                  {p.studyPartCount > 0 && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-xs font-medium text-emerald-800">含精听</span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
                  {p.inProgressAttemptId ? (
                    <span className="text-amber-800">有未完成的作答</span>
                  ) : p.best ? (
                    <span className="text-slate-700">
                      最好成绩 {p.best.score}/{p.best.max} · 已完成 {p.attempts} 次
                    </span>
                  ) : (
                    <span className="text-slate-500">尚未练习</span>
                  )}
                  {p.studyPartCount > 0 && (
                    <span className="text-xs text-slate-500">
                      精听 {p.dictationDoneParts}/{p.studyPartCount} Part
                    </span>
                  )}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import type { ResultStudyPart } from "@/attempts/types";
import { assetUrl } from "@/components/AssetImage";
import { AudioSpeedBar } from "@/components/AudioSpeedBar";
import type { StudyBlock, VocabEntry } from "@/schema/study";
import { applyPlaybackRate, DEFAULT_PLAYBACK_RATE, readPlaybackRate, writePlaybackRate, type PlaybackRate } from "./audio-rate";
import { t } from "./copy";
import { browserStorage } from "./pending";

type MaskMode = "none" | "zh" | "en";

/**
 * Section 3 review view: full English audioscript (with Section 2 target words highlighted &
 * underlined) plus the two-column important vocabulary table with click-to-reveal self-testing.
 */
export function StudyReviewPanel({
  blocks,
  vocabulary,
  onPlaySegment,
}: {
  blocks: StudyBlock[];
  vocabulary: VocabEntry[];
  onPlaySegment?: (startSec: number, endSec: number | null) => void;
}) {
  const [mask, setMask] = useState<MaskMode>("none");
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});

  const switchMask = (next: MaskMode) => {
    setMask(next);
    setRevealed({});
  };

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4">
        <h3 className="font-semibold text-slate-900">完整听力原文（高亮词为精听重点）</h3>
        <div className="flex flex-col gap-4">
          {blocks.map((block, bi) => (
            <div key={bi} className="flex flex-col gap-2 border-b border-slate-100 pb-3 last:border-b-0 last:pb-0">
              {(block.label || (onPlaySegment && block.startSec != null)) && (
                <div className="flex flex-wrap items-center gap-2">
                  {block.label && <span className="text-sm font-semibold text-slate-800">{block.label}</span>}
                  {onPlaySegment && block.startSec != null && (
                    <button
                      type="button"
                      onClick={() => onPlaySegment(block.startSec!, block.endSec)}
                      className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100"
                    >
                      ▶ {t.playSegment}
                    </button>
                  )}
                </div>
              )}
              <div className="flex flex-col gap-1.5 text-sm leading-7 text-slate-800">
                {block.turns.map((turn, ti) => (
                  <p key={ti}>
                    <strong className="mr-1.5 font-semibold text-slate-900">{turn.speaker}:</strong>
                    {turn.segments.map((seg, si) =>
                      seg.kind === "text" ? (
                        <span key={si}>{seg.text}</span>
                      ) : (
                        <mark
                          key={si}
                          className="mx-0.5 rounded bg-amber-100 px-1 py-0.5 font-medium text-amber-950 underline decoration-amber-600 underline-offset-2"
                        >
                          {seg.answer}
                        </mark>
                      ),
                    )}
                  </p>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {vocabulary.length > 0 && (
        <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-900">
              {t.vocabHeading}（{vocabulary.length}）
            </h3>
            <div className="flex items-center gap-1 text-xs" role="group" aria-label="词汇自测遮罩">
              {(
                [
                  ["none", t.vocabShowAll],
                  ["zh", t.vocabHideZh],
                  ["en", t.vocabHideEn],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mask === m}
                  onClick={() => switchMask(m)}
                  className={`rounded border px-2 py-1 ${
                    mask === m ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {mask !== "none" && <p className="text-xs text-slate-500">点击任意遮住的词条可显示核对。</p>}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="py-1.5 pr-3 font-medium">英文</th>
                  <th className="py-1.5 font-medium">中文释义</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vocabulary.map((v, i) => {
                  const show = !!revealed[i];
                  const toggle = () => setRevealed((r) => ({ ...r, [i]: !r[i] }));
                  return (
                    <tr key={`${v.term}-${i}`}>
                      <td className="py-2 pr-3 font-medium text-slate-900">
                        {mask === "en" && !show ? (
                          <button type="button" onClick={toggle} className="rounded bg-slate-200 px-3 py-0.5 text-xs text-slate-600 hover:bg-slate-300">
                            点此查看英文
                          </button>
                        ) : (
                          <span>{v.term}</span>
                        )}
                      </td>
                      <td className="py-2 text-slate-700">
                        {mask === "zh" && !show ? (
                          <button type="button" onClick={toggle} className="rounded bg-slate-200 px-3 py-0.5 text-xs text-slate-600 hover:bg-slate-300">
                            点此查看中文
                          </button>
                        ) : (
                          <span>{v.translation}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Post-submit collapsible study review mounted on `/attempts/[attemptId]/result`. Each Part has
 * its own audio player with speed & segment jump, transcript, and vocabulary table.
 */
export function ResultStudySection({ studyParts }: { studyParts: ResultStudyPart[] }) {
  if (studyParts.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-semibold">听力原文与重点词汇</h2>
      {studyParts.map((part) => (
        <ResultStudyPartCard key={part.partId} part={part} />
      ))}
    </section>
  );
}

function ResultStudyPartCard({ part }: { part: ResultStudyPart }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopAtRef = useRef<number | null>(null);
  const [rate, setRate] = useState<PlaybackRate>(DEFAULT_PLAYBACK_RATE);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read localStorage after mount
    setRate(readPlaybackRate(browserStorage()));
  }, []);

  useEffect(() => {
    applyPlaybackRate(audioRef.current, rate);
  }, [rate]);

  const changeRate = (next: PlaybackRate) => {
    setRate(next);
    writePlaybackRate(browserStorage(), next);
    applyPlaybackRate(audioRef.current, next);
  };

  const seekDelta = (seconds: number) => {
    const el = audioRef.current;
    if (!el) return;
    stopAtRef.current = null;
    const max = Number.isFinite(el.duration) ? el.duration : Infinity;
    el.currentTime = Math.min(max, Math.max(0, el.currentTime + seconds));
  };

  const playSegment = (startSec: number, endSec: number | null) => {
    const el = audioRef.current;
    if (!el) return;
    stopAtRef.current = endSec;
    el.currentTime = startSec;
    applyPlaybackRate(el, rate);
    void el.play().catch(() => {});
  };

  return (
    <details className="rounded-lg border border-slate-200 bg-white">
      <summary className="cursor-pointer px-4 py-3 font-medium text-slate-900 hover:bg-slate-50">
        Part {part.number} · 原文与重点词（{part.vocabulary.length} 词）
      </summary>
      <div className="flex flex-col gap-4 border-t border-slate-200 p-4">
        {part.audioAsset && (
          <div className="flex flex-col gap-2">
            <audio
              ref={audioRef}
              controls
              preload="none"
              src={assetUrl(part.audioAsset)}
              onLoadedMetadata={(e) => applyPlaybackRate(e.currentTarget, rate)}
              onPlay={(e) => applyPlaybackRate(e.currentTarget, rate)}
              onTimeUpdate={(e) => {
                if (stopAtRef.current != null && e.currentTarget.currentTime >= stopAtRef.current) {
                  stopAtRef.current = null;
                  e.currentTarget.pause();
                }
              }}
              className="w-full"
            />
            <AudioSpeedBar rate={rate} onChange={changeRate} onSeekDelta={seekDelta} />
          </div>
        )}
        <StudyReviewPanel
          blocks={part.scriptBlocks}
          vocabulary={part.vocabulary}
          onPlaySegment={part.audioAsset ? playSegment : undefined}
        />
      </div>
    </details>
  );
}

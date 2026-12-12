"use client";

import { formatPlaybackRate, PLAYBACK_RATES, type PlaybackRate } from "@/features/student/audio-rate";
import { t } from "@/features/student/copy";

/**
 * Compact mobile-first playback speed selector (and optional ±5s seek buttons for non-exam modes).
 * Uses explicit buttons so iOS Safari and mobile browsers—whose native <audio controls> lack speed
 * menus—always have one-tap speed adjustment.
 */
export function AudioSpeedBar({
  rate,
  onChange,
  onSeekDelta,
}: {
  rate: PlaybackRate;
  onChange: (rate: PlaybackRate) => void;
  onSeekDelta?: (seconds: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      {onSeekDelta && (
        <div className="mr-1 flex items-center gap-1" role="group" aria-label="快退或快进">
          <button
            type="button"
            onClick={() => onSeekDelta(-5)}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-700 hover:bg-slate-100"
          >
            -5秒
          </button>
          <button
            type="button"
            onClick={() => onSeekDelta(5)}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-700 hover:bg-slate-100"
          >
            +5秒
          </button>
        </div>
      )}
      <span className="text-slate-500">{t.audioSpeed}</span>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="播放速度">
        {PLAYBACK_RATES.map((r) => {
          const active = r === rate;
          return (
            <button
              key={r}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(r)}
              className={`rounded border px-2 py-1 tabular-nums transition-colors ${
                active
                  ? "border-slate-900 bg-slate-900 font-semibold text-white underline decoration-2 underline-offset-2"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              {formatPlaybackRate(r)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

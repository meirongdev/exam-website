"use client";

import { useEffect, useRef, useState } from "react";
import { AudioSpeedBar } from "./AudioSpeedBar";
import { applyPlaybackRate, DEFAULT_PLAYBACK_RATE, readPlaybackRate, writePlaybackRate, type PlaybackRate } from "@/features/student/audio-rate";
import { browserStorage } from "@/features/student/pending";

/** Native <audio controls> paired with explicit speed & ±5s controls for admin audit playback. */
export function AdminAudioPlayer({ src }: { src: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [rate, setRate] = useState<PlaybackRate>(DEFAULT_PLAYBACK_RATE);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read browser localStorage after mount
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
    const max = Number.isFinite(el.duration) ? el.duration : Infinity;
    el.currentTime = Math.min(max, Math.max(0, el.currentTime + seconds));
  };

  return (
    <div className="flex max-w-md flex-col gap-1.5">
      <audio
        ref={audioRef}
        controls
        preload="none"
        src={src}
        onLoadedMetadata={(e) => applyPlaybackRate(e.currentTarget, rate)}
        onPlay={(e) => applyPlaybackRate(e.currentTarget, rate)}
        className="w-full"
      />
      <AudioSpeedBar rate={rate} onChange={changeRate} onSeekDelta={seekDelta} />
    </div>
  );
}

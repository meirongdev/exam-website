"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { StudentPart } from "@/attempts/view";
import { assetUrl } from "@/components/AssetImage";
import { readPlaysUsed, recordPlayFinished } from "./audio-plays";
import { t } from "./copy";
import { browserStorage } from "./pending";

type Status = "idle" | "starting" | "playing" | "error";

/**
 * The recordings of a listening paper, one player per Part, all kept mounted: only the current Part's
 * is shown. That is what lets a recording keep playing while the student looks at another Part's
 * questions, as in the real exam, and keeps each Part's play count when they come back. Starting one
 * recording pauses any other.
 *
 * Exam: one button, no progress bar, no pause; `plays` plays per Part, and a play counts when
 * the recording ends. Practice: the browser's own controls, unlimited.
 */
export function ListeningAudio({ parts, currentId, attemptId, mode }: { parts: StudentPart[]; currentId: number; attemptId: number; mode: "exam" | "practice" }) {
  const elements = useRef(new Map<number, HTMLAudioElement>());
  const register = useCallback((partId: number) => (el: HTMLAudioElement | null) => {
    if (el) elements.current.set(partId, el);
    else elements.current.delete(partId);
  }, []);
  const pauseOthers = useCallback((partId: number) => {
    for (const [id, el] of elements.current) if (id !== partId && !el.paused) el.pause();
  }, []);

  const current = parts.find((p) => p.id === currentId);
  return (
    <div className="mt-2">
      {parts
        .filter((p) => p.audioAsset)
        .map((p) => (
          <div key={p.id} hidden={p.id !== currentId}>
            {mode === "exam" ? (
              <ExamAudio src={assetUrl(p.audioAsset!)} partId={p.id} attemptId={attemptId} plays={p.audioPlays} visible={p.id === currentId} audioRef={register(p.id)} onStart={() => pauseOthers(p.id)} />
            ) : (
              <audio ref={register(p.id)} controls preload={p.id === currentId ? "auto" : "none"} src={assetUrl(p.audioAsset!)} onPlay={() => pauseOthers(p.id)} className="w-full" />
            )}
          </div>
        ))}
      {current && !current.audioAsset && <p className="text-sm text-slate-500">{t.noAudio}</p>}
    </div>
  );
}

function ExamAudio({
  src,
  partId,
  attemptId,
  plays,
  visible,
  audioRef,
  onStart,
}: {
  src: string;
  partId: number;
  attemptId: number;
  plays: number;
  visible: boolean;
  audioRef: (el: HTMLAudioElement | null) => void;
  onStart: () => void;
}) {
  const el = useRef<HTMLAudioElement | null>(null);
  const [used, setUsed] = useState(0);
  const [status, setStatus] = useState<Status>("idle");

  // localStorage exists only in the browser, so the count is read after mount (never during server render).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- same reason as the restored answers in Player
    setUsed(readPlaysUsed(browserStorage(), attemptId, partId));
  }, [attemptId, partId]);

  const left = Math.max(0, plays - used);

  const start = () => {
    const audio = el.current;
    if (!audio || left <= 0 || status === "starting" || status === "playing") return;
    onStart();
    setStatus("starting");
    audio.currentTime = 0;
    // play() rejects when the browser refuses or the file cannot load. Nothing has been used up then.
    audio.play().then(
      () => setStatus("playing"),
      () => setStatus("error"),
    );
  };

  return (
    <div className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-white p-3">
      <audio
        ref={(node) => {
          el.current = node;
          audioRef(node);
        }}
        src={src}
        preload={visible ? "auto" : "none"}
        onEnded={() => {
          setUsed(recordPlayFinished(browserStorage(), attemptId, partId));
          setStatus("idle");
        }}
        // A phone call or another app takes the audio: pause fires without `ended`. Not counted.
        onPause={(e) => {
          if (!e.currentTarget.ended) setStatus((s) => (s === "playing" || s === "starting" ? "idle" : s));
        }}
        onError={() => setStatus("error")}
      />
      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={status === "starting" || status === "playing" || left <= 0}
          onClick={start}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
        >
          ▶ {left <= 0 ? t.audioDone : status === "playing" || status === "starting" ? t.audioPlaying : t.playAudio(left)}
        </button>
      </div>
      {status === "error" && (
        <p role="alert" className="text-sm text-red-700">
          {t.audioError}
        </p>
      )}
    </div>
  );
}

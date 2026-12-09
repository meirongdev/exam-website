"use client";

import { useEffect, useRef, useState } from "react";
import { t } from "./copy";

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function warningLevel(remaining: number): 0 | 1 | 2 {
  if (remaining <= 60_000) return 2;
  if (remaining <= 5 * 60_000) return 1;
  return 0;
}

/**
 * Isolated exam countdown clock. Holding the 1 Hz tick state here keeps the
 * rest of the player (passage Markdown, question inputs, navigator) from
 * re-rendering every second.
 */
export function ExamTimer({
  deadline,
  serverNow,
  onExpire,
}: {
  deadline: number;
  serverNow: number;
  onExpire: () => void;
}) {
  const skew = useRef(0);
  const onExpireRef = useRef(onExpire);
  const autoSubmitted = useRef(false);
  const announced = useRef(0);
  const [remaining, setRemaining] = useState<number>(() => deadline - serverNow);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    skew.current = serverNow - Date.now();
  }, [serverNow]);

  useEffect(() => {
    const id = setInterval(() => {
      const left = deadline - (Date.now() + skew.current);
      setRemaining(left);
      const warn = warningLevel(left);
      const minutesLeft = Math.ceil(left / 60_000);
      if (warn > announced.current && minutesLeft > 0) {
        announced.current = warn;
        setAnnouncement(t.minutesLeft(warn === 2 ? 1 : 5));
      }
      if (left <= 0 && !autoSubmitted.current) {
        autoSubmitted.current = true;
        onExpireRef.current();
      }
    }, 1000);
    return () => clearInterval(id);
  }, [deadline]);

  const warnLevel = warningLevel(remaining);
  return (
    <>
      <span
        role="timer"
        aria-label={t.timeLeft}
        className={`rounded-sm px-2 py-0.5 font-mono text-base tabular-nums ${
          warnLevel === 2 ? "animate-pulse bg-red-600 text-white" : warnLevel === 1 ? "bg-amber-400 text-amber-950" : "bg-white/10"
        }`}
      >
        ⏱ {formatClock(remaining)}
      </span>
      <span className="sr-only" role="status" aria-live="assertive">
        {announcement}
      </span>
    </>
  );
}

/** Lightweight clock shown inside the submit-overview dialog while it is open. */
export function ReviewClock({ deadline, serverNow }: { deadline: number; serverNow: number }) {
  const skew = useRef(0);
  const [remaining, setRemaining] = useState<number>(() => deadline - serverNow);

  useEffect(() => {
    skew.current = serverNow - Date.now();
    const tick = () => setRemaining(deadline - (Date.now() + skew.current));
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [deadline, serverNow]);

  return <span className="ml-auto rounded-sm bg-white/10 px-2 py-0.5 font-mono tabular-nums">⏱ {formatClock(remaining)}</span>;
}

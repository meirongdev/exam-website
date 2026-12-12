import type { StorageLike } from "./pending";

/**
 * Shared playback-rate preference for listening audio across all modes (practice, exam, dictation,
 * review). Kept in localStorage so a student's chosen speed persists across Parts and sessions.
 */

export const PLAYBACK_RATES = [0.75, 0.85, 1, 1.15, 1.25, 1.5] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];
export const DEFAULT_PLAYBACK_RATE: PlaybackRate = 1;

const STORAGE_KEY = "exam:audio:rate";

export function isPlaybackRate(n: number): n is PlaybackRate {
  return (PLAYBACK_RATES as readonly number[]).includes(n);
}

export function readPlaybackRate(storage: StorageLike | null): PlaybackRate {
  if (!storage) return DEFAULT_PLAYBACK_RATE;
  try {
    const n = Number(storage.getItem(STORAGE_KEY));
    return isPlaybackRate(n) ? n : DEFAULT_PLAYBACK_RATE;
  } catch {
    return DEFAULT_PLAYBACK_RATE;
  }
}

export function writePlaybackRate(storage: StorageLike | null, rate: PlaybackRate): void {
  try {
    storage?.setItem(STORAGE_KEY, String(rate));
  } catch {
    // Blocked or full storage: keep rate in React state only.
  }
}

export function formatPlaybackRate(rate: number): string {
  return `${rate}x`;
}

/** Applies rate and pitch-preservation safely to an HTMLAudioElement (including WebKit/Safari). */
export function applyPlaybackRate(el: HTMLAudioElement | null, rate: PlaybackRate): void {
  if (!el) return;
  el.defaultPlaybackRate = rate;
  el.playbackRate = rate;
  const media = el as HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean };
  if ("preservesPitch" in media) media.preservesPitch = true;
  if ("webkitPreservesPitch" in media) media.webkitPreservesPitch = true;
  if ("mozPreservesPitch" in media) media.mozPreservesPitch = true;
}

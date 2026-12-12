import { describe, expect, it } from "vitest";
import { DEFAULT_PLAYBACK_RATE, formatPlaybackRate, PLAYBACK_RATES, readPlaybackRate, writePlaybackRate } from "./audio-rate";
import type { StorageLike } from "./pending";

function memStorage(): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

describe("audio playback rate storage", () => {
  it("defaults to 1x when empty, invalid, or storage is unavailable", () => {
    expect(readPlaybackRate(null)).toBe(DEFAULT_PLAYBACK_RATE);
    const s = memStorage();
    expect(readPlaybackRate(s)).toBe(1);
    s.setItem("exam:audio:rate", "3.5");
    expect(readPlaybackRate(s)).toBe(1);
    s.setItem("exam:audio:rate", "not-a-number");
    expect(readPlaybackRate(s)).toBe(1);
  });

  it("persists every valid playback rate preset", () => {
    const s = memStorage();
    for (const r of PLAYBACK_RATES) {
      writePlaybackRate(s, r);
      expect(readPlaybackRate(s)).toBe(r);
      expect(formatPlaybackRate(r)).toBe(`${r}x`);
    }
  });

  it("tolerates throwing storage", () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readPlaybackRate(broken)).toBe(1);
    expect(() => writePlaybackRate(broken, 1.25)).not.toThrow();
  });
});

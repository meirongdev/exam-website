import { describe, expect, it } from "vitest";
import { applyGain, assemble, gainToTarget, rmsDb, SAMPLE_RATE, secondsOf, trimSilence } from "./timeline";

/** A sine wave of `seconds` at a peak of `peak` (0–1). */
function tone(sec: number, peak = 0.5, hz = 440): Int16Array {
  const out = new Int16Array(Math.round(sec * SAMPLE_RATE));
  for (let i = 0; i < out.length; i++) out[i] = Math.round(peak * 32767 * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE));
  return out;
}
const quiet = (sec: number) => new Int16Array(Math.round(sec * SAMPLE_RATE));
const join = (...parts: Int16Array[]) => Int16Array.from(parts.flatMap((p) => [...p]));

describe("rmsDb", () => {
  it("is about -3 dB below the peak for a sine, and -Infinity for silence", () => {
    expect(rmsDb(tone(0.1, 1))).toBeCloseTo(-3.01, 1);
    expect(rmsDb(tone(0.1, 0.5))).toBeCloseTo(-9.03, 1);
    expect(rmsDb(quiet(0.1))).toBe(-Infinity);
    expect(rmsDb(new Int16Array(0))).toBe(-Infinity);
  });
});

describe("trimSilence", () => {
  it("cuts the quiet at both ends but keeps a little around the sound", () => {
    const clip = join(quiet(0.4), tone(0.5), quiet(0.3));
    const out = trimSilence(clip, { padMs: 60 });
    expect(secondsOf(out)).toBeCloseTo(0.5 + 0.12, 1);
    expect(Math.abs(out[0])).toBeLessThan(10); // starts in the quiet pad
  });

  it("keeps a clip that has no silence as it is, and does not pad beyond its ends", () => {
    const clip = tone(0.3);
    expect(trimSilence(clip).length).toBe(clip.length);
  });

  it("returns nothing for a clip that is only silence", () => {
    expect(trimSilence(quiet(1)).length).toBe(0);
  });
});

describe("gain", () => {
  it("brings a clip to the target level, within a limit", () => {
    const soft = tone(0.2, 0.1); // about -23 dB
    const db = gainToTarget(soft, -20);
    expect(db).toBeCloseTo(-20 - rmsDb(soft), 5);
    expect(rmsDb(applyGain(soft, db))).toBeCloseTo(-20, 1);
    expect(gainToTarget(tone(0.2, 0.01), -20, 9)).toBe(9); // would need far more than 9 dB
    expect(gainToTarget(quiet(0.2), -20)).toBe(0);
  });

  it("clips at the 16-bit limits instead of wrapping", () => {
    const loud = Int16Array.from([30000, -30000, 100]);
    expect([...applyGain(loud, 12)]).toEqual([32767, -32768, 398]);
  });
});

describe("assemble", () => {
  it("lays clips and silences end to end and reports where each starts and ends", () => {
    const a = tone(0.5);
    const b = tone(0.25);
    const { samples, spans } = assemble([
      { kind: "clip", samples: a, tag: "one", role: "narrator" },
      { kind: "silence", seconds: 1, tag: "pause" },
      { kind: "clip", samples: b, tag: "two", role: "f1" },
    ]);
    expect(secondsOf(samples)).toBeCloseTo(1.75, 5);
    expect(spans).toEqual([
      { tag: "one", role: "narrator", start: 0, end: 0.5 },
      { tag: "pause", role: null, start: 0.5, end: 1.5 },
      { tag: "two", role: "f1", start: 1.5, end: 1.75 },
    ]);
    expect([...samples.slice(0, 5)]).toEqual([...a.slice(0, 5)]);
    expect(samples.slice(Math.round(0.6 * SAMPLE_RATE), Math.round(0.6 * SAMPLE_RATE) + 100).every((x) => x === 0)).toBe(true);
    expect([...samples.slice(Math.round(1.5 * SAMPLE_RATE), Math.round(1.5 * SAMPLE_RATE) + 5)]).toEqual([...b.slice(0, 5)]);
  });

  it("handles nothing at all", () => {
    expect(assemble([])).toEqual({ samples: new Int16Array(0), spans: [] });
  });
});

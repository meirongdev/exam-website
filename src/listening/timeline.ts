/**
 * Building one Part's audio from its clips on a timeline of raw samples (16-bit, mono). Doing this
 * on PCM rather than on mp3 files keeps the timing exact (every cue's start and end is known, and
 * tested) and avoids the decoder warnings that come from gluing encoded files together. Pure
 * functions; decoding the clips and encoding the result is ffmpeg's job (scripts/listening/ffmpeg.ts).
 */

export const SAMPLE_RATE = 24_000;

const seconds = (n: number) => n / SAMPLE_RATE;
export const secondsOf = (samples: Int16Array): number => seconds(samples.length);

/** Level of a clip in dB relative to full scale (RMS). Silence is -Infinity. */
export function rmsDb(samples: Int16Array): number {
  if (samples.length === 0) return -Infinity;
  let sum = 0;
  for (const s of samples) sum += (s / 32768) ** 2;
  return sum === 0 ? -Infinity : 10 * Math.log10(sum / samples.length);
}

/**
 * Cuts the quiet from the start and end of a clip, which speech models pad with a few tenths of a second,
 * and leaves `padMs` on each side so a word does not start or stop abruptly. The pauses of the recording are the plan's, not the model's.
 */
export function trimSilence(samples: Int16Array, opts: { thresholdDb?: number; padMs?: number } = {}): Int16Array {
  const threshold = 32768 * 10 ** ((opts.thresholdDb ?? -45) / 20);
  const pad = Math.round(((opts.padMs ?? 60) / 1000) * SAMPLE_RATE);
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) < threshold) first++;
  if (first === samples.length) return new Int16Array(0); // nothing but silence
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) < threshold) last--;
  return samples.slice(Math.max(0, first - pad), Math.min(samples.length, last + 1 + pad));
}

/** Gain in dB, limited to ±`maxDb`, that brings a clip to `targetDb`. 0 for a silent clip. */
export function gainToTarget(samples: Int16Array, targetDb: number, maxDb = 9): number {
  const level = rmsDb(samples);
  if (!Number.isFinite(level)) return 0;
  return Math.max(-maxDb, Math.min(maxDb, targetDb - level));
}

/** Scales a clip by `db`, clipping at the 16-bit limits instead of wrapping. */
export function applyGain(samples: Int16Array, db: number): Int16Array {
  const factor = 10 ** (db / 20);
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * factor)));
  return out;
}

export type TimelineItem = { kind: "clip"; samples: Int16Array; tag: string; role: string } | { kind: "silence"; seconds: number; tag: string };

export type Span = { tag: string; role: string | null; start: number; end: number };

/** Lays the items end to end. Returns the samples and where each item starts and ends, in seconds. */
export function assemble(items: TimelineItem[]): { samples: Int16Array; spans: Span[] } {
  const lengths = items.map((it) => (it.kind === "clip" ? it.samples.length : Math.round(it.seconds * SAMPLE_RATE)));
  const out = new Int16Array(lengths.reduce((a, b) => a + b, 0));
  const spans: Span[] = [];
  let at = 0;
  items.forEach((it, i) => {
    if (it.kind === "clip") out.set(it.samples, at);
    spans.push({ tag: it.tag, role: it.kind === "clip" ? it.role : null, start: seconds(at), end: seconds(at + lengths[i]) });
    at += lengths[i];
  });
  return { samples: out, spans };
}

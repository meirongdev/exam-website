import { beforeAll, describe, expect, it } from "vitest";
import { looksLikeMp3 } from "@/content/audio";
import { roleFilters } from "@/listening/voices";
import { longestSilence } from "@/listening/qa";
import { rmsDb, SAMPLE_RATE, secondsOf } from "@/listening/timeline";
import { TARGET_LUFS } from "./codec";
import { ffmpegAvailable, ffmpegCodec } from "./ffmpeg";

/** Runs the real ffmpeg on generated audio. Skipped where ffmpeg is not installed (CI). */
const available = await ffmpegAvailable();

function tone(seconds: number, amplitude = 8000, hz = 220): Int16Array {
  const out = new Int16Array(Math.round(seconds * SAMPLE_RATE));
  for (let i = 0; i < out.length; i++) out[i] = Math.round(amplitude * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE));
  return out;
}

describe.skipIf(!available)("ffmpegCodec", () => {
  let mp3: Buffer;
  beforeAll(async () => {
    // a second of tone, two of silence, a second of tone
    const s = new Int16Array(4 * SAMPLE_RATE);
    s.set(tone(1), 0);
    s.set(tone(1), 3 * SAMPLE_RATE);
    mp3 = await ffmpegCodec.encode(s);
  }, 30_000);

  it("encodes a mono mp3 the site accepts, near the target loudness", async () => {
    expect(looksLikeMp3(mp3)).toBe(true);
    expect(mp3.length).toBeLessThan(64 * 1000 * 4); // 64 kbps for 4 s is 32 KB
    const m = await ffmpegCodec.loudness(mp3);
    expect(Math.abs(m.integrated - TARGET_LUFS)).toBeLessThan(1.5);
    expect(m.truePeak).toBeLessThan(-0.5);
  });

  it("decodes it back to samples of the right length, silence included", async () => {
    const samples = await ffmpegCodec.decode(mp3);
    expect(secondsOf(samples)).toBeGreaterThan(3.9);
    expect(secondsOf(samples)).toBeLessThan(4.2);
    expect(longestSilence(samples, SAMPLE_RATE)).toBeGreaterThan(1.8);
  });

  it("slows a clip with the role's tempo", async () => {
    const clip = await ffmpegCodec.encode(tone(2));
    const slow = await ffmpegCodec.decode(clip, roleFilters({ tempo: 0.5, pitch: 0 }));
    const normal = await ffmpegCodec.decode(clip, roleFilters({ tempo: 1, pitch: 0 }));
    expect(secondsOf(slow) / secondsOf(normal)).toBeGreaterThan(1.9);
    expect(secondsOf(slow) / secondsOf(normal)).toBeLessThan(2.1);
  });

  it("changes pitch without changing length", async () => {
    const clip = await ffmpegCodec.encode(tone(2));
    const normal = await ffmpegCodec.decode(clip, roleFilters({ tempo: 1, pitch: 0 }));
    const up = await ffmpegCodec.decode(clip, roleFilters({ tempo: 1, pitch: 3 }));
    expect(Math.abs(secondsOf(up) - secondsOf(normal))).toBeLessThan(0.1);
    // a higher tone crosses zero more often (counted with a dead band, so the near-silent ends do not add crossings)
    const crossings = (s: Int16Array) => {
      let n = 0;
      let side = 0;
      for (const x of s) {
        const now = x > 1500 ? 1 : x < -1500 ? -1 : 0;
        if (now !== 0 && side !== 0 && now !== side) n++;
        if (now !== 0) side = now;
      }
      return n;
    };
    const ratio = crossings(up) / crossings(normal);
    expect(ratio).toBeGreaterThan(1.15); // 3 semitones is 1.19
    expect(ratio).toBeLessThan(1.23);
  });

  it("refuses silence, and data that is not audio, with a message", async () => {
    await expect(ffmpegCodec.encode(new Int16Array(SAMPLE_RATE))).rejects.toThrow(/silent|loudness|numbers/);
    await expect(ffmpegCodec.decode(Buffer.from("not audio at all, just text"))).rejects.toThrow(/ffmpeg exited/);
  });

  it("brings quiet speech up to the same level as loud", async () => {
    const quiet = await ffmpegCodec.encode(tone(3, 1500));
    const loud = await ffmpegCodec.encode(tone(3, 16000));
    const a = rmsDb(await ffmpegCodec.decode(quiet));
    const b = rmsDb(await ffmpegCodec.decode(loud));
    expect(Math.abs(a - b)).toBeLessThan(2);
  });
});

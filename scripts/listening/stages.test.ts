import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_AUDIO_BYTES, sha256Hex } from "@/content/audio";
import { planPart } from "@/listening/plan";
import type { ScriptPart } from "@/listening/schema";
import { SAMPLE_RATE } from "@/listening/timeline";
import { VoicesConfig, cueCacheKey } from "@/listening/voices";
import { BuildError, buildPart, checkBuiltPart, clipFile, collectJobs, manifestEntry, modelFor, qaClips, synthesize, at } from "./stages";
import { fakeCodec, fakeMp3, fakeSpeech, fakeTranscriber, samplesOf, tone } from "./testkit";

const voices = VoicesConfig.parse({
  version: 1,
  roles: { narrator: { voice: "N" }, f1: { voice: "F1", tempo: 0.9 }, f2: { voice: "F2" }, m1: { voice: "M1" }, m2: { voice: "M2", model: "secondary" } },
});
const models = { primary: "tts-a", secondary: "tts-b" };

// Invented text, not from any test.
const part1: ScriptPart = {
  number: 1,
  structure: "per-question",
  blocks: [{ question: 1, example: false, turns: [{ speaker: "Woman", gender: "f", text: "Where is the library?" }, { speaker: "Man", gender: "m", text: "Next to the bank." }] }],
};
const plan = planPart(part1, "You will hear two friends.");

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "listening-test-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const deps = () => ({ speech: fakeSpeech(), codec: fakeCodec(), cacheDir: path.join(dir, "cache") });

describe("collectJobs", () => {
  it("makes one job for words that are said twice in the same voice", () => {
    const jobs = collectJobs([plan], voices, models);
    const sayCount = plan.cues.filter((c) => c.kind === "say").length;
    expect(jobs.length).toBeLessThan(sayCount); // the second play and the repeated narration collapse
    const library = jobs.filter((j) => j.spoken.includes("library"));
    expect(library).toHaveLength(1);
    expect(library[0].tags.length).toBeGreaterThan(1);
    expect(library[0].key).toBe(cueCacheKey("tts-a", "F1", library[0].spoken));
  });

  it("keeps the same words in two voices apart, and uses the role's model", () => {
    const script = { ...part1, blocks: [{ question: 1, example: false, turns: [{ speaker: "A", gender: "m" as const, text: "Hello there." }, { speaker: "B", gender: "m" as const, text: "Hello there." }] }] };
    const jobs = collectJobs([planPart(script, null)], voices, models).filter((j) => j.spoken === "Hello there.");
    expect(jobs.map((j) => [j.voice, j.model]).sort()).toEqual([["M1", "tts-a"], ["M2", "tts-b"]]);
  });

  it("refuses a secondary model that is not configured", () => {
    expect(() => modelFor(voices.roles.m2, { primary: "x", secondary: null })).toThrow(/TTS_MODEL_SECONDARY/);
  });
});

describe("synthesize", () => {
  it("asks for every job once, one at a time, and caches the audio", async () => {
    const d = deps();
    const jobs = collectJobs([plan], voices, models);
    const r = await synthesize(jobs, d);
    expect(r).toMatchObject({ jobs: jobs.length, cached: 0, made: jobs.length, failures: [] });
    expect(d.speech.calls).toHaveLength(jobs.length);
    expect(d.speech.inFlight.max).toBe(1);
    for (const j of jobs) expect(fs.existsSync(clipFile(d.cacheDir, j.key))).toBe(true);
    // the model passed on is the role's
    expect(new Set(d.speech.calls.map((c) => c.model))).toEqual(new Set(["tts-a"]));
  });

  it("does not ask again for what is cached, unless forced", async () => {
    const d = deps();
    const jobs = collectJobs([plan], voices, models);
    await synthesize(jobs, d);
    const again = await synthesize(jobs, d);
    expect(again).toMatchObject({ cached: jobs.length, made: 0 });
    expect(d.speech.calls).toHaveLength(jobs.length);
    const forced = await synthesize(jobs, d, { force: true });
    expect(forced.made).toBe(jobs.length);
  });

  it("asks again when the first answer looks cut off", async () => {
    const d = { ...deps(), speech: fakeSpeech({ badFirst: true }) };
    const jobs = collectJobs([plan], voices, models).sort((a, b) => b.spoken.length - a.spoken.length).slice(0, 1); // a long one: a short cue cannot be "too short"
    const logs: string[] = [];
    const r = await synthesize(jobs, d, { log: (l) => logs.push(l) });
    expect(r.failures).toEqual([]);
    expect(d.speech.calls).toHaveLength(2);
    expect(logs.join("\n")).toMatch(/cut off/);
  });

  it("recovers from a failed request within the retries", async () => {
    const d = { ...deps(), speech: fakeSpeech({ failures: 2 }) };
    const r = await synthesize(collectJobs([plan], voices, models).slice(0, 1), d);
    expect(r.failures).toEqual([]);
    expect(r.made).toBe(1);
  });

  it("reports what stays bad, writes nothing for it, and goes on with the rest", async () => {
    const d = { ...deps(), speech: fakeSpeech({ failures: 3 }) };
    const jobs = collectJobs([plan], voices, models);
    const r = await synthesize(jobs, d);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0].reason).toMatch(/server said no/);
    expect(r.made).toBe(jobs.length - 1);
    expect(fs.existsSync(clipFile(d.cacheDir, r.failures[0].job.key))).toBe(false);
  });

  it("rejects audio that is not an mp3", async () => {
    const d = { ...deps(), speech: { ...fakeSpeech(), async speak() { return Buffer.alloc(500, 1); } } };
    const r = await synthesize(collectJobs([plan], voices, models).slice(0, 1), d, { retries: 0 });
    expect(r.failures[0].reason).toMatch(/not an mp3/);
  });
});

describe("buildPart", () => {
  const build = async (codec = fakeCodec()) => {
    const d = deps();
    await synthesize(collectJobs([plan], voices, models), d);
    return { built: await buildPart(plan, { codec, voices, models, cacheDir: d.cacheDir }), codec };
  };

  it("lays the cues end to end: a span for each, in order, with the pauses exact", async () => {
    const { built } = await build();
    expect(built.spans).toHaveLength(plan.cues.length);
    expect(built.spans.map((s) => s.tag)).toEqual(plan.cues.map((c) => c.tag));
    for (const [i, cue] of plan.cues.entries()) {
      const span = built.spans[i];
      if (cue.kind === "pause") expect(span.end - span.start).toBeCloseTo(cue.seconds, 3);
      else expect(span.role).toBe(cue.role);
      if (i > 0) expect(span.start).toBeCloseTo(built.spans[i - 1].end, 6);
    }
    expect(built.seconds).toBeCloseTo(built.spans.at(-1)!.end, 6);
    expect(samplesOf(built.mp3).length / SAMPLE_RATE).toBeCloseTo(built.seconds, 3);
  });

  it("decodes each cue with its role's tempo and pitch, and trims the model's padding", async () => {
    const { built, codec } = await build();
    const filters = codec.decodeFilters.map((f) => f?.join(","));
    expect(filters).toContain("aresample=24000,atempo=0.9"); // f1
    expect(filters).toContain("aresample=24000"); // the rest
    const say = built.spans.find((s) => s.role === "narrator")!;
    // a clip of N words is words*0.4 s of tone plus 0.2 s padding each side, trimmed to the tone plus a short pad
    expect(say.end - say.start).toBeLessThan(0.4 * 3 + 0.2);
  });

  it("evens out loudness between voices", async () => {
    const d = deps();
    const words = (text: string) => text.split(/\s+/).length * 0.4;
    const quiet = { ...d.speech, async speak({ text }: { text: string }) { return fakeMp3(tone(words(text), 3000)); } };
    const loud = { ...d.speech, async speak({ text }: { text: string }) { return fakeMp3(tone(words(text), 12000)); } };
    const jobs = collectJobs([plan], voices, models);
    const split = Math.floor(jobs.length / 2);
    await synthesize(jobs.slice(0, split), { ...d, speech: quiet }, { retries: 0 });
    await synthesize(jobs.slice(split), { ...d, speech: loud }, { retries: 0 });
    const built = await buildPart(plan, { codec: d.codec, voices, models, cacheDir: d.cacheDir });
    const samples = samplesOf(built.mp3);
    const level = (span: { start: number; end: number }) => {
      const s = samples.slice(Math.round(span.start * SAMPLE_RATE), Math.round(span.end * SAMPLE_RATE));
      return 10 * Math.log10(s.reduce((a, x) => a + (x / 32768) ** 2, 0) / s.length);
    };
    const levels = built.spans.filter((s) => s.role).map(level);
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(3); // from 9.5 dB apart; the trimmed padding is why it is not 0
  });

  it("stops, saying which, when a recording is missing", async () => {
    const d = deps();
    await expect(buildPart(plan, { codec: d.codec, voices, models, cacheDir: d.cacheDir })).rejects.toThrow(/not made yet \(run synth\)/);
  });

  it("refuses a file over the size the site serves from memory", async () => {
    await expect(build(fakeCodec({ encodedBytes: MAX_AUDIO_BYTES }))).rejects.toThrow(BuildError);
  });

  it("describes the file for audio.json", async () => {
    const { built } = await build();
    const e = manifestEntry(1, "audio/part-1.mp3", built);
    expect(e).toMatchObject({ part: 1, file: "audio/part-1.mp3", bytes: built.mp3.length, sha256: sha256Hex(built.mp3), words: built.words });
    expect(e.spans).toHaveLength(plan.cues.length);
    expect(e.seconds).toBeCloseTo(built.seconds, 2);
  });
});

describe("qaClips", () => {
  it("compares what was heard with what was said, and remembers the answer", async () => {
    const d = deps();
    const jobs = collectJobs([plan], voices, models);
    await synthesize(jobs, d);
    // the recognizer "hears" the words by looking up the file it is given
    const garbled = jobs.find((j) => j.spoken.includes("library"))!;
    const said = new Map(jobs.map((j) => [`${j.key}.mp3`, j === garbled ? "banana banana banana" : j.spoken]));
    const asr = fakeTranscriber((_audio, filename) => said.get(filename) ?? "");

    const qaCacheDir = path.join(dir, "qa-cache");
    const first = await qaClips(jobs, { transcriber: asr, cacheDir: d.cacheDir, qaCacheDir });
    expect(first.find((c) => c.job === garbled)!.comparison!.level).toBe("bad");
    expect(first.filter((c) => c.comparison?.level === "ok").length).toBe(jobs.length - 1);
    const calls = asr.calls;
    await qaClips(jobs, { transcriber: asr, cacheDir: d.cacheDir, qaCacheDir });
    expect(asr.calls).toBe(calls);
    await qaClips(jobs, { transcriber: asr, cacheDir: d.cacheDir, qaCacheDir }, { force: true });
    expect(asr.calls).toBe(calls * 2);
  });

  it("records a cue that is missing or that the recognizer failed on, without stopping", async () => {
    const d = deps();
    const jobs = collectJobs([plan], voices, models);
    await synthesize(jobs.slice(1), d);
    const asr = fakeTranscriber(() => {
      throw new Error("asr down");
    });
    const r = await qaClips(jobs, { transcriber: asr, cacheDir: d.cacheDir, qaCacheDir: path.join(dir, "q") });
    expect(r[0].error).toBe("not synthesized yet");
    expect(r[1].error).toBe("asr down");
  });
});

describe("checkBuiltPart", () => {
  const built = async (secondsPerWord = 0.4) => {
    const d = { ...deps(), speech: fakeSpeech({ secondsPerWord }) };
    await synthesize(collectJobs([plan], voices, models), d);
    const b = await buildPart(plan, { codec: d.codec, voices, models, cacheDir: d.cacheDir });
    return { b, entry: manifestEntry(1, "audio/part-1.mp3", b) };
  };

  it("passes a good file", async () => {
    const { b, entry } = await built();
    const r = await checkBuiltPart(entry, b.mp3, fakeCodec());
    expect(r.problems).toEqual([]);
    expect(r.decodedSeconds).toBeCloseTo(b.seconds, 3);
    expect(r.loudness).toEqual({ integrated: -19, truePeak: -2 });
  });

  it("flags a file that is not the one that was described", async () => {
    const { b, entry } = await built();
    const r = await checkBuiltPart({ ...entry, sha256: "0".repeat(64) }, b.mp3, fakeCodec());
    expect(r.problems.some((p) => p.severity === "error" && /audio\.json/.test(p.message))).toBe(true);
  });

  it("flags the wrong length", async () => {
    const { b, entry } = await built();
    const r = await checkBuiltPart({ ...entry, seconds: entry.seconds + 5 }, b.mp3, fakeCodec());
    expect(r.problems.some((p) => /timeline says/.test(p.message))).toBe(true);
  });

  it("flags a hole in the middle of speech, but not the planned pauses", async () => {
    const { b, entry } = await built(1); // slow enough that a cue is longer than the hole
    const say = entry.spans.find((s) => s.role !== null && s.end - s.start > 5)!;
    const samples = samplesOf(b.mp3).slice();
    const from = Math.round((say.start + 0.3) * SAMPLE_RATE);
    samples.fill(0, from, from + 4 * SAMPLE_RATE);
    const holed = fakeMp3(samples);
    const r = await checkBuiltPart({ ...entry, sha256: sha256Hex(holed) }, holed, fakeCodec());
    expect(r.problems.filter((p) => p.severity === "error").map((p) => p.message).join("\n")).toMatch(/silence inside the speech/);
    expect(r.longestStall).toBeGreaterThan(3);
    // the un-holed file has pauses of 5 s and more, and is fine
    expect((await checkBuiltPart(entry, b.mp3, fakeCodec())).problems).toEqual([]);
  });

  it("flags loudness and peaks outside the limits", async () => {
    const { b, entry } = await built();
    const quiet = await checkBuiltPart(entry, b.mp3, fakeCodec({ loudness: { integrated: -26, truePeak: -2 } }));
    expect(quiet.problems.map((p) => p.message).join()).toMatch(/loudness -26\.0 LUFS/);
    const hot = await checkBuiltPart(entry, b.mp3, fakeCodec({ loudness: { integrated: -19, truePeak: 0 } }));
    expect(hot.problems.map((p) => p.message).join()).toMatch(/true peak/);
  });

  it("says when a file cannot be decoded", async () => {
    const { b, entry } = await built();
    const codec = { ...fakeCodec(), async decode() { throw new Error("bad data"); } };
    const r = await checkBuiltPart(entry, b.mp3, codec);
    expect(r.problems.map((p) => p.message).join()).toMatch(/cannot be decoded: bad data/);
  });
});

describe("at", () => {
  it("is minutes and seconds", () => {
    expect([at(0), at(59.6), at(65), at(600)]).toEqual(["0:00", "1:00", "1:05", "10:00"]);
  });
});

import fs from "node:fs";
import path from "node:path";
import { looksLikeMp3, MAX_AUDIO_BYTES, sha256Hex } from "@/content/audio";
import type { Problem } from "@/listening/check";
import { pauseSeconds, spokenWords, type PartPlan, type RoleKey } from "@/listening/plan";
import { checkDuration, compareSpeech, longestSilence, type Comparison } from "@/listening/qa";
import { applyGain, assemble, gainToTarget, rmsDb, secondsOf, SAMPLE_RATE, trimSilence, type Span, type TimelineItem } from "@/listening/timeline";
import { cueCacheKey, roleFilters, type VoiceRole, type VoicesConfig } from "@/listening/voices";
import type { SpeechClient, Transcriber } from "@/tts/client";
import { CLIP_RMS_DB, TARGET_LUFS, type Codec } from "./codec";
import { writeAtomic } from "./layout";
import type { ManifestPart } from "./manifest";

/**
 * The stages that touch the world: synthesizing the cues (④), building each Part's file (⑤) and checking
 * what came out (⑥). Each takes its tools as arguments (speech client, recognizer, audio codec), so the tests run them with fakes.
 */

export type Models = { primary: string; secondary: string | null };
type Log = (line: string) => void;

export function modelFor(role: VoiceRole, models: Models): string {
  if (role.model === "primary") return models.primary;
  if (!models.secondary) throw new Error("a role uses the secondary speech model, but TTS_MODEL_SECONDARY is not set");
  return models.secondary;
}

/** One thing to synthesize: the same words in the same voice from the same model are one job, however often they are played. */
export type Job = { key: string; role: RoleKey; model: string; voice: string; spoken: string; tags: string[] };

export function collectJobs(plans: PartPlan[], voices: VoicesConfig, models: Models): Job[] {
  const jobs = new Map<string, Job>();
  for (const plan of plans) {
    for (const cue of plan.cues) {
      if (cue.kind !== "say") continue;
      const role = voices.roles[cue.role];
      const model = modelFor(role, models);
      const key = cueCacheKey(model, role.voice, cue.spoken);
      const tag = `Part ${plan.part} ${cue.tag}`;
      const known = jobs.get(key);
      if (known) {
        if (known.tags.length < 3 && !known.tags.includes(tag)) known.tags.push(tag);
      } else {
        jobs.set(key, { key, role: cue.role, model, voice: role.voice, spoken: cue.spoken, tags: [tag] });
      }
    }
  }
  return [...jobs.values()];
}

export const clipFile = (cacheDir: string, key: string) => path.join(cacheDir, `${key}.mp3`);

// ---------------------------------------------------------------------------
// ④ synth
// ---------------------------------------------------------------------------

export type SynthFailure = { job: Job; reason: string };
export type SynthResult = { jobs: number; cached: number; made: number; failures: SynthFailure[] };

/** One request, then the checks that tell a broken recording from a good one. */
async function synthesizeOne(job: Job, deps: { speech: SpeechClient; codec: Codec }): Promise<Buffer> {
  const audio = await deps.speech.speak({ text: job.spoken, voice: job.voice, model: job.model });
  if (!looksLikeMp3(audio)) throw new Error("the reply is not an mp3");
  const seconds = secondsOf(await deps.codec.decode(audio));
  const verdict = checkDuration(job.spoken, seconds);
  if (verdict !== "ok") throw new Error(`${seconds.toFixed(1)} s for ${job.spoken.split(/\s+/).length} words looks ${verdict === "too-short" ? "cut off" : "stalled or repeating"}`);
  return audio;
}

/**
 * Makes every cue that is not in the cache yet, one at a time (the machine behind the speech server is
 * shared and swaps models in and out of memory). A bad recording is asked for again, up to `retries` times, since
 * synthesis varies from one request to the next; one that stays bad is reported, never skipped silently.
 */
export async function synthesize(jobs: Job[], deps: { speech: SpeechClient; codec: Codec; cacheDir: string }, opts: { force?: boolean; retries?: number; log?: Log } = {}): Promise<SynthResult> {
  const retries = opts.retries ?? 2;
  const log = opts.log ?? (() => {});
  const result: SynthResult = { jobs: jobs.length, cached: 0, made: 0, failures: [] };
  for (const [i, job] of jobs.entries()) {
    const file = clipFile(deps.cacheDir, job.key);
    if (!opts.force && fs.existsSync(file)) {
      result.cached++;
      continue;
    }
    let reason = "";
    let audio: Buffer | null = null;
    for (let attempt = 1; attempt <= retries + 1 && !audio; attempt++) {
      try {
        audio = await synthesizeOne(job, deps);
      } catch (e) {
        reason = e instanceof Error ? e.message : String(e);
        log(`  ! ${job.tags[0]}: ${reason}${attempt <= retries ? " — trying again" : ""}`);
      }
    }
    if (audio) {
      writeAtomic(file, audio);
      result.made++;
      log(`  ${i + 1}/${jobs.length} ${job.role} “${job.spoken.length > 50 ? `${job.spoken.slice(0, 47)}…` : job.spoken}”`);
    } else {
      result.failures.push({ job, reason });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// ⑤ build
// ---------------------------------------------------------------------------

export class BuildError extends Error {}

export type BuiltPart = { mp3: Buffer; seconds: number; words: number; spans: Span[]; /** The words of each span, null for a pause; same order as `spans`. */ texts: (string | null)[]; pauses: number };

/**
 * One Part's file. Each clip is decoded with its role's tempo and pitch, trimmed of the model's
 * padding, and brought to a common level (plus the role's own offset); the pauses are exact silence;
 * the whole is levelled and encoded.
 */
export async function buildPart(plan: PartPlan, deps: { codec: Codec; voices: VoicesConfig; models: Models; cacheDir: string }): Promise<BuiltPart> {
  const clips = new Map<string, Int16Array>();
  const missing: string[] = [];
  const items: TimelineItem[] = [];
  const texts: (string | null)[] = [];

  for (const cue of plan.cues) {
    if (cue.kind === "pause") {
      items.push({ kind: "silence", seconds: cue.seconds, tag: cue.tag });
      texts.push(null);
      continue;
    }
    const role = deps.voices.roles[cue.role];
    const key = cueCacheKey(modelFor(role, deps.models), role.voice, cue.spoken);
    const memo = `${key}:${cue.role}`; // two roles may share a voice but not its tempo and pitch
    let clip = clips.get(memo);
    if (!clip) {
      const file = clipFile(deps.cacheDir, key);
      if (!fs.existsSync(file)) {
        missing.push(`${cue.tag}: “${cue.spoken.slice(0, 40)}”`);
        continue;
      }
      const raw = await deps.codec.decode(fs.readFileSync(file), roleFilters(role));
      const trimmed = trimSilence(raw);
      if (trimmed.length === 0) throw new BuildError(`Part ${plan.part} ${cue.tag}: the recording of “${cue.spoken.slice(0, 40)}” is silent; run synth --force`);
      clip = applyGain(trimmed, gainToTarget(trimmed, CLIP_RMS_DB) + role.gainDb);
      clips.set(memo, clip);
    }
    items.push({ kind: "clip", samples: clip, tag: cue.tag, role: cue.role });
    texts.push(cue.text);
  }
  if (missing.length) throw new BuildError(`Part ${plan.part}: ${missing.length} recording(s) are not made yet (run synth): ${missing.slice(0, 3).join("; ")}${missing.length > 3 ? "; …" : ""}`);

  const { samples, spans } = assemble(items);
  const mp3 = await deps.codec.encode(samples);
  if (!looksLikeMp3(mp3)) throw new BuildError(`Part ${plan.part}: the encoder's output is not an mp3`);
  if (mp3.length > MAX_AUDIO_BYTES) throw new BuildError(`Part ${plan.part}: ${(mp3.length / 1024 / 1024).toFixed(1)} MB is over the ${MAX_AUDIO_BYTES / 1024 / 1024} MB a file may have (the site serves audio from memory); shorten the pauses or the Part`);
  return { mp3, seconds: secondsOf(samples), words: spokenWords(plan), spans, texts, pauses: pauseSeconds(plan) };
}

export function manifestEntry(part: number, file: string, built: BuiltPart): ManifestPart {
  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    part,
    file,
    bytes: built.mp3.length,
    sha256: sha256Hex(built.mp3),
    seconds: r(built.seconds),
    words: built.words,
    spans: built.spans.map((s, i) => ({ tag: s.tag, role: s.role, text: built.texts[i], start: r(s.start), end: r(s.end) })),
  };
}

// ---------------------------------------------------------------------------
// ⑥ qa
// ---------------------------------------------------------------------------

export type ClipQa = { job: Job; heard: string | null; comparison: Comparison | null; error: string | null };

/**
 * Each synthesized cue is sent to the recognizer on its own and its words compared with what was
 * to be said. A cue at a time, because long audio is where recognizers are weakest, and it is also
 * where a cut-off or garbled cue is easiest to pin to a place. Results are kept per (recognizer, cue), so a re-run only asks for what is new.
 */
export async function qaClips(jobs: Job[], deps: { transcriber: Transcriber; cacheDir: string; qaCacheDir: string }, opts: { force?: boolean; log?: Log } = {}): Promise<ClipQa[]> {
  const out: ClipQa[] = [];
  for (const [i, job] of jobs.entries()) {
    const file = clipFile(deps.cacheDir, job.key);
    if (!fs.existsSync(file)) {
      out.push({ job, heard: null, comparison: null, error: "not synthesized yet" });
      continue;
    }
    const cached = path.join(deps.qaCacheDir, `${job.key}.${safeName(deps.transcriber.model)}.json`);
    let heard: string | null = null;
    if (!opts.force && fs.existsSync(cached)) heard = (JSON.parse(fs.readFileSync(cached, "utf8")) as { heard: string }).heard;
    try {
      if (heard === null) {
        heard = await deps.transcriber.transcribe(fs.readFileSync(file), `${job.key}.mp3`);
        writeAtomic(cached, JSON.stringify({ heard }));
        opts.log?.(`  ${i + 1}/${jobs.length} ${job.role} → “${heard.slice(0, 50)}”`);
      }
      out.push({ job, heard, comparison: compareSpeech(job.spoken, heard), error: null });
    } catch (e) {
      out.push({ job, heard: null, comparison: null, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_");

export type PartChecks = {
  part: number;
  problems: Problem[];
  loudness: { integrated: number; truePeak: number } | null;
  /** Longest silence inside a stretch where someone is speaking, in seconds. */
  longestStall: number;
  decodedSeconds: number | null;
};

/** Longest a voice cue may be silent inside: a stalled model leaves holes; letters spelled out with commas do not leave seconds. */
export const MAX_STALL_SECONDS = 3;
/** How far the finished file's length may differ from the timeline's. */
export const LENGTH_TOLERANCE_SECONDS = 1;

/** The finished file of one Part: does it decode, is it as long as planned, loud enough, free of holes, small enough. */
export async function checkBuiltPart(entry: ManifestPart, audio: Buffer, codec: Codec): Promise<PartChecks> {
  const problems: Problem[] = [];
  const res: PartChecks = { part: entry.part, problems, loudness: null, longestStall: 0, decodedSeconds: null };
  const add = (severity: Problem["severity"], message: string) => problems.push({ severity, part: entry.part, message });

  if (sha256Hex(audio) !== entry.sha256) add("error", "the file is not the one audio.json describes (changed after the build?); run build again");
  if (!looksLikeMp3(audio)) add("error", "not an mp3");
  if (audio.length > MAX_AUDIO_BYTES) add("error", `${(audio.length / 1024 / 1024).toFixed(1)} MB is over the ${MAX_AUDIO_BYTES / 1024 / 1024} MB limit`);

  let samples: Int16Array;
  try {
    samples = await codec.decode(audio);
  } catch (e) {
    add("error", `cannot be decoded: ${e instanceof Error ? e.message : String(e)}`);
    return res;
  }
  res.decodedSeconds = secondsOf(samples);
  if (Math.abs(res.decodedSeconds - entry.seconds) > LENGTH_TOLERANCE_SECONDS) add("error", `${res.decodedSeconds.toFixed(1)} s long, the timeline says ${entry.seconds.toFixed(1)} s`);

  for (const span of entry.spans) {
    if (span.role === null) continue;
    const from = Math.max(0, Math.floor(span.start * SAMPLE_RATE));
    const to = Math.min(samples.length, Math.ceil(span.end * SAMPLE_RATE));
    const slice = samples.subarray(from, to);
    const silence = longestSilence(slice, SAMPLE_RATE);
    res.longestStall = Math.max(res.longestStall, silence);
    if (silence > MAX_STALL_SECONDS) add("error", `${span.tag} (${at(span.start)}): ${silence.toFixed(1)} s of silence inside the speech`);
    else if (slice.length > 0 && !Number.isFinite(rmsDb(slice))) add("error", `${span.tag} (${at(span.start)}): silent`);
  }

  try {
    res.loudness = await codec.loudness(audio);
    if (Math.abs(res.loudness.integrated - TARGET_LUFS) > 2) add("error", `loudness ${res.loudness.integrated.toFixed(1)} LUFS, aimed at ${TARGET_LUFS}`);
    if (res.loudness.truePeak > -0.5) add("error", `true peak ${res.loudness.truePeak.toFixed(1)} dBTP: it will distort`);
  } catch (e) {
    add("warning", `loudness could not be measured: ${e instanceof Error ? e.message : String(e)}`);
  }
  return res;
}

/** mm:ss */
export function at(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

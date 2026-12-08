import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { KeySheet } from "@/ingest/key";
import type { RenderedPage } from "@/ingest/render";
import type { LlmClient } from "@/llm/client";
import { answerFromTranscript, checkGapAnswers, checkStructure, compareWithKey, modelQuestions, type Problem } from "@/listening/check";
import { extractScript } from "@/listening/extract";
import { NORMALIZE_VERSION, normalizeForSpeech } from "@/listening/normalize";
import { PLAN_VERSION, PlanError, pauseSeconds, planScript, spokenWords, type PartPlan } from "@/listening/plan";
import { ListeningScript } from "@/listening/schema";
import { applyGain, assemble, gainToTarget, trimSilence, type TimelineItem } from "@/listening/timeline";
import { ROLE_KEYS, roleFilters, VoicesConfig, voicesHash } from "@/listening/voices";
import { TestDocument } from "@/schema/content";
import type { SpeechClient, Transcriber } from "@/tts/client";
import { CLIP_RMS_DB, type Codec } from "./codec";
import { ArchiveError, collectArchive, storeArchive } from "./archive";
import { writeAtomic, type Layout } from "./layout";
import { AudioManifest } from "./manifest";
import { qaVerdict, renderCheckReport, renderQaReport } from "./report";
import { renderSrt, renderTranscript, renderVtt } from "./subtitles";
import { at, buildPart, checkBuiltPart, collectJobs, manifestEntry, modelFor, qaClips, synthesize, type Models } from "./stages";

/**
 * The commands of `pnpm listening`, one function each, with their tools passed in (so the whole
 * chain can be run in a test with fakes). Each reads the files of the stage before it and writes its
 * own; none changes anything outside `materials/<slug>/listening/`.
 */

export interface Tools {
  codec: Codec;
  /** PDF → page images. */
  render(pdf: Buffer): RenderedPage[];
  speech(): SpeechClient;
  transcriber(): Transcriber;
  llm(): LlmClient;
  models(): Models;
  voices(): VoicesConfig;
  /** Where `archive` writes, in words ("S3 bucket x at …", "local disk …"). */
  storeLabel(): string;
  log(line: string): void;
}

export type Opts = { part?: number; force?: boolean; dryRun?: boolean };
/** `ok` is the exit status: false when something has to be fixed before going on. */
export type Result = { ok: boolean };

const ok: Result = { ok: true };
const fail = (t: Tools, message: string): Result => {
  t.log(`✗ ${message}`);
  return { ok: false };
};

// ---------------------------------------------------------------------------
// Reading the inputs
// ---------------------------------------------------------------------------

function readJson(file: string, what: string, hint: string): unknown {
  if (!fs.existsSync(file)) throw new Error(`${what} not found: ${file} (${hint})`);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function parsed<T>(schema: z.ZodType<T>, raw: unknown, file: string): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error(`${file} is not valid:\n${r.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  return r.data;
}

export const readDocument = (L: Layout) => parsed(TestDocument, readJson(L.document, "the test", "pnpm ingest first"), L.document);
export const readKey = (L: Layout) => parsed(KeySheet, readJson(L.keySheet, "the answer key", "pnpm apply-key first"), L.keySheet);
export const readScript = (L: Layout) => parsed(ListeningScript, readJson(L.script, "the transcript", "pnpm listening extract first"), L.script);

/** The transcript as plain text next to script.json, for reading it against the scan. */
function saveTranscript(L: Layout, script: ListeningScript): void {
  writeAtomic(L.transcript, renderTranscript(L.slug, script));
}

/** The listening Parts of the test with the "You will hear…" line of each. */
function contextsOf(doc: TestDocument): Record<number, string | null> {
  const paper = doc.papers.find((p) => p.kind === "listening");
  return Object.fromEntries((paper?.parts ?? []).map((p) => [p.number, p.context]));
}

const Cue = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("say"), role: z.enum(ROLE_KEYS), text: z.string(), spoken: z.string().min(1), tag: z.string() }),
  z.object({ kind: z.literal("pause"), seconds: z.number().positive(), tag: z.string() }),
]);
const PlanFile = z.object({ version: z.number(), part: z.number().int(), cues: z.array(Cue).min(1) });

function readPlans(L: Layout, part?: number): PartPlan[] {
  if (!fs.existsSync(L.planDir)) throw new Error(`no plans in ${L.planDir}: run plan first`);
  const files = fs.readdirSync(L.planDir).filter((n) => /^part-\d+\.json$/.test(n));
  const plans = files
    .map((n) => {
      const file = path.join(L.planDir, n);
      const p = parsed(PlanFile, readJson(file, "a plan", "run plan"), file);
      if (p.version !== PLAN_VERSION) throw new Error(`${file} was made by plan version ${p.version}, this is ${PLAN_VERSION}: run plan again`);
      return { part: p.part, cues: p.cues } satisfies PartPlan;
    })
    .sort((a, b) => a.part - b.part)
    .filter((p) => part === undefined || p.part === part);
  if (plans.length === 0) throw new Error(part === undefined ? `no plans in ${L.planDir}: run plan first` : `no plan for Part ${part}: run plan --part ${part}`);
  return plans;
}

const minutes = (seconds: number) => (seconds / 60).toFixed(1);

// ---------------------------------------------------------------------------
// ① extract
// ---------------------------------------------------------------------------

export async function extractCommand(L: Layout, t: Tools, opts: Opts): Promise<Result> {
  if (fs.existsSync(L.script) && !opts.force) return fail(t, `${L.script} exists (it may have been corrected by hand); pass --force to read it again`);
  if (!fs.existsSync(L.keyPdf)) return fail(t, `${L.keyPdf} not found: the printed answer key with the transcript goes there`);
  const doc = readDocument(L);
  const paper = doc.papers.find((p) => p.kind === "listening");
  if (!paper) return fail(t, "the test has no listening paper");
  const parts = paper.parts.map((p) => p.number).filter((n) => opts.part === undefined || n === opts.part);
  if (parts.length === 0) return fail(t, `the test has no listening Part ${opts.part}`);

  t.log(`rendering ${path.basename(L.keyPdf)}…`);
  const pages = t.render(fs.readFileSync(L.keyPdf));
  const client = t.llm();
  t.log(`  ${pages.length} pages; reading Part${parts.length > 1 ? "s" : ""} ${parts.join(", ")} with ${client.description}…`);
  if (opts.dryRun) return ok;
  const started = Date.now();
  const script = await extractScript(client, pages, parts, (n, p) => t.log(`  Part ${n}: ${p.blocks.length} recording(s), ${p.blocks.reduce((s, b) => s + b.turns.length, 0)} turns`));
  t.log(`  done in ${((Date.now() - started) / 1000).toFixed(0)} s`);

  // A partial run (--part) replaces those Parts in the existing transcript.
  let result = script;
  if (opts.part !== undefined && fs.existsSync(L.script)) {
    const existing = readScript(L);
    result = ListeningScript.parse({ testNumber: existing.testNumber ?? script.testNumber, parts: [...existing.parts.filter((p) => p.number !== opts.part), ...script.parts].sort((a, b) => a.number - b.number) });
  }
  writeAtomic(L.script, `${JSON.stringify(result, null, 2)}\n`);
  saveTranscript(L, result);
  t.log(`transcript saved to ${L.script} (and as text in ${L.transcript})\nRead it against the scan now: a wrong word here is a wrong recording. Then: pnpm listening check --slug ${L.slug}`);

  const problems = checkStructure(result, doc).filter((p) => p.severity !== "note");
  for (const p of problems) t.log(`  ${p.severity === "error" ? "✗" : "!"} ${p.part ? `Part ${p.part}: ` : ""}${p.message}`);
  return { ok: !problems.some((p) => p.severity === "error") };
}

// ---------------------------------------------------------------------------
// ② check
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT_FILE = path.join(process.cwd(), "src", "listening", "prompts", "answer-from-script.md");

export async function checkCommand(L: Layout, t: Tools, opts: Opts & { noModel?: boolean }): Promise<Result> {
  const script = readScript(L);
  const doc = readDocument(L);
  const key = readKey(L);
  const paper = doc.papers.find((p) => p.kind === "listening");

  const problems: Problem[] = [...checkStructure(script, doc), ...checkGapAnswers(script, doc, key)];
  const modelChecked: number[] = [];
  if (!opts.noModel && paper) {
    const system = fs.readFileSync(SYSTEM_PROMPT_FILE, "utf8");
    const client = t.llm();
    t.log(`answering the choice questions from the transcript alone with ${client.description}…`);
    for (const docPart of paper.parts) {
      if (opts.part !== undefined && docPart.number !== opts.part) continue;
      const sp = script.parts.find((p) => p.number === docPart.number);
      if (!sp || modelQuestions(docPart).length === 0) continue;
      try {
        const answers = await answerFromTranscript(client, system, sp, docPart, docPart.context);
        problems.push(...compareWithKey(docPart.number, answers, key, docPart.items).filter((p) => p.severity !== "note"));
        modelChecked.push(docPart.number);
        t.log(`  Part ${docPart.number}: ${answers.size} answered`);
      } catch (e) {
        problems.push({ severity: "warning", part: docPart.number, message: `the model could not be asked: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
  }
  // What words cannot settle is listed for a person to listen to, whichever Parts the model did look at.
  for (const docPart of paper?.parts ?? []) {
    if (opts.part !== undefined && docPart.number !== opts.part) continue;
    for (const item of docPart.items) {
      if (item.prompt.type === "mcq_image") problems.push({ severity: "note", part: docPart.number, question: item.number, message: "picture question: cannot be checked from the words; listen to it against the pictures" });
    }
  }

  const errors = problems.filter((p) => p.severity === "error");
  writeAtomic(L.check, `${renderCheckReport(L.slug, problems, { parts: script.parts.length, modelChecked })}\n`);
  t.log(`${errors.length} error(s), ${problems.filter((p) => p.severity === "warning").length} warning(s); report in ${L.check}`);
  for (const p of errors) t.log(`  ✗ ${p.part ? `Part ${p.part}` : "test"}${p.question ? ` q${p.question}` : ""}: ${p.message}`);
  return { ok: errors.length === 0 };
}

// ---------------------------------------------------------------------------
// ③ plan
// ---------------------------------------------------------------------------

export function planCommand(L: Layout, t: Tools, opts: Opts): Result {
  const script = readScript(L);
  const doc = readDocument(L);
  if (!opts.dryRun) saveTranscript(L, script); // script.json may have been corrected by hand since extract
  if (!fs.existsSync(L.check)) t.log("! no check.md: run `check` before spending time on audio");
  else if (fs.statSync(L.check).mtimeMs < fs.statSync(L.script).mtimeMs) t.log("! script.json changed after the last check: run `check` again");

  let plans: PartPlan[];
  try {
    plans = planScript(script, contextsOf(doc)).filter((p) => opts.part === undefined || p.part === opts.part);
  } catch (e) {
    if (e instanceof PlanError) return fail(t, e.message);
    throw e;
  }
  if (plans.length === 0) return fail(t, `the transcript has no Part ${opts.part}`);
  for (const p of plans) {
    const talk = spokenWords(p);
    t.log(`  Part ${p.part}: ${p.cues.length} cues, ${talk} words spoken, ${pauseSeconds(p)} s of pauses, about ${minutes((talk / 150) * 60 + pauseSeconds(p))} min`);
    if (!opts.dryRun) writeAtomic(L.plan(p.part), `${JSON.stringify({ version: PLAN_VERSION, part: p.part, cues: p.cues }, null, 2)}\n`);
  }
  if (!opts.dryRun) t.log(`plans saved to ${L.planDir}`);
  return ok;
}

// ---------------------------------------------------------------------------
// ④ synth
// ---------------------------------------------------------------------------

export async function synthCommand(L: Layout, t: Tools, opts: Opts): Promise<Result> {
  const plans = readPlans(L, opts.part);
  const jobs = collectJobs(plans, t.voices(), t.models());
  const cached = jobs.filter((j) => fs.existsSync(path.join(L.cacheDir, `${j.key}.mp3`))).length;
  const words = jobs.reduce((s, j) => s + j.spoken.split(/\s+/).length, 0);
  const todo = opts.force ? jobs.length : jobs.length - cached;
  t.log(`${jobs.length} different cues (${words} words), ${cached} already made, ${todo} to make`);
  if (opts.dryRun || todo === 0) return ok;

  const speech = t.speech();
  t.log(`synthesizing with ${speech.description}, one at a time…`);
  const started = Date.now();
  const r = await synthesize(jobs, { speech, codec: t.codec, cacheDir: L.cacheDir }, { force: opts.force, log: t.log });
  t.log(`made ${r.made}, kept ${r.cached}, in ${((Date.now() - started) / 1000).toFixed(0)} s`);
  for (const f of r.failures) t.log(`✗ ${f.job.tags[0]}: “${f.job.spoken.slice(0, 60)}” — ${f.reason}`);
  return { ok: r.failures.length === 0 };
}

// ---------------------------------------------------------------------------
// ⑤ build
// ---------------------------------------------------------------------------

function readManifest(L: Layout): AudioManifest | null {
  if (!fs.existsSync(L.manifest)) return null;
  return parsed(AudioManifest, readJson(L.manifest, "audio.json", "run build"), L.manifest);
}

export async function buildCommand(L: Layout, t: Tools, opts: Opts): Promise<Result> {
  const plans = readPlans(L, opts.part);
  const voices = t.voices();
  const models = t.models();
  const hash = voicesHash(voices);
  const previous = ((): AudioManifest | null => {
    try {
      return readManifest(L);
    } catch {
      // An audio.json from before the format changed: build makes a new one anyway.
      t.log("! the existing audio.json is not usable (an older format?); every Part built now is written fresh");
      return null;
    }
  })();
  const stale = previous && (previous.voicesHash !== hash || previous.models.primary !== models.primary || previous.models.secondary !== models.secondary);
  if (stale) {
    const others = previous.parts.filter((p) => !plans.some((x) => x.part === p.part)).map((p) => p.part);
    t.log(`! the voices or models differ from the last build${others.length ? `; Part ${others.join(", ")} still have the old sound, build them too` : ""}`);
  }
  if (opts.dryRun) {
    for (const p of plans) t.log(`  would build Part ${p.part}: ${p.cues.length} cues`);
    return ok;
  }

  const entries = new Map((stale ? [] : (previous?.parts ?? [])).map((p) => [p.part, p]));
  let allOk = true;
  for (const plan of plans) {
    try {
      const built = await buildPart(plan, { codec: t.codec, voices, models, cacheDir: L.cacheDir });
      writeAtomic(L.audio(plan.part), built.mp3);
      const entry = manifestEntry(plan.part, path.relative(L.dir, L.audio(plan.part)), built);
      entries.set(plan.part, entry);
      writeAtomic(L.vtt(plan.part), renderVtt(entry));
      writeAtomic(L.srt(plan.part), renderSrt(entry));
      t.log(`  Part ${plan.part}: ${at(built.seconds)} (${built.words} words, ${built.pauses} s of pauses), ${(built.mp3.length / 1024 / 1024).toFixed(2)} MB`);
    } catch (e) {
      allOk = false;
      t.log(`✗ ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const manifest: AudioManifest = {
    version: 1,
    slug: L.slug,
    builtAt: new Date().toISOString(),
    models,
    voicesHash: hash,
    normalizeVersion: NORMALIZE_VERSION,
    planVersion: PLAN_VERSION,
    parts: [...entries.values()].sort((a, b) => a.part - b.part),
  };
  writeAtomic(L.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  t.log(`audio in ${L.audioDir}, subtitles in ${L.subtitleDir}; next: pnpm listening qa --slug ${L.slug}`);
  return { ok: allOk };
}

// ---------------------------------------------------------------------------
// ⑥ qa
// ---------------------------------------------------------------------------

/** Seconds a student needs to press play on the next Part (an estimate for the total). */
const BETWEEN_PARTS_SECONDS = 30;

export async function qaCommand(L: Layout, t: Tools, opts: Opts & { noAsr?: boolean }): Promise<Result> {
  const manifest = readManifest(L);
  if (!manifest) return fail(t, `${L.manifest} not found: run build first`);
  const models = t.models();
  if (manifest.models.primary !== models.primary || manifest.models.secondary !== models.secondary) t.log("! TTS_MODEL differs from the one the audio was built with; the cue check below uses the current one");

  const parts = manifest.parts.filter((p) => opts.part === undefined || p.part === opts.part);
  if (parts.length === 0) return fail(t, opts.part === undefined ? "no Part has been built" : `Part ${opts.part} has not been built`);

  const jobs = collectJobs(readPlans(L, opts.part), t.voices(), models);
  let clips: Awaited<ReturnType<typeof qaClips>> = [];
  if (!opts.noAsr) {
    const asr = t.transcriber();
    t.log(`${jobs.length} cues to check one by one with ${asr.description}…`);
    clips = await qaClips(jobs, { transcriber: asr, cacheDir: L.cacheDir, qaCacheDir: L.qaCacheDir }, { force: opts.force, log: t.log });
  }

  const checks = [];
  for (const p of parts) {
    const file = L.audio(p.part);
    if (!fs.existsSync(file)) {
      checks.push({ part: p.part, problems: [{ severity: "error" as const, part: p.part, message: `${file} is missing` }], loudness: null, longestStall: 0, decodedSeconds: null });
      continue;
    }
    checks.push(await checkBuiltPart(p, fs.readFileSync(file), t.codec));
  }

  const doc = fs.existsSync(L.document) ? readDocument(L) : null;
  const durationMin = doc?.papers.find((p) => p.kind === "listening")?.durationMin ?? null;
  const input = { slug: L.slug, asrModel: opts.noAsr ? "not run" : t.transcriber().model, clips, checks, parts: manifest.parts, durationMin, betweenParts: BETWEEN_PARTS_SECONDS };
  writeAtomic(L.qa, `${renderQaReport(input)}\n`);
  const v = qaVerdict(input);
  t.log(`${v.red} red, ${v.yellow} yellow; report in ${L.qa}`);
  return { ok: v.red === 0 };
}

// ---------------------------------------------------------------------------
// archive
// ---------------------------------------------------------------------------

/**
 * Stores the audio, subtitles and transcript of a finished set under `archive/listening/<slug>/<id>/`
 * (archive.ts). A dry run unless `apply`: it only reads the store and says what would be written.
 */
export async function archiveCommand(L: Layout, t: Tools, opts: { apply?: boolean }): Promise<Result> {
  const manifest = readManifest(L);
  if (!manifest) return fail(t, `${L.manifest} not found: run build first`);
  let set;
  try {
    set = collectArchive(L, manifest, readScript(L), t.voices());
  } catch (e) {
    if (e instanceof ArchiveError) return fail(t, e.message);
    throw e;
  }
  const mb = set.files.reduce((n, f) => n + f.bytes.length, 0) / 1024 / 1024;
  t.log(`archive ${opts.apply ? "APPLY" : "DRY RUN"} · ${L.slug}: ${set.files.length} files (${mb.toFixed(2)} MB) → ${set.prefix}/\n  store: ${t.storeLabel()}`);
  for (const w of set.warnings) t.log(`  ! ${w}`);

  let result;
  try {
    result = await storeArchive(set, opts.apply === true);
  } catch (e) {
    if (e instanceof ArchiveError) return fail(t, e.message);
    throw e;
  }
  const count = (state: string) => result.states.filter((x) => x.state === state).length;
  t.log(`  ${count("new")} new, ${count("update")} report(s) updated, ${count("unchanged")} already there`);
  if (!opts.apply) {
    t.log("dry run: nothing written. Add --apply to write.");
    return ok;
  }
  writeAtomic(L.archiveReceipt, `${JSON.stringify({ id: set.id, prefix: set.prefix, archivedAt: new Date().toISOString(), store: t.storeLabel(), files: set.files.map((f) => ({ rel: f.rel, bytes: f.bytes.length })) }, null, 2)}\n`);
  t.log(`✓ archived as ${set.id}; receipt in ${L.archiveReceipt}`);
  return ok;
}

// ---------------------------------------------------------------------------
// audition
// ---------------------------------------------------------------------------

/** Invented lines (nothing from a real test) that cover what goes wrong first: narration, a dialogue, numbers and spelling. */
export const AUDITION_LINES = {
  narrator: "Part three. You will hear a man giving information about a school trip. You will hear the recording twice.",
  dialogue: "Excuse me, is this the right bus for the museum? Yes, it leaves at 10.15 from stop 4. Thank you very much.",
  numbers: "My name is Hawkins, H-A-W-K-I-N-S, and my number is 0795 231 846. The tickets cost £4.50 each, on the 22nd of March.",
};

/**
 * One file per configured role, made exactly as `build` makes a role (tempo, pitch, level), and one
 * raw file per voice (model output as it comes), so voices can be chosen and the settings tuned by ear.
 */
export async function auditionCommand(outDir: string, t: Tools): Promise<Result> {
  const speech = t.speech();
  const voices = t.voices();
  const models = t.models();
  fs.mkdirSync(outDir, { recursive: true });
  const index = ["# Audition", "", "Each `role-*.mp3` is a role as configured in `voices.json`; each `voice-*.mp3` is the model's voice as it comes.", ""];

  for (const role of ROLE_KEYS) {
    const cfg = voices.roles[role];
    const model = modelFor(cfg, models);
    const lines = role === "narrator" ? [AUDITION_LINES.narrator] : [AUDITION_LINES.dialogue, AUDITION_LINES.numbers];
    const items: TimelineItem[] = [];
    for (const line of lines) {
      const spoken = normalizeForSpeech(line);
      t.log(`  ${role} (${cfg.voice}): “${spoken.slice(0, 60)}…”`);
      const raw = await t.codec.decode(await speech.speak({ text: spoken, voice: cfg.voice, model }), roleFilters(cfg));
      const clip = trimSilence(raw);
      items.push({ kind: "clip", samples: applyGain(clip, gainToTarget(clip, CLIP_RMS_DB) + cfg.gainDb), tag: role, role }, { kind: "silence", seconds: 0.8, tag: "gap" });
    }
    const file = `role-${role}.mp3`;
    writeAtomic(path.join(outDir, file), await t.codec.encode(assemble(items).samples));
    index.push(`- **${role}**: ${cfg.voice}, tempo ${cfg.tempo}, pitch ${cfg.pitch}, gain ${cfg.gainDb} dB → \`${file}\``);
  }

  const candidates = [...new Set([...ROLE_KEYS.map((r) => voices.roles[r].voice), ...voices.candidates])];
  index.push("", "Voices:");
  for (const voice of candidates) {
    const spoken = normalizeForSpeech(AUDITION_LINES.dialogue);
    const raw = await speech.speak({ text: spoken, voice, model: models.primary });
    const file = `voice-${voice.replace(/[^A-Za-z0-9._-]+/g, "_")}.mp3`;
    writeAtomic(path.join(outDir, file), raw);
    t.log(`  voice ${voice}`);
    index.push(`- ${voice} → \`${file}\``);
  }
  writeAtomic(path.join(outDir, "index.md"), `${index.join("\n")}\n`);
  t.log(`files in ${outDir}; settle the voices in scripts/listening/voices.json`);
  return ok;
}

// ---------------------------------------------------------------------------
// all
// ---------------------------------------------------------------------------

/** plan → synth → build → qa. `extract` and `check` are not in it: a person reads the transcript between them. */
export async function allCommand(L: Layout, t: Tools, opts: Opts & { noAsr?: boolean }): Promise<Result> {
  t.log("== plan");
  if (!planCommand(L, t, opts).ok) return { ok: false };
  t.log("== synth");
  if (!(await synthCommand(L, t, opts)).ok) return { ok: false };
  if (opts.dryRun) return ok;
  t.log("== build");
  if (!(await buildCommand(L, t, opts)).ok) return { ok: false };
  t.log("== qa");
  return qaCommand(L, t, opts);
}

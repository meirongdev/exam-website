/**
 * Makes the audio of a listening paper, on this machine, from the printed answer key. Seven stages,
 * each reading the files of the one before and writing its own (docs/listening-plan.md §5):
 *
 *   pnpm listening audition [--out .data/listening-audition]   try the voices, to settle scripts/listening/voices.json
 *   pnpm listening extract  --slug <slug> [--part N] [--force]   ① key.pdf → script.json (read it against the scan afterwards)
 *   pnpm listening check    --slug <slug> [--part N] [--no-model] ② transcript vs answer key → check.md
 *   pnpm listening plan     --slug <slug> [--part N]             ③ transcript → plan/part-N.json
 *   pnpm listening synth    --slug <slug> [--part N] [--force]   ④ speech for every cue, cached
 *   pnpm listening build    --slug <slug> [--part N]             ⑤ audio/part-N.mp3 and audio.json
 *   pnpm listening qa       --slug <slug> [--part N] [--no-asr]  ⑥ qa.md
 *   pnpm listening all      --slug <slug> [--part N]             plan → synth → build → qa
 *   pnpm listening archive  --slug <slug> [--apply]              audio + subtitles + transcript → archive/listening/<slug>/<id>/ in the asset store
 *   pnpm listening status                                        where every test stands, and which key.pdf files are still needed
 *
 * `--slug a,b,c` or `--all` (every test with a listening paper) runs a command for each test in turn: a
 * test that is not ready for it is skipped with the reason, a failure does not stop the others, and the
 * summary says which is which. `--dry-run` says what would be done. A command exits non-zero when
 * something has to be fixed before the next one.
 *
 * Besides the audio, a run leaves transcript.txt (after extract and plan) and subtitles/part-N.vtt|srt
 * (after build). `archive` stores the set under archive/listening/, which students cannot read; it is a
 * dry run until --apply, and only writes to homelab services (see attach-audio). `pnpm attach-audio
 * --slug <slug>` then puts the audio on the site.
 *
 * Files are in materials/<slug>/listening/ (git-ignored). Needs ffmpeg. The models are ours alone,
 * from the environment, never a cloud service (the text is copyrighted):
 *   LLM_BASE_URL, LLM_MODEL, LLM_API_KEY          extract, check
 *   TTS_BASE_URL, TTS_MODEL, TTS_MODEL_SECONDARY  synth, audition   (TTS_MODEL_SECONDARY only if a role uses it)
 *   ASR_BASE_URL, ASR_MODEL                       qa
 * These scripts read the shell environment, not .env.local.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { renderPdf } from "@/ingest/render";
import { createLlmClient, llmConfigFromEnv } from "@/llm/client";
import { VoicesConfig } from "@/listening/voices";
import { assertSelfHosted } from "@/tts/hosts";
import { asrConfigFromEnv, createSpeechClient, createTranscriber, ttsConfigFromEnv } from "@/tts/client";
import { nonHomelabTarget } from "@/ops/content-migration";
import { allCommand, archiveCommand, auditionCommand, buildCommand, checkCommand, extractCommand, planCommand, qaCommand, synthCommand, type Opts, type Result, type Tools } from "./listening/commands";
import { ffmpegAvailable, ffmpegCodec } from "./listening/ffmpeg";
import { layout } from "./listening/layout";
import { readStatus, renderStatus, skipReason } from "./listening/status";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    slug: { type: "string" },
    all: { type: "boolean", default: false },
    apply: { type: "boolean", default: false },
    part: { type: "string" },
    out: { type: "string", default: path.join(".data", "listening-audition") },
    force: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    "no-model": { type: "boolean", default: false },
    "no-asr": { type: "boolean", default: false },
  },
});

function die(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

const command = positionals[0];
const COMMANDS = ["audition", "extract", "check", "plan", "synth", "build", "qa", "all", "archive", "status"];
if (!command || !COMMANDS.includes(command)) die(`usage: pnpm listening <${COMMANDS.join("|")}> [--slug <slug>[,<slug>…] | --all] [--part N] [--force] [--dry-run]  (see the top of scripts/listening.ts)`);
const part = args.part === undefined ? undefined : Number(args.part);
if (part !== undefined && (!Number.isInteger(part) || part < 1)) die("--part must be a Part number");

const MATERIALS = path.join(process.cwd(), "materials");
const needsSlug = command !== "audition" && command !== "status";
let slugs: string[] = [];
if (needsSlug) {
  if (args.all === !!args.slug) die("pass exactly one of --slug <slug>[,<slug>…] or --all (every test with a listening paper)");
  slugs = args.all ? readStatus(MATERIALS).map((r) => r.slug) : args.slug!.split(",").map((x) => x.trim());
  for (const slug of slugs) if (!/^[a-z0-9-]+$/.test(slug)) die(`"${slug}" is not a slug (lower case letters, digits and hyphens)`);
  if (slugs.length === 0) die("no test with a listening paper under materials/");
}
if (args.apply && command !== "archive") die("--apply is only for archive");

/** The factories look at the environment only when a command asks for the tool, so `plan` needs no server. */
const tools: Tools = {
  codec: ffmpegCodec,
  render: (pdf) => renderPdf(pdf),
  speech: () => createSpeechClient(ttsConfigFromEnv()),
  transcriber: () => createTranscriber(asrConfigFromEnv()),
  llm: () => {
    const cfg = llmConfigFromEnv();
    assertSelfHosted(cfg.baseUrl, "LLM_BASE_URL");
    return createLlmClient(cfg);
  },
  models: () => {
    const primary = process.env.TTS_MODEL?.trim();
    if (!primary) die("TTS_MODEL must be set (the name of the speech model: it is part of what a cached recording is filed under)");
    return { primary, secondary: process.env.TTS_MODEL_SECONDARY?.trim() || null };
  },
  voices: () => {
    const file = path.join(process.cwd(), "scripts", "listening", "voices.json");
    const r = VoicesConfig.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
    if (!r.success) die(`${file} is not valid:\n${r.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
    return r.data;
  },
  storeLabel: () => (process.env.S3_BUCKET ? `S3 bucket ${process.env.S3_BUCKET} at ${process.env.S3_ENDPOINT}` : `local disk (${process.env.ASSETS_DIR ?? ".data/assets"})`),
  log: (line) => console.log(line),
};

const opts: Opts = { part, force: args.force, dryRun: args["dry-run"] };
const needsFfmpeg = ["audition", "synth", "build", "qa", "all"].includes(command) && !opts.dryRun;
if (needsFfmpeg && !(await ffmpegAvailable())) die("ffmpeg is not installed (brew install ffmpeg)");
if (command === "archive") {
  const refused = nonHomelabTarget();
  if (refused) die(refused);
}

async function run(slug: string): Promise<Result> {
  const L = layout(slug);
  switch (command) {
    case "extract":
      return extractCommand(L, tools, opts);
    case "check":
      return checkCommand(L, tools, { ...opts, noModel: args["no-model"] });
    case "plan":
      return planCommand(L, tools, opts);
    case "synth":
      return synthCommand(L, tools, opts);
    case "build":
      return buildCommand(L, tools, opts);
    case "qa":
      return qaCommand(L, tools, { ...opts, noAsr: args["no-asr"] });
    case "archive":
      return archiveCommand(L, tools, { apply: args.apply });
    default:
      return allCommand(L, tools, { ...opts, noAsr: args["no-asr"] });
  }
}

try {
  if (command === "status") {
    console.log(renderStatus(readStatus(MATERIALS)));
    process.exit(0);
  }
  if (command === "audition") process.exit((await auditionCommand(path.resolve(args.out), tools)).ok ? 0 : 1);

  const multi = slugs.length > 1;
  const rows = new Map(readStatus(MATERIALS).map((r) => [r.slug, r]));
  const done: string[] = [];
  const failed: string[] = [];
  const skipped: [string, string][] = [];
  for (const slug of slugs) {
    if (multi) {
      console.log(`\n== ${slug}`);
      const row = rows.get(slug);
      const reason = row ? skipReason(command, row, args.force) : "no listening paper in its test.json";
      if (reason) {
        console.log(`  skipped: ${reason}`);
        skipped.push([slug, reason]);
        continue;
      }
    }
    try {
      ((await run(slug)).ok ? done : failed).push(slug);
    } catch (e) {
      // One test's trouble (a missing file, a model that fell over) must not stop the others.
      if (!multi) throw e;
      console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
      failed.push(slug);
    }
  }
  if (multi) {
    console.log(`\n${command}: ${done.length} done, ${skipped.length} skipped, ${failed.length} failed`);
    for (const [slug, reason] of skipped) console.log(`  skipped ${slug}: ${reason}`);
    if (failed.length) console.log(`  failed: ${failed.join(", ")}`);
  }
  process.exit(failed.length === 0 ? 0 : 1);
} catch (e) {
  die(e instanceof Error ? e.message : String(e));
}

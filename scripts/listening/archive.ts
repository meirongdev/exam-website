import fs from "node:fs";
import { sha256Hex } from "@/content/audio";
import type { ListeningScript } from "@/listening/schema";
import { voicesHash, type VoicesConfig } from "@/listening/voices";
import { AssetNotFoundError, readAsset, writeAsset } from "@/storage/assets";
import type { Layout } from "./layout";
import type { AudioManifest } from "./manifest";
import { renderSrt, renderTranscript, renderVtt } from "./subtitles";

/**
 * Archiving a finished listening set into the asset store (S3 / Garage): the audio, the subtitles,
 * the transcript the audio was made from, and a record of how. It is for keeping and for re-linking, not for serving:
 *
 *   archive/listening/<slug>/<date>-<hash>/
 *     script.json  transcript.txt  audio.json  voices.json
 *     audio/part-N.mp3   subtitles/part-N.vtt  subtitles/part-N.srt
 *     check.md  qa.md                              (reports, as of the last run)
 *
 * Nothing under `archive/` is readable by students (the asset route lets them read only
 * `tests/<slug>/crops|audio/*`, see studentCanReadAsset); the transcript gives the answers away. The
 * folder name carries a hash of everything that makes the set what it is, so the same set is the same
 * folder (archiving twice is a no-op), a changed set is a new folder, and nothing is ever overwritten.
 * The copy students hear is a separate, content-hashed object that `pnpm attach-audio` makes from the same files.
 */

export const ARCHIVE_PREFIX = "archive/listening";

export class ArchiveError extends Error {}

export type ArchiveFile = {
  /** Path inside the set's folder. */
  rel: string;
  bytes: Buffer;
  /** A report that may be newer than the set it sits in (qa can be re-run); everything else is fixed by the set's name. */
  annotation: boolean;
};

export type ArchiveSet = { slug: string; id: string; prefix: string; files: ArchiveFile[]; warnings: string[] };

const text = (s: string) => Buffer.from(s, "utf8");

/** Reads the finished set from disk and checks that its parts belong together. Writes nothing. */
export function collectArchive(L: Layout, manifest: AudioManifest, script: ListeningScript, voices: VoicesConfig): ArchiveSet {
  const warnings: string[] = [];
  const files: ArchiveFile[] = [];
  const add = (rel: string, bytes: Buffer, annotation = false) => files.push({ rel, bytes, annotation });

  if (manifest.slug !== L.slug) throw new ArchiveError(`audio.json is for "${manifest.slug}", not "${L.slug}"`);
  if (manifest.parts.length === 0) throw new ArchiveError("no Part has been built");
  const missing = script.parts.map((p) => p.number).filter((n) => !manifest.parts.some((p) => p.part === n));
  if (missing.length) warnings.push(`Part ${missing.join(", ")} of the transcript ${missing.length > 1 ? "have" : "has"} no audio yet; the archive is incomplete`);

  for (const entry of manifest.parts) {
    const file = L.audio(entry.part);
    if (!fs.existsSync(file)) throw new ArchiveError(`Part ${entry.part}: ${file} is missing`);
    const bytes = fs.readFileSync(file);
    if (sha256Hex(bytes) !== entry.sha256) throw new ArchiveError(`Part ${entry.part}: the audio file is not the one audio.json describes; run build again`);
    add(`audio/part-${entry.part}.mp3`, bytes);
    add(`subtitles/part-${entry.part}.vtt`, text(renderVtt(entry)));
    add(`subtitles/part-${entry.part}.srt`, text(renderSrt(entry)));
  }

  if (!fs.existsSync(L.script)) throw new ArchiveError(`${L.script} is missing`);
  add("script.json", fs.readFileSync(L.script));
  add("transcript.txt", text(renderTranscript(L.slug, script)));
  add("audio.json", fs.readFileSync(L.manifest));
  if (voicesHash(voices) === manifest.voicesHash) add("voices.json", text(`${JSON.stringify(voices, null, 2)}\n`));
  else warnings.push("voices.json has changed since the build, so the voice settings are not archived (audio.json has their hash)");

  for (const [name, file] of [["check.md", L.check], ["qa.md", L.qa]] as const) {
    if (fs.existsSync(file)) add(name, fs.readFileSync(file), true);
    else warnings.push(`no ${name}: ${name === "qa.md" ? "run qa before archiving" : "run check"}`);
  }
  if (fs.existsSync(L.qa) && fs.statSync(L.qa).mtimeMs < fs.statSync(L.manifest).mtimeMs) warnings.push("qa.md is older than audio.json: run qa again");

  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const fingerprint = sha256Hex(text(JSON.stringify(files.filter((f) => !f.annotation).map((f) => [f.rel, sha256Hex(f.bytes)])))).slice(0, 8);
  const id = `${manifest.builtAt.slice(0, 10)}-${fingerprint}`;
  return { slug: L.slug, id, prefix: `${ARCHIVE_PREFIX}/${L.slug}/${id}`, files, warnings };
}

export type FileState = "new" | "unchanged" | "update" | "conflict";
export type ArchiveResult = { states: { rel: string; key: string; size: number; state: FileState }[] };

async function existing(key: string): Promise<Buffer | null> {
  try {
    return await readAsset(key);
  } catch (e) {
    if (e instanceof AssetNotFoundError) return null;
    throw e;
  }
}

/**
 * Compares the set with what the store holds; with `apply`, writes what is missing and reads every
 * written file back to compare. A file that exists with other bytes is a conflict (nothing is
 * overwritten), except a report, which is replaced by its newer version. Nothing is written if there is a conflict.
 */
export async function storeArchive(set: ArchiveSet, apply: boolean): Promise<ArchiveResult> {
  const states: ArchiveResult["states"] = [];
  const todo: ArchiveFile[] = [];
  for (const f of set.files) {
    const key = `${set.prefix}/${f.rel}`;
    const there = await existing(key);
    const state: FileState = there === null ? "new" : there.equals(f.bytes) ? "unchanged" : f.annotation ? "update" : "conflict";
    states.push({ rel: f.rel, key, size: f.bytes.length, state });
    if (state === "new" || state === "update") todo.push(f);
  }
  const conflicts = states.filter((s) => s.state === "conflict");
  if (conflicts.length) throw new ArchiveError(`${conflicts.length} file(s) already exist with other content (${conflicts.map((c) => c.rel).join(", ")}); the folder name should have prevented this, so the store was changed by hand: nothing written`);
  if (!apply) return { states };

  for (const f of todo) {
    const key = `${set.prefix}/${f.rel}`;
    await writeAsset(key, f.bytes);
    if (!(await readAsset(key)).equals(f.bytes)) throw new ArchiveError(`${key} reads back different from what was written`);
  }
  return { states };
}

import fs from "node:fs";
import path from "node:path";

/** Where a test's listening files are. Everything is under materials/<slug>/, which git ignores. */
export function layout(slug: string, root = path.join(process.cwd(), "materials")) {
  const test = path.join(root, slug);
  const dir = path.join(test, "listening");
  return {
    slug,
    test,
    dir,
    keyPdf: path.join(test, "source", "key.pdf"),
    document: path.join(test, "test.json"),
    keySheet: path.join(test, "key.json"),
    script: path.join(dir, "script.json"),
    /** The transcript as plain text, made from script.json for reading. */
    transcript: path.join(dir, "transcript.txt"),
    check: path.join(dir, "check.md"),
    plan: (part: number) => path.join(dir, "plan", `part-${part}.json`),
    planDir: path.join(dir, "plan"),
    /** One file per synthesized cue, shared by every Part (and by a re-run). */
    cacheDir: path.join(dir, "cache"),
    audioDir: path.join(dir, "audio"),
    audio: (part: number) => path.join(dir, "audio", `part-${part}.mp3`),
    manifest: path.join(dir, "audio.json"),
    /** Timed subtitles of each finished Part, made by `build`. */
    subtitleDir: path.join(dir, "subtitles"),
    vtt: (part: number) => path.join(dir, "subtitles", `part-${part}.vtt`),
    srt: (part: number) => path.join(dir, "subtitles", `part-${part}.srt`),
    /** What `archive --apply` last stored, and where. */
    archiveReceipt: path.join(dir, "archive.json"),
    qa: path.join(dir, "qa.md"),
    qaCacheDir: path.join(dir, "qa-cache"),
    auditionDir: path.join(dir, "audition"),
  };
}
export type Layout = ReturnType<typeof layout>;

/** Writes a file so that a reader never sees half of it, and a crash leaves the old one. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { tests } from "@/db/schema";
import { MAX_AUDIO_PLAYS } from "@/schema/content";
import { AssetNotFoundError, readAsset, removeAsset, writeAsset } from "@/storage/assets";
import { audioKey, looksLikeMp3, MAX_AUDIO_BYTES, partNumberFromFilename, sha256Hex } from "./audio";
import { loadTest, setPartAudios } from "./repository";

/**
 * Link finished audio files to the Parts of a Listening paper: put each file in the asset store under
 * a key that carries a hash of its bytes, then point `parts.audio_asset` at that key. This is how
 * audio reaches the site (there is no upload form): the files are made offline, the store holds
 * them, and the database holds only the links. Run through `pnpm attach-audio`.
 *
 * Order: every problem is found first and nothing is written if there is one; files go to the store
 * and are read back before any link is changed, so a link never points at a file that is not
 * there; the links change in one transaction. A file that is replaced stays in the store unless
 * asked otherwise (`deleteReplaced`): a student may still have an attempt open on the old link.
 */

export type AudioInput = { name: string; bytes: Buffer };

export type AttachEntry = {
  part: number;
  partId: number;
  file: string;
  size: number;
  key: string;
  /** The link the Part had before; null when it had none. */
  previous: string | null;
};

export type AttachPlan = {
  slug: string;
  paperId: number;
  plays: number;
  entries: AttachEntry[];
  /** Parts of the paper that no file was given for: left as they are. */
  untouched: number[];
  /** Everything that stops this from being applied. Empty means it can be. */
  problems: string[];
};

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Reads the database and checks the files. Writes nothing. */
export async function planAttach(db: Db, slug: string, files: readonly AudioInput[], opts: { plays?: number } = {}): Promise<AttachPlan> {
  const plays = opts.plays ?? 1;
  const problems: string[] = [];
  const plan: AttachPlan = { slug, paperId: 0, plays, entries: [], untouched: [], problems };

  if (!Number.isInteger(plays) || plays < 1 || plays > MAX_AUDIO_PLAYS) problems.push(`播放次数要在 1 到 ${MAX_AUDIO_PLAYS} 之间`);

  const [row] = await db.select({ id: tests.id }).from(tests).where(eq(tests.slug, slug));
  if (!row) {
    problems.push(`数据库里没有试卷 "${slug}"`);
    return plan;
  }
  const test = (await loadTest(db, row.id))!;
  const paper = test.papers.find((p) => p.kind === "listening");
  if (!paper) {
    problems.push(`"${slug}" 没有听力卷`);
    return plan;
  }
  plan.paperId = paper.id;
  if (paper.status === "published") problems.push("听力卷已发布，先在后台取消发布再换音频");
  if (files.length === 0) problems.push("没有音频文件");

  const seen = new Map<number, string>();
  for (const file of files) {
    const part = partNumberFromFilename(file.name);
    if (part == null) {
      problems.push(`${file.name}：文件名里要有且只有一个 Part 编号，例如 part-1.mp3`);
      continue;
    }
    const target = paper.parts.find((p) => p.number === part);
    if (!target) {
      problems.push(`${file.name}：听力卷没有 Part ${part}`);
      continue;
    }
    if (seen.has(part)) {
      problems.push(`${file.name}：Part ${part} 已经有 ${seen.get(part)}，一个 Part 只能有一个文件`);
      continue;
    }
    seen.set(part, file.name);
    if (file.bytes.length === 0) {
      problems.push(`${file.name}：文件是空的`);
      continue;
    }
    if (file.bytes.length > MAX_AUDIO_BYTES) {
      problems.push(`${file.name}：${mb(file.bytes.length)}，超过 ${mb(MAX_AUDIO_BYTES)}。服务器把每个文件整份放在内存里供多人同时播放，请降低码率或缩短后重新编码`);
      continue;
    }
    if (!looksLikeMp3(file.bytes)) {
      problems.push(`${file.name}：不是 MP3（文件头不对）`);
      continue;
    }
    plan.entries.push({
      part,
      partId: target.id,
      file: file.name,
      size: file.bytes.length,
      key: audioKey(slug, part, file.bytes),
      previous: target.audioAsset,
    });
  }
  plan.entries.sort((a, b) => a.part - b.part);
  plan.untouched = paper.parts.map((p) => p.number).filter((n) => !seen.has(n));
  return plan;
}

export type AttachResult = {
  /** Keys written to the store (files already there with the same bytes are not counted). */
  uploaded: string[];
  /** Entries whose link was already this key. */
  unchanged: string[];
  /** Replaced files that were deleted from the store. */
  deleted: string[];
  /** Replaced files left in the store. */
  kept: string[];
};

/** Puts the files in the store, checks them by reading them back, then updates the links. Throws, with no link changed, if anything fails before that. */
export async function applyAttach(db: Db, plan: AttachPlan, files: readonly AudioInput[], opts: { deleteReplaced?: boolean } = {}): Promise<AttachResult> {
  if (plan.problems.length) throw new Error(`cannot attach: ${plan.problems[0]}`);
  const byName = new Map(files.map((f) => [f.name, f.bytes]));
  const uploaded: string[] = [];

  for (const e of plan.entries) {
    const bytes = byName.get(e.file)!;
    let existing: Buffer | null = null;
    try {
      existing = await readAsset(e.key);
    } catch (err) {
      if (!(err instanceof AssetNotFoundError)) throw err;
    }
    if (existing) {
      // The key is a hash of the bytes, so this can only differ through a hash collision or a damaged object.
      if (sha256Hex(existing) !== sha256Hex(bytes)) throw new Error(`${e.key} is already in the store with different bytes: not overwriting`);
      continue;
    }
    await writeAsset(e.key, bytes);
    const back = await readAsset(e.key);
    if (sha256Hex(back) !== sha256Hex(bytes)) throw new Error(`${e.key} did not read back the same: not linking it`);
    uploaded.push(e.key);
  }

  await setPartAudios(
    db,
    plan.entries.map((e) => ({ partId: e.partId, audioAsset: e.key, audioPlays: plan.plays })),
  );

  const unchanged = plan.entries.filter((e) => e.previous === e.key).map((e) => e.key);
  const replaced = plan.entries.flatMap((e) => (e.previous && e.previous !== e.key ? [e.previous] : []));
  const deleted: string[] = [];
  if (opts.deleteReplaced) {
    for (const key of replaced) {
      await removeAsset(key);
      deleted.push(key);
    }
  }
  return { uploaded, unchanged, deleted, kept: opts.deleteReplaced ? [] : replaced };
}

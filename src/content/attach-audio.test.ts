import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, type Db } from "@/db";
import { toStudentPaper } from "@/attempts/view";
import { TestDocument } from "@/schema/content";
import { AssetNotFoundError, readAsset, writeAsset } from "@/storage/assets";
import { applyAttach, planAttach, type AudioInput } from "./attach-audio";
import { audioKey, MAX_AUDIO_BYTES } from "./audio";
import { insertTestDocument, loadTest, setPaperStatus } from "./repository";

/** A short run of valid-looking MPEG frames; `tag` makes two files differ. */
function mp3(tag: string, frames = 4): Buffer {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  return Buffer.concat([...Array.from({ length: frames }, () => frame), Buffer.from(tag)]);
}
const file = (name: string, tag = name): AudioInput => ({ name, bytes: mp3(tag) });

const listening = TestDocument.parse({
  slug: "sample-listening",
  title: "Sample listening",
  source: { file: "s.pdf", pageCount: 1 },
  papers: [
    {
      kind: "listening",
      durationMin: 30,
      parts: [1, 2, 3].map((n) => ({
        number: n,
        instructions: "Listen.",
        sourcePages: [1],
        items: [{ number: n, prompt: { type: "mcq", stem: "Q?", options: [{ key: "A", text: "a" }, { key: "B", text: "b" }] }, answer: { kind: "choice", correct: "A" }, answerSource: "admin" }],
      })),
    },
    {
      kind: "reading_writing",
      durationMin: 60,
      parts: [{ number: 1, instructions: "Choose.", sourcePages: [1], items: [{ number: 1, prompt: { type: "mcq", stem: "Q?", options: [{ key: "A", text: "a" }, { key: "B", text: "b" }] }, answer: { kind: "choice", correct: "A" }, answerSource: "admin" }] }],
    },
  ],
});

let root: string;
let db: Db;
let testId: number;
const before = process.env.ASSETS_DIR;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "exam-audio-"));
  process.env.ASSETS_DIR = root;
  db = await createMemoryDb();
  testId = await insertTestDocument(db, listening, []);
});
afterEach(async () => {
  if (before === undefined) delete process.env.ASSETS_DIR;
  else process.env.ASSETS_DIR = before;
  await fs.rm(root, { recursive: true, force: true });
});

const listeningPaper = async () => (await loadTest(db, testId))!.papers.find((p) => p.kind === "listening")!;

describe("planAttach", () => {
  it("maps files to Parts by name and says which Parts were left alone", async () => {
    const plan = await planAttach(db, "sample-listening", [file("part-2.mp3"), file("part-1.mp3")]);
    expect(plan.problems).toEqual([]);
    expect(plan.entries.map((e) => [e.part, e.file, e.previous])).toEqual([[1, "part-1.mp3", null], [2, "part-2.mp3", null]]);
    expect(plan.untouched).toEqual([3]);
    expect(plan.entries[0].key).toBe(audioKey("sample-listening", 1, mp3("part-1.mp3")));
  });

  it("writes nothing while planning", async () => {
    await planAttach(db, "sample-listening", [file("part-1.mp3")]);
    expect((await listeningPaper()).parts[0].audioAsset).toBeNull();
    await expect(readAsset(audioKey("sample-listening", 1, mp3("part-1.mp3")))).rejects.toBeInstanceOf(AssetNotFoundError);
  });

  it("reports every problem it finds, not only the first", async () => {
    const plan = await planAttach(db, "sample-listening", [
      file("intro.mp3"), // no Part in the name
      file("part-9.mp3"), // no such Part
      file("part-1.mp3"),
      file("part-1 again.mp3"), // second file for Part 1
      { name: "part-2.mp3", bytes: Buffer.from("RIFF....WAVE") }, // not an mp3
      { name: "part-3.mp3", bytes: Buffer.alloc(0) },
    ]);
    expect(plan.problems).toHaveLength(5);
    expect(plan.problems.join("\n")).toMatch(/intro\.mp3.*Part 编号/);
    expect(plan.problems.join("\n")).toMatch(/part-9\.mp3.*没有 Part 9/);
    expect(plan.problems.join("\n")).toMatch(/part-1 again\.mp3.*只能有一个文件/);
    expect(plan.problems.join("\n")).toMatch(/part-2\.mp3.*不是 MP3/);
    expect(plan.problems.join("\n")).toMatch(/part-3\.mp3.*空的/);
  });

  it("refuses a file the serving cache could not hold", async () => {
    const big = { name: "part-1.mp3", bytes: Buffer.concat([mp3("x"), Buffer.alloc(MAX_AUDIO_BYTES)]) };
    const plan = await planAttach(db, "sample-listening", [big]);
    expect(plan.problems.join()).toMatch(/超过 8\.0 MB/);
  });

  it("refuses an unknown test, a test without a listening paper, no files, and a published paper", async () => {
    expect((await planAttach(db, "nope", [file("part-1.mp3")])).problems.join()).toMatch(/没有试卷 "nope"/);
    expect((await planAttach(db, "sample-listening", [])).problems.join()).toMatch(/没有音频文件/);
    await setPaperStatus(db, (await listeningPaper()).id, "published");
    expect((await planAttach(db, "sample-listening", [file("part-1.mp3")])).problems.join()).toMatch(/已发布/);

    const rwOnly = TestDocument.parse({ ...listening, slug: "rw-only", papers: [listening.papers[1]] });
    await insertTestDocument(db, rwOnly, []);
    expect((await planAttach(db, "rw-only", [file("part-1.mp3")])).problems.join()).toMatch(/没有听力卷/);
  });

  it("checks the number of plays", async () => {
    expect((await planAttach(db, "sample-listening", [file("part-1.mp3")], { plays: 0 })).problems.join()).toMatch(/播放次数/);
    expect((await planAttach(db, "sample-listening", [file("part-1.mp3")], { plays: 4 })).problems.join()).toMatch(/播放次数/);
  });
});

describe("applyAttach", () => {
  it("stores the files, links the Parts and sets the plays; the student view carries both", async () => {
    const files = [file("part-1.mp3"), file("part-2.mp3")];
    const plan = await planAttach(db, "sample-listening", files, { plays: 2 });
    const result = await applyAttach(db, plan, files);
    expect(result.uploaded).toHaveLength(2);

    const paper = await listeningPaper();
    expect(paper.parts[0]).toMatchObject({ audioAsset: audioKey("sample-listening", 1, files[0].bytes), audioPlays: 2 });
    expect(paper.parts[1].audioAsset).toBe(audioKey("sample-listening", 2, files[1].bytes));
    expect(paper.parts[2]).toMatchObject({ audioAsset: null, audioPlays: 1 }); // untouched
    expect((await readAsset(paper.parts[0].audioAsset!)).equals(files[0].bytes)).toBe(true);

    const view = toStudentPaper("t", paper, paper.parts.flatMap((p) => p.items.map((i) => i.id)));
    expect(view.parts[0]).toMatchObject({ audioAsset: paper.parts[0].audioAsset, audioPlays: 2 });
  });

  it("is repeatable: the same files again change nothing", async () => {
    const files = [file("part-1.mp3")];
    await applyAttach(db, await planAttach(db, "sample-listening", files), files);
    const again = await planAttach(db, "sample-listening", files);
    const result = await applyAttach(db, again, files);
    expect(result.uploaded).toEqual([]);
    expect(result.unchanged).toEqual([audioKey("sample-listening", 1, files[0].bytes)]);
  });

  it("keeps a replaced file unless told to delete it", async () => {
    const first = [file("part-1.mp3", "first")];
    await applyAttach(db, await planAttach(db, "sample-listening", first), first);
    const oldKey = (await listeningPaper()).parts[0].audioAsset!;

    const second = [file("part-1.mp3", "second")];
    const kept = await applyAttach(db, await planAttach(db, "sample-listening", second), second);
    expect(kept.kept).toEqual([oldKey]);
    expect((await readAsset(oldKey)).length).toBeGreaterThan(0);
    const newKey = (await listeningPaper()).parts[0].audioAsset!;
    expect(newKey).not.toBe(oldKey);

    const third = [file("part-1.mp3", "third")];
    const gone = await applyAttach(db, await planAttach(db, "sample-listening", third), third, { deleteReplaced: true });
    expect(gone.deleted).toEqual([newKey]);
    await expect(readAsset(newKey)).rejects.toBeInstanceOf(AssetNotFoundError);
    expect((await readAsset(oldKey)).length).toBeGreaterThan(0); // only what this run replaced
  });

  it("does not overwrite an object that is under the key with other bytes, and links nothing", async () => {
    const files = [file("part-1.mp3"), file("part-2.mp3")];
    const plan = await planAttach(db, "sample-listening", files);
    await writeAsset(plan.entries[1].key, Buffer.from("something else"));
    await expect(applyAttach(db, plan, files)).rejects.toThrow(/different bytes/);
    expect((await listeningPaper()).parts.map((p) => p.audioAsset)).toEqual([null, null, null]);
  });

  it("refuses a plan with problems, and a paper that was published after planning", async () => {
    const files = [file("part-1.mp3")];
    const bad = await planAttach(db, "sample-listening", [file("intro.mp3")]);
    await expect(applyAttach(db, bad, [file("intro.mp3")])).rejects.toThrow(/cannot attach/);

    const plan = await planAttach(db, "sample-listening", files);
    await setPaperStatus(db, plan.paperId, "published");
    await expect(applyAttach(db, plan, files)).rejects.toThrow(/published/);
    expect((await listeningPaper()).parts[0].audioAsset).toBeNull();
  });
});

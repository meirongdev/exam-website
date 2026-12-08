import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, schema, type Db } from "@/db";
import { insertTestDocument, loadTest, setPaperStatus, updateItem } from "@/content/repository";
import { TestDocument } from "@/schema/content";
import { createFsStore } from "@/storage/fs-store";
import {
  contentCounts,
  copyContent,
  isHomelabHost,
  nonHomelabTarget,
  listLocalFiles,
  migrationsExpected,
  missingReferenced,
  referencedAssetKeys,
  sourceProblems,
  targetProblems,
  uploadAssets,
  verifyAssets,
  verifyContent,
} from "./content-migration";

const doc = TestDocument.parse({
  slug: "sample",
  title: "Sample Test",
  source: { file: "s.pdf", pageCount: 2 },
  papers: [
    {
      kind: "reading_writing",
      durationMin: 60,
      parts: [
        {
          number: 1,
          instructions: "Choose.",
          sourcePages: [1],
          items: [1, 2].map((n) => ({
            number: n,
            prompt: { type: "mcq", stem: `Q${n}?`, options: [{ key: "A", text: "apple" }, { key: "B", text: "banana" }] },
            answer: { kind: "choice", correct: "B" },
            answerSource: "admin",
          })),
        },
        {
          number: 2,
          instructions: "One word.",
          sourcePages: [2],
          items: [{ number: 3, prompt: { type: "cloze_text" }, answer: { kind: "text", accepted: ["up"], format: "word" }, answerSource: "admin" }],
        },
      ],
    },
  ],
});

const pages = [
  { page: 1, path: "tests/sample/pages/p1.png", width: 10, height: 10 },
  { page: 2, path: "tests/sample/pages/p2.png", width: 10, height: 10 },
];

let source: Db;
let target: Db;

beforeEach(async () => {
  source = await createMemoryDb();
  const testId = await insertTestDocument(source, doc, pages);
  const t = (await loadTest(source, testId))!;
  await setPaperStatus(source, t.papers[0].id, "published");
  await updateItem(source, t.papers[0].parts[0].items[0].id, { explanation: "Because bananas." });
  target = await createMemoryDb();
});

describe("copying content", () => {
  it("copies every content table with its ids and leaves the two databases identical", async () => {
    expect(await copyContent(source, target)).toEqual({ tests: 1, papers: 1, parts: 2, items: 3, assets: 2 });
    expect(await contentCounts(target)).toEqual(await contentCounts(source));
    const checks = await verifyContent(source, target);
    expect(checks.every((c) => c.ok)).toBe(true);
    expect(checks.map((c) => c.table)).toEqual(["tests", "papers", "parts", "items", "assets"]);
  });

  it("keeps the published status and review edits", async () => {
    await copyContent(source, target);
    const t = (await loadTest(target, 1))!;
    expect(t.papers[0].status).toBe("published");
    expect(t.papers[0].parts[0].items[0].explanation).toBe("Because bananas.");
  });

  it("moves the sequences past the copied ids so later inserts do not collide", async () => {
    await copyContent(source, target);
    const id = await insertTestDocument(target, TestDocument.parse({ ...doc, slug: "second" }), []);
    expect(id).toBeGreaterThan(1);
    const rows = await target.select({ id: schema.items.id }).from(schema.items);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it("sets the sequences of an empty source to a usable start", async () => {
    const empty = await createMemoryDb();
    const fresh = await createMemoryDb();
    await copyContent(empty, fresh);
    expect(await insertTestDocument(fresh, doc, [])).toBe(1);
  });

  it("rolls everything back when a row fails", async () => {
    await copyContent(source, target);
    await expect(copyContent(source, target)).rejects.toThrow();
    expect(await contentCounts(target)).toEqual(await contentCounts(source));
  });

  it("notices a value that differs between the two databases", async () => {
    await copyContent(source, target);
    await target.update(schema.items).set({ points: 9 }).where(eq(schema.items.number, 2));
    const checks = await verifyContent(source, target);
    expect(checks.filter((c) => !c.ok).map((c) => c.table)).toEqual(["items"]);
  });

  it("notices a missing row", async () => {
    await copyContent(source, target);
    await target.delete(schema.items).where(eq(schema.items.number, 3));
    const items = (await verifyContent(source, target)).find((c) => c.table === "items")!;
    expect(items).toMatchObject({ source: 3, target: 2, ok: false });
  });
});

describe("where the material may be written", () => {
  it("allows loopback (a port-forward) and in-cluster names only", () => {
    for (const h of ["127.0.0.1", "localhost", "[::1]", "garage.garage.svc", "apps-pg.databases.svc.cluster.local"]) expect(isHomelabHost(h)).toBe(true);
    for (const h of ["s3.amazonaws.com", "exam-assets.s3.ap-northeast-1.amazonaws.com", "garage.example.com", "10.0.0.5", "evil-localhost.com"]) expect(isHomelabHost(h)).toBe(false);
  });

  it("checks the database and storage addresses a script is about to write to", () => {
    expect(nonHomelabTarget({})).toBeNull(); // local PGlite and disk
    expect(nonHomelabTarget({ DATABASE_URL: "postgres://u:p@127.0.0.1:5432/exam", S3_ENDPOINT: "http://garage.garage.svc:3900", S3_BUCKET: "b" })).toBeNull();
    expect(nonHomelabTarget({ S3_ENDPOINT: "https://s3.amazonaws.com", S3_BUCKET: "b" })).toMatch(/S3_ENDPOINT points at s3\.amazonaws\.com/);
    expect(nonHomelabTarget({ DATABASE_URL: "postgres://u:p@db.example.com/exam" })).toMatch(/DATABASE_URL points at db\.example\.com/);
    expect(nonHomelabTarget({ DATABASE_URL: "not a url" })).toMatch(/not a URL/);
    expect(nonHomelabTarget({ S3_BUCKET: "b" })).toMatch(/S3_ENDPOINT is not/);
  });
});

describe("checks before writing", () => {
  it("refuses a source that holds student data", async () => {
    expect(await sourceProblems(source)).toEqual([]);
    await source.insert(schema.students).values({ username: "alice", displayName: "Alice", passwordHash: "x" });
    expect(await sourceProblems(source)).toEqual(["the source has 1 rows in students: student data is not migrated by this tool"]);
  });

  it("accepts an empty, migrated target", async () => {
    expect(await targetProblems(target)).toEqual([]);
  });

  it("refuses a target that already has content", async () => {
    await copyContent(source, target);
    const problems = await targetProblems(target);
    expect(problems.length).toBe(5);
    expect(problems[0]).toContain("already has 1 rows in tests");
  });

  it("refuses a target without tables", async () => {
    const bare = drizzlePglite(new PGlite(), { schema }) as unknown as Db;
    expect(await targetProblems(bare)).toEqual([expect.stringContaining("run pnpm db:migrate")]);
  });

  it("refuses a target whose schema is behind", async () => {
    const problems = await targetProblems(target, migrationsExpected() + 1);
    expect(problems).toEqual([expect.stringContaining(`${migrationsExpected()} of ${migrationsExpected() + 1} migrations`)]);
  });
});

describe("assets", () => {
  let dir: string;
  let from: string;
  let to: string;

  const put = (root: string, rel: string, data: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), data);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-ops-test-"));
    from = path.join(dir, "from");
    to = path.join(dir, "to");
    put(from, "tests/sample/pages/p1.png", "page one");
    put(from, "tests/sample/pages/p2.png", "page two");
    put(from, "tests/sample/crops/c1.png", "crop");
    put(from, ".DS_Store", "junk");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("lists files by relative posix key and skips dotfiles", () => {
    expect(listLocalFiles(from)).toEqual([
      { key: "tests/sample/crops/c1.png", size: 4 },
      { key: "tests/sample/pages/p1.png", size: 8 },
      { key: "tests/sample/pages/p2.png", size: 8 },
    ]);
    expect(listLocalFiles(path.join(dir, "nope"))).toEqual([]);
  });

  it("uploads every file under its key, verifies it, and can be rerun", async () => {
    const store = createFsStore(to);
    const files = listLocalFiles(from);
    const progress: number[] = [];
    await uploadAssets(from, store, files, { onProgress: (n) => progress.push(n) });
    await uploadAssets(from, store, files);
    expect(progress).toEqual([1, 2, 3]);
    expect(fs.readFileSync(path.join(to, "tests/sample/crops/c1.png"), "utf8")).toBe("crop");
    expect(await verifyAssets(from, store, files)).toEqual({ checked: 3, missing: [], mismatched: [] });
  });

  it("reports files that are missing or differ in the store", async () => {
    const store = createFsStore(to);
    const files = listLocalFiles(from);
    await uploadAssets(from, store, files);
    fs.writeFileSync(path.join(to, "tests/sample/pages/p1.png"), "tampered");
    fs.rmSync(path.join(to, "tests/sample/crops/c1.png"));
    expect(await verifyAssets(from, store, files)).toEqual({
      checked: 3,
      missing: ["tests/sample/crops/c1.png"],
      mismatched: ["tests/sample/pages/p1.png"],
    });
  });

  it("finds every key the content refers to and the ones without a file", async () => {
    await source.update(schema.parts).set({ audioAsset: "tests/sample/audio/part1.mp3" }).where(eq(schema.parts.number, 1));
    await source
      .update(schema.items)
      .set({ prompt: { type: "mcq_image", image: "tests/sample/crops/c1.png" } as never })
      .where(eq(schema.items.number, 1));
    const referenced = await referencedAssetKeys(source);
    expect(referenced).toEqual([
      "tests/sample/audio/part1.mp3",
      "tests/sample/crops/c1.png",
      "tests/sample/pages/p1.png",
      "tests/sample/pages/p2.png",
    ]);
    expect(missingReferenced(referenced, listLocalFiles(from))).toEqual(["tests/sample/audio/part1.mp3"]);
  });
});

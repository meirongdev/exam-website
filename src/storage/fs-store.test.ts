import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFsStore } from "./fs-store";
import { AssetNotFoundError, InvalidAssetPathError } from "./store";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "exam-assets-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("fs store", () => {
  it("round-trips bytes, creating directories as needed", async () => {
    const store = createFsStore(root);
    await store.write("tests/a/pages/p1.png", Buffer.from([1, 2, 3]), "image/png");
    expect([...(await store.read("tests/a/pages/p1.png"))]).toEqual([1, 2, 3]);
  });

  it("reports a missing file or a directory as not found", async () => {
    const store = createFsStore(root);
    await store.write("tests/a/pages/p1.png", Buffer.from("x"), "image/png");
    await expect(store.read("tests/a/pages/missing.png")).rejects.toBeInstanceOf(AssetNotFoundError);
    await expect(store.read("tests/a/pages")).rejects.toBeInstanceOf(AssetNotFoundError);
  });

  it("refuses keys that leave the root", async () => {
    const store = createFsStore(root);
    await expect(store.read("../outside.txt")).rejects.toBeInstanceOf(InvalidAssetPathError);
    await expect(store.write("a/../../outside.txt", Buffer.from("x"), "text/plain")).rejects.toBeInstanceOf(InvalidAssetPathError);
  });

  it("removes one file and nothing else, and a missing file is not an error", async () => {
    const store = createFsStore(root);
    await store.write("tests/a/audio/p1.mp3", Buffer.from("1"), "audio/mpeg");
    await store.write("tests/a/audio/p2.mp3", Buffer.from("2"), "audio/mpeg");
    await store.remove("tests/a/audio/p1.mp3");
    await expect(store.read("tests/a/audio/p1.mp3")).rejects.toBeInstanceOf(AssetNotFoundError);
    expect((await store.read("tests/a/audio/p2.mp3")).toString()).toBe("2");
    await expect(store.remove("tests/a/audio/p1.mp3")).resolves.toBeUndefined();
    await expect(store.remove("../outside.mp3")).rejects.toBeInstanceOf(InvalidAssetPathError);
  });

  it("removes a directory but not its siblings", async () => {
    const store = createFsStore(root);
    await store.write("tests/ket-1/pages/p1.png", Buffer.from("a"), "image/png");
    await store.write("tests/ket-10/pages/p1.png", Buffer.from("b"), "image/png");
    await store.removeDir("tests/ket-1");
    await expect(store.read("tests/ket-1/pages/p1.png")).rejects.toBeInstanceOf(AssetNotFoundError);
    expect((await store.read("tests/ket-10/pages/p1.png")).toString()).toBe("b");
  });

  it("treats removing a directory that does not exist as done", async () => {
    await expect(createFsStore(root).removeDir("tests/none")).resolves.toBeUndefined();
  });
});

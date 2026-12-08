import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha256Hex } from "@/content/audio";
import { layout } from "./layout";
import { readStatus, renderStatus, skipReason } from "./status";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "listening-status-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (file: string, data: string | Buffer) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
};
const test = (slug: string, opts: { listening?: boolean; keySha?: string; origin?: string; missing?: string[] } = {}) => {
  const L = layout(slug, root);
  put(L.document, JSON.stringify({ slug, title: `Test ${slug}`, papers: [{ kind: "reading_writing", parts: [{ number: 1 }] }, ...(opts.listening === false ? [] : [{ kind: "listening", parts: [{ number: 2 }, { number: 1 }] }])] }));
  put(path.join(L.test, "manifest.json"), JSON.stringify({ origin: opts.origin, missing: opts.missing, files: opts.keySha ? { "source/key.pdf": { originalName: "Key.pdf", sha256: opts.keySha } } : {} }));
  return L;
};

describe("readStatus", () => {
  it("lists only tests that have a listening paper, in name order, with their Parts", () => {
    test("b-test");
    test("a-test");
    test("no-listening", { listening: false });
    put(path.join(root, "only-manifest", "manifest.json"), "{}");
    put(path.join(root, "README.md"), "x");
    const rows = readStatus(root);
    expect(rows.map((r) => r.slug)).toEqual(["a-test", "b-test"]);
    expect(rows[0]).toMatchObject({ title: "Test a-test", parts: [1, 2], keyPdf: "missing", script: false, check: "none", planned: 0, built: 0, qa: "none", archived: null, noTranscriptSource: false });
  });

  it("tells a missing key.pdf from the right one and from another file, using the manifest's hash", () => {
    const key = Buffer.from("the key");
    const L = test("t", { keySha: sha256Hex(key) });
    expect(readStatus(root)[0]).toMatchObject({ keyPdf: "missing", keyPdfExpected: { originalName: "Key.pdf", sha256: sha256Hex(key) } });
    put(L.keyPdf, key);
    expect(readStatus(root)[0].keyPdf).toBe("ok");
    put(L.keyPdf, "another scan");
    expect(readStatus(root)[0].keyPdf).toBe("changed");
  });

  it("follows the stages by their files", () => {
    const L = test("t");
    put(L.script, "{}");
    put(L.check, "**No disagreement between the transcript and the key.**");
    put(L.plan(1), "{}");
    put(L.manifest, JSON.stringify({ parts: [{ part: 1 }] }));
    put(L.qa, "**✗ 2 red** · 0 yellow");
    put(L.archiveReceipt, JSON.stringify({ id: "2026-12-08-abcd1234" }));
    expect(readStatus(root)[0]).toMatchObject({ script: true, check: "ok", planned: 1, built: 1, qa: "red", archived: "2026-12-08-abcd1234" });
    put(L.check, "**1 problem(s) to fix before any audio is made.**");
    put(L.qa, "**✓ no red** · 1 yellow");
    expect(readStatus(root)[0]).toMatchObject({ check: "errors", qa: "ok" });
  });
});

describe("renderStatus", () => {
  it("says which files to bring, and how many tests are complete", () => {
    test("t1", { keySha: "4c3187bea4973954d5ee8bec311d4b05a1a269e4a88315aa1f6309f7f71c8a4d", origin: "/some/other/machine/folder" }); // gitleaks:allow (an invented hash, not a secret)
    const L = test("t2");
    put(L.keyPdf, "k");
    put(L.manifest, JSON.stringify({ parts: [{ part: 1 }, { part: 2 }] }));
    const text = renderStatus(readStatus(root));
    expect(text).toContain("2 test(s) with a listening paper; audio is complete for 1.");
    expect(text).toContain("for 1:\n  t1  (Key.pdf, sha256 4c3187bea497…; from /some/other/machine/folder)");
    expect(text).not.toContain("  t2  (");
  });

  it("does not ask for a key that does not exist, but says there is no transcript to be had", () => {
    test("no-key", { missing: ["Answer key (not in the source folder)", "Listening transcripts"] });
    test("has-key", { keySha: "ab" });
    const text = renderStatus(readStatus(root));
    expect(text).toContain("No transcript exists for no-key");
    expect(text).toContain("for 1:\n  has-key");
    expect(text).not.toMatch(/\n {2}no-key /);
  });

  it("copes with nothing", () => {
    expect(renderStatus([])).toMatch(/No test with a listening paper/);
  });
});

describe("skipReason", () => {
  const row = (over: object) => ({ slug: "t", title: "t", parts: [1], keyPdf: "ok", keyPdfExpected: null, origin: null, noTranscriptSource: false, script: false, check: "none", planned: 0, built: 0, qa: "none", archived: null, ...over }) as Parameters<typeof skipReason>[1];
  it("extract needs the key and does not overwrite a transcript unasked", () => {
    expect(skipReason("extract", row({ keyPdf: "missing" }), false)).toMatch(/no source\/key\.pdf/);
    expect(skipReason("extract", row({ script: true }), false)).toMatch(/script\.json exists/);
    expect(skipReason("extract", row({ script: true }), true)).toBeNull();
    expect(skipReason("extract", row({}), false)).toBeNull();
  });
  it("the others need a transcript", () => {
    expect(skipReason("plan", row({}), false)).toMatch(/extract it first/);
    expect(skipReason("build", row({ script: true }), false)).toBeNull();
  });
});

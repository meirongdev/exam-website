import { describe, expect, it } from "vitest";
import {
  checkLockfile,
  checkMigration,
  checkPaths,
  checkSecrets,
  checkTests,
  MAX_FILE_BYTES,
  parseAddedLines,
  parseNameStatus,
  parseSkip,
  type StagedFile,
} from "./checks";

const added = (...paths: string[]): StagedFile[] => paths.map((path) => ({ status: "A", path }));
const modified = (...paths: string[]): StagedFile[] => paths.map((path) => ({ status: "M", path }));

describe("parseNameStatus", () => {
  it("parses NUL-separated status/path pairs, including odd names", () => {
    const raw = "A\0src/a.ts\0M\0docs/with space.md\0D\0old.ts\0";
    expect(parseNameStatus(raw)).toEqual([
      { status: "A", path: "src/a.ts" },
      { status: "M", path: "docs/with space.md" },
      { status: "D", path: "old.ts" },
    ]);
  });

  it("returns nothing for empty output", () => {
    expect(parseNameStatus("")).toEqual([]);
  });
});

describe("parseSkip", () => {
  it("accepts only the skippable checks", () => {
    expect([...parseSkip("tests, lockfile")]).toEqual(["tests", "lockfile"]);
    expect([...parseSkip("paths,secrets,bogus")]).toEqual([]);
    expect([...parseSkip(undefined)]).toEqual([]);
  });
});

describe("checkPaths", () => {
  it("blocks copyrighted material, local data, env files, media and scratch scripts", () => {
    const blocked = [
      "materials/ket-test-1/source/test.pdf",
      "materials/ket-test-1/test.json.prev-draft",
      "materials/ket-test-1/speaking.md",
      ".data/demo/pglite/PG_VERSION",
      ".data/preview/assets/x.png",
      ".data/bundles/exam-runtime-data.tar.gz",
      "nested/.data/x",
      "docs/key.PDF",
      "assets/listening-1.mp3",
      ".env",
      ".env.local",
      "apps/web/.env.production",
      "scripts/tmp-crop.ts",
    ];
    for (const path of blocked) expect(checkPaths(added(path)), path).toHaveLength(1);
  });

  it("allows ordinary files, README of materials and .env.example", () => {
    const allowed = ["materials/README.md", ".env.example", "src/app/page.tsx", "scripts/demo.ts", "docs/screenshots/a.png", "src/env.ts"];
    expect(checkPaths(added(...allowed))).toEqual([]);
  });

  it("tracks the exam data a clone needs to run: page images, crops and each test's json files", () => {
    const content = [
      ".data/assets/tests/ket10-test-1/pages/p1.png",
      ".data/assets/tests/ket10-test-1/crops/p1-da00f5b81675.png",
      "materials/ket10-test-1/test.json",
      "materials/ket10-test-1/key.json",
      "materials/ket10-test-1/manifest.json",
    ];
    expect(checkPaths(added(...content))).toEqual([]);
    // These images and json files are bigger than ordinary source files may be.
    expect(checkPaths([{ status: "A", path: ".data/assets/tests/a/pages/p1.png", size: MAX_FILE_BYTES * 3 }])).toEqual([]);
  });

  it("does not let the allow-list leak: only those exact kinds of files, only at the repository root", () => {
    const stillBlocked = [
      "materials/ket10-test-1/source/key.pdf",
      "materials/ket10-test-1/notes/test.json",
      "materials/test.json",
      "nested/.data/assets/a.png",
      ".data/assets/tests/a/audio/1.mp3",
    ];
    for (const path of stillBlocked) expect(checkPaths(added(path)), path).toHaveLength(1);
  });

  it("takes the database snapshot only when the commit asks for it", () => {
    const db = added(".data/pglite/PG_VERSION", ".data/pglite/base/5/1255");
    const refused = checkPaths(db);
    expect(refused).toHaveLength(1); // one message, however many snapshot files are staged
    expect(refused[0].message).toContain("COMMIT_DATA=1");
    expect(refused[0].message).toContain("2 个文件");
    expect(checkPaths(db, { allowDatabaseSnapshot: true })).toEqual([]);
    expect(checkPaths([{ status: "A", path: ".data/pglite/pg_wal/000000010000000000000001", size: MAX_FILE_BYTES * 16 }], { allowDatabaseSnapshot: true })).toEqual([]);
  });

  it("does not complain about deleting a blocked file", () => {
    expect(checkPaths([{ status: "D", path: "scripts/tmp-crop.ts" }])).toEqual([]);
  });

  it("blocks files over the size limit", () => {
    const big: StagedFile = { status: "A", path: "public/huge.png", size: MAX_FILE_BYTES + 1 };
    const ok: StagedFile = { status: "A", path: "public/ok.png", size: MAX_FILE_BYTES };
    expect(checkPaths([big])).toHaveLength(1);
    expect(checkPaths([ok])).toEqual([]);
  });
});

describe("checkSecrets", () => {
  // Built at runtime so this file does not trip the check itself.
  const anthropicKey = "sk-ant-" + "a1".repeat(20);
  const gatewayKey = "sk-" + "Ab3".repeat(8); // LiteLLM virtual keys look like this
  const privateKey = "-----BEGIN " + "RSA PRIVATE KEY-----";
  const awsKey = "AKIA" + "ABCDEFGHIJKLMNOP";
  const githubToken = "ghp_" + "x".repeat(36);

  it("flags known token formats without echoing them", () => {
    for (const secret of [anthropicKey, gatewayKey, privateKey, awsKey, githubToken]) {
      const problems = checkSecrets([{ path: "src/a.ts", line: `const k = "${secret}";` }]);
      expect(problems).toHaveLength(1);
      expect(problems[0].message).toContain("src/a.ts");
      expect(problems[0].message).not.toContain(secret);
    }
  });

  it("ignores placeholders and ordinary text", () => {
    const lines = ["ANTHROPIC_API_KEY=", "ADMIN_PASSWORD=change-me", "const next = 'sk-ant-'", "AUTH_SECRET: 'e2e-secret'", "a task-queue-with-a-long-name", "risk-assessment-for-the-whole-project"];
    expect(checkSecrets(lines.map((line) => ({ path: ".env.example", line })))).toEqual([]);
  });
});

describe("parseAddedLines", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 111..222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,3 @@",
    "-old",
    "+new line",
    "+++ looks like a header but is content",
    "diff --git a/docs/b with space.md b/docs/b with space.md",
    "--- a/docs/b with space.md",
    "+++ b/docs/b with space.md\t",
    "@@ -0,0 +1 @@",
    "+second file",
  ].join("\n");

  it("attributes added lines to their file and ignores removals and headers", () => {
    expect(parseAddedLines(diff)).toEqual([
      { path: "src/a.ts", line: "new line" },
      { path: "src/a.ts", line: "++ looks like a header but is content" },
      { path: "docs/b with space.md", line: "second file" },
    ]);
  });
});

describe("checkMigration", () => {
  it("requires a migration alongside a schema change", () => {
    expect(checkMigration(modified("src/db/schema.ts"))).toHaveLength(1);
    expect(checkMigration(modified("src/db/schema.ts", "drizzle/0004_x.sql"))).toEqual([]);
  });

  it("is quiet when the schema is untouched or deleted", () => {
    expect(checkMigration(modified("src/db/index.ts"))).toEqual([]);
    expect(checkMigration([{ status: "D", path: "src/db/schema.ts" }])).toEqual([]);
  });
});

describe("checkTests", () => {
  it("requires a test file for grading and schema changes", () => {
    expect(checkTests(modified("src/grading/grade.ts"))).toHaveLength(1);
    expect(checkTests(modified("src/schema/content.ts"))).toHaveLength(1);
  });

  it("accepts any staged test file", () => {
    expect(checkTests(modified("src/grading/normalize.ts", "src/grading/grade.test.ts"))).toEqual([]);
    expect(checkTests(modified("src/schema/content.ts", "tests/e2e/admin.spec.ts"))).toEqual([]);
  });

  it("does not trigger for other code, or for test-only commits", () => {
    expect(checkTests(modified("src/features/student/Player.tsx"))).toEqual([]);
    expect(checkTests(modified("src/grading/grade.test.ts"))).toEqual([]);
  });
});

describe("checkLockfile", () => {
  const pkg = (deps: Record<string, string>, scripts: Record<string, string> = {}) =>
    JSON.stringify({ name: "x", scripts, dependencies: deps });

  it("requires the lockfile when dependencies change", () => {
    const head = pkg({ zod: "^4.0.0" });
    const staged = pkg({ zod: "^4.0.0", sharp: "^0.35.0" });
    expect(checkLockfile(modified("package.json"), head, staged)).toHaveLength(1);
    expect(checkLockfile(modified("package.json", "pnpm-lock.yaml"), head, staged)).toEqual([]);
  });

  it("ignores script-only changes and untouched package.json", () => {
    const head = pkg({ zod: "^4.0.0" });
    expect(checkLockfile(modified("package.json"), head, pkg({ zod: "^4.0.0" }, { demo: "tsx scripts/demo.ts" }))).toEqual([]);
    expect(checkLockfile(modified("src/a.ts"), head, head)).toEqual([]);
  });

  it("treats a brand-new package.json with dependencies as a change, and reports invalid JSON", () => {
    expect(checkLockfile(added("package.json"), null, pkg({ zod: "^4.0.0" }))).toHaveLength(1);
    expect(checkLockfile(modified("package.json"), "{}", "{ not json")).toHaveLength(1);
  });
});

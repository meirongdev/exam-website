/**
 * Pure checks run by the pre-commit hook (see scripts/check-staged.ts).
 * They take plain data (the staged file list, the added diff lines, package.json
 * text) and return problems, so they can be unit tested without a git repo.
 */

export type CheckName = "paths" | "secrets" | "migration" | "tests" | "lockfile";

export interface StagedFile {
  /** git status letter: A(dded), M(odified), D(eleted), T(ype changed), C(opied) */
  status: string;
  path: string;
  /** Size in bytes of the staged blob (not set for deleted files). */
  size?: number;
}

export interface AddedLine {
  path: string;
  line: string;
}

export interface Problem {
  check: CheckName;
  message: string;
}

/** Files above this size are almost certainly scans, audio or build output. */
export const MAX_FILE_BYTES = 1024 * 1024;

/** Checks that may be skipped for one commit with SKIP_CHECKS=name,name. Paths and secrets never can. */
export const SKIPPABLE: readonly CheckName[] = ["migration", "tests", "lockfile"];

const isPresent = (f: StagedFile) => f.status !== "D";

// ---------------------------------------------------------------------------
// Staged file list
// ---------------------------------------------------------------------------

/** Parses `git diff --cached --name-status -z --no-renames`. */
export function parseNameStatus(raw: string): StagedFile[] {
  const parts = raw.split("\0").filter((p) => p !== "");
  const files: StagedFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    files.push({ status: parts[i][0], path: parts[i + 1] });
  }
  return files;
}

export function parseSkip(env: string | undefined): Set<CheckName> {
  const wanted = (env ?? "").split(",").map((s) => s.trim());
  return new Set(SKIPPABLE.filter((name) => wanted.includes(name)));
}

// ---------------------------------------------------------------------------
// paths: copyrighted material, local data, secrets files, scratch scripts
// ---------------------------------------------------------------------------

/**
 * Exam data that is tracked on purpose, so a fresh clone runs as it is:
 *  - page images and crops under .data/assets
 *  - the structured test.json / key.json / manifest.json of each test
 * Source PDFs and audio stay out (blocked below).
 */
const TRACKED_CONTENT = [/^\.data\/assets\//, /^materials\/[^/]+\/(test|key|manifest)\.json$/];
const MEDIA = /\.(pdf|mp3|m4a|wav)$/i;

/**
 * The database snapshot is tracked too, but only on request: the same directory also holds student
 * accounts and attempts once the site is in use, so `git add -A` must never take it by accident.
 */
const DATABASE_SNAPSHOT = /^\.data\/pglite\//;

export interface PathOptions {
  /** COMMIT_DATA=1: this commit is meant to refresh the database snapshot. */
  allowDatabaseSnapshot?: boolean;
}

const BLOCKED_PATHS: { matches: (path: string) => boolean; reason: string }[] = [
  {
    matches: (p) => p.startsWith("materials/") && p !== "materials/README.md",
    reason: "materials/ 里只有每套卷的 test.json、key.json、manifest.json 和 README.md 可以入库；原始 PDF、音频和草稿备份不行",
  },
  { matches: (p) => /(^|\/)\.data\//.test(p), reason: ".data/ 是本地数据库和资源目录，不能入库" },
  { matches: (p) => MEDIA.test(p), reason: "PDF 和音频文件通常是受版权保护的扫描件或录音" },
  {
    matches: (p) => /(^|\/)\.env(\..*)?$/.test(p) && !p.endsWith(".env.example"),
    reason: "环境变量文件里可能有密钥，只有 .env.example 可以入库",
  },
  { matches: (p) => /^scripts\/tmp-[^/]*$/.test(p), reason: "scripts/tmp-* 是临时调试脚本，不应入库" },
];

export function checkPaths(files: StagedFile[], options: PathOptions = {}): Problem[] {
  const problems: Problem[] = [];
  const snapshotFiles: string[] = [];
  for (const file of files.filter(isPresent)) {
    if (TRACKED_CONTENT.some((re) => re.test(file.path)) && !MEDIA.test(file.path)) continue; // audio and PDFs never
    if (DATABASE_SNAPSHOT.test(file.path)) {
      if (!options.allowDatabaseSnapshot) snapshotFiles.push(file.path);
      continue;
    }
    const rule = BLOCKED_PATHS.find((r) => r.matches(file.path));
    if (rule) problems.push({ check: "paths", message: `${file.path}：${rule.reason}` });
    else if (file.size !== undefined && file.size > MAX_FILE_BYTES) {
      const mb = (file.size / 1024 / 1024).toFixed(1);
      problems.push({ check: "paths", message: `${file.path}：${mb} MB，超过 ${MAX_FILE_BYTES / 1024 / 1024} MB 上限` });
    }
  }
  if (snapshotFiles.length) {
    problems.push({
      check: "paths",
      message: `.data/pglite（${snapshotFiles.length} 个文件，如 ${snapshotFiles[0]}）：数据库快照里可能有学生账号和作答记录，默认不提交。先用 pnpm db:counts 确认只含试卷内容，确实要更新快照时用 COMMIT_DATA=1 git commit`,
    });
  }
  return problems;
}

// ---------------------------------------------------------------------------
// secrets: well-known token formats in added lines
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: { name: string; pattern: RegExp }[] = [
  // Covers Anthropic (sk-ant-…), OpenAI and LiteLLM virtual keys (sk-…).
  { name: "API key (sk-…)", pattern: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: "私钥", pattern: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/ },
  { name: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
];

/** Extracts added lines (with their file) from `git diff --cached -U0`. */
export function parseAddedLines(diff: string): AddedLine[] {
  const added: AddedLine[] = [];
  let path = "";
  let inHunk = false; // inside a hunk, "+++ x" is an added line "++ x", not a file header
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk && line.startsWith("+++ ")) path = line.slice(4).replace(/\t.*$/, "").replace(/^b\//, "");
    else if (inHunk && line.startsWith("+")) added.push({ path, line: line.slice(1) });
  }
  return added;
}

export function checkSecrets(added: AddedLine[]): Problem[] {
  const problems: Problem[] = [];
  for (const { path, line } of added) {
    const hit = SECRET_PATTERNS.find((s) => s.pattern.test(line));
    // Never echo the matched text: the message ends up in terminals and logs.
    if (hit) problems.push({ check: "secrets", message: `${path}：疑似 ${hit.name}` });
  }
  return problems;
}

// ---------------------------------------------------------------------------
// migration / tests / lockfile: rules from AGENTS.md
// ---------------------------------------------------------------------------

export function checkMigration(files: StagedFile[]): Problem[] {
  const present = files.filter(isPresent);
  const schemaChanged = present.some((f) => f.path === "src/db/schema.ts");
  const migrationStaged = present.some((f) => f.path.startsWith("drizzle/"));
  if (schemaChanged && !migrationStaged) {
    return [
      {
        check: "migration",
        message: "src/db/schema.ts 有改动，但没有暂存 drizzle/ 下的迁移。先运行 pnpm db:generate 并把生成的文件一起提交",
      },
    ];
  }
  return [];
}

const isTestFile = (p: string) => /\.test\.tsx?$/.test(p) || p.startsWith("tests/");

export function checkTests(files: StagedFile[]): Problem[] {
  const present = files.filter(isPresent);
  const changed = present.filter((f) => /^src\/(grading|schema)\/.+\.tsx?$/.test(f.path) && !isTestFile(f.path));
  if (changed.length === 0 || present.some((f) => isTestFile(f.path))) return [];
  return [
    {
      check: "tests",
      message: `${changed.map((f) => f.path).join("、")} 有改动，但本次提交没有任何测试文件（判分和 schema 的改动必须附带测试）`,
    },
  ];
}

const LOCKFILE_RELEVANT = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "overrides",
  "resolutions",
  "pnpm",
  "packageManager",
] as const;

function dependencyFingerprint(packageJson: string | null): string {
  const parsed = packageJson ? (JSON.parse(packageJson) as Record<string, unknown>) : {};
  return JSON.stringify(LOCKFILE_RELEVANT.map((key) => parsed[key] ?? null));
}

/** `headPackageJson` is package.json at HEAD (null if it did not exist), `stagedPackageJson` the staged copy. */
export function checkLockfile(files: StagedFile[], headPackageJson: string | null, stagedPackageJson: string | null): Problem[] {
  const present = files.filter(isPresent);
  if (!present.some((f) => f.path === "package.json")) return [];
  let changed: boolean;
  try {
    changed = dependencyFingerprint(headPackageJson) !== dependencyFingerprint(stagedPackageJson);
  } catch {
    return [{ check: "lockfile", message: "package.json 不是合法的 JSON" }];
  }
  if (changed && !present.some((f) => f.path === "pnpm-lock.yaml")) {
    return [{ check: "lockfile", message: "package.json 的依赖有改动，但没有暂存 pnpm-lock.yaml。运行 pnpm install 后一起提交" }];
  }
  return [];
}

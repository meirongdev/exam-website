/**
 * Pre-commit checks on what is staged (not on the working tree, which another
 * session may be editing). Run by .githooks/pre-commit; can also be run by hand:
 *
 *   pnpm exec tsx scripts/check-staged.ts
 *
 * SKIP_CHECKS=migration,tests,lockfile skips those rule checks for one commit.
 * COMMIT_DATA=1 allows the database snapshot (.data/pglite) in this commit.
 * The paths and secrets checks can only be bypassed with `git commit --no-verify`.
 */
import { execFileSync } from "node:child_process";
import {
  checkLockfile,
  checkMigration,
  checkPaths,
  checkSecrets,
  checkTests,
  parseAddedLines,
  parseNameStatus,
  parseSkip,
  type Problem,
} from "./hooks/checks";

function git(...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=off", ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

/** Content of a path in the index (`:path`) or at HEAD (`HEAD:path`); null if it does not exist there. */
function show(spec: string): string | null {
  try {
    return execFileSync("git", ["show", spec], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

const files = parseNameStatus(git("diff", "--cached", "--name-status", "-z", "--no-renames"));
if (files.length === 0) process.exit(0);

for (const file of files) {
  if (file.status === "D") continue;
  file.size = Number(git("cat-file", "-s", `:${file.path}`).trim());
}

const skip = parseSkip(process.env.SKIP_CHECKS);
const problems: Problem[] = [
  ...checkPaths(files, { allowDatabaseSnapshot: process.env.COMMIT_DATA === "1" }),
  ...checkSecrets(parseAddedLines(git("diff", "--cached", "-U0", "--no-color", "--no-renames", "--diff-filter=ACMT"))),
  ...checkMigration(files),
  ...checkTests(files),
  ...checkLockfile(files, show("HEAD:package.json"), show(":package.json")),
].filter((p) => !skip.has(p.check));

if (problems.length === 0) process.exit(0);

console.error("\n✗ pre-commit 检查未通过：\n");
for (const p of problems) console.error(`  [${p.check}] ${p.message}`);
console.error(
  "\n修复后重新提交。migration / tests / lockfile 这三类规则确实不适用时，可用 SKIP_CHECKS=<名称> git commit 跳过；paths 和 secrets 不能跳过。\n",
);
process.exit(1);

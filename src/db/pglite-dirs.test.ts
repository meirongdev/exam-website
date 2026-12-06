import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { PGLITE_EMPTY_DIRS, restoreEmptyPgliteDirs } from "./pglite-dirs";

const made: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pglite-dirs-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** What a git checkout does to a directory: files survive, empty directories do not. */
function copyFilesOnly(from: string, to: string) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyFilesOnly(source, target);
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
    }
  }
}

describe("restoreEmptyPgliteDirs", () => {
  it("recreates the empty directories of an existing database and leaves everything else alone", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "PG_VERSION"), "17\n");
    fs.mkdirSync(path.join(dir, "base"));
    fs.writeFileSync(path.join(dir, "base", "keep"), "data");

    restoreEmptyPgliteDirs(dir);
    restoreEmptyPgliteDirs(dir); // idempotent

    for (const sub of PGLITE_EMPTY_DIRS) expect(fs.statSync(path.join(dir, sub)).isDirectory(), sub).toBe(true);
    expect(fs.readFileSync(path.join(dir, "base", "keep"), "utf8")).toBe("data");
  });

  it("does nothing for a directory that is not a database yet, so PGlite can initialise it", () => {
    const dir = tmp();
    restoreEmptyPgliteDirs(dir);
    expect(fs.readdirSync(dir)).toEqual([]);
    restoreEmptyPgliteDirs(path.join(dir, "does-not-exist"));
  });

  it("makes a database that lost its empty directories (as after a git checkout) open again", async () => {
    const original = tmp();
    const first = new PGlite(original);
    await first.exec("create table t (a int); insert into t values (7)");
    await first.close();

    const checkout = tmp();
    copyFilesOnly(original, checkout);
    expect(fs.existsSync(path.join(checkout, "pg_notify"))).toBe(false);

    restoreEmptyPgliteDirs(checkout);
    const reopened = new PGlite(checkout);
    expect((await reopened.query("select a from t")).rows).toEqual([{ a: 7 }]);
    await reopened.close();
  }, 60_000);
});

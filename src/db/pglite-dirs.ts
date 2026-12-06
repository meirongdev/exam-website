import fs from "node:fs";
import path from "node:path";

/**
 * Directories a PostgreSQL data directory needs even though they start out empty.
 *
 * git does not store empty directories, so a PGlite directory that came out of a git checkout (or any
 * copy that skips empty directories) fails to start with "PGlite failed to initialize properly".
 * Recreating them before opening makes the committed database snapshot usable as it is.
 */
export const PGLITE_EMPTY_DIRS = [
  "pg_commit_ts",
  "pg_dynshmem",
  "pg_logical/mappings",
  "pg_logical/snapshots",
  "pg_notify",
  "pg_replslot",
  "pg_serial",
  "pg_snapshots",
  "pg_stat",
  "pg_stat_tmp",
  "pg_tblspc",
  "pg_twophase",
  "pg_wal/archive_status",
  "pg_wal/summaries",
] as const;

/** Only touches an existing database; a new one is initialised by PGlite itself. */
export function restoreEmptyPgliteDirs(dir: string): void {
  if (!fs.existsSync(/*turbopackIgnore: true*/ path.join(dir, "PG_VERSION"))) return;
  for (const sub of PGLITE_EMPTY_DIRS) fs.mkdirSync(/*turbopackIgnore: true*/ path.join(dir, sub), { recursive: true });
}

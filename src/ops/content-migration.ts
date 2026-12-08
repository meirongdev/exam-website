import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { asc, sql, type SQL } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Db } from "@/db";
import { restoreEmptyPgliteDirs } from "@/db/pglite-dirs";
import * as schema from "@/db/schema";
import { AssetNotFoundError, mimeFor, normalizeAssetKey, type AssetStore } from "@/storage/store";

/**
 * Moves the exam content (not student data) from a local snapshot into another database and
 * asset store: the one-off step that fills the homelab after its schema has been created.
 *
 * The database side copies rows with their ids in one transaction, then advances the serial
 * sequences. The asset side uploads every file under its relative path, which is the object key.
 * Both sides can be verified afterwards: rows by a digest per table, files by sha256 read back.
 */

type ContentTable = { name: string; table: PgTable; id: AnyPgColumn };

/** In foreign-key order: parents before children. */
export const CONTENT_TABLES: readonly ContentTable[] = [
  { name: "tests", table: schema.tests, id: schema.tests.id },
  { name: "papers", table: schema.papers, id: schema.papers.id },
  { name: "parts", table: schema.parts, id: schema.parts.id },
  { name: "items", table: schema.items, id: schema.items.id },
  { name: "assets", table: schema.assets, id: schema.assets.id },
];

/** Real student data: never copied by this tool, and a reason to refuse when the source has any. */
export const STUDENT_TABLES = ["students", "attempts", "responses"] as const;

const CHUNK = 100;

type Rows = { rows: Record<string, unknown>[] };

async function rawRows(db: Db, query: SQL): Promise<Record<string, unknown>[]> {
  return ((await db.execute(query)) as unknown as Rows).rows;
}

/** `name` always comes from the fixed lists above, never from input. */
async function countRows(db: Db, name: string): Promise<number> {
  const rows = await rawRows(db, sql.raw(`select count(*)::int as n from "${name}"`));
  return Number(rows[0].n);
}

export async function contentCounts(db: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of CONTENT_TABLES) out[t.name] = await countRows(db, t.name);
  return out;
}

/**
 * The exam material is copyrighted and may only be written to homelab services. From a
 * workstation those are reached through `kubectl port-forward` (loopback) or by in-cluster name,
 * so anything else (a cloud S3, someone's server) is refused rather than trusted.
 */
export function isHomelabHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".svc") || h.endsWith(".svc.cluster.local");
}

/**
 * What is wrong with where DATABASE_URL and S3_* point, or null when it is fine (both may be unset:
 * that is the local PGlite and the local disk). Scripts that write exam material check this first.
 */
export function nonHomelabTarget(env: Record<string, string | undefined> = process.env): string | null {
  for (const name of ["DATABASE_URL", "S3_ENDPOINT"]) {
    const raw = env[name];
    if (!raw) continue;
    let host: string;
    try {
      host = new URL(raw).hostname;
    } catch {
      return `${name} is not a URL`;
    }
    if (!isHomelabHost(host)) return `${name} points at ${host}: exam material only goes to homelab services (loopback or *.svc)`;
  }
  if (env.S3_BUCKET && !env.S3_ENDPOINT) return "S3_BUCKET is set but S3_ENDPOINT is not";
  return null;
}

// ---------------------------------------------------------------------------
// Source snapshot
// ---------------------------------------------------------------------------

export type Snapshot = { db: Db; close(): Promise<void> };

/**
 * Opens a copy of the PGlite snapshot, so the committed directory is never touched (opening
 * PGlite rewrites files in it) and the original stays exactly as it is in git.
 */
export async function openSnapshot(dir: string): Promise<Snapshot> {
  if (!fs.existsSync(path.join(dir, "PG_VERSION"))) throw new Error(`no PGlite snapshot at ${dir}`);
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "exam-snapshot-"));
  fs.cpSync(dir, copy, { recursive: true });
  restoreEmptyPgliteDirs(copy);
  const client = new PGlite(copy);
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  return {
    db: db as unknown as Db,
    async close() {
      await client.close();
      fs.rmSync(copy, { recursive: true, force: true });
    },
  };
}

// ---------------------------------------------------------------------------
// Checks before writing
// ---------------------------------------------------------------------------

/** Student rows in the source are real student data: this tool must not move them. */
export async function sourceProblems(source: Db): Promise<string[]> {
  const problems: string[] = [];
  for (const name of STUDENT_TABLES) {
    const n = await countRows(source, name);
    if (n > 0) problems.push(`the source has ${n} rows in ${name}: student data is not migrated by this tool`);
  }
  return problems;
}

/** Number of migrations drizzle has recorded, or null when the table is missing or unreadable. */
export async function migrationsApplied(db: Db): Promise<number | null> {
  try {
    const rows = await rawRows(db, sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    return Number(rows[0].n);
  } catch {
    return null;
  }
}

export function migrationsExpected(migrationsDir = path.join(process.cwd(), "drizzle")): number {
  const journal = JSON.parse(fs.readFileSync(path.join(migrationsDir, "meta", "_journal.json"), "utf8")) as { entries: unknown[] };
  return journal.entries.length;
}

/**
 * The target must already have the current schema (pnpm db:migrate) and hold no content yet:
 * rows are copied with their ids, so mixing with existing content would clash or, worse, silently
 * attach papers to the wrong test.
 */
export async function targetProblems(target: Db, expectedMigrations = migrationsExpected()): Promise<string[]> {
  const problems: string[] = [];
  const tables = await rawRows(target, sql`select table_name from information_schema.tables where table_schema = 'public'`);
  const have = new Set(tables.map((r) => String(r.table_name)));
  const missing = [...CONTENT_TABLES.map((t) => t.name), ...STUDENT_TABLES].filter((n) => !have.has(n));
  if (missing.length > 0) return [`the target has no ${missing.join(", ")}: run pnpm db:migrate against it first`];

  const applied = await migrationsApplied(target);
  if (applied === null) problems.push("the target has no readable drizzle.__drizzle_migrations: run pnpm db:migrate against it first");
  else if (applied < expectedMigrations) problems.push(`the target has ${applied} of ${expectedMigrations} migrations: run pnpm db:migrate against it first`);

  for (const t of CONTENT_TABLES) {
    const n = await countRows(target, t.name);
    if (n > 0) problems.push(`the target already has ${n} rows in ${t.name} (use --verify-only to compare instead)`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Database copy and verification
// ---------------------------------------------------------------------------

/**
 * Copies every content table, ids included, in a single transaction (nothing is left behind if any
 * row fails), then moves each serial sequence past the largest id so the next insert does not
 * collide. Returns the number of rows copied per table.
 */
export async function copyContent(source: Db, target: Db): Promise<Record<string, number>> {
  const copied: Record<string, number> = {};
  await target.transaction(async (tx) => {
    for (const t of CONTENT_TABLES) {
      const rows = (await source.select().from(t.table).orderBy(asc(t.id))) as Record<string, unknown>[];
      for (let i = 0; i < rows.length; i += CHUNK) {
        await tx.insert(t.table).values(rows.slice(i, i + CHUNK) as never);
      }
      copied[t.name] = rows.length;
    }
    for (const t of CONTENT_TABLES) {
      await tx.execute(
        sql.raw(
          `select setval(pg_get_serial_sequence('"${t.name}"', 'id'), greatest((select coalesce(max(id), 0) from "${t.name}"), 1), (select max(id) is not null from "${t.name}"))`,
        ),
      );
    }
  });
  return copied;
}

/** Key order and Date handling must not change the digest. */
function canonical(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, canonical(o[k])]));
  }
  return v;
}

export async function digestTable(db: Db, t: ContentTable): Promise<{ rows: number; digest: string }> {
  const rows = (await db.select().from(t.table).orderBy(asc(t.id))) as Record<string, unknown>[];
  const h = crypto.createHash("sha256");
  for (const row of rows) h.update(JSON.stringify(canonical(row))).update("\n");
  return { rows: rows.length, digest: h.digest("hex") };
}

export type TableCheck = { table: string; source: number; target: number; ok: boolean };

/** Row count and a digest of every row, per table: a changed value anywhere shows up. */
export async function verifyContent(source: Db, target: Db): Promise<TableCheck[]> {
  const out: TableCheck[] = [];
  for (const t of CONTENT_TABLES) {
    const a = await digestTable(source, t);
    const b = await digestTable(target, t);
    out.push({ table: t.name, source: a.rows, target: b.rows, ok: a.rows === b.rows && a.digest === b.digest });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export type LocalFile = { key: string; size: number };

/** Every file under `root`, keyed by its relative posix path (dotfiles such as .DS_Store are skipped). */
export function listLocalFiles(root: string): LocalFile[] {
  const out: LocalFile[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const key = normalizeAssetKey(path.relative(root, full).split(path.sep).join("/"));
        out.push({ key, size: fs.statSync(full).size });
      }
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

async function inPool<T>(items: readonly T[], concurrency: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  });
  await Promise.all(workers);
}

/** Overwrites on purpose: uploading the same bytes again is harmless, so a rerun finishes the job. */
export async function uploadAssets(root: string, store: AssetStore, files: readonly LocalFile[], opts: { concurrency?: number; onProgress?: (done: number) => void } = {}): Promise<void> {
  let done = 0;
  await inPool(files, opts.concurrency ?? 8, async (f) => {
    await store.write(f.key, await fs.promises.readFile(path.join(root, f.key)), mimeFor(f.key));
    opts.onProgress?.(++done);
  });
}

export type AssetCheck = { checked: number; missing: string[]; mismatched: string[] };

/** Reads every file back from the store and compares its sha256 with the local one. */
export async function verifyAssets(root: string, store: AssetStore, files: readonly LocalFile[], opts: { concurrency?: number } = {}): Promise<AssetCheck> {
  const result: AssetCheck = { checked: 0, missing: [], mismatched: [] };
  await inPool(files, opts.concurrency ?? 8, async (f) => {
    const local = crypto.createHash("sha256").update(await fs.promises.readFile(path.join(root, f.key))).digest("hex");
    try {
      const remote = crypto.createHash("sha256").update(await store.read(f.key)).digest("hex");
      if (remote !== local) result.mismatched.push(f.key);
    } catch (err) {
      if (!(err instanceof AssetNotFoundError)) throw err;
      result.missing.push(f.key);
    }
    result.checked++;
  });
  result.missing.sort();
  result.mismatched.sort();
  return result;
}

const ASSET_REF = /tests\/[A-Za-z0-9._/-]+\.(?:png|jpe?g|webp|mp3|m4a|wav)/g;

/** Every asset key the content points at: the assets table, part audio, and images inside prompts. */
export async function referencedAssetKeys(db: Db): Promise<string[]> {
  const keys = new Set<string>();
  for (const r of await rawRows(db, sql`select path as ref from assets`)) keys.add(String(r.ref));
  for (const r of await rawRows(db, sql`select audio_asset as ref from parts where audio_asset is not null`)) keys.add(String(r.ref));
  for (const r of await rawRows(db, sql`select prompt::text as ref from items`)) for (const m of String(r.ref).matchAll(ASSET_REF)) keys.add(m[0]);
  for (const r of await rawRows(db, sql`select stimulus::text as ref from parts`)) for (const m of String(r.ref).matchAll(ASSET_REF)) keys.add(m[0]);
  return [...keys].sort();
}

/** Referenced keys that have no file: those would show up as broken images after the move. */
export function missingReferenced(referenced: readonly string[], files: readonly LocalFile[]): string[] {
  const have = new Set(files.map((f) => f.key));
  return referenced.filter((k) => !have.has(k));
}

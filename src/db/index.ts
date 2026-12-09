import fs from "node:fs";
import path from "node:path";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";
import { restoreEmptyPgliteDirs } from "./pglite-dirs";
import * as schema from "./schema";

/**
 * DATABASE_URL set (postgres://…) → real PostgreSQL (production / k3s).
 * Otherwise → embedded PGlite under .data/pglite for local development.
 *
 * PGlite is single-process: stop `pnpm dev` before running `pnpm ingest`.
 */
export type Db = NodePgDatabase<typeof schema>;

// process.cwd() paths are runtime data: /*turbopackIgnore: true*/ keeps the build from tracing
// (and the standalone output from shipping) the whole project directory, as in storage/.
const MIGRATIONS = path.join(/*turbopackIgnore: true*/ process.cwd(), "drizzle");

type Holder = { db?: Promise<Db> };
const holder = globalThis as typeof globalThis & { __examDb?: Holder };
holder.__examDb ??= {};

async function connect(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const pool = new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX) || 10 });
    // An idle client can be killed by the server (restart, revoked credentials). pg emits that as
    // an 'error' event on the pool; with no listener Node treats it as uncaught and exits.
    pool.on("error", (err) => console.error("postgres pool error (idle client)", err));
    return drizzlePg(pool, { schema });
  }
  const dir = process.env.PGLITE_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), ".data", "pglite");
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(dir), { recursive: true });
  restoreEmptyPgliteDirs(dir); // a snapshot restored from git has lost its empty directories
  const client = new PGlite(dir);
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS });
  // Same query-builder surface; the cast keeps one Db type across drivers.
  return db as unknown as Db;
}

export function getDb(): Promise<Db> {
  if (!holder.__examDb!.db) {
    holder.__examDb!.db = connect().catch((err) => {
      // Clear a rejected init promise so the next request can retry instead of failing permanently.
      holder.__examDb!.db = undefined;
      throw err;
    });
  }
  return holder.__examDb!.db;
}

/** For tests: an isolated in-memory database with migrations applied. */
export async function createMemoryDb(): Promise<Db> {
  const db = drizzlePglite(new PGlite(), { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS });
  return db as unknown as Db;
}

export { schema };

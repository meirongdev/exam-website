/**
 * Apply database migrations to DATABASE_URL. Local PGlite databases migrate
 * automatically on connect; this is for PostgreSQL (production: the k8s
 * initContainer runs the bundled build of this file, see Dockerfile).
 *
 * Several replicas start together, so the run takes a session-level advisory
 * lock: the others wait for the first one to finish and then find nothing to do.
 */
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";

// Arbitrary constant shared by every migrate run of this app.
const MIGRATION_LOCK_ID = 7_340_915_201;

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set (local PGlite migrates automatically).");
    process.exit(1);
  }

  const lock = new Client({ connectionString: url });
  await lock.connect();
  const pool = new Pool({ connectionString: url, max: 1 });
  pool.on("error", (err) => console.error("postgres pool error (idle client)", err));
  try {
    await lock.query("select pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);
    await migrate(drizzle(pool), { migrationsFolder: process.env.MIGRATIONS_DIR ?? path.join(process.cwd(), "drizzle") });
    console.log("migrations applied");
  } finally {
    await pool.end();
    await lock.end(); // closing the session releases the advisory lock
  }
}

main().catch((err) => {
  console.error("migration failed", err);
  process.exit(1);
});

/**
 * Apply database migrations to DATABASE_URL. Local PGlite databases migrate
 * automatically on connect; this is for PostgreSQL. In production it is a deploy
 * step run by an operator before the new image goes out (deploy/README.md), not
 * something the pod does on start.
 *
 * The run takes a session-level advisory lock, so two operators (or an operator
 * and a CI job) cannot apply the same migration at once.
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
    await migrate(drizzle(pool), { migrationsFolder: path.join(process.cwd(), "drizzle") });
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

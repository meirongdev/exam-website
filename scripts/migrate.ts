/**
 * Apply database migrations to DATABASE_URL (production: run as a k8s
 * initContainer). Local PGlite databases migrate automatically on connect.
 */
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set (local PGlite migrates automatically).");
  process.exit(1);
}
const pool = new Pool({ connectionString: url, max: 1 });
await migrate(drizzle(pool), { migrationsFolder: path.join(process.cwd(), "drizzle") });
await pool.end();
console.log("migrations applied");

/**
 * Row counts of every table, to check what the database holds before its snapshot is committed
 * (students, attempts and responses must be 0: otherwise it contains real student data).
 *
 *   pnpm db:counts                   # .data/pglite, or DATABASE_URL if set
 *
 * Stop `pnpm dev` first: PGlite is single-process.
 */
import { sql } from "drizzle-orm";
import { getDb } from "@/db";

const db = await getDb();
const tables = (await db.execute(sql`select table_name from information_schema.tables where table_schema = 'public' and table_name not like '\\_\\_%' order by 1`)) as unknown as {
  rows: { table_name: string }[];
};
const personal = new Set(["students", "attempts", "responses"]);
let personalRows = 0;
for (const { table_name } of tables.rows) {
  const result = (await db.execute(sql.raw(`select count(*)::int as n from "${table_name}"`))) as unknown as { rows: { n: number }[] };
  const n = result.rows[0].n;
  if (personal.has(table_name)) personalRows += n;
  console.log(`${table_name.padEnd(16)} ${String(n).padStart(6)}${personal.has(table_name) && n > 0 ? "   ← student data" : ""}`);
}
console.log(personalRows === 0 ? "\n✓ no student data: the snapshot holds exam content only" : "\n✗ student data present: do not commit this snapshot");
process.exit(personalRows === 0 ? 0 : 1);

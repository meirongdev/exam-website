import { sql } from "drizzle-orm";
import { connection } from "next/server";
import { getDb } from "@/db";

/**
 * Readiness: can this replica reach the database? Used as the readinessProbe,
 * so a replica that lost the database is taken out of the Service instead of
 * being restarted (see ./live for the liveness probe).
 */
export async function GET() {
  await connection(); // never prerendered at build time: always checks the live database
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    return Response.json({ status: "ok" });
  } catch (e) {
    console.error("health check failed", e);
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}

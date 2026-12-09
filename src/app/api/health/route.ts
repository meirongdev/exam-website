import { sql } from "drizzle-orm";
import { connection } from "next/server";
import { getDb } from "@/db";
import { logger, serializeError } from "@/lib/logger";

/**
 * Readiness: can this replica reach the database? Used as the readinessProbe,
 * so a replica that lost the database is taken out of the Service instead of
 * being restarted (see ./live for the liveness probe).
 */
export async function GET() {
  await connection(); // never prerendered at build time: always checks the live database
  const start = performance.now();
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    return Response.json({ status: "ok" });
  } catch (e) {
    logger.error("health_check_failed", { durationMs: Math.round(performance.now() - start), ...serializeError(e) });
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}

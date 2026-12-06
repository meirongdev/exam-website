import { connection } from "next/server";

/** Liveness: the process answers HTTP. Deliberately does not touch the database. */
export async function GET() {
  await connection();
  return Response.json({ status: "ok" });
}

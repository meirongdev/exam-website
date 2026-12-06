import { isAdmin } from "@/auth/admin";
import { getCurrentStudent } from "@/auth/student";
import { studentCanReadAsset } from "@/attempts/service";
import { getDb } from "@/db";
import { mimeFor, readAsset } from "@/storage/assets";

/**
 * Serves exam images/audio only to logged-in users; copyrighted material is
 * never publicly reachable. Admins can read everything (incl. full scans);
 * students only picture crops and audio of published papers.
 */
export async function GET(_req: Request, ctx: RouteContext<"/api/assets/[...path]">) {
  const { path } = await ctx.params;
  const rel = path.map(decodeURIComponent).join("/");

  let allowed = await isAdmin();
  if (!allowed && (await getCurrentStudent())) allowed = await studentCanReadAsset(await getDb(), rel);
  if (!allowed) return new Response("Unauthorized", { status: 401 });

  try {
    const data = await readAsset(rel);
    return new Response(new Uint8Array(data), {
      headers: { "Content-Type": mimeFor(rel), "Cache-Control": "private, max-age=300" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

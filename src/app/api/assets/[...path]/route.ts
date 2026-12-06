import { isAdmin } from "@/auth/admin";
import { mimeFor, readAsset } from "@/storage/assets";

/**
 * Serves exam images/audio only to logged-in users (copyrighted material is
 * never publicly reachable). M1: admin only; students are added in M4.
 */
export async function GET(_req: Request, ctx: RouteContext<"/api/assets/[...path]">) {
  if (!(await isAdmin())) return new Response("Unauthorized", { status: 401 });
  const { path } = await ctx.params;
  const rel = path.map(decodeURIComponent).join("/");
  try {
    const data = await readAsset(rel);
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": mimeFor(rel),
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

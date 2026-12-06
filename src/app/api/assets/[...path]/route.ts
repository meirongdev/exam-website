import { isAdmin } from "@/auth/admin";
import { getCurrentStudent } from "@/auth/student";
import { studentCanReadAsset } from "@/attempts/service";
import { getDb } from "@/db";
import { AssetNotFoundError, InvalidAssetPathError, mimeFor, normalizeAssetKey, readAssetForServing } from "@/storage/assets";

/**
 * `private`, never `public`: the files are copyrighted and every request must pass the
 * login check in GET below. A shared cache (Cloudflare's edge, a proxy) would keep a copy and
 * hand it to anyone without asking, and Cloudflare caches by file extension (.png, .mp3)
 * unless the origin says `private`. The browser may keep its own copy for an hour and
 * then revalidates with the ETag, which costs a 304 and no bytes.
 */
const CACHE_CONTROL = "private, max-age=3600";

/** Does an If-None-Match header (a list, `*`, or weak validators) match this ETag? */
function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((v) => {
    const t = v.trim();
    return t === "*" || t.replace(/^W\//, "") === etag;
  });
}

/**
 * Serves exam images/audio only to logged-in users; copyrighted material is
 * never publicly reachable. Admins can read everything (incl. full scans);
 * students only picture crops and audio of published papers.
 *
 * The path is normalized first, and the normalized key is what gets authorized
 * and read, so the file that was checked is the file that is served. A 304 is
 * only ever sent after that check.
 */
export async function GET(req: Request, ctx: RouteContext<"/api/assets/[...path]">) {
  const { path } = await ctx.params;
  let key: string;
  try {
    key = normalizeAssetKey(path.map(decodeURIComponent).join("/"));
  } catch (e) {
    if (e instanceof InvalidAssetPathError || e instanceof URIError) return new Response("Not found", { status: 404 });
    throw e;
  }

  let allowed = await isAdmin();
  if (!allowed && (await getCurrentStudent())) allowed = await studentCanReadAsset(await getDb(), key);
  if (!allowed) return new Response("Unauthorized", { status: 401 });

  try {
    const { data, etag } = await readAssetForServing(key);
    const headers = new Headers({ "Cache-Control": CACHE_CONTROL });
    if (etag) headers.set("ETag", etag);
    if (etag && etagMatches(req.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
    headers.set("Content-Type", mimeFor(key));
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(new Uint8Array(data), { headers });
  } catch (e) {
    // Only "no such asset" is a 404; a storage outage must not look like a missing file.
    if (e instanceof AssetNotFoundError) return new Response("Not found", { status: 404 });
    console.error(`asset read failed: ${key}`, e);
    return new Response("Storage unavailable", { status: 502 });
  }
}

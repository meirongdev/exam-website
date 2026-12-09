import { isAdmin } from "@/auth/admin";
import { getCurrentStudent } from "@/auth/student";
import { studentCanReadAsset } from "@/attempts/service";
import { getDb } from "@/db";
import { logger, serializeError } from "@/lib/logger";
import { metrics } from "@/lib/metrics";
import {
  assetKindOf,
  AssetNotFoundError,
  InvalidAssetPathError,
  isImmutableKey,
  mimeFor,
  normalizeAssetKey,
  readAssetForServing,
  type AssetKind,
} from "@/storage/assets";
import { ifRangeAllowsRange, parseRange } from "@/storage/range";

/**
 * `private`, never `public`: the files are copyrighted and every request must pass the
 * login check in GET below. A shared cache (Cloudflare's edge, a proxy) would keep a copy and
 * hand it to anyone without asking, and Cloudflare caches by file extension (.png, .mp3)
 * unless the origin says `private`. The browser may keep its own copy for an hour and
 * then revalidates with the ETag, which costs a 304 and no bytes.
 */
const CACHE_CONTROL = "private, max-age=3600";
/**
 * Audio is named after a hash of its bytes (storage/store.ts isImmutableKey), so what a URL
 * returns can never change: replacing a recording gives it a new URL. The browser may keep it
 * for good and never has to ask again, which is what keeps thirty students on one recording,
 * and every replay, from costing a request each. Still `private`: the login check stays in front.
 */
const IMMUTABLE_CACHE_CONTROL = "private, max-age=31536000, immutable";

/** Zero-copy view over a Node Buffer so cached audio/images are not copied on every response. */
function bodyView(buf: Buffer): Uint8Array<ArrayBuffer> {
  return buf.buffer instanceof ArrayBuffer
    ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    : new Uint8Array(buf);
}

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
 * and read, so the file that was checked is the file that is served. A 304, a 206 and a 416
 * are only ever sent after that check: a request with a Range header and no login is a 401.
 *
 * One `bytes` range is served as 206 (iOS Safari wants that for audio); see storage/range.ts.
 */
function recordAsset(kind: AssetKind, status: number): void {
  metrics.assetRequests.inc({ kind, status_class: `${Math.floor(status / 100)}xx` });
}

export async function GET(req: Request, ctx: RouteContext<"/api/assets/[...path]">) {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { path } = await ctx.params;
  let key: string;
  try {
    key = normalizeAssetKey(path.map(decodeURIComponent).join("/"));
  } catch (e) {
    if (e instanceof InvalidAssetPathError || e instanceof URIError) {
      recordAsset("other", 404);
      return new Response("Not found", { status: 404 });
    }
    throw e;
  }
  const kind = assetKindOf(key);

  let allowed = false;
  try {
    allowed = await isAdmin();
    if (!allowed && (await getCurrentStudent())) allowed = await studentCanReadAsset(await getDb(), key);
  } catch (e) {
    recordAsset(kind, 503);
    logger.error("asset_auth_failed", { requestId, kind, key, ...serializeError(e) });
    return new Response("Service unavailable", { status: 503 });
  }
  if (!allowed) {
    recordAsset(kind, 401);
    logger.warn("asset_access_denied", { requestId, kind });
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const { data, etag } = await readAssetForServing(key);
    const headers = new Headers({ "Cache-Control": isImmutableKey(key) ? IMMUTABLE_CACHE_CONTROL : CACHE_CONTROL, "Accept-Ranges": "bytes" });
    if (etag) headers.set("ETag", etag);
    if (etag && etagMatches(req.headers.get("if-none-match"), etag)) {
      recordAsset(kind, 304);
      return new Response(null, { status: 304, headers });
    }
    headers.set("Content-Type", mimeFor(key));
    headers.set("X-Content-Type-Options", "nosniff");

    const range = ifRangeAllowsRange(req.headers.get("if-range"), etag) ? parseRange(req.headers.get("range"), data.length) : ({ kind: "full" } as const);
    if (range.kind === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${data.length}`);
      recordAsset(kind, 416);
      return new Response(null, { status: 416, headers });
    }
    if (range.kind === "partial") {
      const slice = data.subarray(range.start, range.end + 1);
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${data.length}`);
      headers.set("Content-Length", String(slice.length));
      recordAsset(kind, 206);
      return new Response(bodyView(slice), { status: 206, headers });
    }
    recordAsset(kind, 200);
    return new Response(bodyView(data), { headers });
  } catch (e) {
    // Only "no such asset" is a 404; a storage outage must not look like a missing file.
    if (e instanceof AssetNotFoundError) {
      recordAsset(kind, 404);
      return new Response("Not found", { status: 404 });
    }
    recordAsset(kind, 502);
    logger.error("asset_read_failed", { requestId, kind, key, ...serializeError(e) });
    return new Response("Storage unavailable", { status: 502 });
  }
}

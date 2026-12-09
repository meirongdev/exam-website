import path from "node:path";
import { performance } from "node:perf_hooks";
import { logger } from "@/lib/logger";
import { metrics } from "@/lib/metrics";
import { ByteCache, type ByteCacheStats, type CachedAsset } from "./byte-cache";
import { createFsStore } from "./fs-store";
import { createS3Client, createS3Store, s3ConfigFromEnv } from "./s3-store";
import { isImmutableKey, MAX_SERVED_ENTRY_BYTES, mimeFor, normalizeAssetKey, type AssetStore } from "./store";

export { AssetNotFoundError, InvalidAssetPathError, isImmutableKey, MAX_SERVED_ENTRY_BYTES, mimeFor, normalizeAssetKey } from "./store";
export type { CachedAsset } from "./byte-cache";

/**
 * Asset storage for page images, crops and audio. Paths are always relative
 * (`tests/<slug>/crops/c1.png`) and anything that would escape the store is rejected.
 *
 * - S3_BUCKET set → S3-compatible object storage (homelab: Garage), see s3ConfigFromEnv.
 * - otherwise → local disk under ASSETS_DIR (development, tests, demo).
 */

/** Root of the local-disk store. Unused when S3 is configured. */
export function assetsDir(): string {
  return process.env.ASSETS_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), ".data", "assets");
}

let s3: { bucket: string; store: AssetStore } | undefined;

function store(): AssetStore {
  const cfg = s3ConfigFromEnv();
  if (!cfg) return createFsStore(assetsDir());
  if (s3?.bucket !== cfg.bucket) s3 = { bucket: cfg.bucket, store: createS3Store(createS3Client(cfg), cfg.bucket) };
  return s3.store;
}

/**
 * In-memory copy of recently served files. ASSET_CACHE_MB sizes it (default 64, 0 turns it off).
 * Entries expire after ten minutes, which bounds how long a file replaced by another process
 * (the import CLI) can be served stale; writes made by this process invalidate at once.
 * Content-addressed files (isImmutableKey: audio) are the exception: they cannot be replaced
 * under the same key, so they stay until the least-recently-used rule pushes them out.
 */
const IMMUTABLE_TTL_MS = 6 * 60 * 60_000;
let served: ByteCache | undefined;
function servedCache(): ByteCache {
  if (!served) {
    const mb = Number(process.env.ASSET_CACHE_MB ?? 64);
    const maxBytes = Number.isFinite(mb) && mb > 0 ? Math.floor(mb * 1024 * 1024) : 0;
    served = new ByteCache({ maxBytes, maxEntryBytes: Math.min(MAX_SERVED_ENTRY_BYTES, Math.floor(maxBytes / 4)), ttlMs: 10 * 60_000 });
  }
  return served;
}

/** Returns the canonical key the asset was stored under. */
export async function writeAsset(rel: string, data: Buffer): Promise<string> {
  const key = normalizeAssetKey(rel);
  await store().write(key, data, mimeFor(key));
  servedCache().delete(key);
  return key;
}

/** Throws AssetNotFoundError when there is no such asset. */
export async function readAsset(rel: string): Promise<Buffer> {
  return store().read(normalizeAssetKey(rel));
}

export type AssetKind = "crop" | "audio" | "page" | "other";

export function assetKindOf(key: string): AssetKind {
  if (/^tests\/[^/]+\/crops\//.test(key)) return "crop";
  if (/^tests\/[^/]+\/audio\//.test(key)) return "audio";
  if (/^tests\/[^/]+\/pages\//.test(key)) return "page";
  return "other";
}

export function getAssetCacheStats(): ByteCacheStats | null {
  return served?.stats() ?? null;
}

/**
 * For the HTTP route: like readAsset, but from the in-memory cache when it can, with a
 * validator for 304 responses. Throws AssetNotFoundError when there is no such asset.
 */
export async function readAssetForServing(rel: string): Promise<CachedAsset> {
  const key = normalizeAssetKey(rel);
  const kind = assetKindOf(key);
  return servedCache().get(
    key,
    async () => {
      const t0 = performance.now();
      const buf = await store().read(key);
      const durationMs = Math.round((performance.now() - t0) * 10) / 10;
      metrics.assetOriginReadDuration.observe({ kind }, durationMs / 1000);
      logger.info("asset_origin_read", { kind, bytes: buf.length, durationMs });
      return buf;
    },
    isImmutableKey(key) ? { ttlMs: IMMUTABLE_TTL_MS } : {},
  );
}

/** Removes one asset. Removing one that is not there is not an error. */
export async function removeAsset(rel: string): Promise<void> {
  const key = normalizeAssetKey(rel);
  await store().remove(key);
  servedCache().delete(key);
}

/** Removes everything below the directory-like key `rel`. */
export async function removeAssetDir(rel: string): Promise<void> {
  const key = normalizeAssetKey(rel);
  await store().removeDir(key);
  servedCache().deletePrefix(`${key}/`);
}

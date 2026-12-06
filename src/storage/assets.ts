import path from "node:path";
import { ByteCache, type CachedAsset } from "./byte-cache";
import { createFsStore } from "./fs-store";
import { createS3Client, createS3Store, s3ConfigFromEnv } from "./s3-store";
import { mimeFor, normalizeAssetKey, type AssetStore } from "./store";

export { AssetNotFoundError, InvalidAssetPathError, mimeFor, normalizeAssetKey } from "./store";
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
 */
let served: ByteCache | undefined;
function servedCache(): ByteCache {
  if (!served) {
    const mb = Number(process.env.ASSET_CACHE_MB ?? 64);
    const maxBytes = Number.isFinite(mb) && mb > 0 ? Math.floor(mb * 1024 * 1024) : 0;
    served = new ByteCache({ maxBytes, maxEntryBytes: Math.min(8 * 1024 * 1024, Math.floor(maxBytes / 4)), ttlMs: 10 * 60_000 });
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

/**
 * For the HTTP route: like readAsset, but from the in-memory cache when it can, with a
 * validator for 304 responses. Throws AssetNotFoundError when there is no such asset.
 */
export async function readAssetForServing(rel: string): Promise<CachedAsset> {
  const key = normalizeAssetKey(rel);
  return servedCache().get(key, () => store().read(key));
}

/** Removes everything below the directory-like key `rel`. */
export async function removeAssetDir(rel: string): Promise<void> {
  const key = normalizeAssetKey(rel);
  await store().removeDir(key);
  servedCache().deletePrefix(`${key}/`);
}

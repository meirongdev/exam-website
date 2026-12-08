import path from "node:path";

/**
 * Where page images, crops and audio live. Two backends implement it:
 * local disk (development, tests, demo) and S3-compatible object storage
 * (homelab: Garage). Keys are always relative paths like
 * `tests/<slug>/crops/c1.png`; the same key names the same file in both
 * backends, so `aws s3 sync .data/assets s3://<bucket>/` moves a local
 * directory into a bucket as it is.
 */
export interface AssetStore {
  write(key: string, data: Buffer, contentType: string): Promise<void>;
  /** Throws AssetNotFoundError when the key does not exist. */
  read(key: string): Promise<Buffer>;
  /** Deletes one object. A key that does not exist is already gone, not an error. */
  remove(key: string): Promise<void>;
  /** Deletes everything below `dir` (a directory-like key without trailing slash). */
  removeDir(dir: string): Promise<void>;
}

export class AssetNotFoundError extends Error {
  constructor(key: string) {
    super(`asset not found: ${key}`);
    this.name = "AssetNotFoundError";
  }
}

export class InvalidAssetPathError extends Error {
  constructor(rel: string) {
    super(`invalid asset path: ${JSON.stringify(rel)}`);
    this.name = "InvalidAssetPathError";
  }
}

/**
 * The one place that decides what a legal asset key is. Returns the key in
 * canonical form (no `.`/`..` segments, no leading or trailing slash) or throws
 * InvalidAssetPathError. Callers authorize and read the *returned* key, so the
 * path that was checked is the path that is served.
 */
export function normalizeAssetKey(rel: string): string {
  if (rel.includes("\0") || rel.includes("\\")) throw new InvalidAssetPathError(rel);
  const key = path.posix.normalize(rel).replace(/\/+$/, "");
  if (key === "" || key === "." || key === ".." || key.startsWith("../") || key.startsWith("/")) {
    throw new InvalidAssetPathError(rel);
  }
  return key;
}

/**
 * Largest file the in-memory serving cache keeps (see assets.ts). Anything bigger is read from
 * object storage on every request, so audio is held to this size when it is attached.
 */
export const MAX_SERVED_ENTRY_BYTES = 8 * 1024 * 1024;

/**
 * Keys whose content can never change, because the name carries a hash of the bytes
 * (`tests/<slug>/audio/listening-part1-<12 hex>.mp3`). Replacing the file means a new key and a new
 * link in the database. So these may be cached for as long as anyone likes: the browser never has
 * to ask again, and the server keeps them in memory without a short expiry.
 */
const IMMUTABLE_KEY = /^tests\/[a-z0-9-]+\/audio\/[a-z0-9-]+-[0-9a-f]{12}\.mp3$/;
export function isImmutableKey(key: string): boolean {
  return IMMUTABLE_KEY.test(key);
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
};

export function mimeFor(rel: string): string {
  return MIME[path.extname(rel).toLowerCase()] ?? "application/octet-stream";
}

import { createHash } from "node:crypto";

export type CachedAsset = {
  data: Buffer;
  /** Strong validator for If-None-Match; absent for files too large to hash on every miss. */
  etag: string | undefined;
};

const MAX_ETAG_BYTES = 16 * 1024 * 1024;

export function etagOf(data: Buffer): string | undefined {
  if (data.length > MAX_ETAG_BYTES) return undefined;
  return `"${createHash("sha1").update(data).digest("base64url")}"`;
}

/**
 * Memory-bounded cache for the bytes of images and audio, so thirty students opening
 * the same paper read each crop from object storage once, not thirty times.
 *
 * Bounded by total bytes (least recently used goes first); a file larger than
 * `maxEntryBytes` is served but not kept. Concurrent misses for one key share one
 * read, and a delete during a read keeps that read's result out of the cache.
 */
export type ByteCacheStats = { entries: number; bytes: number; maxBytes: number; hits: number; misses: number; evictions: number };

export class ByteCache {
  private readonly entries = new Map<string, { asset: CachedAsset; expires: number }>();
  private readonly inflight = new Map<string, Promise<CachedAsset>>();
  private bytes = 0;
  private generation = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private readonly now: () => number;

  constructor(private readonly opts: { maxBytes: number; maxEntryBytes: number; ttlMs: number; now?: () => number }) {
    this.now = opts.now ?? Date.now;
  }

  /** `ttlMs` overrides the default lifetime for this entry (files that can never change keep longer). */
  async get(key: string, load: () => Promise<Buffer>, opts: { ttlMs?: number } = {}): Promise<CachedAsset> {
    const hit = this.entries.get(key);
    if (hit && hit.expires > this.now()) {
      this.hits += 1;
      this.entries.delete(key); // most recently used goes last
      this.entries.set(key, hit);
      return hit.asset;
    }
    if (hit) this.drop(key);
    this.misses += 1;

    const running = this.inflight.get(key);
    if (running) return running;

    const generation = this.generation;
    const promise = load()
      .then((data) => {
        const asset = { data, etag: etagOf(data) };
        if (generation === this.generation) this.store(key, asset, opts.ttlMs ?? this.opts.ttlMs);
        return asset;
      })
      .finally(() => {
        if (this.inflight.get(key) === promise) this.inflight.delete(key);
      });
    this.inflight.set(key, promise);
    return promise;
  }

  delete(key: string): void {
    this.drop(key);
    this.inflight.delete(key);
    this.generation++;
  }

  deletePrefix(prefix: string): void {
    for (const key of [...this.entries.keys()]) if (key.startsWith(prefix)) this.drop(key);
    for (const key of [...this.inflight.keys()]) if (key.startsWith(prefix)) this.inflight.delete(key);
    this.generation++;
  }

  get totalBytes(): number {
    return this.bytes;
  }

  stats(): ByteCacheStats {
    return {
      entries: this.entries.size,
      bytes: this.bytes,
      maxBytes: this.opts.maxBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  private drop(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.bytes -= e.asset.data.length;
    this.entries.delete(key);
  }

  private store(key: string, asset: CachedAsset, ttlMs: number): void {
    const size = asset.data.length;
    if (size > this.opts.maxEntryBytes || size > this.opts.maxBytes) return;
    this.drop(key);
    this.entries.set(key, { asset, expires: this.now() + ttlMs });
    this.bytes += size;
    while (this.bytes > this.opts.maxBytes) {
      this.drop(this.entries.keys().next().value as string);
      this.evictions += 1;
    }
  }
}

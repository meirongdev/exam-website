/**
 * A small in-process cache for data that is the same for every student.
 *
 * - Concurrent `get`s for one key share a single load (a class opening the same
 *   paper at once costs one query, not thirty).
 * - A failed load is never cached.
 * - `delete`/`clear` also cancel loads that are already running: their result still
 *   goes to the callers that asked, but it is not stored, so an edit made while a
 *   load was in flight cannot leave the old data in the cache.
 * - Bounded: at most `maxEntries`, least recently used goes first.
 */
export type CacheStats = { entries: number; hits: number; misses: number; evictions: number };

export class TtlCache<K, V> {
  private readonly entries = new Map<K, { value: V; expires: number }>();
  private readonly inflight = new Map<K, Promise<V>>();
  private generation = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private readonly now: () => number;

  constructor(private readonly opts: { ttlMs: number; maxEntries?: number; now?: () => number }) {
    this.now = opts.now ?? Date.now;
  }

  /** `shouldCache` lets a loader hand back a value that must not be kept (e.g. a draft). */
  async get(key: K, load: () => Promise<V>, shouldCache: (value: V) => boolean = () => true): Promise<V> {
    const hit = this.entries.get(key);
    if (hit && hit.expires > this.now()) {
      this.hits += 1;
      this.entries.delete(key); // re-insert: most recently used goes last
      this.entries.set(key, hit);
      return hit.value;
    }
    if (hit) this.entries.delete(key);
    this.misses += 1;

    const running = this.inflight.get(key);
    if (running) return running;

    const generation = this.generation;
    const promise = load()
      .then((value) => {
        if (generation === this.generation && shouldCache(value)) this.store(key, value);
        return value;
      })
      .finally(() => {
        if (this.inflight.get(key) === promise) this.inflight.delete(key);
      });
    this.inflight.set(key, promise);
    return promise;
  }

  delete(key: K): void {
    this.entries.delete(key);
    this.inflight.delete(key);
    this.generation++;
  }

  clear(): void {
    this.entries.clear();
    this.inflight.clear();
    this.generation++;
  }

  get size(): number {
    return this.entries.size;
  }

  stats(): CacheStats {
    return { entries: this.entries.size, hits: this.hits, misses: this.misses, evictions: this.evictions };
  }

  private store(key: K, value: V): void {
    this.entries.set(key, { value, expires: this.now() + this.opts.ttlMs });
    const max = this.opts.maxEntries ?? Infinity;
    while (this.entries.size > max) {
      this.entries.delete(this.entries.keys().next().value as K);
      this.evictions += 1;
    }
  }
}

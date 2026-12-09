import { describe, expect, it } from "vitest";
import { ByteCache, etagOf } from "./byte-cache";

const buf = (n: number, fill = 1) => Buffer.alloc(n, fill);

function make(opts: Partial<ConstructorParameters<typeof ByteCache>[0]> = {}) {
  let t = 0;
  const cache = new ByteCache({ maxBytes: 100, maxEntryBytes: 40, ttlMs: 1000, now: () => t, ...opts });
  return { cache, advance: (ms: number) => (t += ms) };
}

describe("ByteCache", () => {
  it("reads once and serves the same bytes with a stable ETag", async () => {
    const { cache } = make();
    let loads = 0;
    const load = async () => (loads++, buf(10));
    const a = await cache.get("a.png", load);
    const b = await cache.get("a.png", load);
    expect(loads).toBe(1);
    expect(b).toBe(a);
    expect(a.etag).toBe(etagOf(buf(10)));
    expect(etagOf(buf(10, 2))).not.toBe(a.etag);
  });

  it("shares one read between concurrent requests", async () => {
    const { cache } = make();
    let loads = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const load = async () => (loads++, await gate, buf(5));
    const all = Promise.all(Array.from({ length: 30 }, () => cache.get("crop.png", load)));
    release();
    await all;
    expect(loads).toBe(1);
  });

  it("serves a file above the per-entry limit without keeping it", async () => {
    const { cache } = make();
    let loads = 0;
    const load = async () => (loads++, buf(60));
    const first = await cache.get("big.mp3", load);
    expect(first.data.length).toBe(60);
    await cache.get("big.mp3", load);
    expect(loads).toBe(2);
    expect(cache.totalBytes).toBe(0);
  });

  it("stays under the byte budget, dropping the least recently used", async () => {
    const { cache } = make();
    const loads: Record<string, number> = {};
    const loader = (k: string, n: number) => async () => ((loads[k] = (loads[k] ?? 0) + 1), buf(n));
    await cache.get("a", loader("a", 40));
    await cache.get("b", loader("b", 40));
    await cache.get("a", loader("a", 40)); // touch a; b is now the oldest
    await cache.get("c", loader("c", 40)); // 120 > 100: evicts b
    expect(cache.totalBytes).toBe(80);
    await cache.get("a", loader("a", 40));
    await cache.get("b", loader("b", 40));
    expect(loads).toEqual({ a: 1, b: 2, c: 1 });
    expect(cache.stats()).toEqual({ entries: 2, bytes: 80, maxBytes: 100, hits: 2, misses: 4, evictions: 2 });
  });

  it("expires entries after the ttl", async () => {
    const { cache, advance } = make();
    let loads = 0;
    const load = async () => (loads++, buf(10));
    await cache.get("a", load);
    advance(999);
    await cache.get("a", load);
    advance(1);
    await cache.get("a", load);
    expect(loads).toBe(2);
    expect(cache.totalBytes).toBe(10);
  });

  it("a per-entry ttl overrides the default, both ways", async () => {
    const { cache, advance } = make();
    let loads = 0;
    const load = async () => (loads++, buf(10));
    await cache.get("long", load, { ttlMs: 10_000 });
    await cache.get("short", load, { ttlMs: 100 });
    advance(5_000);
    await cache.get("long", load, { ttlMs: 10_000 }); // still cached
    await cache.get("short", load, { ttlMs: 100 }); // expired: loaded again
    expect(loads).toBe(3);
  });

  it("delete and deletePrefix drop entries, and a read in flight is not stored afterwards", async () => {
    const { cache } = make();
    const load = (n: number) => async () => buf(n);
    await cache.get("tests/ket-1/crops/a.png", load(10));
    await cache.get("tests/ket-1/crops/b.png", load(10));
    await cache.get("tests/ket-10/crops/a.png", load(10));
    cache.deletePrefix("tests/ket-1/");
    expect(cache.totalBytes).toBe(10); // ket-10 survives: the prefix ends with a slash

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = cache.get("x.png", async () => (await gate, buf(7)));
    cache.delete("x.png");
    release();
    await slow;
    expect(cache.totalBytes).toBe(10);
  });

  it("a cache with no budget never keeps anything", async () => {
    const { cache } = make({ maxBytes: 0, maxEntryBytes: 0 });
    let loads = 0;
    await cache.get("a", async () => (loads++, buf(1)));
    await cache.get("a", async () => (loads++, buf(1)));
    expect(loads).toBe(2);
  });
});

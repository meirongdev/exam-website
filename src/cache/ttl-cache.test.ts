import { describe, expect, it } from "vitest";
import { TtlCache } from "./ttl-cache";

function clock(start = 1_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("TtlCache", () => {
  it("loads once, then serves from the cache until the ttl passes", async () => {
    const c = clock();
    const cache = new TtlCache<string, number>({ ttlMs: 100, now: c.now });
    let loads = 0;
    const load = async () => ++loads;
    expect(await cache.get("a", load)).toBe(1);
    expect(await cache.get("a", load)).toBe(1);
    c.advance(99);
    expect(await cache.get("a", load)).toBe(1);
    c.advance(1);
    expect(await cache.get("a", load)).toBe(2);
  });

  it("shares one load between concurrent callers", async () => {
    const cache = new TtlCache<string, number>({ ttlMs: 1000 });
    let loads = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const load = async () => {
      loads++;
      await gate;
      return 42;
    };
    const all = Promise.all(Array.from({ length: 30 }, () => cache.get("paper", load)));
    release();
    expect(await all).toEqual(Array(30).fill(42));
    expect(loads).toBe(1);
  });

  it("does not cache a failed load, and the next caller retries", async () => {
    const cache = new TtlCache<string, number>({ ttlMs: 1000 });
    let n = 0;
    await expect(cache.get("a", async () => { throw new Error(`boom ${++n}`); })).rejects.toThrow("boom 1");
    expect(await cache.get("a", async () => 7)).toBe(7);
  });

  it("honours shouldCache: a value it refuses is returned but not kept", async () => {
    const cache = new TtlCache<string, { published: boolean }>({ ttlMs: 1000 });
    let loads = 0;
    const load = async () => ({ published: ++loads > 1 });
    expect((await cache.get("p", load, (v) => v.published)).published).toBe(false);
    expect((await cache.get("p", load, (v) => v.published)).published).toBe(true); // loaded again, now kept
    expect((await cache.get("p", load, (v) => v.published)).published).toBe(true);
    expect(loads).toBe(2);
  });

  it("delete and clear drop entries", async () => {
    const cache = new TtlCache<string, number>({ ttlMs: 1000 });
    let n = 0;
    const load = async () => ++n;
    await cache.get("a", load);
    await cache.get("b", load);
    cache.delete("a");
    expect(await cache.get("a", load)).toBe(3);
    expect(await cache.get("b", load)).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it("an invalidation during a load keeps the stale result out of the cache", async () => {
    const cache = new TtlCache<string, string>({ ttlMs: 1000 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let version = "old";
    const slow = cache.get("p", async () => {
      const read = version; // the database read happens before the edit...
      await gate;
      return read;
    });
    version = "new"; // ...the admin edits and invalidates while it is in flight
    cache.clear();
    release();
    expect(await slow).toBe("old"); // the caller that was already waiting still gets what it asked for
    expect(await cache.get("p", async () => version)).toBe("new"); // everyone after sees the edit
  });

  it("a caller after an invalidation does not join the older load", async () => {
    const cache = new TtlCache<string, string>({ ttlMs: 1000 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = cache.get("p", async () => { await gate; return "old"; });
    cache.delete("p");
    const second = await cache.get("p", async () => "new");
    release();
    expect(second).toBe("new");
    expect(await first).toBe("old");
  });

  it("evicts the least recently used entry beyond maxEntries", async () => {
    const cache = new TtlCache<string, number>({ ttlMs: 1000, maxEntries: 2 });
    let n = 0;
    const load = async () => ++n;
    await cache.get("a", load); // 1
    await cache.get("b", load); // 2
    await cache.get("a", load); // touch a: b is now the oldest
    await cache.get("c", load); // 3, evicts b
    expect(await cache.get("a", load)).toBe(1);
    expect(await cache.get("b", load)).toBe(4);
    expect(cache.stats()).toEqual({ entries: 2, hits: 2, misses: 4, evictions: 2 });
  });
});

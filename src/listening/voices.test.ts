import { describe, expect, it } from "vitest";
import { cueCacheKey, roleFilters, ROLE_KEYS, voicesHash, VoicesConfig } from "./voices";

const role = { voice: "v" };
const config = { version: 1, roles: { narrator: role, f1: role, f2: { voice: "v", pitch: 2 }, m1: role, m2: { voice: "w", tempo: 0.9 } } };

describe("VoicesConfig", () => {
  it("fills in defaults, and needs every role", () => {
    const cfg = VoicesConfig.parse(config);
    expect(cfg.roles.f1).toEqual({ model: "primary", voice: "v", tempo: 1, pitch: 0, gainDb: 0 });
    expect(cfg.candidates).toEqual([]);
    expect(Object.keys(cfg.roles)).toEqual([...ROLE_KEYS]);
    expect(() => VoicesConfig.parse({ version: 1, roles: { narrator: role } })).toThrow();
  });

  it("refuses settings that would ruin the audio", () => {
    expect(() => VoicesConfig.parse({ ...config, roles: { ...config.roles, f1: { voice: "v", tempo: 3 } } })).toThrow();
    expect(() => VoicesConfig.parse({ ...config, roles: { ...config.roles, f1: { voice: "v", pitch: 12 } } })).toThrow();
  });
});

describe("voicesHash", () => {
  it("changes when a voice or a setting changes, and not otherwise", () => {
    const a = VoicesConfig.parse(config);
    expect(voicesHash(a)).toBe(voicesHash(VoicesConfig.parse(config)));
    expect(voicesHash(a)).not.toBe(voicesHash(VoicesConfig.parse({ ...config, roles: { ...config.roles, m1: { voice: "other" } } })));
    expect(voicesHash(a)).not.toBe(voicesHash(VoicesConfig.parse({ ...config, roles: { ...config.roles, m1: { voice: "v", tempo: 0.8 } } })));
    expect(voicesHash(a)).toBe(voicesHash(VoicesConfig.parse({ ...config, candidates: ["x"] }))); // candidates are only for audition
  });
});

describe("cueCacheKey", () => {
  it("depends on the model, the voice and the words", () => {
    const k = cueCacheKey("m", "v", "hello");
    expect(k).toMatch(/^[0-9a-f]{40}$/);
    expect(cueCacheKey("m", "v", "hello")).toBe(k);
    for (const other of [cueCacheKey("m2", "v", "hello"), cueCacheKey("m", "v2", "hello"), cueCacheKey("m", "v", "hello.")]) expect(other).not.toBe(k);
  });
});

describe("roleFilters", () => {
  it("only resamples when nothing changes", () => {
    expect(roleFilters({ tempo: 1, pitch: 0 })).toEqual(["aresample=24000"]);
  });

  it("slows a clip with atempo", () => {
    expect(roleFilters({ tempo: 0.85, pitch: 0 })).toEqual(["aresample=24000", "atempo=0.85"]);
  });

  it("shifts pitch by changing the rate and taking the speed-up back", () => {
    const f = roleFilters({ tempo: 1, pitch: 12 });
    expect(f).toEqual(["aresample=24000", "asetrate=48000", "aresample=24000", "atempo=0.5"]);
    const down = roleFilters({ tempo: 0.9, pitch: -12 });
    expect(down).toEqual(["aresample=24000", "asetrate=12000", "aresample=24000", "atempo=1.8"]);
  });
});

import { describe, expect, it } from "vitest";
import { InvalidAssetPathError, isImmutableKey, mimeFor, normalizeAssetKey } from "./store";

describe("normalizeAssetKey", () => {
  it("keeps ordinary keys as they are", () => {
    expect(normalizeAssetKey("tests/ket-test-1/crops/c1.png")).toBe("tests/ket-test-1/crops/c1.png");
  });

  it("canonicalizes redundant segments and trailing slashes", () => {
    expect(normalizeAssetKey("tests//ket/./crops/c1.png")).toBe("tests/ket/crops/c1.png");
    expect(normalizeAssetKey("tests/ket/pages/")).toBe("tests/ket/pages");
    expect(normalizeAssetKey("tests/ket/pages/../crops/c1.png")).toBe("tests/ket/crops/c1.png");
  });

  it.each(["", ".", "..", "../x", "a/../../x", "/etc/passwd", "a\\b", "a\0b", "///"])("rejects %j", (bad) => {
    expect(() => normalizeAssetKey(bad)).toThrow(InvalidAssetPathError);
  });
});

describe("mimeFor", () => {
  it("maps known extensions, case-insensitively, and falls back to octet-stream", () => {
    expect(mimeFor("a/b.PNG")).toBe("image/png");
    expect(mimeFor("a/b.mp3")).toBe("audio/mpeg");
    expect(mimeFor("a/b.bin")).toBe("application/octet-stream");
  });
});

describe("isImmutableKey", () => {
  it("is true only for audio named after a hash of its bytes", () => {
    expect(isImmutableKey("tests/ket-1/audio/listening-part1-0123456789ab.mp3")).toBe(true);
  });

  it.each([
    "tests/ket-1/audio/listening-part1.mp3", // a name without a hash can be overwritten in place
    "tests/ket-1/audio/listening-part1-0123456789a.mp3", // hash too short
    "tests/ket-1/audio/listening-part1-0123456789AB.mp3", // upper case is not what we write
    "tests/ket-1/crops/c-0123456789ab.png", // crops can be re-rendered under the same name
    "tests/ket-1/pages/p1.png",
    "tests/ket-1/audio/sub/listening-part1-0123456789ab.mp3",
    "other/ket-1/audio/listening-part1-0123456789ab.mp3",
  ])("is false for %s", (key) => {
    expect(isImmutableKey(key)).toBe(false);
  });
});

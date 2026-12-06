import { describe, expect, it } from "vitest";
import { InvalidAssetPathError, mimeFor, normalizeAssetKey } from "./store";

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

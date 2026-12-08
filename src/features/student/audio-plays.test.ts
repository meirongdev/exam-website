import { describe, expect, it } from "vitest";
import { readPlaysUsed, recordPlayFinished } from "./audio-plays";

function memory(): Pick<Storage, "getItem" | "setItem" | "removeItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

describe("audio plays", () => {
  it("starts at zero and counts finished plays per attempt and part", () => {
    const s = memory();
    expect(readPlaysUsed(s, 1, 10)).toBe(0);
    expect(recordPlayFinished(s, 1, 10)).toBe(1);
    expect(recordPlayFinished(s, 1, 10)).toBe(2);
    expect(readPlaysUsed(s, 1, 10)).toBe(2);
    expect(readPlaysUsed(s, 1, 11)).toBe(0); // another part
    expect(readPlaysUsed(s, 2, 10)).toBe(0); // another attempt
  });

  it("ignores values that are not a count", () => {
    const s = memory();
    for (const bad of ["", "abc", "-1", "1.5", "NaN"]) {
      s.data.set("exam:audio:1:10", bad);
      expect(readPlaysUsed(s, 1, 10), bad).toBe(0);
    }
  });

  it("does nothing without storage, and survives storage that throws", () => {
    expect(readPlaysUsed(null, 1, 10)).toBe(0);
    expect(recordPlayFinished(null, 1, 10)).toBe(1);
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {},
    };
    expect(readPlaysUsed(broken, 1, 10)).toBe(0);
    expect(recordPlayFinished(broken, 1, 10)).toBe(1);
  });
});

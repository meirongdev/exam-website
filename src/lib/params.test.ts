import { describe, expect, it } from "vitest";
import { parsePgId } from "./params";

describe("parsePgId", () => {
  it("accepts positive PostgreSQL 32-bit integers", () => {
    expect(parsePgId("1")).toBe(1);
    expect(parsePgId("42")).toBe(42);
    expect(parsePgId("2147483647")).toBe(2_147_483_647);
  });

  it("rejects non-integers, zero, negatives, whitespace, and int4 overflows", () => {
    for (const raw of ["", "0", "-1", "abc", "1.5", " 1 ", "1e3", "2147483648", "999999999999"]) {
      expect(parsePgId(raw), `input: "${raw}"`).toBeNull();
    }
  });
});

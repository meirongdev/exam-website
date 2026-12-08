import { describe, expect, it } from "vitest";
import { countWords } from "./words";

describe("countWords", () => {
  it("counts runs of non-space characters", () => {
    expect(countWords("Hi Sam, come to my party.")).toBe(6);
    expect(countWords("  one\ttwo\nthree  ")).toBe(3);
  });

  it("is zero for nothing", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n ")).toBe(0);
  });
});

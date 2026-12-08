import { describe, expect, it } from "vitest";
import { cardinal, digitByDigit, ordinal, year } from "./numbers";

describe("cardinal", () => {
  it.each([
    [0, "zero"],
    [7, "seven"],
    [13, "thirteen"],
    [20, "twenty"],
    [21, "twenty-one"],
    [99, "ninety-nine"],
    [100, "one hundred"],
    [105, "one hundred and five"],
    [340, "three hundred and forty"],
    [1000, "one thousand"],
    [1001, "one thousand and one"],
    [1500, "one thousand five hundred"],
    [2450, "two thousand four hundred and fifty"],
    [12_000, "twelve thousand"],
    [1_000_000, "one million"],
  ])("%i → %s", (n, words) => {
    expect(cardinal(n)).toBe(words);
  });

  it("refuses what it cannot say", () => {
    for (const bad of [-1, 1.5, 1e12, NaN]) expect(() => cardinal(bad)).toThrow(RangeError);
  });
});

describe("ordinal", () => {
  it.each([
    [1, "first"],
    [2, "second"],
    [3, "third"],
    [4, "fourth"],
    [5, "fifth"],
    [8, "eighth"],
    [9, "ninth"],
    [12, "twelfth"],
    [20, "twentieth"],
    [21, "twenty-first"],
    [22, "twenty-second"],
    [30, "thirtieth"],
    [31, "thirty-first"],
    [100, "one hundredth"],
  ])("%i → %s", (n, words) => {
    expect(ordinal(n)).toBe(words);
  });
});

describe("digitByDigit", () => {
  it("reads zero as oh", () => {
    expect(digitByDigit("0795")).toBe("oh seven nine five");
    expect(digitByDigit("231")).toBe("two three one");
  });
});

describe("year", () => {
  it.each([
    [1999, "nineteen ninety-nine"],
    [1905, "nineteen oh five"],
    [1900, "nineteen hundred"],
    [2000, "two thousand"],
    [2005, "two thousand and five"],
    [2012, "twenty twelve"],
    [2030, "twenty thirty"],
  ])("%i → %s", (n, words) => {
    expect(year(n)).toBe(words);
  });
});

import { describe, expect, it } from "vitest";
import { ifRangeAllowsRange, parseRange } from "./range";

describe("parseRange", () => {
  it("serves the whole file when there is no Range header", () => {
    expect(parseRange(null, 100)).toEqual({ kind: "full" });
  });

  it("parses first-last, open-ended and suffix ranges", () => {
    expect(parseRange("bytes=0-1", 100)).toEqual({ kind: "partial", start: 0, end: 1 });
    expect(parseRange("bytes=10-", 100)).toEqual({ kind: "partial", start: 10, end: 99 });
    expect(parseRange("bytes=-20", 100)).toEqual({ kind: "partial", start: 80, end: 99 });
  });

  it("clamps an end past the file and a suffix longer than the file", () => {
    expect(parseRange("bytes=90-500", 100)).toEqual({ kind: "partial", start: 90, end: 99 });
    expect(parseRange("bytes=-500", 100)).toEqual({ kind: "partial", start: 0, end: 99 });
  });

  it("is unsatisfiable when the start is at or past the end, or the suffix is empty", () => {
    expect(parseRange("bytes=100-", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseRange("bytes=200-300", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseRange("bytes=-0", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseRange("bytes=0-0", 0)).toEqual({ kind: "unsatisfiable" });
  });

  it("ignores what it does not understand, so the client gets the whole file", () => {
    for (const h of ["bytes=0-1,5-6", "items=0-1", "bytes=", "bytes=-", "bytes=a-b", "bytes=5-2", "0-1", "bytes=0-1-2"]) {
      expect(parseRange(h, 100), h).toEqual({ kind: "full" });
    }
  });

  it("does not trust numbers beyond what a double holds exactly", () => {
    expect(parseRange("bytes=99999999999999999999-", 100)).toEqual({ kind: "full" });
    expect(parseRange("bytes=-99999999999999999999", 100)).toEqual({ kind: "full" });
  });

  it("is case-sensitive about the unit, as the spec is, and tolerates surrounding spaces", () => {
    expect(parseRange(" bytes=0-4 ", 100)).toEqual({ kind: "partial", start: 0, end: 4 });
    expect(parseRange("Bytes=0-4", 100)).toEqual({ kind: "full" });
  });
});

describe("ifRangeAllowsRange", () => {
  it("allows a Range when there is no If-Range", () => {
    expect(ifRangeAllowsRange(null, '"a"')).toBe(true);
  });
  it("allows it only for the matching strong ETag", () => {
    expect(ifRangeAllowsRange('"a"', '"a"')).toBe(true);
    expect(ifRangeAllowsRange('"b"', '"a"')).toBe(false);
    expect(ifRangeAllowsRange('"a"', undefined)).toBe(false);
  });
  it("never matches a date or a weak validator", () => {
    expect(ifRangeAllowsRange("Wed, 21 Oct 2015 07:28:00 GMT", '"a"')).toBe(false);
    expect(ifRangeAllowsRange('W/"a"', '"a"')).toBe(false);
  });
});

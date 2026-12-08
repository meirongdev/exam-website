/**
 * HTTP `Range` for the asset route. Audio needs it: iOS Safari asks for `bytes=0-1` and then
 * for slices, and may refuse to play a file whose server answers every request with the
 * whole body and a plain 200.
 *
 * Only one `bytes` range is served. Anything this does not understand (another unit, several
 * ranges, a malformed spec) is ignored, which RFC 9110 allows: the client then gets the whole file.
 */

export type ByteRange =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable" };

const FULL: ByteRange = { kind: "full" };

/** `end` is inclusive, like in `Content-Range`. */
export function parseRange(header: string | null, size: number): ByteRange {
  if (!header) return FULL;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return FULL; // another unit, a list of ranges, or garbage
  const [, first, last] = m;
  if (first === "" && last === "") return FULL;

  if (first === "") {
    // Suffix: the last N bytes.
    const n = Number(last);
    if (!Number.isSafeInteger(n)) return FULL;
    if (n === 0 || size === 0) return { kind: "unsatisfiable" };
    return { kind: "partial", start: Math.max(0, size - n), end: size - 1 };
  }

  const start = Number(first);
  if (!Number.isSafeInteger(start)) return FULL;
  const end = last === "" ? Infinity : Number(last);
  if (last !== "" && (!Number.isSafeInteger(end) || end < start)) return FULL; // not a valid range: ignore it
  if (start >= size) return { kind: "unsatisfiable" };
  return { kind: "partial", start, end: Math.min(end, size - 1) };
}

/**
 * `If-Range` makes a Range conditional on the file being unchanged. Only a strong ETag can
 * match; a date never does (we send no Last-Modified), and then the whole file is the right answer.
 */
export function ifRangeAllowsRange(ifRange: string | null, etag: string | undefined): boolean {
  if (!ifRange) return true;
  return etag !== undefined && ifRange.trim() === etag;
}

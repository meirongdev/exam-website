const PG_INT4_MAX = 2_147_483_647;

/**
 * Parses a dynamic route segment as a positive PostgreSQL 32-bit integer id.
 * Rejects non-digits, zero/negative values, and integers > 2^31 - 1 so invalid
 * URLs become clean 404s instead of PostgreSQL 22P02 / 22003 500 errors.
 */
export function parsePgId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 && n <= PG_INT4_MAX ? n : null;
}

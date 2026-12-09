/**
 * Checks whether an error (or any nested `.cause`) carries a specific PostgreSQL
 * SQLSTATE error code (e.g. `"23505"` for unique_violation).
 */
export function isPgErrorCode(err: unknown, code: string): boolean {
  for (let x: unknown = err; x && typeof x === "object"; x = (x as { cause?: unknown }).cause) {
    if ((x as { code?: unknown }).code === code) return true;
  }
  return false;
}

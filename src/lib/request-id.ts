import "server-only";
import { headers } from "next/headers";

/**
 * Reads the per-request correlation ID injected by `src/proxy.ts`.
 * Returns `undefined` when called outside a Next.js request lifecycle (tests, background workers).
 */
export async function getRequestId(): Promise<string | undefined> {
  try {
    return (await headers()).get("x-request-id") ?? undefined;
  } catch {
    return undefined;
  }
}

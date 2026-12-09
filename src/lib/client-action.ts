export const NETWORK_ERROR = "网络异常，请检查连接后重试";

export type NetworkFailure = { ok: false; error: string; retryable: true };

function isNextControlFlowError(e: unknown): boolean {
  if (!e || typeof e !== "object" || !("digest" in e)) return false;
  const digest = (e as { digest?: unknown }).digest;
  return typeof digest === "string" && (digest.startsWith("NEXT_REDIRECT;") || digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;"));
}

/**
 * Wraps a client-side Server Action call so transport/network failures
 * (`fetch` offline, 502, abort) surface as a retryable error result instead
 * of crashing the component tree into an error boundary. Next.js redirect and
 * not-found control-flow interrupts are always rethrown.
 */
export async function callAction<T>(run: () => Promise<T>, fallbackError = NETWORK_ERROR): Promise<T | NetworkFailure> {
  try {
    return await run();
  } catch (e) {
    if (isNextControlFlowError(e)) throw e;
    return { ok: false, error: fallbackError, retryable: true };
  }
}

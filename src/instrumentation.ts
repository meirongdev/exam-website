import type { Instrumentation } from "next";
import { logger, serializeError } from "@/lib/logger";
import { metrics } from "@/lib/metrics";

/** Runs once when the server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startAiMarking } = await import("./ai-marking/runtime");
  startAiMarking();
}

/** Captures unhandled RSC, Server Action, Route Handler, and Proxy errors as structured logs + metrics. */
export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  const rawHeader = request.headers["x-request-id"];
  const requestId = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  // Strip query string so logs never carry accidental query parameters.
  const pathname = request.path.split("?")[0];
  metrics.unhandledRequestErrors.inc({ route_type: context.routeType });
  logger.error("next_request_error", {
    requestId,
    method: request.method,
    path: pathname,
    routePath: context.routePath,
    routeType: context.routeType,
    renderSource: context.renderSource,
    ...serializeError(err),
  });
};

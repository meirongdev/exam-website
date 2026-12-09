import { NextResponse, type NextRequest } from "next/server";

const SAFE_REQUEST_ID = /^[a-zA-Z0-9._-]{4,64}$/;

function resolveRequestId(request: NextRequest): string {
  const incoming = request.headers.get("x-request-id")?.trim();
  if (incoming && SAFE_REQUEST_ID.test(incoming)) return incoming;
  return crypto.randomUUID();
}

function isProtectedAdmin(pathname: string): boolean {
  return pathname === "/admin" || (pathname.startsWith("/admin/") && pathname !== "/admin/login");
}

function isProtectedStudent(pathname: string): boolean {
  return pathname === "/" || pathname.startsWith("/papers/") || pathname.startsWith("/attempts/");
}

/**
 * 1. Attaches a sanitized `x-request-id` correlation header to every request and response.
 * 2. Performs optimistic cookie checks for protected pages (no cookie → redirect to login).
 *    Real verification (HMAC signature, expiry, active student) still happens in
 *    `requireAdmin()` / `requireStudent()` inside every page, action, and route handler.
 */
export function proxy(request: NextRequest) {
  const requestId = resolveRequestId(request);
  const { pathname } = request.nextUrl;

  if (isProtectedAdmin(pathname) && !request.cookies.has("exam_admin")) {
    const res = NextResponse.redirect(new URL("/admin/login", request.url));
    res.headers.set("x-request-id", requestId);
    return res;
  }
  if (isProtectedStudent(pathname) && !request.cookies.has("exam_student")) {
    const res = NextResponse.redirect(new URL("/login", request.url));
    res.headers.set("x-request-id", requestId);
    return res;
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("x-request-id", requestId);
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico).*)"],
};

import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic checks only: no session cookie → straight to the right login page.
 * The real verification (signature, expiry, account still active) happens in
 * requireAdmin() / requireStudent() in every page, server action and route.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith("/admin")) {
    if (!request.cookies.has("exam_admin")) return NextResponse.redirect(new URL("/admin/login", request.url));
  } else if (!request.cookies.has("exam_student")) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin", "/admin/((?!login).*)", "/", "/papers/:path*", "/attempts/:path*"],
};

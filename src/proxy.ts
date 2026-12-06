import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic check only: no admin cookie → straight to the login page.
 * The real verification (signature + expiry) is requireAdmin() in every
 * admin page, server action and the asset route.
 */
export function proxy(request: NextRequest) {
  if (!request.cookies.has("exam_admin")) {
    return NextResponse.redirect(new URL("/admin/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin", "/admin/((?!login).*)"],
};

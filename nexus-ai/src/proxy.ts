import { NextResponse, type NextRequest } from "next/server";

// Fast redirect for signed-out visitors. Real session validation happens on the server for every page and action.
export function proxy(req: NextRequest) {
  if (!req.cookies.get("nexus_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!login|signup|api|_next|favicon.ico|robots.txt).*)"],
};

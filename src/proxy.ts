import { type NextRequest, NextResponse } from "next/server";

// Staging access gate (Next 16 "proxy" convention). ONLY active when
// APP_ENV=staging — completely inert in production and locally, so prod
// behaviour is unchanged. On staging it:
//   - requires HTTP Basic Auth (STAGING_USER / STAGING_PASSWORD), and
//   - marks every response noindex so staging never lands in search results.

const REALM = "Ultropic Staging";
const OLD_STAGING_HOST = "staging.ultropic.com";
const STAGING_APP_ORIGIN = "https://app-staging.ultropic.com";

// Server-to-server callers / email recipients that can't present Basic Auth must
// stay reachable. Stripe and Apple webhooks are secured by signed payloads; the
// unsubscribe route by its HMAC token; the Intervals webhook by its shared secret.
const OPEN_PATHS = [
  "/api/billing/webhook",
  "/api/coach/email/unsubscribe",
  "/api/integrations/intervals/webhook",
  "/api/mobile/apple/notifications",
];

const NOINDEX = "noindex, nofollow";

export function proxy(req: NextRequest) {
  // Prod / local: do nothing.
  if (process.env.APP_ENV !== "staging") {
    return NextResponse.next();
  }

  const host = (
    req.headers.get("x-forwarded-host") ??
    req.headers.get("host") ??
    ""
  )
    .split(":")[0]
    .toLowerCase();

  if (host === OLD_STAGING_HOST) {
    return NextResponse.redirect(
      new URL(`${req.nextUrl.pathname}${req.nextUrl.search}`, STAGING_APP_ORIGIN),
      307,
    );
  }

  const { pathname } = req.nextUrl;
  if (OPEN_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next();
  }

  const user = process.env.STAGING_USER;
  const pass = process.env.STAGING_PASSWORD;
  // Fail closed: if creds aren't set, block rather than expose staging.
  if (!user || !pass) {
    return new NextResponse("Staging access is not configured.", {
      status: 503,
      headers: { "X-Robots-Tag": NOINDEX },
    });
  }

  const header = req.headers.get("authorization");
  if (header?.startsWith("Basic ")) {
    let decoded = "";
    try {
      decoded = atob(header.slice(6));
    } catch {
      decoded = "";
    }
    const sep = decoded.indexOf(":");
    if (
      sep !== -1 &&
      decoded.slice(0, sep) === user &&
      decoded.slice(sep + 1) === pass
    ) {
      const res = NextResponse.next();
      res.headers.set("X-Robots-Tag", NOINDEX);
      return res;
    }
  }

  return new NextResponse("Authentication required.", {
    status: 401,
    headers: {
      "WWW-Authenticate": `Basic realm="${REALM}", charset="UTF-8"`,
      "X-Robots-Tag": NOINDEX,
    },
  });
}

export const config = {
  // Everything except Next internals and static asset files.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

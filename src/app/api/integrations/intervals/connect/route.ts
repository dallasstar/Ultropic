import { NextRequest, NextResponse } from "next/server";

import { getEntitlement } from "@/lib/billing/entitlement";
import { getIntervalsConfig } from "@/lib/intervals/config";
import { createOAuthState } from "@/lib/intervals/oauth-state";
import { buildAuthorizeUrl } from "@/lib/intervals/tokens";
import { getSession } from "@/lib/session";

export async function GET(request: NextRequest) {
  const session = await getSession();
  const origin = process.env.BETTER_AUTH_URL ?? request.nextUrl.origin;

  if (!session) {
    return NextResponse.redirect(new URL("/login", origin));
  }

  const entitlement = await getEntitlement(session.user.id);
  if (!entitlement.hasAccess) {
    return NextResponse.redirect(new URL("/subscribe", origin));
  }

  if (!getIntervalsConfig()) {
    return NextResponse.redirect(
      new URL("/dashboard?error=intervals_not_configured", origin),
    );
  }

  const state = createOAuthState(session.user.id);
  const authorizeUrl = buildAuthorizeUrl(state);
  const response = NextResponse.redirect(authorizeUrl);

  // Remember to return the user to onboarding after the OAuth round-trip.
  if (request.nextUrl.searchParams.get("return") === "onboarding") {
    response.cookies.set("intervals_return", "onboarding", {
      httpOnly: true,
      path: "/",
      maxAge: 600,
      sameSite: "lax",
    });
  }
  return response;
}

import { NextRequest, NextResponse } from "next/server";

import { getIntervalsConfig } from "@/lib/intervals/config";
import { upsertConnection } from "@/lib/intervals/connections";
import { verifyOAuthState } from "@/lib/intervals/oauth-state";
import {
  exchangeAuthorizationCode,
  fetchAuthenticatedAthlete,
  resolveAthleteId,
} from "@/lib/intervals/tokens";
import { getSession } from "@/lib/session";

function settingsRedirect(
  request: NextRequest,
  params: Record<string, string>,
) {
  const baseUrl = process.env.BETTER_AUTH_URL ?? request.nextUrl.origin;
  const toOnboarding =
    request.cookies.get("intervals_return")?.value === "onboarding";
  const url = new URL(toOnboarding ? "/onboarding" : "/dashboard", baseUrl);
  if (!toOnboarding) {
    url.searchParams.set("tab", "connections");
  }
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = NextResponse.redirect(url);
  if (toOnboarding) {
    response.cookies.delete("intervals_return");
  }
  return response;
}

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.redirect(new URL("/", request.nextUrl.origin));
  }

  if (!getIntervalsConfig()) {
    return settingsRedirect(request, { error: "intervals_not_configured" });
  }

  const error = request.nextUrl.searchParams.get("error");
  if (error) {
    return settingsRedirect(request, {
      error: error === "access_denied" ? "access_denied" : "oauth_failed",
    });
  }

  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  if (!code || !state) {
    return settingsRedirect(request, { error: "missing_code" });
  }

  const verified = verifyOAuthState(state, session.user.id);
  if (!verified) {
    return settingsRedirect(request, { error: "invalid_state" });
  }

  try {
    const tokens = await exchangeAuthorizationCode(code);
    const athlete = tokens.athlete
      ? undefined
      : await fetchAuthenticatedAthlete(tokens.access_token);
    const athleteId = resolveAthleteId(tokens, athlete);
    await upsertConnection(session.user.id, athleteId, tokens);
    return settingsRedirect(
      request,
      tokens.refresh_token ? { success: "linked" } : { success: "linked_limited" },
    );
  } catch (callbackError) {
    const detail =
      callbackError instanceof Error ? callbackError.message : "Unknown error";
    console.error("[Intervals OAuth callback]", detail, callbackError);
    return settingsRedirect(request, { error: "link_failed" });
  }
}

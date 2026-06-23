import { after, NextRequest, NextResponse } from "next/server";

import { getEntitlement } from "@/lib/billing/entitlement";
import {
  getTrainingConfigurationByUserId,
  isPlannableConfiguration,
} from "@/lib/dashboard/user-settings";
import { getIntervalsConfig } from "@/lib/intervals/config";
import { upsertConnection } from "@/lib/intervals/connections";
import { verifyOAuthState } from "@/lib/intervals/oauth-state";
import {
  exchangeAuthorizationCode,
  fetchAuthenticatedAthlete,
  resolveAthleteId,
} from "@/lib/intervals/tokens";
import { getSession } from "@/lib/session";
import { runPlanGeneration } from "@/lib/training-plans/run";
import { enqueuePlan } from "@/lib/training-plans/store";

function settingsRedirect(
  request: NextRequest,
  params: Record<string, string>,
) {
  const baseUrl = process.env.BETTER_AUTH_URL ?? request.nextUrl.origin;
  // Onboarding-initiated connect returns into the app; settings-initiated
  // returns to the connections tab.
  const fromApp =
    request.cookies.get("intervals_return")?.value === "onboarding";
  const url = new URL(fromApp ? "/today" : "/dashboard", baseUrl);
  url.searchParams.set(fromApp ? "connected" : "tab", fromApp ? "1" : "connections");
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = NextResponse.redirect(url);
  if (fromApp) {
    response.cookies.delete("intervals_return");
  }
  return response;
}

function subscribeRedirect(request: NextRequest) {
  const baseUrl = process.env.BETTER_AUTH_URL ?? request.nextUrl.origin;
  const response = NextResponse.redirect(new URL("/subscribe", baseUrl));
  response.cookies.delete("intervals_return");
  return response;
}

/**
 * Recalibrate the plan from real device data once a watch is connected.
 * Always scheduled (not gated on alreadyInFlight): runPlanGeneration takes the
 * per-user lock, so a connect that lands while the survey plan is still
 * generating is serialised after it rather than silently dropped. It syncs
 * device history first, then reconciliation lets that data take over over time.
 */
async function recalibrateAfterConnect(userId: string) {
  try {
    const training = await getTrainingConfigurationByUserId(userId);
    if (!training || !isPlannableConfiguration(training)) return;
    const { planId } = await enqueuePlan(userId);
    after(() => runPlanGeneration(userId, planId));
  } catch (error) {
    console.error("[Intervals connect recalibrate]", error);
  }
}

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.redirect(new URL("/login", request.nextUrl.origin));
  }

  const entitlement = await getEntitlement(session.user.id);
  if (!entitlement.hasAccess) {
    return subscribeRedirect(request);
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
    await recalibrateAfterConnect(session.user.id);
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

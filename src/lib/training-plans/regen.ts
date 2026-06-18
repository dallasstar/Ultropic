import { after } from "next/server";

import { runPlanGeneration } from "@/lib/training-plans/run";
import { enqueuePlan } from "@/lib/training-plans/store";

/**
 * Kick off a plan regeneration in the background (deferred past the response).
 * Used by the race routes after a mutation moves the anchor, so the plan is
 * re-periodized for the new goal — mirroring the onboarding survey and the
 * race-passed lifecycle path. The enqueue's in-flight guard collapses
 * concurrent triggers to one. Call from a request handler (needs after-context).
 */
export async function regeneratePlanInBackground(
  userId: string,
  // When structured training should begin (free days fill the gap before it).
  // Omitted by regens → defaults to tomorrow (so the generation day is free).
  structuredStartDate?: string,
): Promise<void> {
  const { planId, alreadyInFlight } = await enqueuePlan(userId);
  if (!alreadyInFlight) {
    after(() => runPlanGeneration(userId, planId, structuredStartDate));
  }
}

import type { RacePriority } from "@/lib/dashboard/user-settings";
import { TAPER_WEEKS } from "@/lib/training-plans/generate-macro";

/**
 * The A/B/C → plan-effect mapping, as a pure function. Defined now and unit-tested,
 * but NOT yet consumed — the coaching sprint wires these levers into the engine
 * (taper, hard-session injection, recovery costs). Keeping it here freezes the
 * semantics so the later work is read-and-apply, not redesign. Values are
 * provisional and cheap to retune (one pure function).
 *
 *   A — prioritised: full taper + post-race recovery + lifecycle re-anchor.
 *   B — a couple of easy days before, raced, no significant recovery, no transition.
 *   C — a hard training session / fun run: no taper, no recovery, no transition.
 */
export type RacePrepPlan = {
  /** How this race should appear on the calendar as a workout. */
  injectType: "race" | "hard" | "none";
  /** Days of easing/taper the race warrants before it. */
  taperLeadDays: number;
  /** Days of reduced load the race costs after it. */
  recoveryCostDays: number;
  triggersRecovery: boolean;
  /** Only an A-race ends a block and re-anchors the plan. */
  triggersLifecycleTransition: boolean;
};

// taperWeeks defaults to the engine fallback (TAPER_WEEKS); callers that know the
// A-race's distance-specific taper (Phase 2) pass it so the A taper window here
// can't desync from what applyVolumeRamp actually builds.
export function racePrep(
  priority: RacePriority,
  taperWeeks: number = TAPER_WEEKS,
): RacePrepPlan {
  switch (priority) {
    case "A":
      return {
        injectType: "race",
        taperLeadDays: taperWeeks * 7,
        recoveryCostDays: 7,
        triggersRecovery: true,
        triggersLifecycleTransition: true,
      };
    case "B":
      return {
        injectType: "hard",
        taperLeadDays: 2,
        recoveryCostDays: 1,
        triggersRecovery: false,
        triggersLifecycleTransition: false,
      };
    case "C":
      return {
        injectType: "none",
        taperLeadDays: 0,
        recoveryCostDays: 0,
        triggersRecovery: false,
        triggersLifecycleTransition: false,
      };
  }
}

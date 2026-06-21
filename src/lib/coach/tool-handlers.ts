// Phase 4 — the coach's tool handlers. Each returns a `function_call_output`
// string (fed to the model's follow-up turn) plus, where relevant, the applied
// adaptations and a StreamedAction to surface as an Accept/Dismiss/Undo card.
// Handlers swallow their own errors into an `output` so the message route's
// dispatch never throws and the reply always streams.

import {
  applyPlanAdjustments,
  delayByRewrite,
  reschedulePrescription,
  type ProposedChange,
} from "@/lib/coach/adapt";
import { recordCoachAction } from "@/lib/coach/agent";
import {
  buildPolicyAudit,
  policyForTool,
  validateAdjustPlanChange,
} from "@/lib/coach/action-policy";
import { buildRecoveryReadiness } from "@/lib/coach/recovery-policy";
import { classifyMissedRunDisposition } from "@/lib/coach/missed-run";
import { switchPlanMode } from "@/lib/coach/plan-mode";
import {
  isKeyMissedWorkout,
  renderStressPatternFailure,
  validateDelayStressPattern,
  validateRescheduleStressPattern,
} from "@/lib/coach/stress-pattern";
import type { CoachAdaptation } from "@/lib/coach/store";
import {
  completeRace,
  createRace,
  deleteRace,
  getRaceById,
  getTrainingConfigurationByUserId,
  getUserTimezone,
  setCheckInFrequency,
  setCoachEmailPaused,
  updateRace,
  updateTrainingPreferences,
  type RaceInput,
  type RacePriority,
  type TrainingConfiguration,
  type WeekdayAbbr,
} from "@/lib/dashboard/user-settings";
import { logManualRun } from "@/lib/runs/manual";
import { todayInTimeZone, shiftDays } from "@/lib/time";
import {
  resolveStructuredStart,
  type StartChoice,
} from "@/lib/training-plans/free-start";
import {
  calendarSyncWarning,
  raceDateTouchesCurrentWindow,
  refreshCurrentWindowInBackground,
} from "@/lib/training-plans/calendar-sync";
import { evaluateAvailabilityFeasibility } from "@/lib/training-plans/availability-feasibility";
import {
  assessRacePriorityPolicyForUser,
  renderRacePriorityPolicyForCoach,
} from "@/lib/training-plans/race-priority-policy";
import { regeneratePlanInBackground } from "@/lib/training-plans/regen";
import { evaluateWeeklyVolumeSanityForUser } from "@/lib/training-plans/volume-sanity";
import type {
  ReadinessHardEffortFrequency,
  ReadinessTrailVertExposure,
} from "@/lib/training-plans/readiness";
import { getWorkoutByDate } from "@/lib/training-plans/store";
import { getPlanRollState } from "@/lib/training-plans/macro-store";
import {
  setupTraining,
  type Ambition,
  type SetupTrainingInput,
  type Surface,
} from "@/lib/training-plans/setup";
import { rollingWindowEnd } from "@/lib/training-plans/window-range";

const SURFACE_VALUES = new Set<Surface>([
  "technical_trail",
  "runnable_trail",
  "pavement",
]);
const AMBITION_VALUES = new Set<Ambition>(["finish", "finish_strong", "personal_best"]);
const HARD_EFFORT_VALUES = new Set<ReadinessHardEffortFrequency>([
  "none",
  "occasional",
  "weekly",
  "twice_or_more_weekly",
]);
const TRAIL_VERT_VALUES = new Set<ReadinessTrailVertExposure>([
  "none",
  "some",
  "weekly",
  "regular",
]);
const WEEKDAY_VALUES = new Set<WeekdayAbbr>([
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
]);

function asSurface(v: unknown): Surface | null {
  return typeof v === "string" && SURFACE_VALUES.has(v as Surface) ? (v as Surface) : null;
}
function asAmbition(v: unknown): Ambition | null {
  return typeof v === "string" && AMBITION_VALUES.has(v as Ambition) ? (v as Ambition) : null;
}
function asHardEffortFrequency(v: unknown): ReadinessHardEffortFrequency | null {
  return typeof v === "string" && HARD_EFFORT_VALUES.has(v as ReadinessHardEffortFrequency)
    ? (v as ReadinessHardEffortFrequency)
    : null;
}
function asTrailVertExposure(v: unknown): ReadinessTrailVertExposure | null {
  return typeof v === "string" && TRAIL_VERT_VALUES.has(v as ReadinessTrailVertExposure)
    ? (v as ReadinessTrailVertExposure)
    : null;
}
function asWeekday(v: unknown): WeekdayAbbr | null {
  return typeof v === "string" && WEEKDAY_VALUES.has(v as WeekdayAbbr)
    ? (v as WeekdayAbbr)
    : null;
}

function asNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

async function actionableWindowEnd(userId: string, today: string) {
  const state = await getPlanRollState(userId).catch(() => null);
  return rollingWindowEnd(today, state?.structuredStartDate);
}

export type StreamedAction = {
  id: string;
  tool: string;
  tier: number;
  status: "proposed" | "applied";
  reason: string | null;
};

export type ToolResult = {
  output: string;
  adaptations?: CoachAdaptation[];
  action?: StreamedAction;
};

export type ToolHandler = (userId: string, args: unknown) => Promise<ToolResult>;

function asRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" ? (args as Record<string, unknown>) : {};
}

async function handleAdjustPlan(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const changes = (Array.isArray(a.changes) ? a.changes : []) as ProposedChange[];
    const reason = typeof a.reason === "string" ? a.reason : null;
    const policy = await validateAdjustPlanChange(userId, changes, reason);
    if (!policy.ok) {
      await recordCoachAction(userId, {
        tool: "adjust_plan",
        tier: 1,
        status: "rejected",
        reason,
        params: { changes, policy: policy.audit },
      });
      return { output: policy.output };
    }
    const { adaptations, beforeSnapshot, sync } = await applyPlanAdjustments(
      userId,
      policy.changes,
    );
    if (adaptations.length === 0) {
      return {
        output:
          "No changes were applicable (only future, not-yet-completed days in the published training window can change).",
      };
    }
    const id = await recordCoachAction(userId, {
      tool: "adjust_plan",
      tier: 1,
      status: "applied",
      reason,
      params: { changes: policy.changes, policy: policy.audit },
      beforeSnapshot,
    });
    return {
      output: `Applied: ${adaptations.map((x) => x.summary).join("; ")}.${calendarSyncWarning(sync)} Tell the runner what changed and why, looking ahead.`,
      adaptations,
      action: { id, tool: "adjust_plan", tier: 1, status: "applied", reason },
    };
  } catch {
    return { output: "The plan edit could not be applied; advise without changing the plan." };
  }
}

async function handleMissedRun(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const missedDate = typeof a.missed_date === "string" ? a.missed_date : "";
    const proposed = typeof a.disposition === "string" ? a.disposition : "ask_runner";
    if (!missedDate) {
      return { output: "No missed date was given; ask the runner which session they missed." };
    }

    // The deterministic classifier is the guardrail: act only when it is
    // confident AND agrees with the model; otherwise ask the runner.
    const tz = await getUserTimezone(userId);
    const today = todayInTimeZone(tz);
    const [c, recovery, missedWorkout] = await Promise.all([
      classifyMissedRunDisposition(userId, missedDate),
      buildRecoveryReadiness(userId, today),
      getWorkoutByDate(userId, missedDate).catch(() => null),
    ]);
    if (missedWorkout && !isKeyMissedWorkout(missedWorkout)) {
      await recordCoachAction(userId, {
        tool: "handle_missed_run",
        tier: 1,
        status: "rejected",
        reason: "missed easy/recovery run skipped",
        params: {
          disposition: "skip_easy_run",
          missedDate,
          policy: await buildPolicyAudit(userId, "handle_missed_run", {
            accepted: false,
            reason: "not_key_session",
            affectedDates: [missedDate],
            recovery,
          }),
        },
      });
      return {
        output:
          "Do not shift the plan for this missed easy/recovery run. Reassure the runner that skipping it is fine, no guilt, and carry on with the next planned session.",
      };
    }

    const final =
      c.confidence >= 0.5 &&
      c.recommendation === proposed &&
      c.recommendation !== "ask_runner"
        ? c.recommendation
        : "ask_runner";

    const recoveryAdjusted =
      final === "delay_1_day" && recovery.readiness !== "green"
        ? recovery.recommendedAction === "ease_quality" ||
          recovery.recommendedAction === "deload"
          ? "ease_plan"
          : "ask_runner"
        : final;

    if (recoveryAdjusted === "delay_1_day") {
      const stress = await validateDelayStressPattern(userId, missedDate).catch(() => null);
      if (stress && !stress.ok) {
        await recordCoachAction(userId, {
          tool: "handle_missed_run",
          tier: 1,
          status: "rejected",
          reason: stress.reason,
          params: {
            disposition: "delay_1_day",
            missedDate,
            policy: await buildPolicyAudit(userId, "handle_missed_run", {
              accepted: false,
              reason: stress.reason,
              affectedDates: stress.affectedDates,
              recovery,
              stressPattern: stress,
            }),
          },
        });
        return { output: renderStressPatternFailure(stress.reason) };
      }
      const { adaptations, beforeSnapshot, sync } = await delayByRewrite(userId, missedDate, c.reason);
      if (adaptations.length === 0) {
        return {
          output:
            "Nothing upcoming to shift. Reassure the runner it's fine and carry on — no guilt.",
        };
      }
      const id = await recordCoachAction(userId, {
        tool: "handle_missed_run",
        tier: 1,
        status: "applied",
        reason: c.reason,
        params: {
          disposition: "delay_1_day",
          missedDate,
          policy: await policyForTool(userId, "handle_missed_run", {
            reason: "delay_1_day",
            affectedDates: [missedDate],
            recovery,
            stressPattern: stress,
          }),
        },
        beforeSnapshot,
      });
      return {
        output:
          `Shifted the plan forward a day so the missed session is picked up next.${calendarSyncWarning(sync)} Tell the runner warmly that they're still on track — never guilt-trip.`,
        adaptations,
        action: { id, tool: "handle_missed_run", tier: 1, status: "applied", reason: c.reason },
      };
    }

    if (recoveryAdjusted === "ease_plan") {
      const endDate = shiftDays(today, 6);
      const id = await recordCoachAction(userId, {
        tool: "handle_missed_run",
        tier: 2,
        status: "proposed",
        reason: c.reason,
        params: {
          disposition: "ease_plan",
          mode: "quality_to_easy",
          startDate: today,
          endDate,
          policy: await policyForTool(userId, "handle_missed_run", {
            reason: "ease_plan",
            affectedDates: [today, endDate],
            recovery,
          }),
        },
      });
      return {
        output:
          "Offer to ease the coming week (quality turns into easy running) — this is a PROPOSAL the runner accepts, so tell them what you can do and let them choose. No guilt.",
        action: { id, tool: "handle_missed_run", tier: 2, status: "proposed", reason: c.reason },
      };
    }

    // ask_runner — no mutation, no card; the coach simply asks.
    return {
      output:
        recovery.readiness === "red"
          ? "Do not shift the missed run. Ask one calm follow-up about symptoms and offer easing or pausing if they are hurt or sick. Never guilt-trip."
          : "Ask the runner warmly whether they'd like to make this run up (and stay on plan) or ease off for a bit — and change nothing until they answer. Never guilt-trip.",
    };
  } catch {
    return { output: "Couldn't assess the missed run; just ask the runner how they'd like to handle it." };
  }
}

async function handleEaseOrPause(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const action = a.action === "pause" ? "pause" : "ease";
    const reason = typeof a.reason === "string" ? a.reason : null;
    // Default to injury — keeps the existing pain/physio safety unless the runner
    // is clearly easing for travel / illness / a busy stretch (no medical framing).
    const reasonKind =
      a.reason_kind === "travel" || a.reason_kind === "life" || a.reason_kind === "illness"
        ? a.reason_kind
        : "injury";
    const tz = await getUserTimezone(userId);
    const today = todayInTimeZone(tz);
    const windowEnd = await actionableWindowEnd(userId, today);
    const startRaw = typeof a.start_date === "string" ? a.start_date : today;
    const endRaw = typeof a.end_date === "string" ? a.end_date : windowEnd;
    const startDate = startRaw < today ? today : startRaw;
    const endDate = endRaw > windowEnd ? windowEnd : endRaw;
    const recovery = await buildRecoveryReadiness(userId, today);
    const safeAction =
      action === "ease" &&
      (reasonKind === "injury" || reasonKind === "illness") &&
      recovery.recommendedAction === "pause"
        ? "pause"
        : action;

    const id = await recordCoachAction(userId, {
      tool: "ease_or_pause_plan",
      tier: 2,
      status: "proposed",
      reason,
      params: {
        action: safeAction,
        startDate,
        endDate,
        reason,
        reasonKind,
        policy: await policyForTool(userId, "ease_or_pause_plan", {
          reason: reasonKind,
          affectedDates: [startDate, endDate],
          recovery,
        }),
      },
    });
    const verb = safeAction === "pause" ? "pause running" : "ease the sessions to easy/recovery only";
    const framing =
      reasonKind === "injury"
        ? `Acknowledge their pain calmly without alarm, say you can ${verb} for that stretch, and ALWAYS recommend they see a physiotherapist for a proper assessment and return-to-run plan. Do NOT diagnose, name a condition, or prescribe rehab.`
        : reasonKind === "illness"
          ? `Be reassuring: say you can ${verb} so they can recover, and suggest rest and seeing a doctor if it lingers or worsens. Don't diagnose.`
          : reasonKind === "travel"
            ? `Be upbeat: say you can ${verb} while they're away so the trip isn't a source of training stress, and the plan picks back up when they're home. No guilt, no medical advice.`
            : `Be supportive: say you can ${verb} while life is busy so training stays low-pressure, and you'll ramp back up when things settle. No guilt.`;
    return {
      output: `This is an OFFER the runner accepts — tell them what you can do and let them choose. ${framing}`,
      action: { id, tool: "ease_or_pause_plan", tier: 2, status: "proposed", reason },
    };
  } catch {
    return {
      output:
        "Acknowledge the pain, suggest easing off, and recommend seeing a physiotherapist — do not diagnose.",
    };
  }
}

async function handleSwitchPlanMode(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const mode =
      a.mode === "flexible" ? "flexible" : a.mode === "structured" ? "structured" : null;
    if (!mode) {
      return { output: "Ask the runner whether they'd like flexible or structured mode." };
    }
    const result = await switchPlanMode(userId, mode);
    if (!result.ok) {
      return {
        output: `Couldn't switch modes (${result.error}). Tell the runner to finish setting up their training first.`,
      };
    }
    if (result.unchanged) {
      return { output: `The runner is already in ${mode} mode — acknowledge warmly, nothing to change.` };
    }
    // Applied immediately + plan rebuilding; no Accept/Dismiss card (it's done).
    return {
      output:
        `Switched the runner to ${mode} mode and started rebuilding their plan. ` +
        (mode === "flexible"
          ? "Reassure them sessions are now optional and easy with zero pressure — they can switch back any time."
          : "Tell them you've rebuilt the goal-paced structured plan.") +
        " Tell them it's done.",
    };
  } catch {
    return { output: "Couldn't switch the plan mode; suggest the runner use the toggle on their dashboard." };
  }
}

async function handleSetupTraining(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const raceDate =
      typeof a.race_date === "string" && a.race_date.trim() ? a.race_date.trim() : null;
    // A date implies a race goal; otherwise honour the explicit goal_type.
    const goalType: "race" | "general" =
      a.goal_type === "race" || raceDate ? "race" : "general";
    const distanceKm = asNumber(a.distance_km) ?? 0;
    const availableDays = Array.isArray(a.available_days)
      ? a.available_days.filter((d): d is string => typeof d === "string")
      : [];

    const input: SetupTrainingInput = {
      goalType,
      priorityRaceDistanceKm: distanceKm,
      ambition: a.ambition as Ambition,
      availableDays,
      preferredLongRunDay: asWeekday(a.preferred_long_run_day),
      weeklyVolumeKm: asNumber(a.weekly_volume_km),
      confirmUnusualVolume: a.confirm_unusual_volume === true,
      weeklyDurationMin: asNumber(a.weekly_duration_min),
      surface: (a.surface as Surface) ?? null,
      elevationGainM: asNumber(a.elevation_gain_m),
      goalsDescription:
        typeof a.goals_description === "string" ? a.goals_description : null,
      // For a race goal the target distance IS the race distance.
      raceDistanceKm: goalType === "race" ? distanceKm : null,
      raceTargetTimeMinutes: asNumber(a.race_target_time_minutes),
      raceDate,
      readinessHardEffortFrequency: asHardEffortFrequency(
        a.readiness_hard_effort_frequency,
      ),
      readinessRecentLongRunKm: asNumber(a.readiness_recent_long_run_km),
      readinessTrailVertExposure: asTrailVertExposure(
        a.readiness_trail_vert_exposure,
      ),
      readinessHasNiggle:
        typeof a.readiness_has_niggle === "boolean"
          ? a.readiness_has_niggle
          : null,
      startChoice:
        a.start === "today" || a.start === "next_monday" ? a.start : "tomorrow",
    };

    const result = await setupTraining(userId, input);
    if (!result.ok) {
      if (result.code === "weekly_volume_unusual") {
        return {
          output: `${result.error} Ask the runner to confirm whether that weekly volume is correct before setting up training. If they confirm, call set_up_training again with confirm_unusual_volume=true. Do not claim the plan is built yet.`,
        };
      }
      return {
        output: `Couldn't set up training: ${result.error} Ask the runner which constraint they want to change — training days, race distance, race date, or ambition — and do NOT claim the plan is built.`,
      };
    }
    await recordCoachAction(userId, {
      tool: "set_up_training",
      tier: 1,
      status: "applied",
      reason: "Training setup from coach chat.",
      params: {
        input,
        policy: await policyForTool(userId, "set_up_training", {
          reason: "training_setup",
          affectedDates: raceDate ? [raceDate] : [],
        }),
      },
    });
    return {
      output:
        result.availabilityStatus === "constrained"
          ? `Training is set up and a constrained plan is generating now. ${result.availabilityMessage} Warmly confirm the plan will appear on their dashboard in a minute or two, recap the goal, and explain that adding training days would unlock a fuller build.`
          : input.confirmUnusualVolume
            ? "Training is set up and the plan is generating now. Explain that the high base was confirmed, Ultropic will keep the plan inside the book-based envelope instead of prescribing unnecessary mileage, and the runner will not be treated as a beginner."
            : "Training is set up and the plan is generating now. Warmly confirm to the runner that you've built their plan and it'll appear on their dashboard in a minute or two, and that you'll keep adapting it as they run. Briefly recap the goal you set up so they can correct anything.",
    };
  } catch {
    return {
      output:
        "Couldn't set up the training just now — apologise and suggest they try the quick setup on their dashboard.",
    };
  }
}

async function syncAfterRaceChange(
  userId: string,
  anchorChanged: boolean,
  ...dates: Array<string | null | undefined>
): Promise<boolean> {
  if (anchorChanged) {
    // Best-effort: the race is already committed; the plan rebuild is a side effect.
    try {
      await regeneratePlanInBackground(userId);
    } catch {
      // e.g. no request scope; the plan regenerates on next dashboard load.
    }
    return true;
  }
  if (await raceDateTouchesCurrentWindow(userId, ...dates).catch(() => false)) {
    await refreshCurrentWindowInBackground(userId).catch(() => {});
    return true;
  }
  return false;
}

async function handleManageRaces(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const action = a.action;
    const priority: RacePriority | null =
      a.priority === "A" || a.priority === "B" || a.priority === "C" ? a.priority : null;
    const distance = asNumber(a.distance_km);
    const elevation = asNumber(a.elevation_gain_m);

    if (action === "add") {
      const raceDate = typeof a.race_date === "string" ? a.race_date.trim() : "";
      if (!raceDate || !priority) {
        return {
          output:
            "Ask the runner for the race date and whether it's their main goal race (A) or a tune-up (B/C) before adding it.",
        };
      }
      const input: RaceInput = {
        name: typeof a.name === "string" ? a.name : null,
        raceDate,
        priority,
        distance,
        distanceUnit: distance != null ? "km" : null,
        elevationGain: elevation,
        elevationUnit: elevation != null ? "m" : null,
        targetSurface: asSurface(a.surface),
        targetTimeMinutes: asNumber(a.target_time_minutes),
        ambition: asAmbition(a.ambition),
        notes: typeof a.notes === "string" ? a.notes : null,
      };
      const training = await getTrainingConfigurationByUserId(userId).catch(() => null);
      const priorityPolicy = await assessRacePriorityPolicyForUser(userId, input, {
        currentAnchorRaceId: training?.anchorRaceId ?? null,
        training,
      });
      if (priorityPolicy.status !== "accepted") {
        await recordCoachAction(userId, {
          tool: "manage_races",
          tier: 1,
          status: "rejected",
          reason: "race priority conflict",
          params: {
            action: "add",
            raceDate,
            policy: {
              ...(await buildPolicyAudit(userId, "manage_races", {
                accepted: false,
                reason: priorityPolicy.audit.reason,
                affectedDates: [raceDate],
              })),
              racePriority: priorityPolicy.audit,
            },
          },
        });
        return { output: renderRacePriorityPolicyForCoach(priorityPolicy) };
      }
      const { anchorChanged } = await createRace(userId, input);
      const refreshed = await syncAfterRaceChange(userId, anchorChanged, raceDate);
      await recordCoachAction(userId, {
        tool: "manage_races",
        tier: 1,
        status: "applied",
        reason: `add ${priority} race`,
        params: {
          action: "add",
          anchorChanged,
          raceDate,
          policy: {
            ...(await policyForTool(userId, "manage_races", {
              reason: anchorChanged ? "anchor_changed" : "calendar_only",
              affectedDates: [raceDate],
            })),
            racePriority: priorityPolicy.audit,
          },
        },
      });
      return {
        output: anchorChanged
          ? "Added it as their goal race and rebuilt the plan around it — tell them the plan is regenerating and recap the goal."
          : refreshed
            ? "Added the race to their calendar and refreshed the current training window if it falls there — confirm it's noted."
            : "Added the race to their calendar — confirm it's noted.",
      };
    }

    const raceId = typeof a.race_id === "string" ? a.race_id : "";
    if (!raceId) {
      return { output: "Ask which race they mean — use the race id from their calendar in the context." };
    }

    if (action === "remove") {
      const current = await getRaceById(raceId);
      const anchorChanged = await deleteRace(raceId, userId);
      const refreshed = await syncAfterRaceChange(userId, anchorChanged, current?.raceDate);
      await recordCoachAction(userId, {
        tool: "manage_races",
        tier: 1,
        status: "applied",
        reason: "remove race",
        params: {
          action: "remove",
          raceId,
          anchorChanged,
          policy: await policyForTool(userId, "manage_races", {
            reason: anchorChanged ? "anchor_changed" : "calendar_only",
          }),
        },
      });
      return {
        output: anchorChanged
          ? "Removed it. It was the goal race, so the plan is rebuilding around their next race (or general fitness) — let them know."
          : refreshed
            ? "Removed the race and refreshed the current training window if it was visible — confirm it's gone."
            : "Removed the race from their calendar — confirm it's gone.",
      };
    }

    if (action === "complete") {
      const status = a.status === "skipped" ? "skipped" : "completed";
      const { race, anchorChanged } = await completeRace(raceId, userId, {
        status,
        resultTimeMinutes: asNumber(a.result_time_minutes),
      });
      if (!race) {
        return { output: "Couldn't find that race to mark done — ask them to confirm which one." };
      }
      const refreshed = await syncAfterRaceChange(userId, anchorChanged, race.raceDate);
      await recordCoachAction(userId, {
        tool: "manage_races",
        tier: 1,
        status: "applied",
        reason: `${status} race`,
        params: {
          action: "complete",
          raceId,
          status,
          anchorChanged,
          policy: await policyForTool(userId, "manage_races", {
            reason: anchorChanged ? "anchor_changed" : "calendar_only",
            affectedDates: [race.raceDate],
          }),
        },
      });
      return {
        output:
          status === "completed"
            ? "Marked the race done — congratulate them warmly. " +
              (anchorChanged
                ? "Re-anchored to their next goal and rebuilt the plan."
                : refreshed
                  ? "Refreshed the visible plan so the race no longer sits on the watch calendar."
                  : "")
            : "Marked the race as skipped. " +
              (anchorChanged
                ? "Re-anchored to their next goal and rebuilt the plan."
                : refreshed
                  ? "Acknowledge it without judgement and say the visible plan is refreshing."
                  : "Acknowledge it without judgement."),
      };
    }

    if (action === "update") {
      const current = await getRaceById(raceId);
      if (!current || current.userId !== userId) {
        return { output: "Couldn't find that race — ask them to confirm which one from their calendar." };
      }
      // Full-replace update, so merge the runner's changes onto the current race.
      const input: RaceInput = {
        name: typeof a.name === "string" ? a.name : current.name,
        raceDate:
          typeof a.race_date === "string" && a.race_date.trim() ? a.race_date.trim() : current.raceDate,
        priority: priority ?? current.priority,
        distance: distance ?? current.distance,
        distanceUnit: distance != null ? "km" : current.distanceUnit,
        elevationGain: elevation ?? current.elevationGain,
        elevationUnit: elevation != null ? "m" : current.elevationUnit,
        targetSurface: asSurface(a.surface) ?? current.targetSurface,
        targetTimeMinutes: asNumber(a.target_time_minutes) ?? current.targetTimeMinutes,
        ambition: asAmbition(a.ambition) ?? current.ambition,
        notes: typeof a.notes === "string" ? a.notes : current.notes,
      };
      const training = await getTrainingConfigurationByUserId(userId).catch(() => null);
      const priorityPolicy = await assessRacePriorityPolicyForUser(userId, input, {
        proposedRaceId: raceId,
        currentAnchorRaceId: training?.anchorRaceId ?? null,
        training,
      });
      if (priorityPolicy.status !== "accepted") {
        await recordCoachAction(userId, {
          tool: "manage_races",
          tier: 1,
          status: "rejected",
          reason: "race priority conflict",
          params: {
            action: "update",
            raceId,
            policy: {
              ...(await buildPolicyAudit(userId, "manage_races", {
                accepted: false,
                reason: priorityPolicy.audit.reason,
                affectedDates: [input.raceDate],
              })),
              racePriority: priorityPolicy.audit,
            },
          },
        });
        return { output: renderRacePriorityPolicyForCoach(priorityPolicy) };
      }
      const { race, anchorChanged } = await updateRace(raceId, userId, input);
      if (!race) {
        return { output: "Couldn't update that race — ask them to confirm which one." };
      }
      const refreshed = await syncAfterRaceChange(
        userId,
        anchorChanged,
        current.raceDate,
        race.raceDate,
      );
      await recordCoachAction(userId, {
        tool: "manage_races",
        tier: 1,
        status: "applied",
        reason: "update race",
        params: {
          action: "update",
          raceId,
          anchorChanged,
          policy: {
            ...(await policyForTool(userId, "manage_races", {
              reason: anchorChanged ? "anchor_changed" : "calendar_only",
              affectedDates: [race.raceDate],
            })),
            racePriority: priorityPolicy.audit,
          },
        },
      });
      return {
        output: anchorChanged
          ? "Updated the race — it changed their goal, so the plan is rebuilding. Recap what changed."
          : refreshed
            ? "Updated the race and refreshed the current training window if it was visible — confirm the change."
            : "Updated the race on their calendar — confirm the change.",
      };
    }

    return {
      output:
        "Clarify what they want with their races — you can add one, change its date/priority/details, remove it, or mark it done.",
    };
  } catch {
    return { output: "Couldn't update the race calendar just now; suggest the races page on their dashboard." };
  }
}

async function handleUpdateTraining(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const days = Array.isArray(a.available_days)
      ? a.available_days.filter((d): d is string => typeof d === "string")
      : null;
    // Clamp to the same sane bounds the setup path uses; out-of-range → ignore.
    const inRange = (v: number | null, min: number, max: number) =>
      v != null && v >= min && v <= max ? v : null;
    const dist = inRange(asNumber(a.distance_km), 0.1, 500);
    const rawVolume = asNumber(a.weekly_volume_km);
    const volumeSanity =
      rawVolume != null
        ? await evaluateWeeklyVolumeSanityForUser({
            userId,
            weeklyVolumeKm: rawVolume,
            source: "self_reported",
            confirmUnusualVolume: a.confirm_unusual_volume === true,
          })
        : null;
    if (volumeSanity && !volumeSanity.ok) {
      return {
        output:
          volumeSanity.code === "weekly_volume_unusual"
            ? `${volumeSanity.userMessage} Ask the runner to confirm whether that weekly volume is correct before updating training. If they confirm, call update_training again with confirm_unusual_volume=true. Do not update the setup yet.`
            : `${volumeSanity.userMessage} Do not update the training setup. Ask them to edit the value or connect their watch.`,
      };
    }
    const duration = inRange(asNumber(a.weekly_duration_min), 0, 3600);
    const rawElev =
      Object.prototype.hasOwnProperty.call(a, "elevation_gain_m")
        ? asNumber(a.elevation_gain_m)
        : null;
    const elev = inRange(rawElev, 0, 30000);
    const time = inRange(asNumber(a.target_time_minutes), 1, 100000);
    const startChoice: StartChoice | null =
      a.start === "today" || a.start === "tomorrow" || a.start === "next_monday"
        ? a.start
        : null;

    const partial = {
      availableDays: days && days.length > 0 ? days : null,
      preferredLongRunDay: asWeekday(a.preferred_long_run_day),
      raceAmbition: asAmbition(a.ambition),
      targetSurface: asSurface(a.surface),
      targetElevationGainM: elev,
      targetRaceTimeMinutes: time,
      priorityRaceDistanceKm: dist,
      weeklyVolumeKm: volumeSanity?.planningWeeklyVolumeKm ?? null,
      weeklyVolumeRawKm: volumeSanity?.rawWeeklyVolumeKm ?? null,
      weeklyVolumeSanityStatus: volumeSanity?.status ?? null,
      weeklyVolumeSanityAudit: volumeSanity?.audit ?? null,
      weeklyDurationMin: duration,
      readinessHardEffortFrequency: asHardEffortFrequency(
        a.readiness_hard_effort_frequency,
      ),
      readinessRecentLongRunKm: asNumber(a.readiness_recent_long_run_km),
      readinessTrailVertExposure: asTrailVertExposure(
        a.readiness_trail_vert_exposure,
      ),
      readinessHasNiggle:
        typeof a.readiness_has_niggle === "boolean"
          ? a.readiness_has_niggle
          : null,
    };
    if (Object.values(partial).every((v) => v == null) && startChoice == null) {
      return {
        output:
          "Ask the runner what they'd like to change — their training days, goal distance, how hard they're going for it, a target time, terrain, start date, current weekly mileage, or weekly running time.",
      };
    }
    const existing = await getTrainingConfigurationByUserId(userId);
    if (!existing) {
      return {
        output:
          "They don't have a training setup yet — offer to build one with set_up_training instead of updating.",
      };
    }
    const nextDistance =
      partial.priorityRaceDistanceKm ?? existing.priorityRaceDistanceKm;
    const updatesRaceDistance =
      partial.priorityRaceDistanceKm != null &&
      (existing.goalType === "race" || existing.raceDate != null);
    const candidate = {
      ...existing,
      availableDays: partial.availableDays ?? existing.availableDays,
      preferredLongRunDay: partial.preferredLongRunDay ?? existing.preferredLongRunDay,
      raceAmbition: partial.raceAmbition ?? existing.raceAmbition,
      targetSurface: partial.targetSurface ?? existing.targetSurface,
      targetElevationGain:
        partial.targetElevationGainM ?? existing.targetElevationGain,
      targetElevationUnit:
        partial.targetElevationGainM != null ? "m" : existing.targetElevationUnit,
      targetRaceTimeMinutes:
        partial.targetRaceTimeMinutes ?? existing.targetRaceTimeMinutes,
      priorityRaceDistanceKm: nextDistance,
      targetDistance: updatesRaceDistance
        ? partial.priorityRaceDistanceKm
        : existing.targetDistance,
      targetDistanceUnit: updatesRaceDistance ? "km" : existing.targetDistanceUnit,
      reportedWeeklyVolumeKm:
        partial.weeklyVolumeKm ?? existing.reportedWeeklyVolumeKm,
      reportedWeeklyDurationMin:
        partial.weeklyDurationMin ?? existing.reportedWeeklyDurationMin,
      readinessHardEffortFrequency:
        partial.readinessHardEffortFrequency ??
        existing.readinessHardEffortFrequency,
      readinessRecentLongRunKm:
        partial.readinessRecentLongRunKm ?? existing.readinessRecentLongRunKm,
      readinessTrailVertExposure:
        partial.readinessTrailVertExposure ?? existing.readinessTrailVertExposure,
      readinessHasNiggle:
        partial.readinessHasNiggle ?? existing.readinessHasNiggle,
    } as TrainingConfiguration;
    const feasibility = evaluateAvailabilityFeasibility(candidate, {
      currentWeeklyKm: candidate.reportedWeeklyVolumeKm,
      currentWeeklyDurationMin: candidate.reportedWeeklyDurationMin,
    });
    if (feasibility.status === "infeasible") {
      await recordCoachAction(userId, {
        tool: "update_training",
        tier: 1,
        status: "rejected",
        reason: "availability infeasible",
        params: {
          partial,
          start: startChoice,
          feasibility,
          policy: await policyForTool(userId, "update_training", {
            reason: "availability_infeasible",
          }),
        },
      });
      return {
        output: `${feasibility.userMessage} Do not update the training setup. Explain the mismatch kindly and ask whether they want to add days, move the race, lower ambition, or choose a different goal.`,
      };
    }
    if (!Object.values(partial).every((v) => v == null)) {
      await updateTrainingPreferences(userId, partial);
    }
    // Any of these reshapes the plan; regen best-effort (the change is committed).
    try {
      const structuredStartDate = startChoice
        ? resolveStructuredStart(
            todayInTimeZone(await getUserTimezone(userId)),
            startChoice,
          )
        : undefined;
      await regeneratePlanInBackground(userId, { structuredStartDate });
    } catch {
      // no request scope / in-flight — regenerates on next dashboard load.
    }
    await recordCoachAction(userId, {
      tool: "update_training",
      tier: 1,
      status: "applied",
      reason: "Updated training preferences from coach chat.",
      params: {
        partial,
        start: startChoice,
        feasibility,
        policy: await policyForTool(userId, "update_training", {
          reason: "regenerate_plan",
        }),
      },
    });
    return {
      output:
        feasibility.status === "constrained"
          ? "Updated their training and started rebuilding a constrained plan around the change. Recap exactly what changed, explain that the load will be capped for their available days, and tell them the plan is regenerating."
          : volumeSanity?.status === "capped" ||
              volumeSanity?.status === "confirmed_high" ||
              volumeSanity?.status === "device_conflict"
            ? "Updated their training and started rebuilding the plan around the confirmed high base. Explain that Ultropic will keep race-specific training inside the book-based envelope instead of prescribing unnecessary mileage, while avoiding a beginner-level drop."
            : "Updated their training and started rebuilding the plan around the change. Recap exactly what you changed and tell them the plan is regenerating.",
    };
  } catch {
    return { output: "Couldn't update their training just now; suggest the settings page on their dashboard." };
  }
}

async function handleLogRun(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const tz = await getUserTimezone(userId);
    const date =
      typeof a.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a.date)
        ? a.date
        : todayInTimeZone(tz);

    // Manual runs attach to the prescribed session for that day.
    const workout = await getWorkoutByDate(userId, date);
    if (!workout) {
      return {
        output: `There's no planned session on ${date} to log this run against. If they ran on a rest day, acknowledge it warmly; otherwise check the date with them.`,
      };
    }
    if (workout.status === "completed") {
      return {
        output: `That session (${date}) is already logged. Confirm with the runner and offer to update the details if the numbers are different.`,
      };
    }

    const result = await logManualRun(userId, workout.id, {
      distanceKm: asNumber(a.distance_km),
      durationMin: asNumber(a.duration_min),
      elevationGainM: asNumber(a.elevation_gain_m),
      avgHr: asNumber(a.avg_hr),
      rpe: asNumber(a.rpe),
      notes: typeof a.notes === "string" ? a.notes : null,
    });
    if (result === null) {
      return { output: "Couldn't log that run; ask the runner to confirm the day." };
    }
    await recordCoachAction(userId, {
      tool: "log_run",
      tier: 1,
      status: "applied",
      reason: "Manual run logged from coach chat.",
      params: {
        date,
        policy: await policyForTool(userId, "log_run", {
          reason: "manual_log",
          affectedDates: [date],
        }),
      },
    });
    return {
      output:
        "Logged the run against their session and marked it done. React like a coach to what they actually ran — pace/effort vs what was prescribed, terrain, how it felt — using the numbers they gave. Don't just say 'logged'.",
    };
  } catch {
    return { output: "Couldn't log the run just now; they can also log it from the run on their dashboard." };
  }
}

async function handleReschedule(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    const isDate = (v: unknown): v is string =>
      typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const fromDate = isDate(a.from_date) ? a.from_date : "";
    const toDate = isDate(a.to_date) ? a.to_date : "";
    const mode = a.mode === "move" ? "move" : "swap";
    if (!fromDate || !toDate) {
      return { output: "Ask the runner which session to move and to which day (both within the published training window)." };
    }

    const [recovery, stress] = await Promise.all([
      buildRecoveryReadiness(userId).catch(() => null),
      validateRescheduleStressPattern(userId, fromDate, toDate, mode).catch(() => null),
    ]);
    if (stress && !stress.ok) {
      await recordCoachAction(userId, {
        tool: "reschedule_workout",
        tier: 1,
        status: "rejected",
        reason: stress.reason,
        params: {
          mode,
          fromDate,
          toDate,
          policy: await buildPolicyAudit(userId, "reschedule_workout", {
            accepted: false,
            reason: stress.reason,
            affectedDates: stress.affectedDates,
            recovery: recovery ?? undefined,
            stressPattern: stress,
          }),
        },
      });
      return { output: renderStressPatternFailure(stress.reason) };
    }

    const { adaptations, beforeSnapshot, sync } = await reschedulePrescription(
      userId,
      fromDate,
      toDate,
      mode,
    );
    if (adaptations.length === 0) {
      return {
        output:
          "Couldn't move those days — both need to be different, future, not-yet-done days inside the published training window. Ask the runner to pick valid days.",
      };
    }
    const id = await recordCoachAction(userId, {
      tool: "reschedule_workout",
      tier: 1,
      status: "applied",
      reason: `${mode} ${fromDate} ↔ ${toDate}`,
      params: {
        mode,
        fromDate,
        toDate,
        policy: await policyForTool(userId, "reschedule_workout", {
          reason: mode,
          affectedDates: [fromDate, toDate],
          recovery: recovery ?? undefined,
          stressPattern: stress,
        }),
      },
      beforeSnapshot,
    });
    return {
      output: `Done — ${adaptations.map((x) => x.summary).join("; ")}.${calendarSyncWarning(sync)} Tell the runner what moved where, looking ahead; they can undo it.`,
      adaptations,
      action: { id, tool: "reschedule_workout", tier: 1, status: "applied", reason: null },
    };
  } catch {
    return { output: "Couldn't reschedule those days; advise the runner without changing the plan." };
  }
}

async function handleSetNotifications(userId: string, args: unknown): Promise<ToolResult> {
  try {
    const a = asRecord(args);
    let changed = false;
    if (typeof a.email_notifications === "boolean") {
      await setCoachEmailPaused(userId, !a.email_notifications);
      changed = true;
    }
    const freq = a.check_in_frequency;
    if (freq === "weekly" || freq === "biweekly" || freq === "off") {
      await setCheckInFrequency(userId, freq);
      changed = true;
    }
    if (!changed) {
      return {
        output:
          "Ask the runner what they'd like — coach emails on or off, and how often you check in (weekly, every two weeks, or never).",
      };
    }
    await recordCoachAction(userId, {
      tool: "set_notifications",
      tier: 1,
      status: "applied",
      reason: "Updated notification preferences from coach chat.",
      params: {
        emailNotifications: typeof a.email_notifications === "boolean" ? a.email_notifications : null,
        checkInFrequency:
          freq === "weekly" || freq === "biweekly" || freq === "off" ? freq : null,
        policy: await policyForTool(userId, "set_notifications", {
          reason: "notification_preferences",
        }),
      },
    });
    return {
      output:
        "Updated their notification preferences — confirm warmly what you changed, and reassure them their coach messages always stay in the app; this only controls the email nudges and how often you reach out unprompted.",
    };
  } catch {
    return { output: "Couldn't update notifications just now; they can also change this on their dashboard." };
  }
}

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  adjust_plan: handleAdjustPlan,
  handle_missed_run: handleMissedRun,
  ease_or_pause_plan: handleEaseOrPause,
  switch_plan_mode: handleSwitchPlanMode,
  set_up_training: handleSetupTraining,
  manage_races: handleManageRaces,
  update_training: handleUpdateTraining,
  log_run: handleLogRun,
  reschedule_workout: handleReschedule,
  set_notifications: handleSetNotifications,
};

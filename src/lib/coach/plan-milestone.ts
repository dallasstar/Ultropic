import { addCoachMessage } from "@/lib/coach/store";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { todayInTimeZone } from "@/lib/time";
import {
  displayModeFor,
  effortSummary,
  formatDurationShort,
  formatEstimatedKm,
  type PlanDisplayMode,
} from "@/lib/training-plans/display";
import {
  getPlanRollState,
  getPlanWeeks,
  type PlanWeek,
} from "@/lib/training-plans/macro-store";
import {
  getWorkoutsInRange,
  type StoredTrainingPlanWorkout,
} from "@/lib/training-plans/store";
import {
  addDaysUTC as addDays,
  rollingWindowEnd,
} from "@/lib/training-plans/window-range";

const KEY_TYPES = new Set(["long", "tempo", "threshold", "intervals"]);

function weekday(date: string): string {
  return new Intl.DateTimeFormat("en", {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatKm(km: number | null | undefined): string | null {
  if (km == null || !Number.isFinite(km) || km <= 0) return null;
  return `${Math.round(km * 10) / 10} km`;
}

function formatClimb(meters: number | null | undefined): string | null {
  if (meters == null || !Number.isFinite(meters) || meters <= 0) return null;
  return `↑${Math.round(meters).toLocaleString()} m`;
}

function sentence(s: string): string {
  const trimmed = s.trim();
  if (!trimmed) return trimmed;
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function auditString(
  audit: Record<string, unknown> | null | undefined,
  key: string,
) {
  const value = audit?.[key];
  return typeof value === "string" ? value : null;
}

export function formatMilestoneKeySession(
  w: StoredTrainingPlanWorkout,
  mode: PlanDisplayMode,
): string {
  const type = w.workoutType ? cap(w.workoutType) : "Session";
  if (mode === "time_vert_first") {
    const parts = [
      formatDurationShort(w.plannedDurationMin),
      effortSummary(w.structure),
      formatClimb(w.targetElevationGainM),
      formatEstimatedKm(w.plannedDistanceKm),
    ].filter(Boolean);
    return `- ${weekday(w.date)}: ${type}${parts.length ? ` · ${parts.join(" · ")}` : ""}`;
  }
  const amount =
    formatKm(w.plannedDistanceKm) ??
    formatDurationShort(w.plannedDurationMin) ??
    "";
  return `- ${weekday(w.date)}: ${type}${amount ? ` ${amount}` : ""}`;
}

/**
 * Post a single "milestone" message into the coach thread when the plan is
 * (re)generated or rolled forward — a plain-text summary woven from the macro
 * week's rationale + the window's key sessions. No LLM call. Best-effort:
 * callers wrap this so a failure never breaks generation/roll-forward.
 */
const OPENING_LINE: Record<string, string> = {
  generated: "Your plan is ready. I've scheduled the first training window for watch sync.",
  rolled: "I've rolled your plan forward — your upcoming training window is set.",
  extended:
    "Your current block is wrapping up, so I've added a fresh training block right after it — you won't run out of structure.",
  race_to_general:
    "Race done — nice work. I've switched you to general-fitness training and built a fresh block, with the upcoming training window already scheduled.",
  re_anchored:
    "Race done — nice work. Your next A-race is now the focus; I've rebuilt your plan to point at it, with the upcoming training window scheduled.",
};

export async function postPlanMilestone(
  userId: string,
  kind: "generated" | "rolled" | "extended" | "race_to_general" | "re_anchored",
): Promise<void> {
  const today = todayInTimeZone(await getUserTimezone(userId));
  const [state, weeks, training] = await Promise.all([
    getPlanRollState(userId),
    getPlanWeeks(userId),
    getTrainingConfigurationByUserId(userId),
  ]);
  const end = rollingWindowEnd(today, state?.structuredStartDate);
  const workouts = await getWorkoutsInRange(userId, today, end);
  if (workouts.length === 0) {
    return;
  }

  const lines: string[] = [OPENING_LINE[kind] ?? OPENING_LINE.generated];
  const displayMode = displayModeFor(training, {
    methodologyKey: auditString(state?.phaseStrategyAudit, "methodologyKey"),
    bookScheduleKey: auditString(state?.phaseStrategyAudit, "bookScheduleKey"),
  });

  if (kind === "generated" && state?.phaseStrategySummary) {
    lines.push(`Strategy: ${state.phaseStrategySummary}`);
    lines.push(
      "As you log runs, tell me about fatigue, injury, travel, or race changes. I'll adapt the plan without cramming missed work.",
    );
  }

  const current: PlanWeek | undefined = weeks.find(
    (w) => today >= w.startDate && today <= addDays(w.startDate, 6),
  );
  if (current) {
    const phase = current.trainingPhaseTitle ?? (current.phase ? `${cap(current.phase)} phase` : null);
    const wk = `You're in week ${current.weekNumber} of ${weeks.length}${phase ? `: ${phase}` : ""}.`;
    lines.push(wk);
    if (current.trainingPhaseGoal) {
      lines.push(`Main focus: ${sentence(current.trainingPhaseGoal)}`);
    } else if (current.focus) {
      lines.push(`Main focus: ${sentence(current.focus)}`);
    }
  }

  const keySessions = workouts
    .filter((w) => w.workoutType && KEY_TYPES.has(w.workoutType))
    .slice(0, 3);
  if (keySessions.length > 0) {
    lines.push(
      "",
      "Key sessions ahead:",
      ...keySessions.map((w) => formatMilestoneKeySession(w, displayMode)),
    );
  }

  lines.push("", "[View your plan →](/plan)");

  await addCoachMessage(userId, "coach", lines.join("\n"), null, null);
}

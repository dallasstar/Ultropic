import { addCoachMessage } from "@/lib/coach/store";
import {
  getTrainingConfigurationByUserId,
  type TrainingConfiguration,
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
  type PlanRollState,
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

function auditNumber(
  audit: Record<string, unknown> | null | undefined,
  key: string,
) {
  const value = audit?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strategyLabel(
  state: Pick<PlanRollState, "phaseStrategySummary" | "phaseStrategyAudit"> | null,
): string {
  const mode = auditString(state?.phaseStrategyAudit, "mode");
  if (mode === "long_horizon_performance") return "Long-horizon performance build";
  if (mode === "performance_periodized") return "Performance build";
  if (mode === "rolling_performance") return "Rolling performance build";
  if (mode === "conservative_progression") return "Progressive build";

  const legacy = state?.phaseStrategySummary?.match(
    /^\s*(performance build|rolling performance build|progressive build)\s*:/i,
  )?.[1];
  if (legacy?.toLowerCase() === "performance build") return "Performance build";
  if (legacy?.toLowerCase() === "rolling performance build") return "Rolling performance build";
  if (legacy?.toLowerCase() === "progressive build") return "Progressive build";
  return "Training build";
}

function phaseLabelForRunner(title: string): string {
  const lower = title.trim().toLowerCase();
  if (lower === "recovery") return "";
  if (lower === "race-specific") return "race-specific work";
  if (lower === "marathon-specific") return "marathon-specific work";
  return lower;
}

function phaseSequenceFromWeeks(weeks: Pick<PlanWeek, "trainingPhaseTitle">[]) {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const week of weeks) {
    if (!week.trainingPhaseTitle) continue;
    const label = phaseLabelForRunner(week.trainingPhaseTitle);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

function phaseSequenceFromSummary(summary: string | null | undefined) {
  const match = summary?.match(/^[^:]+:\s*([^.]*)/);
  if (!match?.[1]) return [];
  return match[1]
    .split("->")
    .map((part) => phaseLabelForRunner(part))
    .filter(Boolean);
}

function formatThenList(items: string[]): string | null {
  if (items.length === 0) return null;
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]}, then ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, then ${items[items.length - 1]}`;
}

function goalDistanceLabel(training: TrainingConfiguration | null): string {
  const km =
    training?.raceDate && training.targetDistance != null
      ? training.targetDistanceUnit === "mi"
        ? training.targetDistance * 1.609344
        : training.targetDistance
      : training?.priorityRaceDistanceKm;
  if (km == null || !Number.isFinite(km) || km <= 0) return "distance";
  if (Math.abs(km - 5) <= 0.4) return "5K";
  if (Math.abs(km - 10) <= 0.6) return "10K";
  if (Math.abs(km - 21.1) <= 1) return "half marathon";
  if (Math.abs(km - 42.2) <= 1.5) return "marathon";
  if (km < 42) return `${Math.round(km)}K`;
  return `${Math.round(km)} km`;
}

function raceBuildLine(
  training: TrainingConfiguration | null,
  raceBuildWeeks: number,
): string {
  const km =
    training?.targetDistance != null && training.targetDistance > 0
      ? training.targetDistanceUnit === "mi"
        ? training.targetDistance * 1.609344
        : training.targetDistance
      : training?.priorityRaceDistanceKm;
  const surface = training?.targetSurface ?? null;
  if (km != null && Math.abs(km - 42.2) <= 1.5 && surface !== "technical_trail" && surface !== "runnable_trail") {
    return `Your final ${raceBuildWeeks} weeks follow the marathon build, including taper.`;
  }
  if (
    surface === "technical_trail" ||
    surface === "runnable_trail" ||
    (km != null && km >= 50)
  ) {
    return `Your final ${raceBuildWeeks} weeks become race-specific trail preparation, including taper.`;
  }
  return `Your final ${raceBuildWeeks} weeks become race-specific preparation, including taper.`;
}

function phasePurpose(goal: string): string {
  const trimmed = goal.trim().replace(/[.!?]$/, "");
  const conversions: Array<[RegExp, string]> = [
    [/^improve\b\s*/i, "improving "],
    [/^build\b\s*/i, "building "],
    [/^extend\b\s*/i, "extending "],
    [/^grow\b\s*/i, "growing "],
    [/^rehearse\b\s*/i, "rehearsing "],
    [/^blend\b\s*/i, "blending "],
    [/^reduce\b\s*/i, "reducing "],
    [/^absorb\b\s*/i, "absorbing "],
  ];
  for (const [pattern, replacement] of conversions) {
    if (pattern.test(trimmed)) {
      return `${replacement}${trimmed.replace(pattern, "")}`;
    }
  }
  return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

export function formatMilestoneStrategyLines(
  state: Pick<PlanRollState, "phaseStrategySummary" | "phaseStrategyAudit"> | null,
  weeks: Pick<PlanWeek, "trainingPhaseTitle">[],
  training: TrainingConfiguration | null = null,
): string[] {
  const weekSequence = phaseSequenceFromWeeks(weeks);
  const sequence = weekSequence.length > 0
    ? weekSequence
    : phaseSequenceFromSummary(state?.phaseStrategySummary);
  const mode = auditString(state?.phaseStrategyAudit, "mode");
  if (mode === "long_horizon_performance") {
    const raceBuildWeeks = auditNumber(state?.phaseStrategyAudit, "raceBuildWeeks");
    const rollingPrepWeeks = auditNumber(state?.phaseStrategyAudit, "rollingPrepWeeks");
    const lines = [`Training block: Long-horizon ${goalDistanceLabel(training)} PB build.`];
    if (raceBuildWeeks != null) {
      lines.push(
        `Because your race is still far away, we'll start with rolling performance blocks, then transition into the race build at ${raceBuildWeeks} weeks out.`,
      );
      lines.push(raceBuildLine(training, raceBuildWeeks));
    } else {
      lines.push(
        "Because your race is still far away, we'll build fitness first, then shift into race-specific preparation as race day gets closer.",
      );
    }
    if (rollingPrepWeeks != null) {
      lines.push(
        `The opening ${rollingPrepWeeks} weeks are for fitness-building prep, not a stretched-out taper or race simulation.`,
      );
    }
    return lines;
  }

  if (mode === "rolling_performance") {
    const sequenceText = formatThenList(sequence);
    const lines = [`Training block: Rolling ${goalDistanceLabel(training)} PB build.`];
    if (sequenceText) {
      lines.push(`You'll rotate through ${sequenceText}.`);
    }
    lines.push(
      "Because there's no race date, I won't taper you yet; add a race or time-trial date when you want a specific peak.",
    );
    return lines;
  }

  const foundationOnly =
    sequence.length === 1 && sequence[0] === "foundation";
  const lines = foundationOnly
    ? ["Training block: General training build."]
    : [`Long-term plan: ${strategyLabel(state)}.`];
  const sequenceText = formatThenList(sequence);
  if (sequenceText && !foundationOnly) {
    lines.push(`You'll move through ${sequenceText}.`);
  }
  if (foundationOnly) {
    lines.push(
      "We'll build consistency, aerobic fitness, and controlled workouts without forcing a race peak.",
    );
  } else if (sequence.some((label) => label.includes("speed") || label.includes("tempo"))) {
    lines.push(
      "Early weeks include faster workouts, but we won't pile on extra volume at the same time. Later endurance weeks add more time-on-feet and race-specific practice.",
    );
  } else {
    lines.push(
      "Weekly load builds gradually, with endurance weeks adding more time-on-feet and race-specific practice.",
    );
  }
  return lines;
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

  if (kind === "generated" && (state?.phaseStrategySummary || state?.phaseStrategyAudit)) {
    lines.push("", ...formatMilestoneStrategyLines(state, weeks, training));
  }

  const current: PlanWeek | undefined = weeks.find(
    (w) => today >= w.startDate && today <= addDays(w.startDate, 6),
  );
  if (current) {
    const phase = current.trainingPhaseTitle ?? (current.phase ? `${cap(current.phase)} phase` : null);
    if (kind === "generated") {
      lines.push(
        "",
        `Starting point: Week ${current.weekNumber} of ${weeks.length}${phase ? ` - ${phase}` : ""}.`,
      );
      if (current.trainingPhaseGoal) {
        lines.push(`This phase focuses on ${phasePurpose(current.trainingPhaseGoal)}.`);
      } else if (current.focus) {
        lines.push(`This week focuses on ${sentence(current.focus)}`);
      }
    } else {
      const wk = `You're in week ${current.weekNumber} of ${weeks.length}${phase ? `: ${phase}` : ""}.`;
      lines.push(wk);
      if (current.trainingPhaseGoal) {
        lines.push(`Main focus: ${sentence(current.trainingPhaseGoal)}`);
      } else if (current.focus) {
        lines.push(`Main focus: ${sentence(current.focus)}`);
      }
    }
  }

  if (kind === "generated" && (state?.phaseStrategySummary || state?.phaseStrategyAudit)) {
    lines.push(
      "",
      "As you log runs, tell me about fatigue, injury, travel, or race changes. I'll adapt the plan without cramming missed work.",
    );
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

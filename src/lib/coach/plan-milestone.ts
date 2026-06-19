import { addCoachMessage } from "@/lib/coach/store";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { todayInTimeZone } from "@/lib/time";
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

function sessionLine(w: StoredTrainingPlanWorkout): string {
  const amount =
    w.plannedDistanceKm != null
      ? `${w.plannedDistanceKm} km`
      : w.plannedDurationMin != null
        ? `${w.plannedDurationMin} min`
        : "";
  const type = w.workoutType ? cap(w.workoutType) : "Session";
  return `- ${weekday(w.date)}: ${type}${amount ? ` ${amount}` : ""}`;
}

/**
 * Post a single "milestone" message into the coach thread when the plan is
 * (re)generated or rolled forward — a plain-text summary woven from the macro
 * week's rationale + the window's key sessions. No LLM call. Best-effort:
 * callers wrap this so a failure never breaks generation/roll-forward.
 */
const OPENING_LINE: Record<string, string> = {
  generated: "Your plan is ready — I've scheduled your upcoming training window to your watch sync.",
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
  const [state, weeks] = await Promise.all([
    getPlanRollState(userId),
    getPlanWeeks(userId),
  ]);
  const end = rollingWindowEnd(today, state?.structuredStartDate);
  const workouts = await getWorkoutsInRange(userId, today, end);
  if (workouts.length === 0) {
    return;
  }

  const lines: string[] = [OPENING_LINE[kind] ?? OPENING_LINE.generated];

  if (kind === "generated" && state?.phaseStrategySummary) {
    lines.push(`Long-term strategy: ${state.phaseStrategySummary}`);
    lines.push(
      "Weekly volume starts from your current base and builds safely; sharper phases hold volume steadier, while endurance phases carry more time-on-feet and race specificity.",
    );
    lines.push(
      "As you log runs, tell me about fatigue, injury, travel, or race changes and I'll adapt the plan without cramming missed work.",
    );
  }

  const current: PlanWeek | undefined = weeks.find(
    (w) => today >= w.startDate && today <= addDays(w.startDate, 6),
  );
  if (current) {
    const phase =
      current.trainingPhaseTitle
        ? ` — ${current.trainingPhaseTitle}`
        : current.phase
          ? ` — ${cap(current.phase)} phase`
          : "";
    const wk = `You're in week ${current.weekNumber} of ${weeks.length}${phase}.`;
    lines.push(current.coachNote ? `${wk} ${current.coachNote}` : wk);
    if (current.trainingPhaseGoal) {
      lines.push(`This phase is here to ${current.trainingPhaseGoal.toLowerCase()}`);
    }
  }

  const keySessions = workouts
    .filter((w) => w.workoutType && KEY_TYPES.has(w.workoutType))
    .slice(0, 3);
  if (keySessions.length > 0) {
    lines.push("", "Key sessions ahead:", ...keySessions.map(sessionLine));
  }

  lines.push("", "[View your plan →](/plan)");

  await addCoachMessage(userId, "coach", lines.join("\n"), null, null);
}

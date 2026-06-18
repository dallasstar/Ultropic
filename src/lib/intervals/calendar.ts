import { groupSegments, segmentSeconds } from "@/lib/coach/session-format";
import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { requireIntervalsConfig } from "@/lib/intervals/config";
import {
  getConnectionByUserId,
  getValidAccessToken,
} from "@/lib/intervals/connections";
import { todayInTimeZone } from "@/lib/time";
import type {
  StoredTrainingPlanWorkout,
  WorkoutSegment,
} from "@/lib/training-plans/store";
import { isRunningType } from "@/lib/training-plans/workout-types";

// Bound the Intervals calendar calls. These run during republish (now OUTSIDE
// the per-user lock), but a hung Intervals API would otherwise pin the
// republish worker — and under the background sweep, many at once. fetch() has
// no default timeout, so cap each call.
const INTERVALS_CALENDAR_TIMEOUT_MS = 10_000;

type IntervalsEventResponse = {
  id?: string;
  external_id?: string;
};

type IntervalsBulkEventResponse = IntervalsEventResponse[] | {
  events?: IntervalsEventResponse[];
};

function normalizeBulkResponse(payload: IntervalsBulkEventResponse | null) {
  if (Array.isArray(payload)) {
    return payload;
  }

  if (payload?.events && Array.isArray(payload.events)) {
    return payload.events;
  }

  return [];
}

function titleCaseWord(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function buildWorkoutName(description: string) {
  const lower = description.toLowerCase();
  const candidates: Array<[string, string]> = [
    ["race day", "Race"],
    ["rest", "Rest Day"],
    ["recovery", "Recovery Run"],
    ["easy", "Easy Run"],
    ["long", "Long Run"],
    ["tempo", "Tempo Run"],
    ["threshold", "Threshold Run"],
    ["interval", "Interval Run"],
    ["repeat", "Repeats"],
    ["hill", "Hill Run"],
    ["trail", "Trail Run"],
    ["mobility", "Mobility"],
    ["strength", "Strength"],
  ];

  const matched = candidates.find(([needle]) => lower.includes(needle))?.[1];
  if (matched) {
    return `[Ultropic] ${matched}`;
  }

  const summary = description
    .replace(/[^\w\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4)
    .map(titleCaseWord)
    .join(" ");

  return `[Ultropic] ${summary || "Run"}`;
}

async function getCalendarContext(userId: string) {
  const config = requireIntervalsConfig();
  const [accessToken, connection] = await Promise.all([
    getValidAccessToken(userId),
    getConnectionByUserId(userId),
  ]);

  if (!accessToken || !connection) {
    throw new Error(
      "Intervals.icu is not linked. Link your Intervals.icu account before generating a plan.",
    );
  }

  return { accessToken, athleteId: connection.athleteId, config };
}

export async function deleteFutureUltropicWorkoutsFromIntervals(values: {
  userId: string;
  workouts: StoredTrainingPlanWorkout[];
}) {
  const cutoff = todayInTimeZone(await getUserTimezone(values.userId));
  const workouts = values.workouts.filter((workout) => workout.date >= cutoff);
  if (workouts.length === 0) {
    return 0;
  }

  const { accessToken, athleteId, config } = await getCalendarContext(values.userId);
  const response = await fetch(
    `${config.apiBaseUrl}/athlete/${encodeURIComponent(
      athleteId,
    )}/events/bulk-delete`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(
        workouts.map((workout) => ({
          external_id: workout.intervalsExternalId,
        })),
      ),
      signal: AbortSignal.timeout(INTERVALS_CALENDAR_TIMEOUT_MS),
    },
  );

  const payload = (await response.json().catch(() => null)) as
    | { message?: string; error?: string }
    | number
    | null;

  if (!response.ok) {
    const message =
      (payload &&
        typeof payload === "object" &&
        "message" in payload &&
        typeof payload.message === "string" &&
        payload.message) ||
      (payload &&
        typeof payload === "object" &&
        "error" in payload &&
        typeof payload.error === "string" &&
        payload.error) ||
      `Intervals.icu calendar delete failed (${response.status}).`;
    throw new Error(message);
  }

  return typeof payload === "number" ? payload : workouts.length;
}

function formatPace(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function paceTarget(
  minS?: number | null,
  maxS?: number | null,
): string | null {
  if (minS == null && maxS == null) {
    return null;
  }
  if (minS != null && maxS != null && Math.abs(minS - maxS) >= 1) {
    const [lo, hi] = minS <= maxS ? [minS, maxS] : [maxS, minS];
    return `${formatPace(lo)}-${formatPace(hi)}/km Pace`;
  }
  return `${formatPace((minS ?? maxS) as number)}/km Pace`;
}

// Intervals duration token: whole minutes → "10m", otherwise seconds → "20s"
// (both are valid builder syntax; seconds form keeps short reps exact).
function formatBuilderDuration(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
}

/**
 * Build an Intervals.icu workout-builder description from the segment
 * structure, so the planned event becomes a STRUCTURED workout that can sync
 * to the runner's watch (time-based steps with pace targets). Short reps use a
 * seconds token (e.g. "20s") and consecutive identical cycles collapse into a
 * real "Nx" repeat block, so 5x20s strides arrive as five followable steps with
 * their recoveries — not one undifferentiated blob. Falls back to the plain
 * coach description when there's no usable running structure (rest, mobility,
 * or legacy workouts without per-step durations).
 */
export function buildStructuredDescription(
  workout: StoredTrainingPlanWorkout,
): string {
  const segments = (workout.structure ?? []).filter(
    (s) => segmentSeconds(s) > 0,
  );
  const isRunning = isRunningType(workout.workoutType);
  if (!isRunning || segments.length === 0) {
    return workout.description;
  }

  const line = (s: WorkoutSegment) => {
    const cue = s.label?.trim().replace(/\s+/g, " ") ?? "";
    const pace = paceTarget(s.targetPaceMinSPerKm, s.targetPaceMaxSPerKm);
    const dur = formatBuilderDuration(segmentSeconds(s));
    return `- ${cue ? `${cue} ` : ""}${dur}${pace ? ` ${pace}` : ""}`;
  };

  // Shared grouping (same as the prescribed display) folds consecutive identical
  // cycles into an "Nx" repeat block; non-repeating steps stay plain lines
  // (which also sync as discrete steps).
  const out: string[] = [];
  for (const g of groupSegments(segments)) {
    if (g.reps > 1) {
      out.push(`${g.reps}x`);
      out.push(...g.segments.map(line));
    } else {
      out.push(line(g.segments[0]));
    }
  }
  return out.join("\n");
}

export async function pushTrainingPlanWorkoutsToIntervals(values: {
  userId: string;
  workouts: StoredTrainingPlanWorkout[];
}) {
  // Local-only for non-run sessions: strength / body-maintenance / cross / rest
  // live in Ultropic but are NEVER pushed to Intervals — so a strength day can't
  // sync to the watch as a runnable workout (the prior bug). Only runs go up.
  const runnable = values.workouts.filter((w) => isRunningType(w.workoutType));
  if (runnable.length === 0) {
    return new Map<string, string>();
  }

  const { accessToken, athleteId, config } = await getCalendarContext(values.userId);
  const response = await fetch(
    `${config.apiBaseUrl}/athlete/${encodeURIComponent(
      athleteId,
    )}/events/bulk?upsert=true`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(
        runnable.map((workout) => ({
          category: "WORKOUT",
          type: "Run",
          name: buildWorkoutName(workout.description),
          start_date_local: `${workout.date}T00:00:00`,
          description: buildStructuredDescription(workout),
          external_id: workout.intervalsExternalId,
        })),
      ),
      signal: AbortSignal.timeout(INTERVALS_CALENDAR_TIMEOUT_MS),
    },
  );

  const payload = (await response.json().catch(() => null)) as
    | IntervalsBulkEventResponse
    | { message?: string; error?: string }
    | null;

  if (!response.ok) {
    const message =
      (payload &&
        "message" in payload &&
        typeof payload.message === "string" &&
        payload.message) ||
      (payload &&
        "error" in payload &&
        typeof payload.error === "string" &&
        payload.error) ||
      `Intervals.icu calendar push failed (${response.status}).`;
    throw new Error(message);
  }

  const eventIdsByExternalId = new Map<string, string>();
  for (const event of normalizeBulkResponse(payload as IntervalsBulkEventResponse)) {
    if (event.external_id && event.id) {
      eventIdsByExternalId.set(event.external_id, event.id);
    }
  }

  return eventIdsByExternalId;
}

import { requireIntervalsConfig } from "@/lib/intervals/config";
import {
  getConnectionByUserId,
  getValidAccessToken,
} from "@/lib/intervals/connections";
import type { StoredTrainingPlanWorkout } from "@/lib/training-plans/store";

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

function todayString() {
  return new Date().toISOString().slice(0, 10);
}

export async function deleteFutureUltropicWorkoutsFromIntervals(values: {
  userId: string;
  workouts: StoredTrainingPlanWorkout[];
}) {
  const workouts = values.workouts.filter((workout) => workout.date >= todayString());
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

export async function pushTrainingPlanWorkoutsToIntervals(values: {
  userId: string;
  workouts: StoredTrainingPlanWorkout[];
}) {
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
        values.workouts.map((workout) => ({
          category: "WORKOUT",
          type: "Run",
          name: buildWorkoutName(workout.description),
          start_date_local: `${workout.date}T00:00:00`,
          description: workout.description,
          external_id: workout.intervalsExternalId,
        })),
      ),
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

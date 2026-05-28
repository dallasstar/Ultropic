import { requireIntervalsConfig } from "@/lib/intervals/config";
import { getConnectionByUserId, getValidAccessToken } from "@/lib/intervals/connections";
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

export async function pushTrainingPlanWorkoutsToIntervals(values: {
  userId: string;
  workouts: StoredTrainingPlanWorkout[];
}) {
  const config = requireIntervalsConfig();
  const [accessToken, connection] = await Promise.all([
    getValidAccessToken(values.userId),
    getConnectionByUserId(values.userId),
  ]);

  if (!accessToken || !connection) {
    throw new Error(
      "Intervals.icu is not linked. Link your Intervals.icu account before generating a plan.",
    );
  }

  const response = await fetch(
    `${config.apiBaseUrl}/athlete/${encodeURIComponent(
      connection.athleteId,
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
          name: "Ultropic run",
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

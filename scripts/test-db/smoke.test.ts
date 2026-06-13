import assert from "node:assert/strict";
import { after, test } from "node:test";

import { buildCoachContext } from "@/lib/coach/context";
import { getProgressView } from "@/lib/progress/views";
import { routesForWorkout } from "@/lib/routes/for-workout";
import { buildRunDetail } from "@/lib/runs/detail";
import { loadSessionActual } from "@/lib/runs/sessions";
import {
  buildAthleteHistorySummary,
  getRecentWeeklyVolumeKm,
} from "@/lib/training-plans/history-summary";
import { getPlanWeeks } from "@/lib/training-plans/macro-store";
import { getTodayView, getWeekView } from "@/lib/training-plans/views";

// Each case runs a real server-side read path against the seeded throwaway DB.
// The assertion is mostly "doesn't throw" — that's what catches SQL-validity
// regressions (ambiguous columns, bad syntax, missing/renamed columns) that
// tsc and `next build` cannot see because the SQL is only parsed at runtime.
// Seeded by scripts/test-db/seed.sql.

const USER = "test-user";
const ACTIVITY = "act-1";

test("getTodayView", async () => {
  await getTodayView(USER);
});

test("getWeekView (this week + next)", async () => {
  await getWeekView(USER, 0);
  await getWeekView(USER, 1);
});

test("getPlanWeeks", async () => {
  const weeks = await getPlanWeeks(USER);
  assert.ok(weeks.length > 0, "expected seeded plan weeks");
});

test("getRecentWeeklyVolumeKm", async () => {
  const km = await getRecentWeeklyVolumeKm(USER);
  assert.ok(km != null && km > 0, "expected a positive recent weekly volume");
});

test("buildAthleteHistorySummary", async () => {
  await buildAthleteHistorySummary(USER);
});

test("loadSessionActual — fragment grouping (the prod regression path)", async () => {
  const session = await loadSessionActual(USER, ACTIVITY);
  assert.ok(session, "expected a merged session for the seeded same-day fragments");
});

test("buildRunDetail", async () => {
  await buildRunDetail(USER, ACTIVITY, { fetchIfMissing: false });
});

test("getProgressView", async () => {
  await getProgressView(USER);
});

test("buildCoachContext", async () => {
  await buildCoachContext(USER);
});

test("routesForWorkout", async () => {
  await routesForWorkout(USER, {
    workoutType: "long",
    description: "22 km long run with climbing",
    plannedDistanceKm: 22,
    plannedDurationMin: 150,
    targetElevationGainM: 600,
    structure: [],
    date: null,
  });
});

// Deleting the user row must wipe ALL of their data via ON DELETE CASCADE — the
// guarantee behind the account-deletion flow. Runs LAST: it destroys the seed.
test("account deletion: removing the user row cascades to every table", async () => {
  const { pool } = await import("@/lib/db");
  const tables = [
    "user_profiles",
    "training_configurations",
    "training_plans",
    "training_plan_weeks",
    "training_plan_workouts",
    "intervals_activities",
    "intervals_wellness",
    "intervals_connections",
    "coach_messages",
    "user_billing",
  ];
  // Every table has a row for the user before deletion (fail loudly if the seed
  // ever stops covering one — otherwise the cascade check below is vacuous).
  for (const t of tables) {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM ${t} WHERE user_id = $1`,
      [USER],
    );
    assert.ok(rows[0].n > 0, `seed missing rows in ${t}`);
  }

  await pool.query('DELETE FROM "user" WHERE id = $1', [USER]);

  for (const t of tables) {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM ${t} WHERE user_id = $1`,
      [USER],
    );
    assert.equal(rows[0].n, 0, `${t} still has rows after the user was deleted`);
  }
});

// Release the shared pg pool so the process exits cleanly after the run.
after(async () => {
  const { pool } = await import("@/lib/db");
  await pool.end();
});

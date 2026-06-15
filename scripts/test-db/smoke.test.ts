import assert from "node:assert/strict";
import { after, test } from "node:test";

import {
  checkDeletionTombstone,
  hashEmail,
  normalizeEmail,
  purgeExpiredTombstones,
  writeDeletionTombstone,
} from "@/lib/billing/deletion-tombstone";
import { entitlementFromRow } from "@/lib/billing/entitlement";
import { getOnboardingInputsByUserId } from "@/lib/dashboard/user-settings";
import { buildCoachContext } from "@/lib/coach/context";
import { getProgressView } from "@/lib/progress/views";
import {
  chooseEffectiveMetric,
  countDeviceActivityWeeks,
  getEffectiveWeeklyVolumeKm,
} from "@/lib/training-plans/reconcile";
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

// UTC date arithmetic for the pure date-logic tests below.
function addUTC(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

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

test("getOnboardingInputsByUserId reads the survey capture", async () => {
  const inputs = await getOnboardingInputsByUserId(USER);
  assert.ok(inputs, "expected seeded onboarding inputs");
  assert.equal(inputs.goalType, "race");
  assert.equal(inputs.priorityRaceDistanceKm, 55);
  assert.equal(inputs.weeklyVolumeKmSource, "self_reported");
  assert.ok(inputs.availableDays.includes("Mon"), "expected available days");
});

test("reconcile.chooseEffectiveMetric — the pure rule", () => {
  const now = Date.UTC(2026, 0, 30);
  const stale = new Date(now - 10 * 86_400_000);
  const fresh = new Date(now - 2 * 86_400_000);
  const base = { reported: 30, reportedSource: "self_reported" as const };

  // No self-report → device value.
  assert.deepEqual(
    chooseEffectiveMetric({ reported: null, reportedSource: null, reportedCapturedAt: null, device: 40, deviceWeeks: 4, nowMs: now }),
    { value: 40, source: "device" },
  );
  // Fresh self-report → kept even with device present.
  assert.deepEqual(
    chooseEffectiveMetric({ ...base, reportedCapturedAt: fresh, device: 40, deviceWeeks: 4, nowMs: now }),
    { value: 30, source: "self_reported" },
  );
  // Stale self-report + robust device → device wins.
  assert.deepEqual(
    chooseEffectiveMetric({ ...base, reportedCapturedAt: stale, device: 40, deviceWeeks: 4, nowMs: now }),
    { value: 40, source: "device" },
  );
  // Stale but thin device data (1 week) → keep the self-report.
  assert.deepEqual(
    chooseEffectiveMetric({ ...base, reportedCapturedAt: stale, device: 40, deviceWeeks: 1, nowMs: now }),
    { value: 30, source: "self_reported" },
  );
});

test("reconcile.getEffectiveWeeklyVolumeKm against seeded data", async () => {
  const weeks = await countDeviceActivityWeeks(USER);
  assert.ok(weeks >= 1, "expected device activity weeks from seeded activities");
  const eff = await getEffectiveWeeklyVolumeKm(USER, {
    value: 30,
    source: "self_reported",
    capturedAt: new Date(Date.now() - 10 * 86_400_000),
  });
  assert.ok(eff.value != null && eff.value > 0, "expected an effective volume");
  assert.ok(
    eff.source === "self_reported" || eff.source === "device",
    "expected a valid source",
  );
});

test("billing entitlement — pre-trial / trialing / expired (trial-at-plan-gen)", () => {
  const base = {
    userId: "u",
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    subscriptionStatus: "none" as const,
    trialStartedAt: null,
    currentPeriodEnd: null,
    billingExempt: false,
  };
  // No trial clock started yet → full access, no countdown.
  const pre = entitlementFromRow({ ...base, trialEndsAt: null });
  assert.equal(pre.status, "pre_trial");
  assert.equal(pre.hasAccess, true);
  // Within the trial → access with a countdown.
  const trialing = entitlementFromRow({
    ...base,
    trialEndsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
  });
  assert.equal(trialing.status, "trialing");
  assert.equal(trialing.hasAccess, true);
  // Trial ended → no access.
  const expired = entitlementFromRow({
    ...base,
    trialEndsAt: new Date(Date.now() - 86_400_000).toISOString(),
  });
  assert.equal(expired.status, "expired");
  assert.equal(expired.hasAccess, false);
});

test("deletion tombstone — normalize, hash, write/check/purge", async () => {
  // Aliases of one inbox (gmail dots, +suffix) normalise to the same person.
  assert.equal(normalizeEmail("Foo.Bar+spam@Gmail.com"), "foobar@gmail.com");
  assert.equal(normalizeEmail("a+x@example.com"), "a@example.com");
  assert.equal(hashEmail("foo.bar@gmail.com"), hashEmail("foobar+y@gmail.com"));
  assert.notEqual(hashEmail("a@x.com"), hashEmail("b@x.com"));

  // Write a tombstone with a prior trial end, then it's found within 6 months.
  const ended = new Date(Date.now() - 86_400_000).toISOString();
  await writeDeletionTombstone("tomb-test@example.com", ended);
  const found = await checkDeletionTombstone("tomb-test@example.com");
  assert.ok(found, "expected a tombstone within the 6-month window");
  assert.ok(found.lastTrialEndedAt, "expected the carried trial-end date");

  // An unknown / never-deleted email has no tombstone.
  assert.equal(await checkDeletionTombstone("nobody@example.com"), null);

  // Purge removes only rows past 6 months; the fresh one survives.
  await purgeExpiredTombstones();
  assert.ok(
    await checkDeletionTombstone("tomb-test@example.com"),
    "a fresh tombstone must not be purged",
  );
});

// A day the athlete marked unavailable must ALWAYS come back a rest day — the
// hard guarantee behind availability (no run can slip through the LLM).
test("availability — unavailable weekdays are forced to rest days", async () => {
  const { enforceAvailability } = await import("@/lib/training-plans/generate");
  const ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  // 2026-06-15 (Mon) … 2026-06-21 (Sun): a full week, every day a run.
  const dates = Array.from({ length: 7 }, (_, i) => `2026-06-${15 + i}`);
  const runs = dates.map((date) => ({
    date,
    description: "Easy run 40 min.",
    workoutType: "easy",
    plannedDistanceKm: 7,
    plannedDurationMin: 40,
    targetPaceMinSPerKm: 360,
    targetPaceMaxSPerKm: 390,
    targetHrZone: 2,
    targetElevationGainM: null,
    structure: [],
    coachRationale: "base",
  }));

  const available = ["Mon", "Wed", "Fri"];
  const out = enforceAvailability(runs, available);

  for (const w of out) {
    const weekday = ABBR[new Date(`${w.date}T00:00:00.000Z`).getUTCDay()];
    if (available.includes(weekday)) {
      assert.equal(w.workoutType, "easy", `${weekday} should stay a run`);
    } else {
      assert.equal(w.workoutType, "rest", `${weekday} must be a rest day`);
      assert.equal(w.plannedDistanceKm, 0);
      assert.deepEqual(w.structure, []);
      assert.equal(w.targetPaceMinSPerKm, null);
    }
  }
  // Sanity: some days flipped to rest, some stayed runs.
  assert.ok(out.some((w) => w.workoutType === "rest"));
  assert.ok(out.some((w) => w.workoutType === "easy"));
  // Empty availability is a no-op (legacy users without the survey field).
  assert.deepEqual(enforceAvailability(runs, []), runs);
  assert.deepEqual(enforceAvailability(runs, null), runs);
});

// Race day must land on the calendar as a real prescribed "race" workout when it
// falls in the window — built from the athlete's race parameters.
test("injectRaceDay — prescribes the race on race day, leaves other days", async () => {
  const { injectRaceDay } = await import("@/lib/training-plans/generate");
  const dates = ["2026-06-15", "2026-06-16", "2026-06-17"];
  const base = dates.map((date) => ({
    date,
    description: "Easy run.",
    workoutType: "easy",
    plannedDistanceKm: 8,
    plannedDurationMin: 45,
    targetPaceMinSPerKm: 360,
    targetPaceMaxSPerKm: 390,
    targetHrZone: 2,
    targetElevationGainM: null,
    structure: [],
    coachRationale: "base",
  }));
  // 21.1 km race on the 16th, target 1:45 (105 min), trail, 300m.
  const training = {
    raceDate: "2026-06-16",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetElevationGain: 300,
    targetElevationUnit: "m",
    targetRaceTimeMinutes: 105,
    targetSurface: "runnable_trail",
  };

  const out = injectRaceDay(base, training as never);
  const raceDay = out.find((w) => w.date === "2026-06-16");
  assert.equal(raceDay?.workoutType, "race");
  assert.equal(raceDay?.plannedDistanceKm, 21.1);
  assert.equal(raceDay?.plannedDurationMin, 105);
  assert.equal(raceDay?.targetElevationGainM, 300);
  assert.ok((raceDay?.targetPaceMinSPerKm ?? 0) > 0, "goal pace derived from time");
  assert.match(raceDay?.description ?? "", /RACE DAY/);
  // Other days untouched.
  assert.equal(out.find((w) => w.date === "2026-06-15")?.workoutType, "easy");
  // No-race goal → no-op.
  assert.deepEqual(injectRaceDay(base, { raceDate: null } as never), base);
  // Race outside the window → no-op.
  assert.deepEqual(
    injectRaceDay(base, { ...training, raceDate: "2026-07-01" } as never),
    base,
  );
});

// Plan-lifecycle decisions: race finished, and general plan near its end.
test("lifecycle decisions — racePassed + shouldExtendGeneralPlan", async () => {
  const { racePassed, shouldExtendGeneralPlan, EXTEND_LEAD_DAYS } = await import(
    "@/lib/training-plans/lifecycle"
  );
  assert.equal(racePassed("2026-06-15", "2026-06-16"), true);
  assert.equal(racePassed("2026-06-15", "2026-06-15"), false); // race day itself
  assert.equal(racePassed("2026-06-15", "2026-06-14"), false);
  assert.equal(EXTEND_LEAD_DAYS, 14);

  // A 16-week plan starting 2026-01-05; final week starts week 16.
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    id: `w${i}`,
    weekNumber: i + 1,
    startDate: addUTC("2026-01-05", i * 7),
    phase: "build",
    targetKm: 50,
    longRunKm: 18,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const planEnd = addUTC("2026-01-05", 15 * 7 + 6); // last day of week 16
  // Far from the end → no extend.
  assert.equal(shouldExtendGeneralPlan(weeks, "2026-02-01"), false);
  // Exactly 14 days before the end → extend.
  assert.equal(shouldExtendGeneralPlan(weeks, addUTC(planEnd, -14)), true);
  // 13 days before → still extend.
  assert.equal(shouldExtendGeneralPlan(weeks, addUTC(planEnd, -13)), true);
  // 15 days before → not yet.
  assert.equal(shouldExtendGeneralPlan(weeks, addUTC(planEnd, -15)), false);
  // Empty plan → no extend.
  assert.equal(shouldExtendGeneralPlan([], "2026-06-15"), false);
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
    "onboarding_inputs",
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

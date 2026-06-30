import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkDeletionTombstone,
  hashEmail,
  normalizeEmail,
  purgeExpiredTombstones,
  writeDeletionTombstone,
} from "@/lib/billing/deletion-tombstone";
import { entitlementFromRow } from "@/lib/billing/entitlement";
import {
  getOnboardingInputsByUserId,
  getUserProfileByUserId,
} from "@/lib/dashboard/user-settings";
import { buildCoachContext } from "@/lib/coach/context";
import { getProgressView } from "@/lib/progress/views";
import {
  chooseEffectiveMetric,
  countDeviceActivityWeeks,
  getEffectiveWeeklyDurationMin,
  getEffectiveWeeklyVolumeKm,
} from "@/lib/training-plans/reconcile";
import { routesForWorkout } from "@/lib/routes/for-workout";
import { buildRunDetail } from "@/lib/runs/detail";
import { loadSessionActual } from "@/lib/runs/sessions";
import {
  buildAthleteHistorySummary,
  getRecentWeeklyDurationMin,
  getRecentWeeklyVolumeKm,
} from "@/lib/training-plans/history-summary";
import type { Race, TrainingConfiguration } from "@/lib/dashboard/user-settings";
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
  const current = await getWeekView(USER, 0);
  assert.ok(
    "weekMacro" in current,
    "week view exposes selected-week macro context for the UI envelope",
  );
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

test("getRecentWeeklyDurationMin", async () => {
  const min = await getRecentWeeklyDurationMin(USER);
  assert.ok(min != null && min > 0, "expected positive recent weekly time");
});

test("getEffectiveWeeklyDurationMin", async () => {
  const metric = await getEffectiveWeeklyDurationMin(USER, {
    value: 300,
    source: "self_reported",
    capturedAt: new Date(),
  });
  assert.equal(metric.value, 300, "fresh self-reported time is trusted");
  assert.equal(metric.source, "self_reported");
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

test("seeded user profile defaults to Singapore", async () => {
  const profile = await getUserProfileByUserId(USER);
  assert.equal(profile?.countryCode, "SG");
});

test("buildCoachContext surfaces the private book coaching contract", async () => {
  const { pool } = await import("@/lib/db");
  const uid = "coach-book-context";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Book Context', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO user_profiles (user_id, name, email, timezone)
     VALUES ($1, 'Book Context', $2, 'Asia/Singapore')`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, goal_type, race_date, target_distance, target_distance_unit,
        priority_race_distance_km, race_ambition)
     VALUES ($1, 'race', CURRENT_DATE + 90, 21.1, 'km', 21.1, 'finish_strong')`,
    [uid],
  );
  await pool.query(
    `INSERT INTO training_plans
       (id, user_id, status, plan_start_date, total_weeks, published_through,
        methodology_key, book_schedule_key, volume_rule_version)
     VALUES ('book-context-plan', $1, 'generated', CURRENT_DATE, 12,
             CURRENT_DATE + 13, 'pfitzingerFRR', 'frr-half-31-47',
             'book-backbone-v1')`,
    [uid],
  );
  const today = await p4Today();
  const weekStart = addUTC(
    today,
    -((new Date(`${today}T00:00:00.000Z`).getUTCDay() + 6) % 7),
  );
  await pool.query(
    `INSERT INTO training_plan_weeks
       (id, plan_id, user_id, week_number, start_date, phase, target_km,
        long_run_km, target_elevation_gain_m, focus)
     VALUES ('book-context-week', 'book-context-plan', $1, 1, $2::date,
             'build', 50, 18, NULL, 'threshold endurance')`,
    [uid, weekStart],
  );

  const ctx = await buildCoachContext(uid);
  assert.match(ctx, /Book coaching contract:/);
  assert.match(ctx, /book schedule frr-half-31-47/);
  assert.match(ctx, /current week target 50km/);
  assert.match(ctx, /Stay inside this envelope/);

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("buildCoachContext uses non-Singapore region copy when selected", async () => {
  const { pool } = await import("@/lib/db");
  const uid = "coach-non-sg-context";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Outside Runner', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO user_profiles (user_id, name, email, country_code, timezone)
     VALUES ($1, 'Outside Runner', $2, 'OTHER', 'Europe/London')`,
    [uid, `${uid}@example.com`],
  );

  const ctx = await buildCoachContext(uid);
  assert.match(ctx, /outside Singapore; timezone Europe\/London/);
  assert.doesNotMatch(ctx, /based in Singapore \/ Southeast Asia/);

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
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

test("routesForWorkout returns no suggestions outside Singapore", async () => {
  const { pool } = await import("@/lib/db");
  const uid = "routes-non-sg";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Routes Non SG', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO user_profiles (user_id, name, email, country_code, timezone)
     VALUES ($1, 'Routes Non SG', $2, 'OTHER', 'Europe/London')`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_configurations (user_id, target_surface)
     VALUES ($1, 'technical_trail')`,
    [uid],
  );

  const routes = await routesForWorkout(uid, {
    workoutType: "long",
    description: "22 km long run with climbing",
    plannedDistanceKm: 22,
    plannedDurationMin: 150,
    targetElevationGainM: 600,
    structure: [],
    date: null,
  });

  assert.equal(routes.length, 0);
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("recommendRoutes — trail fallback prefers rolling trail over flat road", async () => {
  const { recommendRoutes } = await import("@/lib/routes/recommend");
  const routes = recommendRoutes(
    {
      type: "long",
      description: "Long easy trail run by effort",
      plannedDistanceKm: 20,
      plannedDurationMin: 150,
      targetElevationGainM: null,
      structure: [],
      date: "2026-07-04",
    },
    { lat: null, lon: null, prefersTrail: true },
  );
  assert.ok(routes.length > 0, "expected route suggestions");
  assert.equal(routes[0].surface, "trail", "trail fallback should not lead with a flat road route");
});

test("resolveGoalElevationGainM — trail defaults and user overrides", async () => {
  const { resolveGoalElevationGainM } = await import("@/lib/training-plans/elevation");
  assert.deepEqual(
    resolveGoalElevationGainM({
      distanceKm: 50,
      surface: "technical_trail",
      elevationGain: null,
      elevationUnit: null,
    }),
    { valueM: 2000, source: "surface_default" },
  );
  assert.deepEqual(
    resolveGoalElevationGainM({
      distanceKm: 50,
      surface: "runnable_trail",
      elevationGain: null,
      elevationUnit: null,
    }),
    { valueM: 1000, source: "surface_default" },
  );
  assert.deepEqual(
    resolveGoalElevationGainM({
      distanceKm: 50,
      surface: "technical_trail",
      elevationGain: 2500,
      elevationUnit: "m",
    }),
    { valueM: 2500, source: "user" },
  );
  assert.deepEqual(
    resolveGoalElevationGainM({
      distanceKm: 50,
      surface: "pavement",
      elevationGain: null,
      elevationUnit: null,
    }),
    { valueM: 0, source: "road_default" },
  );
});

test("training readiness inserts a stress transition before hard quality", async () => {
  const { assessTrainingReadiness } = await import("@/lib/training-plans/readiness");
  const { applyPhaseStrategy } = await import("@/lib/training-plans/phase-backbone");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");

  const training = {
    targetDistance: 50,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    raceAmbition: "personal_best",
    raceDate: "2027-04-10",
    goalType: "race",
    priorityRaceDistanceKm: 50,
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Sat"],
    planMode: "structured",
    readinessHardEffortFrequency: "none",
    readinessRecentLongRunKm: 20,
    readinessTrailVertExposure: "none",
    readinessHasNiggle: false,
  } as TrainingConfiguration;
  const weeks = Array.from({ length: 8 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC("2026-07-06", i * 7),
    phase: "build" as const,
    targetKm: 80,
    longRunKm: 28,
    targetDurationMin: 600,
    longRunDurationMin: 240,
    targetElevationGainM: 1800,
    focus: null,
    coachNote: null,
  }));
  const readiness = assessTrainingReadiness(training);
  assert.equal(readiness.transitionWeeks, 4);

  const applied = applyPhaseStrategy({
    weeks,
    training,
    methodology: methodologyFromTraining(training),
    currentWeeklyKm: 80,
    availabilityStatus: "feasible",
    readiness,
  });

  assert.equal(applied.weeks[0].trainingPhaseKey, "stress_transition");
  assert.equal(applied.weeks[3].trainingPhaseKey, "stress_transition");
  assert.notEqual(applied.weeks[4].trainingPhaseKey, "stress_transition");
  assert.match(applied.strategy.summary, /Transition build|opening weeks prepare/i);
  assert.equal(applied.strategy.audit.readiness?.normalQualityStartsWeek, 5);
});

test("stress transition week uses only relaxed strides as quality", async () => {
  const { pickWeekSessions } = await import("@/lib/training-plans/workout-library");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const training = {
    targetDistance: 50,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    raceAmbition: "personal_best",
    priorityRaceDistanceKm: 50,
  } as TrainingConfiguration;
  const picked = pickWeekSessions({
    methodology: methodologyFromTraining(training),
    phase: "build",
    trainingPhaseKey: "stress_transition",
    availableDays: 5,
    isInTaper: false,
    allowMultipleQuality: true,
  });
  assert.deepEqual(picked.quality, ["strides"]);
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
    appleAppAccountToken: null,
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

  const appleActive = entitlementFromRow(
    { ...base, trialEndsAt: new Date(Date.now() - 86_400_000).toISOString() },
    {
      originalTransactionId: "apple-original",
      status: "active",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      graceExpiresAt: null,
      hasAccess: true,
    },
  );
  assert.equal(appleActive.status, "active");
  assert.equal(appleActive.billingProvider, "apple");
  assert.equal(appleActive.hasAccess, true);

  const appleGrace = entitlementFromRow(
    { ...base, trialEndsAt: new Date(Date.now() - 86_400_000).toISOString() },
    {
      originalTransactionId: "apple-original",
      status: "grace",
      expiresAt: new Date(Date.now() - 86_400_000).toISOString(),
      graceExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      hasAccess: true,
    },
  );
  assert.equal(appleGrace.status, "past_due");
  assert.equal(appleGrace.billingProvider, "apple");
  assert.equal(appleGrace.hasAccess, true);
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

// Every in-window planned race (A/B/C) lands on its day with priority framing.
test("injectRaceFromCalendar — A/B/C races on the calendar", async () => {
  const { injectRaceFromCalendar } = await import("@/lib/training-plans/generate");
  const dates = ["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18"];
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
  let seq = 0;
  const race = (over: Record<string, unknown>) => ({
    raceId: `r${(seq += 1)}`,
    status: "planned",
    raceDate: "2026-06-16",
    priority: "A",
    distance: 21.1,
    distanceUnit: "km",
    elevationGain: null,
    elevationUnit: null,
    targetTimeMinutes: 105,
    targetSurface: "pavement",
    ...over,
  });

  const out = injectRaceFromCalendar(base, [
    race({ priority: "A", raceDate: "2026-06-16" }),
    race({ priority: "B", raceDate: "2026-06-18", distance: 10, targetTimeMinutes: 42 }),
    race({ priority: "C", raceDate: "2026-07-01" }), // outside the window
  ] as never);
  assert.equal(out.find((w) => w.date === "2026-06-16")?.workoutType, "race");
  assert.match(out.find((w) => w.date === "2026-06-16")!.description, /RACE DAY/);
  assert.equal(out.find((w) => w.date === "2026-06-18")?.workoutType, "race");
  assert.match(out.find((w) => w.date === "2026-06-18")!.description, /B RACE/);
  assert.equal(out.find((w) => w.date === "2026-06-15")?.workoutType, "easy", "no race that day");

  // Higher priority wins on a shared date.
  const dup = injectRaceFromCalendar(base, [
    race({ priority: "C", raceDate: "2026-06-15" }),
    race({ priority: "A", raceDate: "2026-06-15" }),
  ] as never);
  assert.match(dup.find((w) => w.date === "2026-06-15")!.description, /RACE DAY/, "A beats C");

  // Completed races and empty lists are no-ops.
  assert.equal(
    injectRaceFromCalendar(base, [race({ status: "completed", raceDate: "2026-06-16" })] as never).find((w) => w.date === "2026-06-16")?.workoutType,
    "easy",
  );
  assert.deepEqual(injectRaceFromCalendar(base, []), base);
});

test("applyRaceCalendarLevers — B/C races replace quality without re-anchoring", async () => {
  const { applyRaceCalendarLevers, injectRaceFromCalendar } = await import(
    "@/lib/training-plans/generate"
  );
  const dates = [
    "2026-06-15",
    "2026-06-16",
    "2026-06-17",
    "2026-06-18",
    "2026-06-19",
    "2026-06-20",
  ];
  const base = dates.map((date, i) => ({
    date,
    description: i === 1 ? "Threshold session." : "Easy run.",
    workoutType: i === 1 ? "threshold" : "easy",
    plannedDistanceKm: i === 1 ? 12 : 8,
    plannedDurationMin: i === 1 ? 70 : 45,
    targetPaceMinSPerKm: 360,
    targetPaceMaxSPerKm: 390,
    targetHrZone: i === 1 ? 4 : 2,
    targetElevationGainM: null,
    structure: [],
    coachRationale: "base",
  }));
  const bRace = {
    raceId: "b-race",
    status: "planned",
    raceDate: "2026-06-19",
    priority: "B",
    distance: 10,
    distanceUnit: "km",
    elevationGain: null,
    elevationUnit: null,
    targetTimeMinutes: 42,
    targetSurface: "pavement",
  };

  const withRace = injectRaceFromCalendar(base, [bRace] as never);
  const out = applyRaceCalendarLevers(withRace, [bRace] as never);
  assert.equal(out.find((w) => w.date === "2026-06-19")?.workoutType, "race");
  assert.equal(out.find((w) => w.date === "2026-06-16")?.workoutType, "easy");
  assert.match(
    out.find((w) => w.date === "2026-06-16")?.description ?? "",
    /replaces this week's quality session/i,
  );
  assert.match(
    out.find((w) => w.date === "2026-06-18")?.description ?? "",
    /light day around a B-priority race/i,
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

// Migration 028 must seed the race calendar from the existing single-race config,
// and re-running it (the runner is ledger-less) must not duplicate.
test("backfill 028 — idempotent seed of the anchor race from config", async () => {
  const { pool } = await import("@/lib/db");
  const { getRacesByUserId } = await import("@/lib/dashboard/user-settings");
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const sql = readFileSync(
    join(root, "migrations", "028_backfill_races_from_config.sql"),
    "utf8",
  );
  // Realistic start: migrations ran on an empty DB, the seed added only the
  // config — so test-user has a race config but no races row yet.
  await pool.query(`DELETE FROM races WHERE user_id = 'test-user'`);
  await pool.query(
    `UPDATE training_configurations SET anchor_race_id = NULL WHERE user_id = 'test-user'`,
  );

  await pool.query(sql);
  let races = await getRacesByUserId("test-user");
  assert.equal(races.length, 1, "one anchor A-row backfilled");
  assert.equal(races[0].priority, "A");
  assert.equal(races[0].distance, 55);
  assert.equal(races[0].status, "planned"); // race_date = today+120 → future
  const linked = await pool.query<{ anchor_race_id: string | null }>(
    `SELECT anchor_race_id FROM training_configurations WHERE user_id = 'test-user'`,
  );
  assert.equal(linked.rows[0].anchor_race_id, races[0].raceId, "anchor linked");

  // Re-apply → still exactly one (deterministic md5 id + NOT EXISTS guard).
  await pool.query(sql);
  races = await getRacesByUserId("test-user");
  assert.equal(races.length, 1, "re-apply does not duplicate");
});

// The anchor is the nearest planned future A-race; CRUD re-promotes it, and with
// no future A the config falls to general. Exercises recomputeAnchor's real SQL.
test("recomputeAnchor — nearest planned A anchors; re-anchor + general fallback", async () => {
  const { pool } = await import("@/lib/db");
  const {
    createRace,
    deleteRace,
    recomputeAnchor,
    markPassedRacesCompleted,
    getTrainingConfigurationByUserId,
    getRacesByUserId,
    getUserTimezone,
  } = await import("@/lib/dashboard/user-settings");
  const { todayInTimeZone } = await import("@/lib/time");
  const uid = "test-user";
  await pool.query(`DELETE FROM races WHERE user_id = $1`, [uid]);
  const today = todayInTimeZone(await getUserTimezone(uid));

  const { race: aFar } = await createRace(uid, {
    raceDate: addUTC(today, 120),
    priority: "A",
    distance: 42.2,
    distanceUnit: "km",
  });
  const { race: aNear } = await createRace(uid, {
    raceDate: addUTC(today, 60),
    priority: "A",
    distance: 21.1,
    distanceUnit: "km",
    targetTimeMinutes: 105,
    ambition: "personal_best",
  });
  await createRace(uid, { raceDate: addUTC(today, 20), priority: "B", distance: 10 });
  await createRace(uid, { raceDate: addUTC(today, 10), priority: "C", distance: 5 });

  // createRace recomputed each time → nearest future A (aNear, +60) is the anchor.
  let cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.anchorRaceId, aNear.raceId, "nearest future A is the anchor");
  assert.equal(cfg?.goalType, "race");
  assert.equal(cfg?.raceDate, aNear.raceDate);
  assert.equal(cfg?.targetRaceTimeMinutes, 105);
  assert.equal(cfg?.raceAmbition, "personal_best");

  // Delete the near A → re-anchor to the far A.
  await deleteRace(aNear.raceId, uid);
  cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.anchorRaceId, aFar.raceId, "re-anchored to next A after delete");
  assert.equal(cfg?.raceDate, aFar.raceDate);

  // Far A passes (move to the past), mark passed, recompute → no future A → general.
  await pool.query(`UPDATE races SET race_date = $2 WHERE race_id = $1`, [
    aFar.raceId,
    addUTC(today, -1),
  ]);
  await markPassedRacesCompleted(uid, today);
  await recomputeAnchor(uid);
  cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.goalType, "general", "no future A → general");
  assert.equal(cfg?.anchorRaceId, null);
  assert.equal(cfg?.raceDate, null);
  const races = await getRacesByUserId(uid);
  assert.equal(
    races.find((r) => r.raceId === aFar.raceId)?.status,
    "completed",
    "passed A moved to completed",
  );
  assert.ok(races.length >= 1, "races remain for the cascade test");
});

// Regression: a survey race user who later adds a B/C race must NOT be flipped
// to general (the survey race is seeded as an A-row, so it stays the anchor).
test("survey race survives adding a B/C race", async () => {
  const { pool } = await import("@/lib/db");
  const {
    upsertSurveyRace,
    createRace,
    getTrainingConfigurationByUserId,
    getUserTimezone,
  } = await import("@/lib/dashboard/user-settings");
  const { todayInTimeZone } = await import("@/lib/time");
  const uid = "test-user";
  await pool.query(`DELETE FROM races WHERE user_id = $1`, [uid]);
  const today = todayInTimeZone(await getUserTimezone(uid));

  // Simulate the onboarding survey seeding a future A-race.
  await upsertSurveyRace(uid, {
    raceDate: addUTC(today, 90),
    distanceKm: 42.2,
    elevationGainM: 200,
    targetSurface: "pavement",
    targetTimeMinutes: 210,
    ambition: "finish_strong",
  });
  let cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.goalType, "race", "survey race anchors the config");
  const anchorId = cfg?.anchorRaceId;
  assert.ok(anchorId, "anchor set from survey race");

  // Add a sooner C race — the bug was this flipping the user to general.
  await createRace(uid, { raceDate: addUTC(today, 14), priority: "C", distance: 5 });
  cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.goalType, "race", "still a race goal after adding a C race");
  assert.equal(cfg?.anchorRaceId, anchorId, "anchor still the survey A-race");

  // Re-running the survey as general clears the survey race.
  const { clearSurveyRace } = await import("@/lib/dashboard/user-settings");
  await clearSurveyRace(uid);
  cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.goalType, "general", "general after the survey race is cleared");
});

// The race-calendar planning contract (pure) the coaching sprint will consume.
test("computeRaceCalendarPlanning — anchor, block, in-block races, conflicts", async () => {
  const { computeRaceCalendarPlanning } = await import(
    "@/lib/training-plans/race-calendar"
  );
  const today = "2026-06-15"; // a Monday → mondayOf(today) === today
  let seq = 0;
  const mk = (over: Record<string, unknown>) => ({
    raceId: `r${(seq += 1)}`,
    userId: "u",
    name: null,
    raceDate: today,
    priority: "A",
    distance: null,
    distanceUnit: null,
    elevationGain: null,
    elevationUnit: null,
    targetSurface: null,
    targetTimeMinutes: null,
    ambition: null,
    notes: null,
    status: "planned",
    completedAt: null,
    resultTimeMinutes: null,
    resultDistance: null,
    ...over,
  });

  // No A-race → no anchor, no block, but upcoming still lists planned forward.
  const noA = computeRaceCalendarPlanning(
    [mk({ priority: "B", raceDate: addUTC(today, 14) }), mk({ priority: "C", raceDate: addUTC(today, 7) })] as never,
    today,
  );
  assert.equal(noA.anchorRace, null);
  assert.equal(noA.currentBlock, null);
  assert.equal(noA.upcomingRaces.length, 2);
  assert.equal(noA.upcomingRaces[0].raceDate, addUTC(today, 7), "sorted soonest first");

  // Anchor + in-block B/C + a later A + a taper-edge B. The anchor is a marathon
  // → 3-week (21-day) taper window, so the -21/-22 boundary holds.
  const anchor = mk({ priority: "A", raceDate: addUTC(today, 90), distance: 42.2, distanceUnit: "km" });
  const bMid = mk({ priority: "B", raceDate: addUTC(today, 14) });
  const cEarly = mk({ priority: "C", raceDate: addUTC(today, 7) });
  const bTaper = mk({ priority: "B", raceDate: addUTC(today, 69) }); // anchor - 21d
  const bJustOut = mk({ priority: "B", raceDate: addUTC(today, 68) }); // anchor - 22d
  const aLater = mk({ priority: "A", raceDate: addUTC(today, 120) });
  const past = mk({ priority: "C", raceDate: addUTC(today, -10), status: "completed" });

  const r = computeRaceCalendarPlanning(
    [anchor, bMid, cEarly, bTaper, bJustOut, aLater, past] as never,
    today,
  );
  assert.equal(r.anchorRace?.raceId, anchor.raceId, "nearest planned A is the anchor");
  assert.equal(r.currentBlock?.startDate, today, "block starts mondayOf(today)");
  assert.equal(r.currentBlock?.endDate, anchor.raceDate, "block ends on the anchor");

  const inIds = r.racesInBlock.map((x) => x.race.raceId).sort();
  assert.deepEqual(
    inIds,
    [bMid.raceId, cEarly.raceId, bTaper.raceId, bJustOut.raceId].sort(),
    "in-block = non-anchor races within [start,end]; later A excluded",
  );
  const find = (id: string) => r.racesInBlock.find((x) => x.race.raceId === id);
  assert.equal(find(bMid.raceId)?.daysFromAnchor, -76, "signed offset before anchor");
  assert.equal(find(bTaper.raceId)?.isInTaper, true, "exactly TAPER_WEEKS*7 before → in taper");
  assert.equal(find(bJustOut.raceId)?.isInTaper, false, "one day earlier → out of taper");
  assert.equal(find(cEarly.raceId)?.isInTaper, false);
  assert.equal(find(bMid.raceId)?.prep.injectType, "hard");
  assert.equal(find(cEarly.raceId)?.prep.injectType, "none");
  assert.equal(r.conflictingAnchors.length, 0, "a later A is a separate block, not a conflict");
  assert.ok(r.upcomingRaces.some((x) => x.raceId === aLater.raceId), "later A still in upcoming");
  assert.ok(!r.upcomingRaces.some((x) => x.raceId === past.raceId), "past/completed not upcoming");

  // Two A-races on the same day → the other is a conflicting anchor.
  const aSame = mk({ priority: "A", raceDate: addUTC(today, 90) });
  const conflict = computeRaceCalendarPlanning([anchor, aSame] as never, today);
  assert.equal(conflict.conflictingAnchors.length, 1, "same-window second A surfaced");
});

// Distance × surface → methodology routing (pure). The headline correctness of
// Phase 1: a 5K road runner is no longer coached from Koop.
test("selectMethodology — distance × surface routing", async () => {
  const { selectMethodology, methodologyFromTraining } = await import(
    "@/lib/training-plans/methodology"
  );
  const road = (distanceKm: number) =>
    selectMethodology({ distanceKm, surface: "pavement", isRace: true, gainPerKm: null });

  assert.equal(road(5).bookKey, "pfitzingerFRR", "5K road → FRR");
  assert.equal(road(10).bookKey, "pfitzingerFRR", "10K road → FRR");
  assert.equal(road(16).bookKey, "pfitzingerFRR", "15K road → FRR");
  assert.equal(road(21.1).bookKey, "pfitzingerFRR", "half road → FRR");
  assert.equal(road(42.2).bookKey, "pfitzingerAM", "marathon road → AM");
  assert.equal(road(60).bookKey, "koop", "road ultra → Koop");
  assert.deepEqual(road(60).vectorStoreKeys, ["koop"]);
  assert.equal(road(60).trailOverlay, 0, "road ultra has no trail overlay");

  // Distance-specific taper length (Phase 2).
  assert.equal(road(5).taperWeeks, 2, "5K taper 2 wks");
  assert.equal(road(21.1).taperWeeks, 2, "half taper 2 wks");
  assert.equal(road(42.2).taperWeeks, 3, "marathon taper 3 wks");
  assert.equal(road(60).taperWeeks, 4, "road ultra taper 4 wks");

  // Trail ≥50 → full Koop; <50 → blend (road book + Koop), overlay by surface+vert.
  const trailUltra = selectMethodology({ distanceKm: 50, surface: "technical_trail", isRace: true, gainPerKm: 40 });
  assert.equal(trailUltra.bookKey, "koop");
  assert.equal(trailUltra.trailOverlay, 1);

  const trailHalfRunnable = selectMethodology({ distanceKm: 21.1, surface: "runnable_trail", isRace: true, gainPerKm: 8 });
  assert.equal(trailHalfRunnable.bookKey, "pfitzingerFRR", "trail half base = FRR");
  assert.deepEqual(trailHalfRunnable.vectorStoreKeys, ["pfitzingerFRR", "koop"], "blend queries both");
  assert.equal(trailHalfRunnable.surfaceMode, "trail-blend");
  assert.equal(trailHalfRunnable.trailOverlay, 0.3, "runnable + low vert = light overlay");

  const trailHalfTechnical = selectMethodology({ distanceKm: 21.1, surface: "technical_trail", isRace: true, gainPerKm: 71 });
  assert.equal(trailHalfTechnical.trailOverlay, 0.7, "technical + steep = capped heavy overlay");

  // Totality: null distance and null surface never throw.
  assert.equal(
    selectMethodology({ distanceKm: null, surface: null, isRace: false, gainPerKm: null }).bookKey,
    "pfitzingerFRR",
    "no distance → balanced road default",
  );
  assert.equal(
    selectMethodology({ distanceKm: 10, surface: null, isRace: true, gainPerKm: null }).bookKey,
    "pfitzingerFRR",
    "null surface treated as road",
  );

  // Adapter derives distance (mi→km) + gainPerKm from a config.
  const m = methodologyFromTraining({
    targetDistance: 26.2,
    targetDistanceUnit: "mi",
    targetSurface: "pavement",
    raceDate: "2026-12-01",
    targetElevationGain: null,
    targetElevationUnit: null,
    priorityRaceDistanceKm: null,
  } as never);
  assert.equal(m.bookKey, "pfitzingerAM", "26.2 mi ≈ 42.2 km → marathon (AM)");
});

test("resolveVectorStore — missing methodology stores fail closed", async () => {
  const { resolveVectorStore } = await import("@/lib/openai/config");
  const models = { macro: "m", window: "m", feedback: "m", coach: "m" };
  // Road books must be explicitly provisioned; they cannot fall back to Koop.
  const cfg = {
    apiKey: "k",
    trainingPlanModel: "m",
    models,
    bookVectorStoreId: "vs_legacy_koop",
    bookVectorStores: {
      koop: "vs_legacy_koop",
      pfitzingerAM: null,
      pfitzingerFRR: null,
    },
  };
  assert.throws(
    () => resolveVectorStore(cfg, ["pfitzingerFRR", "koop"]),
    /OPENAI_VS_PFITZINGER_FRR/,
    "unprovisioned FRR fails instead of using Koop",
  );
  // Once provisioned, the dedicated store is used and deduped.
  const cfg2 = { ...cfg, bookVectorStores: { ...cfg.bookVectorStores, pfitzingerFRR: "vs_frr" } };
  assert.deepEqual(resolveVectorStore(cfg2, ["pfitzingerFRR", "koop"]), ["vs_frr", "vs_legacy_koop"]);
  assert.deepEqual(resolveVectorStore(cfg2, ["pfitzingerFRR", "pfitzingerFRR"]), ["vs_frr"]);
  // No store for a requested methodology → explicit config error.
  const cfg3 = { ...cfg, bookVectorStoreId: null, bookVectorStores: { koop: null, pfitzingerAM: null, pfitzingerFRR: null } };
  assert.throws(() => resolveVectorStore(cfg3, ["koop"]), /OPENAI_VS_KOOP/);
});

test("per-surface model config — shared default + overrides", async () => {
  const { getOpenAIConfig } = await import("@/lib/openai/config");
  const KEYS = [
    "OPENAI_API_KEY",
    "OPENAI_TRAINING_PLAN_MODEL",
    "OPENAI_MODEL_MACRO",
    "OPENAI_MODEL_WINDOW",
    "OPENAI_MODEL_FEEDBACK",
    "OPENAI_MODEL_COACH",
  ];
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  try {
    for (const k of KEYS) delete process.env[k];
    process.env.OPENAI_API_KEY = "x";

    // No model envs → every surface gets the built-in default.
    const c1 = getOpenAIConfig();
    assert.ok(c1, "config present when OPENAI_API_KEY set");
    assert.equal(c1.models.macro, "gpt-5.4-mini");
    assert.equal(c1.models.window, "gpt-5.4-mini");
    assert.equal(c1.models.coach, "gpt-5.4-mini");

    // Shared override applies to all surfaces.
    process.env.OPENAI_TRAINING_PLAN_MODEL = "shared";
    const c2 = getOpenAIConfig();
    assert.ok(c2);
    assert.equal(c2.models.macro, "shared");
    assert.equal(c2.models.feedback, "shared");

    // A per-surface override beats the shared one, others stay shared.
    process.env.OPENAI_MODEL_WINDOW = "big";
    const c3 = getOpenAIConfig();
    assert.ok(c3);
    assert.equal(c3.models.window, "big", "window upgraded");
    assert.equal(c3.models.macro, "shared", "macro still shared");
    assert.equal(c3.trainingPlanModel, "shared", "back-compat field = base");
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

// The taper length now flows from the methodology into the deterministic ramp.
test("applyVolumeRamp — methodology taper length changes the ramp", async () => {
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const t = {
    raceDate: "2026-12-01",
    targetDistance: 42.2,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: null,
    raceAmbition: "finish_strong",
  } as unknown as TrainingConfiguration;

  const r2 = applyVolumeRamp(weeks as never, t, 50, 2);
  const r3 = applyVolumeRamp(weeks as never, t, 50, 3);
  const n = 16;
  // 3rd-from-last week: at peak under a 2-week taper, already easing under 3.
  assert.ok(
    (r3[n - 3].targetKm ?? 0) < (r2[n - 3].targetKm ?? 0),
    "a longer taper reduces the antepenultimate week",
  );
  // Race week is well below peak in both.
  const peak2 = Math.max(...r2.map((w) => w.targetKm ?? 0));
  assert.ok((r2[n - 1].targetKm ?? 0) < peak2 * 0.6, "race week is well below peak");
});

test("safe-start volume ramp — personal best begins at current weekly volume", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const { applyPhaseStrategy } = await import("@/lib/training-plans/phase-backbone");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const half = {
    raceDate: "2026-05-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "pavement",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "personal_best",
  } as unknown as TrainingConfiguration;

  const backbone = selectVolumeBackbone(half, 50, weeks.length, 2);
  assert.equal(backbone?.scheduleKey, "frr-half-31-47");
  assert.equal(backbone?.volumeRuleVersion, "book-backbone-v3-koop-high-base");

  const ramped = applyVolumeRamp(weeks as never, half, 50, 2, backbone);
  assert.equal(ramped[0].targetKm, 50, "week 1 is the current base, not a PB bump");
  assert.ok((ramped[1].targetKm ?? 0) <= 55, "week 2 is at most one safe ramp step");
  assert.ok(
    Math.max(...ramped.map((w) => w.targetKm ?? 0)) > 50,
    "ambition still affects the later build",
  );

  const phased = applyPhaseStrategy({
    weeks: ramped,
    training: { ...half, availableDays: ["Mon", "Tue", "Wed", "Thu", "Sat"] } as never,
    methodology: methodologyFromTraining(half as never),
    volumeBackbone: backbone,
    currentWeeklyKm: 50,
    availabilityStatus: "feasible",
  });
  assert.equal(phased.weeks[0].targetKm, 49, "tempo/PB shaping can hold volume below the envelope");
  assert.ok((phased.weeks[1].targetKm ?? 0) <= 55, "phase shaping preserves safe progression");
  assert.equal(phased.strategy.mode, "long_horizon_performance");
  assert.equal(phased.strategy.audit.raceBuildWeeks, 12);
  assert.equal(phased.strategy.audit.rollingPrepWeeks, 4);
});

test("phase strategy — long-horizon ultra PB uses rolling prep before race build", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp, applyVertRamp, applyDurationTargets } = await import("@/lib/training-plans/generate-macro");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const { applyPhaseStrategy } = await import("@/lib/training-plans/phase-backbone");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 20 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i >= 16 ? "taper" : i > 0 && i % 4 === 3 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const ultra = {
    raceDate: "2026-06-01",
    targetDistance: 50,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    targetElevationGain: 2000,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 50,
    raceAmbition: "personal_best",
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  } as unknown as TrainingConfiguration;
  const backbone = selectVolumeBackbone(ultra, 70, weeks.length, 4);
  const methodology = methodologyFromTraining(ultra);
  const ramped = applyDurationTargets(
    applyVertRamp(applyVolumeRamp(weeks as never, ultra, 70, 4, backbone), ultra),
    ultra,
    390,
    backbone,
  );
  const phased = applyPhaseStrategy({
    weeks: ramped,
    training: ultra,
    methodology,
    volumeBackbone: backbone,
    currentWeeklyKm: 70,
    availabilityStatus: "feasible",
  });
  const keys = phased.weeks.map((w) => w.trainingPhaseKey);
  assert.equal(phased.strategy.mode, "long_horizon_performance");
  assert.equal(phased.strategy.audit.raceBuildWeeks, 16);
  assert.equal(phased.strategy.audit.rollingPrepWeeks, 4);
  assert.equal(phased.strategy.audit.handoffWeek, 5);
  assert.ok(keys.includes("speed_economy"));
  assert.ok(keys.includes("tempo_durability"));
  assert.ok(keys.includes("steady_endurance"));
  assert.ok(keys.includes("race_specific"));
  assert.deepEqual(
    keys.slice(-4),
    ["taper", "taper", "taper", "taper"],
    "the Koop race build includes the taper rather than appending extra weeks",
  );
  assert.equal(
    [...keys].reverse().find((k) => k !== "taper" && k !== "recovery"),
    "race_specific",
    "final non-taper phase is race-specific",
  );
  const peakWeek = phased.weeks.reduce((best, w) =>
    (w.targetDurationMin ?? 0) > (best.targetDurationMin ?? 0) ? w : best,
  );
  assert.ok(
    ["steady_endurance", "race_specific"].includes(peakWeek.trainingPhaseKey ?? ""),
    "time-first peak lands in endurance/race-specific work, not speed",
  );
  const raceSpecificPeak = Math.max(
    ...phased.weeks
      .filter((w) => w.trainingPhaseKey === "race_specific")
      .map((w) => w.targetDurationMin ?? 0),
  );
  assert.ok(
    raceSpecificPeak >= (peakWeek.targetDurationMin ?? 0) * 0.95,
    "race-specific phase stays near the peak time-on-feet",
  );

  const finish = applyPhaseStrategy({
    weeks: ramped,
    training: { ...ultra, raceAmbition: "finish" } as never,
    methodology,
    volumeBackbone: backbone,
    currentWeeklyKm: 70,
    availabilityStatus: "feasible",
  });
  assert.equal(finish.strategy.mode, "conservative_progression");
  assert.ok(!finish.weeks.some((w) => w.trainingPhaseKey === "speed_economy"));

  const constrained = applyPhaseStrategy({
    weeks: ramped,
    training: ultra,
    methodology,
    volumeBackbone: backbone,
    currentWeeklyKm: 70,
    availabilityStatus: "constrained",
  });
  assert.equal(constrained.strategy.mode, "conservative_progression");
});

test("phase strategy — road marathon PB handoff uses final 18-week build", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const { applyPhaseStrategy } = await import("@/lib/training-plans/phase-backbone");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 50 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i >= 47 ? "taper" : i > 0 && i % 4 === 3 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const marathon = {
    goalType: "race",
    raceDate: "2026-12-20",
    targetDistance: 42.2,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: 42.2,
    targetSurface: "pavement",
    raceAmbition: "personal_best",
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  } as unknown as TrainingConfiguration;
  const backbone = selectVolumeBackbone(marathon, 130, weeks.length, 3);
  assert.equal(backbone?.durationWeeks, 18);
  const ramped = applyVolumeRamp(weeks as never, marathon, 130, 3, backbone);
  const phased = applyPhaseStrategy({
    weeks: ramped,
    training: marathon,
    methodology: methodologyFromTraining(marathon),
    volumeBackbone: backbone,
    currentWeeklyKm: 130,
    availabilityStatus: "feasible",
  });
  const keys = phased.weeks.map((w) => w.trainingPhaseKey);
  assert.equal(phased.strategy.mode, "long_horizon_performance");
  assert.equal(phased.strategy.audit.raceBuildWeeks, 18);
  assert.equal(phased.strategy.audit.rollingPrepWeeks, 32);
  assert.equal(phased.strategy.audit.handoffWeek, 33);
  assert.deepEqual(keys.slice(-3), ["taper", "taper", "taper"]);
  assert.equal(
    [...keys].reverse().find((k) => k !== "taper" && k !== "recovery"),
    "marathon_specific",
    "final non-taper marathon phase is marathon-specific",
  );
});

test("phase strategy — 100M PB handoff uses final 20-week Koop build", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp, applyDurationTargets } = await import("@/lib/training-plans/generate-macro");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const { applyPhaseStrategy } = await import("@/lib/training-plans/phase-backbone");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 50 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i >= 46 ? "taper" : i > 0 && i % 4 === 3 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetDurationMin: null,
    longRunDurationMin: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const hundredMile = {
    goalType: "race",
    raceDate: "2026-12-20",
    targetDistance: 100,
    targetDistanceUnit: "mi",
    priorityRaceDistanceKm: 160.9,
    targetSurface: "technical_trail",
    targetElevationGain: 5000,
    targetElevationUnit: "m",
    raceAmbition: "personal_best",
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  } as unknown as TrainingConfiguration;
  const backbone = selectVolumeBackbone(hundredMile, 120, weeks.length, 4, 720);
  assert.equal(backbone?.durationWeeks, 20);
  const ramped = applyDurationTargets(
    applyVolumeRamp(weeks as never, hundredMile, 120, 4, backbone),
    hundredMile,
    390,
    backbone,
  );
  const phased = applyPhaseStrategy({
    weeks: ramped,
    training: hundredMile,
    methodology: methodologyFromTraining(hundredMile),
    volumeBackbone: backbone,
    currentWeeklyKm: 120,
    availabilityStatus: "feasible",
  });
  const keys = phased.weeks.map((w) => w.trainingPhaseKey);
  assert.equal(phased.strategy.mode, "long_horizon_performance");
  assert.equal(phased.strategy.audit.raceBuildWeeks, 20);
  assert.equal(phased.strategy.audit.rollingPrepWeeks, 30);
  assert.equal(phased.strategy.audit.handoffWeek, 31);
  assert.deepEqual(keys.slice(-4), ["taper", "taper", "taper", "taper"]);
  assert.equal(
    [...keys].reverse().find((k) => k !== "taper" && k !== "recovery"),
    "race_specific",
    "final non-taper 100M phase is race-specific",
  );
});

test("phase strategy — no-race 5K PB gets a rolling performance build", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const { applyPhaseStrategy, phaseAllowsMultipleQuality } = await import(
    "@/lib/training-plans/phase-backbone"
  );
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i > 0 && i % 4 === 3 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const noRace5k = {
    goalType: "general",
    raceDate: null,
    priorityRaceDistanceKm: 5,
    targetSurface: "pavement",
    raceAmbition: "personal_best",
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Sat"],
  } as unknown as TrainingConfiguration;
  const backbone = selectVolumeBackbone(noRace5k, 45, weeks.length, 2);
  const ramped = applyVolumeRamp(weeks as never, noRace5k, 45, 2, backbone);
  const phased = applyPhaseStrategy({
    weeks: ramped,
    training: noRace5k,
    methodology: methodologyFromTraining(noRace5k),
    volumeBackbone: backbone,
    currentWeeklyKm: 45,
    availabilityStatus: "feasible",
  });
  const keys = phased.weeks.map((w) => w.trainingPhaseKey);
  assert.equal(phased.strategy.mode, "rolling_performance");
  assert.ok(keys.includes("speed_economy"));
  assert.ok(keys.includes("tempo_durability"));
  assert.ok(keys.includes("steady_endurance"));
  assert.ok(keys.includes("sharpening"));
  assert.ok(!keys.includes("taper"), "no-date PB builds do not taper");
  assert.ok(!keys.includes("base_foundation"), "no-date PB is not foundation-only");
  assert.equal(
    phaseAllowsMultipleQuality({
      strategyMode: phased.strategy.mode,
      trainingPhaseKey: "speed_economy",
      raceAmbition: "personal_best",
      availableDays: 5,
    }),
    true,
    "rolling PB can use a second quality touch when the existing gates pass",
  );
});

test("phase strategy — dated 5K PB still uses race periodization and taper", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const { applyPhaseStrategy } = await import("@/lib/training-plans/phase-backbone");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 12 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i >= 10 ? "taper" : i > 0 && i % 4 === 3 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const dated5k = {
    goalType: "race",
    raceDate: "2026-03-28",
    targetDistance: 5,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: 5,
    targetSurface: "pavement",
    raceAmbition: "personal_best",
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Sat"],
  } as unknown as TrainingConfiguration;
  const backbone = selectVolumeBackbone(dated5k, 45, weeks.length, 2);
  const ramped = applyVolumeRamp(weeks as never, dated5k, 45, 2, backbone);
  const phased = applyPhaseStrategy({
    weeks: ramped,
    training: dated5k,
    methodology: methodologyFromTraining(dated5k),
    volumeBackbone: backbone,
    currentWeeklyKm: 45,
    availabilityStatus: "feasible",
  });
  const keys = phased.weeks.map((w) => w.trainingPhaseKey);
  assert.equal(phased.strategy.mode, "performance_periodized");
  assert.ok(keys.includes("taper"));
});

test("phase strategy — no-race PB with low availability falls back to performance base", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const { applyPhaseStrategy } = await import("@/lib/training-plans/phase-backbone");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i > 0 && i % 4 === 3 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const lowAvailability = {
    goalType: "general",
    raceDate: null,
    priorityRaceDistanceKm: 5,
    targetSurface: "pavement",
    raceAmbition: "personal_best",
    availableDays: ["Mon", "Wed", "Sat"],
  } as unknown as TrainingConfiguration;
  const backbone = selectVolumeBackbone(lowAvailability, 35, weeks.length, 2);
  const ramped = applyVolumeRamp(weeks as never, lowAvailability, 35, 2, backbone);
  const phased = applyPhaseStrategy({
    weeks: ramped,
    training: lowAvailability,
    methodology: methodologyFromTraining(lowAvailability),
    volumeBackbone: backbone,
    currentWeeklyKm: 35,
    availabilityStatus: "feasible",
  });
  assert.equal(phased.strategy.mode, "conservative_progression");
  assert.ok(
    phased.weeks.some((w) => w.trainingPhaseKey === "performance_base"),
    "fallback is framed as performance base rather than generic foundation",
  );
  assert.ok(!phased.weeks.some((w) => w.trainingPhaseKey === "speed_economy"));
});

test("volume sanity — confirmed high base uses highest ready book tier", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const half = {
    raceDate: "2026-05-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "finish",
    weeklyVolumeRawKm: 500,
    weeklyVolumeSanityStatus: "capped",
  } as never;

  const backbone = selectVolumeBackbone(half, 250, 16, 2);
  assert.equal(
    backbone?.scheduleKey,
    "frr-half-81-100",
    "confirmed high-base trail half is not forced into the lowest finish tier",
  );
});

test("volume sanity — large self-report/device conflict requires confirmation", async () => {
  const { evaluateWeeklyVolumeSanity } = await import(
    "@/lib/training-plans/volume-sanity"
  );
  const unconfirmed = evaluateWeeklyVolumeSanity({
    weeklyVolumeKm: 500,
    source: "self_reported",
    deviceWeeklyVolumeKm: 50,
    deviceWeeks: 4,
  });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.status, "needs_confirmation");
  assert.match(
    unconfirmed.ok ? "" : unconfirmed.userMessage,
    /unusually high weekly base/i,
  );

  const confirmed = evaluateWeeklyVolumeSanity({
    weeklyVolumeKm: 500,
    source: "self_reported",
    deviceWeeklyVolumeKm: 50,
    deviceWeeks: 4,
    confirmUnusualVolume: true,
  });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.ok ? confirmed.planningWeeklyVolumeKm : null, 250);
  assert.equal(confirmed.ok ? confirmed.status : null, "device_conflict");
});

test("availability feasibility — book-safe day counts and constrained caps", async () => {
  const {
    capBackboneForAvailability,
    evaluateAvailabilityFeasibility,
  } = await import("@/lib/training-plans/availability-feasibility");
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");

  const hundredMile = {
    goalType: "race",
    raceDate: "2026-12-05",
    targetDistance: 100,
    targetDistanceUnit: "mi",
    priorityRaceDistanceKm: 160.9,
    targetSurface: "technical_trail",
    raceAmbition: "finish",
    availableDays: ["Mon", "Wed", "Fri"],
  } as unknown as TrainingConfiguration;
  const impossible = evaluateAvailabilityFeasibility(hundredMile, {
    currentWeeklyKm: 50,
  });
  assert.equal(impossible.status, "infeasible");
  assert.match(impossible.userMessage, /100-mile plan on only 3 running days/i);

  const fiveDayHundred = evaluateAvailabilityFeasibility(
    {
      ...hundredMile,
      availableDays: ["Tue", "Wed", "Fri", "Sat", "Sun"],
    } as never,
    { currentWeeklyKm: 70 },
  );
  assert.notEqual(fiveDayHundred.status, "infeasible", "5 days can still be planned");

  const sevenSelectedHundred = evaluateAvailabilityFeasibility(
    {
      ...hundredMile,
      availableDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    } as never,
    { currentWeeklyKm: 70 },
  );
  assert.equal(
    sevenSelectedHundred.availableRunDays,
    6,
    "selecting all 7 days is treated as 6 effective run days with one rest day",
  );

  const hundredK = {
    goalType: "race",
    raceDate: "2026-12-05",
    targetDistance: 100,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: 100,
    targetSurface: "technical_trail",
    raceAmbition: "finish",
    availableDays: ["Mon", "Wed", "Sat", "Sun"],
  } as unknown as TrainingConfiguration;
  const constrained100k = evaluateAvailabilityFeasibility(hundredK, {
    currentWeeklyKm: 55,
  });
  assert.equal(constrained100k.status, "constrained");
  assert.equal(constrained100k.allowedAmbition, "finish");

  const fiftyK = {
    ...hundredK,
    targetDistance: 50,
    priorityRaceDistanceKm: 50,
  } as never;
  assert.equal(
    evaluateAvailabilityFeasibility(fiftyK, { currentWeeklyKm: 45 }).status,
    "feasible",
    "50K finish can be a normal 4-day build",
  );

  const tenK = {
    goalType: "race",
    raceDate: "2026-10-05",
    targetDistance: 10,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: 10,
    targetSurface: "pavement",
    raceAmbition: "finish_strong",
    availableDays: ["Tue", "Thu", "Sat"],
  } as unknown as TrainingConfiguration;
  assert.equal(
    evaluateAvailabilityFeasibility(tenK, { currentWeeklyKm: 25 }).status,
    "feasible",
    "road 10K stays available to 3-day runners",
  );

  const marathonPb = {
    ...tenK,
    targetDistance: 42.2,
    priorityRaceDistanceKm: 42.2,
    raceAmbition: "personal_best",
  } as never;
  assert.equal(
    evaluateAvailabilityFeasibility(marathonPb, { currentWeeklyKm: 45 }).status,
    "infeasible",
    "marathon PB on 3 days is not accepted",
  );

  const ambitious100k = {
    ...hundredK,
    raceAmbition: "finish_strong",
  } as never;
  const backbone = selectVolumeBackbone(ambitious100k, 55, 20);
  const constrained = evaluateAvailabilityFeasibility(ambitious100k, {
    currentWeeklyKm: 55,
    totalWeeks: 20,
    volumeBackbone: backbone,
  });
  const capped = capBackboneForAvailability(backbone, constrained);
  assert.ok(capped && backbone && capped.peakKm <= backbone.peakKm);
  assert.match(capped?.scheduleKey ?? "", /availability-capped/);
});

test("safe-start volume ramp — partial first week prorates from current base", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp, proratePartialStartWeek } = await import(
    "@/lib/training-plans/generate-macro"
  );
  const base = "2026-06-15";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const half = {
    raceDate: "2026-10-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "pavement",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "personal_best",
  } as never;
  const backbone = selectVolumeBackbone(half, 50, weeks.length, 2);
  const ramped = applyVolumeRamp(weeks as never, half, 50, 2, backbone);
  const prorated = proratePartialStartWeek(ramped, "2026-06-18");

  assert.equal(prorated[0].targetKm, 29, "Thu-Sun is 4/7 of the 50 km base");
  assert.ok(
    (prorated[1].targetKm ?? 0) <= 55,
    "the first full week after a partial start is at most one ramp step",
  );
});

test("safe-start volume ramp — PB can bridge only with enough runway", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const half = {
    raceDate: "2026-10-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "pavement",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "personal_best",
  } as never;

  const shortRunway = selectVolumeBackbone(half, 50, 16, 2);
  assert.equal(
    shortRunway?.scheduleKey,
    "frr-half-31-47",
    "short runway stays in the ready tier",
  );

  const base = "2026-01-05";
  const longWeeks = Array.from({ length: 24 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const longRunway = selectVolumeBackbone(half, 50, longWeeks.length, 2);
  assert.equal(longRunway?.scheduleKey, "frr-half-46-63");
  assert.equal(longRunway?.baseBuildRequired, true);

  const ramped = applyVolumeRamp(longWeeks as never, half, 50, 2, longRunway);
  assert.equal(ramped[0].targetKm, 50, "bridging still starts at current base");
  assert.ok(
    Math.max(...ramped.map((w) => w.targetKm ?? 0)) > 76,
    "the higher PB envelope is reached later via progression",
  );
});

test("safe-start volume ramp — unknown current volume uses book entry fallback", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const half = {
    raceDate: "2026-05-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "pavement",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "personal_best",
  } as never;

  const backbone = selectVolumeBackbone(half, null, weeks.length, 2);
  const ramped = applyVolumeRamp(weeks as never, half, null, 2, backbone);
  assert.equal(ramped[0].targetKm, backbone?.prerequisiteKm);
});

test("safe-start volume ramp — recent long run caps first long run", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const half = {
    raceDate: "2026-05-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "pavement",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "personal_best",
  } as never;

  const backbone = selectVolumeBackbone(half, 50, weeks.length, 2);
  const ramped = applyVolumeRamp(weeks as never, half, 50, 2, backbone, 10);
  assert.equal(ramped[0].targetKm, 50);
  assert.ok((ramped[0].longRunKm ?? 0) <= 11, "week 1 long run respects recent long-run readiness");
});

test("safe-start volume ramp — recovery dips do not reset the build high-watermark", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 12 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i === 2 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const half = {
    raceDate: "2026-05-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "pavement",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "personal_best",
  } as never;

  const backbone = selectVolumeBackbone(half, 50, weeks.length, 2);
  const ramped = applyVolumeRamp(weeks as never, half, 50, 2, backbone);
  assert.equal(ramped[0].targetKm, 50);
  assert.ok((ramped[2].targetKm ?? 0) < (ramped[1].targetKm ?? 0), "labelled recovery dips");
  assert.ok(
    (ramped[3].targetKm ?? 0) <= Math.round(50 * Math.pow(1.1, 3)),
    "the post-recovery return stays inside the original safe build curve",
  );
});

test("book backbone — trail half uses FRR half tier, not marathon mileage", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const trailHalf = {
    raceDate: "2026-05-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    targetElevationGain: 800,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "personal_best",
  } as never;

  const backbone = selectVolumeBackbone(trailHalf, 50, weeks.length, 2);
  assert.equal(backbone?.methodologyKey, "pfitzingerFRR+koop-terrain");
  assert.equal(backbone?.scheduleKey, "frr-half-31-47");

  const ramped = applyVolumeRamp(weeks as never, trailHalf, 50, 2, backbone);
  const peak = Math.max(...ramped.map((w) => w.targetKm ?? 0));
  assert.ok(peak < 89, `trail half should not inherit marathon mileage; got ${peak}`);
});

test("time-first macro targets — Koop ultra makes hours explicit", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyDurationTargets, applyVolumeRamp } = await import(
    "@/lib/training-plans/generate-macro"
  );
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const ultra = {
    raceDate: "2026-05-01",
    targetDistance: 50,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    targetElevationGain: 2500,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 50,
    raceAmbition: "finish_strong",
  } as never;

  const backbone = selectVolumeBackbone(ultra, 48, weeks.length, 4);
  assert.equal(backbone?.bookKey, "koop");
  assert.equal(backbone?.peakDurationMin, 420);
  const ramped = applyVolumeRamp(weeks as never, ultra, 48, 4, backbone);
  const timed = applyDurationTargets(ramped, ultra, 420, backbone);
  const peak = timed.reduce((max, w) => Math.max(max, w.targetDurationMin ?? 0), 0);
  assert.equal(peak, 420, "Koop finish-strong 50K peaks at the explicit 7h tier");
  assert.ok(
    timed.every((w) => w.targetKm != null && w.targetDurationMin != null),
    "Koop weeks keep km while adding time",
  );
});

test("time-first macro targets — high-base Koop PB is not capped at the minimum maximum", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { evaluateAvailabilityFeasibility } = await import(
    "@/lib/training-plans/availability-feasibility"
  );
  const { applyDurationTargets, applyVertRamp, applyVolumeRamp } = await import(
    "@/lib/training-plans/generate-macro"
  );
  const { methodologyFromTraining } = await import("@/lib/training-plans/methodology");
  const { applyPhaseStrategy } = await import("@/lib/training-plans/phase-backbone");
  const base = "2026-06-22";
  const weeks = Array.from({ length: 30 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i >= 26 ? "taper" : i > 0 && i % 4 === 3 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const ultra = {
    raceDate: "2027-01-16",
    targetDistance: 50,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    targetElevationGain: 2500,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 50,
    raceAmbition: "personal_best",
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  } as never;

  const backbone = selectVolumeBackbone(ultra, 120, weeks.length, 4, 720);
  assert.equal(backbone?.bookKey, "koop");
  assert.ok((backbone?.peakDurationMin ?? 0) >= 900, "12h PB runner can build beyond the 8h floor");
  assert.ok((backbone?.peakKm ?? 0) >= 150, "120km base is not collapsed to the old 64km cap");
  const availability = evaluateAvailabilityFeasibility(ultra, {
    currentWeeklyKm: 120,
    currentWeeklyDurationMin: 720,
    totalWeeks: weeks.length,
    volumeBackbone: backbone,
  });
  assert.equal(availability.status, "feasible");

  const ramped = applyDurationTargets(
    applyVertRamp(applyVolumeRamp(weeks as never, ultra, 120, 4, backbone), ultra),
    ultra,
    360,
    backbone,
  );
  assert.equal(ramped[0].targetKm, 120, "week 1 starts from the reported current base");
  assert.equal(ramped[0].targetDurationMin, 720, "week 1 time starts from the reported 12h base");
  const phased = applyPhaseStrategy({
    weeks: ramped,
    training: ultra,
    methodology: methodologyFromTraining(ultra),
    volumeBackbone: backbone,
    currentWeeklyKm: 120,
    availabilityStatus: availability.status,
  });
  assert.ok(
    (phased.weeks[0].targetKm ?? 0) >= 110,
    "speed phase may hold load steady but must not detrain a high-base runner",
  );
  assert.ok(
    Math.max(...phased.weeks.map((w) => w.targetDurationMin ?? 0)) >= 850,
    "peak time stays in the high-base range",
  );
});

test("race horizon — supported far-future races are not truncated at 30 weeks", async () => {
  const { MAX_RACE_WEEKS, racePlanWeeksFromStart } = await import(
    "@/lib/training-plans/generate-macro"
  );
  const aprilRace = racePlanWeeksFromStart("2026-06-22", "2027-04-10");
  assert.equal(aprilRace.ok, true);
  assert.ok(aprilRace.ok && aprilRace.totalWeeks > 30, "April race keeps the full horizon");
  assert.ok(aprilRace.ok && aprilRace.totalWeeks <= MAX_RACE_WEEKS);

  const tooFar = racePlanWeeksFromStart("2026-06-22", "2028-02-05");
  assert.equal(tooFar.ok, false);
  assert.match(tooFar.ok ? "" : tooFar.reason, /78 weeks/i);
});

test("plan milestone — time-first key sessions do not show zero-km targets", async () => {
  const { formatMilestoneKeySession } = await import("@/lib/coach/plan-milestone");
  const line = formatMilestoneKeySession(
    {
      date: "2026-07-02",
      workoutType: "intervals",
      plannedDistanceKm: 0,
      plannedDurationMin: 45,
      targetElevationGainM: 240,
      structure: [
        {
          label: "Rep",
          detail: "hard uphill",
          durationMin: 3,
          durationSec: null,
          effort: "hard",
          rpe: "8-9",
        },
      ],
    } as never,
    "time_vert_first",
  );
  assert.match(line, /45 min/);
  assert.match(line, /RPE 8-9/);
  assert.match(line, /↑240 m/);
  assert.doesNotMatch(line, /0 km/);
});

test("plan milestone — strategy copy is deterministic and runner-friendly", async () => {
  const { formatMilestoneStrategyLines } = await import("@/lib/coach/plan-milestone");
  const lines = formatMilestoneStrategyLines(
    {
      phaseStrategySummary:
        "Performance build: speed and economy -> tempo durability -> endurance -> race-specific -> taper. Sharper weeks hold volume steadier; endurance weeks carry more time-on-feet.",
      phaseStrategyAudit: { mode: "performance_periodized" },
    },
    [
      { trainingPhaseTitle: "Speed and economy" },
      { trainingPhaseTitle: "Speed and economy" },
      { trainingPhaseTitle: "Tempo durability" },
      { trainingPhaseTitle: "Recovery" },
      { trainingPhaseTitle: "Endurance" },
      { trainingPhaseTitle: "Race-specific" },
      { trainingPhaseTitle: "Taper" },
    ] as never,
  );
  const copy = lines.join("\n");
  assert.match(copy, /Long-term plan: Performance build\./);
  assert.match(
    copy,
    /You'll move through speed and economy, tempo durability, endurance, race-specific work, then taper\./,
  );
  assert.match(copy, /Early weeks include faster workouts/);
  assert.doesNotMatch(copy, /Strategy: Performance build:/);
  assert.doesNotMatch(copy, /Sharper/);
});

test("plan milestone — long-horizon PB copy explains rolling prep then race build", async () => {
  const { formatMilestoneStrategyLines } = await import("@/lib/coach/plan-milestone");
  const lines = formatMilestoneStrategyLines(
    {
      phaseStrategySummary:
        "Long-horizon performance build. The first 32 weeks build fitness with rolling performance blocks. The final 18 weeks follow the race build, including taper.",
      phaseStrategyAudit: {
        mode: "long_horizon_performance",
        raceBuildWeeks: 18,
        rollingPrepWeeks: 32,
        handoffWeek: 33,
      },
    },
    [
      { trainingPhaseTitle: "Endurance" },
      { trainingPhaseTitle: "Tempo durability" },
      { trainingPhaseTitle: "Marathon-specific" },
      { trainingPhaseTitle: "Taper" },
    ] as never,
    {
      goalType: "race",
      raceDate: "2026-12-20",
      targetDistance: 42.2,
      targetDistanceUnit: "km",
      targetSurface: "pavement",
      priorityRaceDistanceKm: 42.2,
      raceAmbition: "personal_best",
    } as never,
  );
  const copy = lines.join("\n");
  assert.match(copy, /Training block: Long-horizon marathon PB build\./);
  assert.match(copy, /transition into the race build at 18 weeks out/);
  assert.match(copy, /Your final 18 weeks follow the marathon build, including taper\./);
  assert.match(copy, /fitness-building prep/);
  assert.doesNotMatch(copy, /You'll move through/);
});

test("plan milestone — no-race PB copy is a rolling build, not foundation-only", async () => {
  const { formatMilestoneStrategyLines } = await import("@/lib/coach/plan-milestone");
  const lines = formatMilestoneStrategyLines(
    {
      phaseStrategySummary:
        "Rolling performance build: speed and economy -> tempo durability -> endurance -> sharpening. This builds distance-specific fitness without a final taper; add a race or time-trial date when you want a specific peak.",
      phaseStrategyAudit: { mode: "rolling_performance" },
    },
    [
      { trainingPhaseTitle: "Speed and economy" },
      { trainingPhaseTitle: "Tempo durability" },
      { trainingPhaseTitle: "Endurance" },
      { trainingPhaseTitle: "Sharpening" },
    ] as never,
    {
      goalType: "general",
      raceDate: null,
      priorityRaceDistanceKm: 5,
      raceAmbition: "personal_best",
    } as never,
  );
  const copy = lines.join("\n");
  assert.match(copy, /Training block: Rolling 5K PB build\./);
  assert.match(copy, /You'll rotate through speed and economy, tempo durability, endurance, then sharpening\./);
  assert.match(copy, /Because there's no race date, I won't taper you yet/);
  assert.doesNotMatch(copy, /You'll move through foundation/);
});

test("time-first macro targets — trail half derives time from FRR km + terrain", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyDurationTargets, applyVertRamp, applyVolumeRamp } = await import(
    "@/lib/training-plans/generate-macro"
  );
  const base = "2026-01-05";
  const weeks = Array.from({ length: 16 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const trailHalf = {
    raceDate: "2026-05-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    targetElevationGain: 800,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 21.1,
    raceAmbition: "finish_strong",
  } as never;

  const backbone = selectVolumeBackbone(trailHalf, 50, weeks.length, 2);
  assert.equal(backbone?.methodologyKey, "pfitzingerFRR+koop-terrain");
  const kmRamped = applyVolumeRamp(weeks as never, trailHalf, 50, 2, backbone);
  const vertRamped = applyVertRamp(kmRamped, trailHalf);
  const timed = applyDurationTargets(vertRamped, trailHalf, 360, backbone);
  const firstWithVert = timed.find((w) => (w.targetElevationGainM ?? 0) > 0);
  assert.ok(firstWithVert?.targetDurationMin, "trail blend stores weekly time");
  assert.ok(firstWithVert?.longRunDurationMin, "trail blend stores long-run time");
  assert.ok(
    (firstWithVert?.targetDurationMin ?? 0) >
      (firstWithVert?.targetKm ?? 0) * 6,
    "technical trail + vertical costs more time than road easy pace",
  );
});

test("time-first macro targets — long-run duration is capped at 5 hours", async () => {
  const { MAX_LONG_RUN_DURATION_MIN } = await import(
    "@/lib/training-plans/load-limits"
  );
  const { applyDurationTargets } = await import("@/lib/training-plans/generate-macro");
  const technicalUltra = {
    raceDate: "2027-04-01",
    targetDistance: 100,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    targetElevationGain: 5000,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 100,
    raceAmbition: "personal_best",
  } as never;
  const timed = applyDurationTargets(
    [
      {
        weekNumber: 1,
        startDate: "2026-09-07",
        phase: "peak",
        targetKm: 140,
        longRunKm: 55,
        targetElevationGainM: 5000,
        focus: null,
        coachNote: null,
      },
    ] as never,
    technicalUltra,
    390,
    null,
  );
  assert.equal(timed[0].longRunDurationMin, MAX_LONG_RUN_DURATION_MIN);
  assert.ok(
    (timed[0].targetDurationMin ?? 0) > MAX_LONG_RUN_DURATION_MIN,
    "weekly time can exceed 5h; the single long run cannot",
  );
});

test("time-first window reconcile — low availability scheduled time matches macro envelope", async () => {
  const { reconcileTimeFirstWindowToMacro } = await import(
    "@/lib/training-plans/generate"
  );
  const weekStart = "2026-06-29";
  const workouts = [
    genWO({
      date: weekStart,
      workoutType: "intervals",
      plannedDistanceKm: 6,
      plannedDurationMin: 40,
      targetElevationGainM: 240,
      structure: [
        { label: "Warm-up", detail: "easy", durationMin: 15, durationSec: null },
        { label: "Rep", detail: "hard", durationMin: 15, durationSec: null },
        { label: "Cool-down", detail: "easy", durationMin: 10, durationSec: null },
      ],
    }),
    genWO({
      date: "2026-06-30",
      workoutType: "rest",
      plannedDistanceKm: 0,
      plannedDurationMin: 0,
      structure: [],
    }),
    genWO({
      date: "2026-07-01",
      workoutType: "threshold",
      plannedDistanceKm: 12,
      plannedDurationMin: 80,
      targetElevationGainM: 0,
      structure: [
        { label: "Warm-up", detail: "easy", durationMin: 20, durationSec: null },
        { label: "Tempo", detail: "comfortably hard", durationMin: 40, durationSec: null },
        { label: "Cool-down", detail: "easy", durationMin: 20, durationSec: null },
      ],
    }),
    genWO({
      date: "2026-07-04",
      workoutType: "long",
      plannedDistanceKm: 24,
      plannedDurationMin: 180,
      targetElevationGainM: 800,
      structure: [
        { label: "Long run", detail: "easy on trails", durationMin: 180, durationSec: null },
      ],
    }),
  ] as never;

  const out = reconcileTimeFirstWindowToMacro(workouts, [
    {
      startDate: weekStart,
      targetDurationMin: 490,
      targetKm: 42,
      targetElevationGainM: 2322,
    },
  ]);
  assert.equal(
    out.reduce((sum, w) => sum + (w.plannedDurationMin ?? 0), 0),
    490,
    "scheduled minutes match the macro target",
  );
  assert.equal(
    Math.round(out.reduce((sum, w) => sum + (w.plannedDistanceKm ?? 0), 0) * 10) / 10,
    42,
    "estimated distance remains on the macro envelope",
  );
  assert.equal(
    out.reduce((sum, w) => sum + (w.targetElevationGainM ?? 0), 0),
    2322,
    "daily climb prescriptions add up to the macro climb target",
  );
  const rest = out.find((w) => w.date === "2026-06-30");
  assert.equal(rest?.workoutType, "rest", "unavailable/rest days stay rest");
  assert.equal(rest?.targetElevationGainM, null, "rest days do not carry climb");
  const intervals = out.find((w) => w.workoutType === "intervals");
  assert.equal(
    intervals?.structure.find((s) => s.label === "Rep")?.durationMin,
    15,
    "hard reps are not lengthened to absorb missing weekly time",
  );
  const long = out.find((w) => w.workoutType === "long");
  assert.ok(
    (long?.targetElevationGainM ?? 0) > (intervals?.targetElevationGainM ?? 0),
    "long/endurance work carries most of the climbing",
  );
});

test("time-first window reconcile — long workouts never exceed 5 hours", async () => {
  const { MAX_LONG_RUN_DURATION_MIN } = await import(
    "@/lib/training-plans/load-limits"
  );
  const { reconcileTimeFirstWindowToMacro } = await import(
    "@/lib/training-plans/generate"
  );
  const weekStart = "2026-06-29";
  const workouts = [
    genWO({
      date: weekStart,
      workoutType: "long",
      plannedDistanceKm: 42,
      plannedDurationMin: 330,
      structure: [
        { label: "Long run", detail: "easy trail effort", durationMin: 330, durationSec: null },
      ],
    }),
    genWO({
      date: "2026-07-01",
      workoutType: "easy",
      plannedDistanceKm: 10,
      plannedDurationMin: 40,
      structure: [
        { label: "Easy run", detail: "conversation effort", durationMin: 40, durationSec: null },
      ],
    }),
  ] as never;
  const out = reconcileTimeFirstWindowToMacro(workouts, [
    {
      startDate: weekStart,
      targetDurationMin: 420,
      targetKm: null,
      targetElevationGainM: null,
    },
  ]);
  const long = out.find((w) => w.workoutType === "long");
  const easy = out.find((w) => w.workoutType === "easy");
  assert.equal(long?.plannedDurationMin, MAX_LONG_RUN_DURATION_MIN);
  assert.equal(long?.structure[0]?.durationMin, MAX_LONG_RUN_DURATION_MIN);
  assert.equal(easy?.plannedDurationMin, 120, "extra weekly time is moved away from the long run");
  assert.equal(
    out.reduce((sum, w) => sum + (w.plannedDurationMin ?? 0), 0),
    420,
    "weekly time is still reconciled when non-long runs have capacity",
  );
});

test("time-first display mode — road stays distance-first", async () => {
  const { displayModeFor } = await import("@/lib/training-plans/display");
  const roadHalf = {
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: 21.1,
    targetSurface: "pavement",
  } as never;
  const trailHalf = {
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: 21.1,
    targetSurface: "runnable_trail",
  } as never;
  assert.equal(displayModeFor(roadHalf), "distance_first");
  assert.equal(displayModeFor(trailHalf), "time_vert_first");
});

test("time-first display helpers — basis, stats, and week envelope", async () => {
  const {
    plannedWorkoutStats,
    trainingBasisItems,
    weekEnvelopeLine,
  } = await import("@/lib/training-plans/display");
  const training = {
    raceDate: "2026-05-01",
    targetDistance: 21.1,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    priorityRaceDistanceKm: 21.1,
    reportedWeeklyVolumeKm: 50,
    reportedWeeklyDurationMin: 300,
  } as never;
  const weeks = [
    {
      weekNumber: 1,
      startDate: "2026-01-05",
      phase: "build",
      targetKm: 52,
      longRunKm: 18,
      targetDurationMin: 380,
      longRunDurationMin: 140,
      targetElevationGainM: 900,
      focus: null,
      coachNote: null,
    },
  ];
  const basis = trainingBasisItems(training, weeks as never, "time_vert_first");
  assert.ok(basis.includes("time-first"));
  assert.ok(basis.some((item) => item.includes("base 50 km / 5h")));
  assert.equal(
    weekEnvelopeLine("time_vert_first", weeks[0]),
    "Planned: 6h 20m · ↑900 m · ≈52 km",
  );
  assert.deepEqual(
    plannedWorkoutStats("time_vert_first", {
      durationMin: 75,
      effort: "easy · RPE 2-3",
      targetElevationGainM: 200,
      hrZone: 2,
      distanceKm: 10,
      pace: "6:00/km",
    }).map((s) => s.key),
    [
      "Duration",
      "Effort",
      "Climb",
      "HR zone",
      "Estimated distance",
      "Pace reference",
    ],
  );
});

test("book backbone — 89 km/week is marathon envelope, not half envelope", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 18 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const marathon = {
    raceDate: "2026-05-01",
    targetDistance: 42.2,
    targetDistanceUnit: "km",
    targetSurface: "pavement",
    targetElevationGain: 0,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 42.2,
    raceAmbition: "personal_best",
  } as never;

  const backbone = selectVolumeBackbone(marathon, 50, weeks.length, 3);
  assert.equal(backbone?.scheduleKey, "am-marathon-up-to-55");
  const ramped = applyVolumeRamp(weeks as never, marathon, 50, 3, backbone);
  const peak = Math.max(...ramped.map((w) => w.targetKm ?? 0));
  assert.equal(peak, 89, "89 km/week belongs to the AM marathon up-to-55 schedule");
});

test("applyVertRamp — trail with blank gain uses terrain default", async () => {
  const { applyVertRamp } = await import("@/lib/training-plans/generate-macro");
  const weeks = [
    {
      weekNumber: 1,
      startDate: "2026-01-05",
      phase: "build",
      targetKm: 50,
      longRunKm: 18,
      targetElevationGainM: 500,
      focus: null,
      coachNote: null,
    },
  ];
  const trailUnknownGain = {
    targetDistance: 50,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: 50,
    targetSurface: "technical_trail",
    targetElevationGain: null,
    targetElevationUnit: null,
  } as never;
  const ramped = applyVertRamp(weeks as never, trailUnknownGain);
  assert.equal(ramped[0].targetElevationGainM, 2000);
});

test("applyVolumeRamp — flexible mode holds flat maintenance (no ramp/taper)", async () => {
  const { applyVolumeRamp } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-01-05";
  const weeks = Array.from({ length: 12 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: null,
    longRunKm: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const t = {
    raceDate: "2026-12-01",
    targetDistance: 50,
    targetDistanceUnit: "km",
    priorityRaceDistanceKm: null,
    raceAmbition: "personal_best",
    planMode: "flexible",
  } as never;
  const r = applyVolumeRamp(weeks as never, t, 40, 3);
  const kms = r.map((w) => w.targetKm);
  assert.ok(kms.every((k) => k === kms[0]), "flexible mode = flat weekly volume (ramp suspended)");
  assert.ok((kms[0] ?? 0) > 0, "holds a sustainable maintenance volume");
  assert.ok(r.every((w) => w.phase === "base"), "no build/peak/taper phases in flexible mode");
});

test("isVertGoal — single source of truth for terrain", async () => {
  const { isVertGoal } = await import("@/lib/training-plans/methodology");
  const flat = {
    targetSurface: "pavement",
    targetElevationGain: 0,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 10,
    targetDistance: null,
  } as never;
  assert.equal(isVertGoal(flat), false, "flat pavement, 0 elevation → not vert");
  assert.equal(
    isVertGoal({ targetSurface: "runnable_trail" } as never),
    true,
    "trail surface → vert",
  );
  assert.equal(
    isVertGoal({
      targetSurface: "pavement",
      targetElevationGain: 400,
      targetElevationUnit: "m",
      targetDistance: 21.1,
      targetDistanceUnit: "km",
    } as never),
    true,
    "hilly road (≈19 m/km ≥ 12) → vert",
  );
  assert.equal(
    isVertGoal({
      targetSurface: "pavement",
      targetElevationGain: 100,
      targetElevationUnit: "m",
      targetDistance: 21.1,
      targetDistanceUnit: "km",
    } as never),
    false,
    "mildly undulating road (≈4.7 m/km < 12) → flat",
  );
  assert.equal(isVertGoal(null), false, "no config → not vert");
});

test("applyVertRamp — bidirectional: flat goal forced to null, vert goal computed", async () => {
  const { applyVertRamp } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-01-05";
  // Planted LLM elevation (500m) that a flat goal must NOT keep — the old
  // early-return left these untouched; the fix zeroes them.
  const weeks = Array.from({ length: 8 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: "build",
    targetKm: 40,
    longRunKm: 16,
    targetElevationGainM: 500,
    focus: null,
    coachNote: null,
  }));
  const flat = {
    targetSurface: "pavement",
    targetElevationGain: 0,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 10,
    targetDistance: null,
  } as never;
  const flatRamped = applyVertRamp(weeks as never, flat);
  assert.ok(
    flatRamped.every((w) => w.targetElevationGainM === null),
    "flat goal → every week's climbing forced to null",
  );
  const vert = {
    targetSurface: "runnable_trail",
    targetDistance: 50,
    targetDistanceUnit: "km",
    targetElevationGain: 2000,
    targetElevationUnit: "m",
    raceDate: "2026-12-01",
  } as never;
  const vertRamped = applyVertRamp(weeks as never, vert);
  assert.ok(
    vertRamped.some((w) => (w.targetElevationGainM ?? 0) > 0),
    "vert goal → climbing ramp computed (non-null)",
  );
});

test("applyMacroRamps — long-horizon trail race keeps user-entered elevation", async () => {
  const { selectVolumeBackbone } = await import("@/lib/training-plans/book-backbone");
  const { applyMacroRamps } = await import("@/lib/training-plans/generate-macro");
  const base = "2026-06-22";
  const weeks = Array.from({ length: 40 }, (_, i) => ({
    weekNumber: i + 1,
    startDate: addUTC(base, i * 7),
    phase: i >= 36 ? "taper" : i > 0 && i % 4 === 3 ? "recovery" : "build",
    targetKm: null,
    longRunKm: null,
    targetDurationMin: null,
    longRunDurationMin: null,
    targetElevationGainM: null,
    focus: null,
    coachNote: null,
  }));
  const trail50k = {
    raceDate: "2027-04-10",
    targetDistance: 50,
    targetDistanceUnit: "km",
    targetSurface: "technical_trail",
    targetElevationGain: 2500,
    targetElevationUnit: "m",
    priorityRaceDistanceKm: 50,
    raceAmbition: "personal_best",
  } as never;

  const backbone = selectVolumeBackbone(trail50k, 80, weeks.length, 4, 600);
  const ramped = applyMacroRamps({
    weeks: weeks as never,
    training: trail50k,
    methodologyTaperWeeks: 4,
    currentWeeklyKm: 80,
    currentLongRunKm: null,
    zone2PaceSPerKm: 360,
    volumeBackbone: backbone,
  });
  assert.ok(
    ramped.every((w) => w.targetKm != null && w.targetDurationMin != null),
    "long-horizon deterministic scaffold receives normal km/time ramps",
  );
  assert.ok(
    ramped.some((w) => (w.targetElevationGainM ?? 0) > 0),
    "long-horizon deterministic scaffold receives vert ramp",
  );
  const fullSpecificityWeek = ramped[36];
  assert.equal(
    fullSpecificityWeek.targetElevationGainM,
    Math.min(5000, Math.round((fullSpecificityWeek.targetKm ?? 0) * 50)),
    "2500m over 50K yields a 50 m/km climb-rate in specific weeks",
  );
});

test("getWatchStatus — linked + runs flowing / linked + no runs / not linked", async () => {
  const { getWatchStatus } = await import("@/lib/intervals/connections");
  const { pool } = await import("@/lib/db");

  // Seeded test-user has a connection AND activities → runs are flowing.
  const flowing = await getWatchStatus("test-user");
  assert.equal(flowing.linked, true, "seeded user is linked");
  assert.equal(
    flowing.linked && flowing.runsSeen,
    true,
    "seeded user has runs → runsSeen true",
  );
  if (flowing.linked && flowing.runsSeen) {
    assert.ok(flowing.totalRuns >= 1, "counts the seeded activities");
    assert.ok(flowing.lastRunDate, "reports the latest run date");
  }

  // No connection row → not linked.
  const none = await getWatchStatus("ghost-user-no-connection");
  assert.deepEqual(none, { linked: false }, "no connection → linked:false");

  // Connected but zero activities → the friendly "waiting for your first run".
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ('watch-empty', 'Empty', 'empty@example.com', true, NOW(), NOW())
     ON CONFLICT (id) DO NOTHING`,
  );
  await pool.query(
    `INSERT INTO intervals_connections (user_id, athlete_id, access_token, refresh_token, expires_at)
     VALUES ('watch-empty', 'ath-empty', 'tok', 'ref', CURRENT_DATE + 365)
     ON CONFLICT (user_id) DO NOTHING`,
  );
  try {
    const waiting = await getWatchStatus("watch-empty");
    assert.deepEqual(
      waiting,
      { linked: true, runsSeen: false, deviceConnected: false },
      "linked but no activities → runsSeen:false, no device signal yet",
    );
  } finally {
    await pool.query(`DELETE FROM "user" WHERE id = 'watch-empty'`);
  }
});

test("stripTerrainLanguage — kills leaks, spares false positives", async () => {
  const { stripTerrainLanguage } = await import("@/lib/training-plans/sanitize");
  const leaked =
    "90 min long run on the hilliest available terrain; ~250 m of climbing. Hilly route, ↑250 m, steady effort.";
  const cleaned = stripTerrainLanguage(leaked) ?? "";
  assert.ok(!/hill/i.test(cleaned), "no 'hill*' survives a flat strip");
  assert.ok(!/\d+\s*m of climbing/i.test(cleaned), "no 'N m of climbing' survives");
  assert.ok(!/↑\s*\d+/.test(cleaned), "no elevation arrow survives");
  assert.ok(!/[,.;]\s*[,.;]/.test(cleaned), "no doubled punctuation left by removal");
  // False-positive traps: non-terrain uses of climb/elevation must be untouched.
  assert.equal(
    stripTerrainLanguage("Climb the pace ladder through the reps."),
    "Climb the pace ladder through the reps.",
    "metaphorical 'climb' is untouched",
  );
  assert.equal(
    stripTerrainLanguage("Hold your elevation of effort on the last rep."),
    "Hold your elevation of effort on the last rep.",
    "'elevation of effort' is untouched",
  );
  assert.equal(stripTerrainLanguage(null), null, "null passes through");
});

test("sanitizeWindowWorkouts — flat nulls + strips, race exempt, vert no-op", async () => {
  const { sanitizeWindowWorkouts } = await import("@/lib/training-plans/sanitize");
  const mk = (over: Record<string, unknown>) => ({
    date: "2026-06-20",
    description: "easy run",
    workoutType: "easy",
    plannedDistanceKm: 10,
    plannedDurationMin: 60,
    targetPaceMinSPerKm: null,
    targetPaceMaxSPerKm: null,
    targetHrZone: 2,
    targetElevationGainM: null,
    structure: [],
    coachRationale: null,
    ...over,
  });
  const longRun = mk({
    workoutType: "long",
    description: "90 min long run on the hilliest available terrain; ~250 m of climbing.",
    targetElevationGainM: 250,
    coachRationale: "Hilly long run builds strength.",
  });
  const trailRace = mk({
    workoutType: "race",
    description: "B RACE — 21 km on trail, ↑1200 m.",
    targetElevationGainM: 1200,
  });

  const flat = sanitizeWindowWorkouts([longRun, trailRace] as never, { isVert: false });
  assert.equal(flat[0].targetElevationGainM, null, "flat long run → elevation nulled");
  assert.ok(!/hill/i.test(flat[0].description), "flat long run → hill prose stripped");
  assert.equal(flat[1].targetElevationGainM, 1200, "injected trail race → elevation kept");
  assert.ok(/1200/.test(flat[1].description), "race description untouched");

  const vert = sanitizeWindowWorkouts([longRun, trailRace] as never, { isVert: true });
  assert.equal(vert[0].targetElevationGainM, 250, "vert goal → no-op, climbing kept");
});

test("prescription longRun — terrain clause resolved in code, not by the LLM", async () => {
  const { prescription } = await import("@/lib/training-plans/workout-library");
  const flat = prescription("longRun", null, { minutes: 90, isVert: false });
  assert.ok(!/hill/i.test(flat), "flat long run carries no hill terrain clause");
  const vert = prescription("longRun", null, { minutes: 90, isVert: true });
  assert.ok(/hilliest/i.test(vert), "vert long run keeps the hilly-terrain clause");
});

test("prescription — effort-first, RPE-anchored, pace as a reference", async () => {
  const { prescription } = await import("@/lib/training-plans/workout-library");
  const { paceZones } = await import("@/lib/training-plans/generate-zones");
  const z = paceZones({ raceTimeMinutes: 90, raceDistanceKm: 21.1, zone2SecPerKm: null });
  const vo2 = prescription("vo2max", z, { reps: 5 });
  assert.ok(/RPE\s*8/.test(vo2), "VO2max leads with a hard RPE band");
  assert.ok(/≈/.test(vo2), "pace appended as a reference when a seed exists");
  const longFlat = prescription("longRun", null, { isVert: false });
  assert.ok(/RPE/.test(longFlat), "long run carries an RPE/effort anchor");
  assert.ok(/cap|by feel/i.test(longFlat), "pace is framed as a cap, not a target");
  assert.ok(!/≈/.test(longFlat), "no pace reference when there is no pace seed");
  // Hills are prescribed BY EFFORT (pace meaningless on the climb).
  assert.ok(/by effort/i.test(prescription("hillReps", z, { reps: 6 })), "hills by effort");
});

test("agentic foundation — config defaults + coach_actions + memory", async () => {
  const { getTrainingConfigurationByUserId } = await import(
    "@/lib/dashboard/user-settings"
  );
  const cfg = await getTrainingConfigurationByUserId("test-user");
  assert.equal(cfg?.planMode, "structured", "plan_mode defaults to structured");
  assert.equal(cfg?.minRunsPerWeek, 4, "flexible-mode floor defaults to 4");

  const {
    recordCoachAction,
    listCoachActions,
    resolveCoachAction,
    setAthleteMemory,
    getAthleteMemory,
    forgetAthleteMemory,
  } = await import("@/lib/coach/agent");

  const id = await recordCoachAction("test-user", {
    tool: "trigger_deload",
    tier: 2,
    reason: "fatigue worsening despite easy runs",
    params: { week: 1 },
    beforeSnapshot: { volume: 60 },
  });
  let actions = await listCoachActions("test-user", 5);
  assert.ok(
    actions.some((a) => a.id === id && a.status === "proposed"),
    "action logged as proposed (propose-and-accept default)",
  );
  await resolveCoachAction("test-user", id, "accepted");
  actions = await listCoachActions("test-user", 5);
  assert.equal(
    actions.find((a) => a.id === id)?.status,
    "accepted",
    "action resolves to accepted",
  );

  await setAthleteMemory(
    "test-user",
    "all_or_nothing_risk",
    "quits rather than reduces",
    "constraint",
  );
  let mem = await getAthleteMemory("test-user");
  assert.ok(mem.some((m) => m.key === "all_or_nothing_risk"), "memory set");
  await setAthleteMemory("test-user", "all_or_nothing_risk", "updated", "constraint");
  mem = await getAthleteMemory("test-user");
  assert.equal(
    mem.find((m) => m.key === "all_or_nothing_risk")?.value,
    "updated",
    "memory upserts on conflict",
  );
  await forgetAthleteMemory("test-user", "all_or_nothing_risk");
  mem = await getAthleteMemory("test-user");
  assert.ok(!mem.some((m) => m.key === "all_or_nothing_risk"), "memory forgotten");
});

test("athlete daily state — partial upserts accumulate; getRecent reads back", async () => {
  const { pool } = await import("@/lib/db");
  const { upsertDailyState, getRecentDailyState } = await import(
    "@/lib/coach/agent"
  );
  const { rows } = await pool.query<{ d: string }>(
    "SELECT CURRENT_DATE::text AS d",
  );
  const today = rows[0].d;

  // Two partial writes for the same day must merge, not clobber: a morning
  // "slept badly" and an afternoon "work is mad / calves sore" both stick.
  await upsertDailyState(
    "test-user",
    today,
    { sleepHours: 5.5, sleepQuality: "poor" },
    "chat",
    "slept badly",
  );
  await upsertDailyState(
    "test-user",
    today,
    { workStress: "high", soreness: "calves" },
    "chat",
    "work is mad, calves sore",
  );

  const states = await getRecentDailyState("test-user", 10);
  const s = states.find((x) => x.date === today);
  assert.ok(s, "a state row exists for today");
  assert.equal(s?.sleepHours, 5.5, "first write's sleep survives (COALESCE merge)");
  assert.equal(s?.sleepQuality, "poor");
  assert.equal(s?.workStress, "high", "second write adds work stress");
  assert.equal(String(s?.soreness), "calves", "soreness stored + read as JSONB");

  // Clean up so other tests counting test-user state stay deterministic.
  await pool.query("DELETE FROM athlete_daily_state WHERE user_id = 'test-user'");
});

test("shouldOfferFlexible — needs ≥2 missed runs AND a stress/sleep signal", async () => {
  const { pool } = await import("@/lib/db");
  const { shouldOfferFlexible } = await import("@/lib/coach/flexible-offer");
  const U = "flex-user";
  // Isolated fixture so the missed-run count is fully controlled (test-user's
  // seeded plan has its own past days). Cascade-cleaned at the end.
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Flex', 'flex@example.com', true, NOW(), NOW())`,
    [U],
  );
  await pool.query(
    `INSERT INTO training_plans
       (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ('flex-plan', $1, 'generated', CURRENT_DATE - 14, 12, CURRENT_DATE + 13)`,
    [U],
  );
  const { rows } = await pool.query<{ d: string }>(
    "SELECT CURRENT_DATE::text AS d",
  );
  const today = rows[0].d;
  const addWO = (id: string, daysAgo: number, status: string, type = "easy") =>
    pool.query(
      `INSERT INTO training_plan_workouts
         (id, plan_id, user_id, workout_date, description, intervals_external_id,
          workout_type, status, week_number)
       VALUES ($1, 'flex-plan', $2, CURRENT_DATE - ($3::int), 'run',
               'ext-' || $1, $5, $4, 1)`,
      [id, U, daysAgo, status, type],
    );

  let d = await shouldOfferFlexible(U, today);
  assert.equal(d.offer, false, "no missed runs → no offer");

  await addWO("flex-m1", 6, "missed");
  await addWO("flex-m2", 3, "planned"); // past + unlogged = missed-equivalent
  d = await shouldOfferFlexible(U, today);
  assert.equal(d.missedCount, 2, "counts 'missed' AND past-unlogged 'planned'");
  assert.equal(d.offer, false, "missed runs but no stress signal → no offer yet");

  await pool.query(
    `INSERT INTO athlete_daily_state (user_id, date, work_stress, source, raw, updated_at)
     VALUES ($1, CURRENT_DATE - 1, 'high', 'chat', 'work is brutal', NOW())`,
    [U],
  );
  d = await shouldOfferFlexible(U, today);
  assert.equal(d.offer, true, "≥2 missed + a stress signal → offer");
  assert.ok(
    d.stressSignals.includes("high work stress"),
    "names the signal that fired",
  );

  // A past planned REST day is not a missed run.
  await addWO("flex-rest", 4, "planned", "rest");
  d = await shouldOfferFlexible(U, today);
  assert.equal(d.missedCount, 2, "a past planned rest day is not a missed run");

  // A missed day inside a no_run_window (travel/illness pause) is an intentional
  // skip, not a miss — it must not be counted, so a paused week never trips the
  // off-ramp offer. Cover flex-m1 (6 days ago) with a window.
  await pool.query(
    `INSERT INTO no_run_windows (id, user_id, start_date, end_date, reason)
     VALUES ('flex-nrw', $1, CURRENT_DATE - 7, CURRENT_DATE - 5, 'travel')`,
    [U],
  );
  d = await shouldOfferFlexible(U, today);
  assert.equal(
    d.missedCount,
    1,
    "a missed day inside a no_run_window is not counted",
  );
  assert.equal(
    d.offer,
    false,
    "paused week drops below threshold → no off-ramp offer",
  );

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]); // cascade cleanup
});

// ── Phase 4 — agent tools + missed-run nuance ────────────────────────────────

type P4Workout = {
  id: string;
  days: number; // offset from CURRENT_DATE
  type: string | null;
  status: string;
  km?: number | null;
  dur?: number | null;
  structure?: unknown[];
};

async function seedP4User(U: string, workouts: P4Workout[]) {
  const { pool } = await import("@/lib/db");
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, $1, $1 || '@e.com', true, NOW(), NOW())`,
    [U],
  );
  await pool.query(
    `INSERT INTO training_plans (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ($1 || '-plan', $1, 'generated', CURRENT_DATE - 21, 16, CURRENT_DATE + 30)`,
    [U],
  );
  for (const w of workouts) {
    await pool.query(
      `INSERT INTO training_plan_workouts
         (id, plan_id, user_id, workout_date, description, intervals_external_id,
          workout_type, planned_distance_km, planned_duration_min, structure, status, week_number)
       VALUES ($1, $2 || '-plan', $2, CURRENT_DATE + ($3::int), 'run', 'ext-' || $1,
               $4, $5, $6, $7::jsonb, $8, 1)`,
      [
        w.id,
        U,
        w.days,
        w.type,
        w.km ?? null,
        w.dur ?? null,
        JSON.stringify(w.structure ?? []),
        w.status,
      ],
    );
  }
}

async function p4Today(): Promise<string> {
  const { pool } = await import("@/lib/db");
  const { rows } = await pool.query<{ d: string }>("SELECT CURRENT_DATE::text AS d");
  return rows[0].d;
}

test("classifyMissedRunDisposition — ambitious delays, demotivated eases, sparse asks", async () => {
  const { pool } = await import("@/lib/db");
  const { classifyMissedRunDisposition } = await import("@/lib/coach/missed-run");
  const today = await p4Today();

  // (a) Ambitious: PB-chasing, competitive, consistent, near a race, upbeat state.
  const A = "p4-ambitious";
  await seedP4User(A, [
    { id: "a-c1", days: -2, type: "easy", status: "completed", km: 8 },
    { id: "a-c2", days: -4, type: "easy", status: "completed", km: 8 },
    { id: "a-c3", days: -6, type: "long", status: "completed", km: 16 },
    { id: "a-c4", days: -8, type: "tempo", status: "completed", km: 10 },
  ]);
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, race_ambition, fun_vs_competition, all_or_nothing_risk, race_date)
     VALUES ($1, 'personal_best', 'competitive', false, CURRENT_DATE + 30)`,
    [A],
  );
  await pool.query(
    `INSERT INTO athlete_daily_state (user_id, date, motivation, fatigue_trajectory, source, raw, updated_at)
     VALUES ($1, CURRENT_DATE - 1, 'high', 'steady', 'chat', 'feeling great', NOW()),
            ($1, CURRENT_DATE - 2, 'high', 'improving', 'chat', 'strong week', NOW())`,
    [A],
  );
  let d = await classifyMissedRunDisposition(A, addUTC(today, -3));
  assert.equal(d.recommendation, "delay_1_day", "ambitious athlete → delay 1 day");
  assert.ok(d.confidence > 0.5, "confident read");

  // (b) Demotivated: just finishing, runs for fun, all-or-nothing, slipping, rough state.
  const B = "p4-demotivated";
  await seedP4User(B, [
    { id: "b-c1", days: -2, type: "easy", status: "completed", km: 6 },
    { id: "b-m1", days: -4, type: "easy", status: "missed", km: 6 },
    { id: "b-m2", days: -6, type: "tempo", status: "missed", km: 8 },
    { id: "b-m3", days: -8, type: "long", status: "missed", km: 14 },
  ]);
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, race_ambition, fun_vs_competition, all_or_nothing_risk)
     VALUES ($1, 'finish', 'fun', true)`,
    [B],
  );
  await pool.query(
    `INSERT INTO athlete_daily_state (user_id, date, work_stress, motivation, source, raw, updated_at)
     VALUES ($1, CURRENT_DATE - 1, 'high', 'low', 'chat', 'swamped at work', NOW()),
            ($1, CURRENT_DATE - 2, 'high', 'low', 'chat', 'shattered', NOW())`,
    [B],
  );
  d = await classifyMissedRunDisposition(B, addUTC(today, -3));
  assert.equal(d.recommendation, "ease_plan", "demotivated athlete → ease the plan");

  // (c) Sparse: no persona, no state → safe default is to ask.
  const C = "p4-sparse";
  await seedP4User(C, []);
  d = await classifyMissedRunDisposition(C, addUTC(today, -3));
  assert.equal(d.recommendation, "ask_runner", "thin signal → ask the runner");
  assert.ok(d.confidence < 0.5, "low confidence on sparse data");

  // (d) Missed inside a no-run window → not a real miss.
  const E = "p4-window";
  await seedP4User(E, []);
  await pool.query(
    `INSERT INTO no_run_windows (id, user_id, start_date, end_date, reason)
     VALUES ('p4-nrw', $1, CURRENT_DATE - 5, CURRENT_DATE - 1, 'travel')`,
    [E],
  );
  d = await classifyMissedRunDisposition(E, addUTC(today, -3));
  assert.equal(d.recommendation, "ask_runner", "miss inside a no-run window isn't raised");
  assert.equal(d.confidence, 0);

  for (const u of [A, B, C, E]) {
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [u]);
  }
});

test("delayByRewrite — rotates the prescription forward, skips rest/completed", async () => {
  const { pool } = await import("@/lib/db");
  const { delayByRewrite } = await import("@/lib/coach/adapt");
  const { getWorkoutByDate } = await import("@/lib/training-plans/store");
  const today = await p4Today();
  const U = "p4-delay";
  await seedP4User(U, [
    { id: "dl-miss", days: -1, type: "intervals", status: "missed", km: 10,
      structure: [{ label: "Rep", detail: "hard", durationMin: 3, durationSec: null }] },
    { id: "dl-1", days: 1, type: "easy", status: "planned", km: 8, dur: 50 },
    { id: "dl-2", days: 2, type: "recovery", status: "planned", km: 6, dur: 40 },
    { id: "dl-3", days: 3, type: "rest", status: "planned" },
    { id: "dl-4", days: 4, type: "long", status: "planned", km: 20, dur: 130 },
    { id: "dl-5", days: 5, type: "easy", status: "completed", km: 5 },
  ]);

  const r = await delayByRewrite(U, addUTC(today, -1), "stay on track");
  assert.equal(r.beforeSnapshot.workouts.length, 3, "snapshots the 3 shifted slots");

  const w1 = await getWorkoutByDate(U, addUTC(today, 1));
  assert.match(w1?.workoutType ?? "", /interval/, "missed intervals slides onto the next slot");
  assert.equal(w1?.plannedDistanceKm, 10);
  assert.equal((w1?.structure ?? []).length, 1, "structure moves with the prescription");
  const w2 = await getWorkoutByDate(U, addUTC(today, 2));
  assert.equal(w2?.plannedDistanceKm, 8, "easy ripples to the following slot");
  const w3 = await getWorkoutByDate(U, addUTC(today, 3));
  assert.equal(w3?.workoutType, "rest", "rest day untouched");
  const w4 = await getWorkoutByDate(U, addUTC(today, 4));
  assert.equal(w4?.plannedDistanceKm, 6, "recovery lands on the long-run slot (long rolls off)");
  const w5 = await getWorkoutByDate(U, addUTC(today, 5));
  assert.equal(w5?.status, "completed", "completed day untouched");
  assert.equal(w5?.plannedDistanceKm, 5);

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("easePlanInRangeTx — quality turns to easy, easy/rest/completed left alone", async () => {
  const { pool } = await import("@/lib/db");
  const { easePlanInRangeTx } = await import("@/lib/coach/adapt");
  const { withUserLockAndTransaction } = await import("@/lib/locks");
  const { getWorkoutByDate } = await import("@/lib/training-plans/store");
  const today = await p4Today();
  const U = "p4-ease";
  await seedP4User(U, [
    { id: "ez-1", days: 1, type: "tempo", status: "planned", km: 10, dur: 60,
      structure: [{ label: "Rep", detail: "hard", durationMin: 5, durationSec: null }] },
    { id: "ez-2", days: 2, type: "easy", status: "planned", km: 6, dur: 40 },
    { id: "ez-3", days: 3, type: "rest", status: "planned" },
  ]);

  // Drive the ease CORE under a per-user lock+tx, exactly as the accept path does.
  const r = await withUserLockAndTransaction(U, { blocking: true }, (client) =>
    easePlanInRangeTx(client, U, today, addUTC(today, 6), "quality_to_easy", "ease back", today),
  );
  assert.equal(r?.beforeSnapshot.workouts.length, 1, "only the quality day is touched");

  const w1 = await getWorkoutByDate(U, addUTC(today, 1));
  assert.equal(w1?.workoutType, "easy", "tempo → easy");
  assert.equal(w1?.plannedDistanceKm, 8, "km scaled 0.8");
  assert.equal(w1?.plannedDurationMin, 42, "dur scaled 0.7");
  assert.equal((w1?.structure ?? []).length, 0, "stale rep breakdown cleared");
  const w2 = await getWorkoutByDate(U, addUTC(today, 2));
  assert.equal(w2?.plannedDistanceKm, 6, "already-easy day left alone");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("resolveAction — accept applies + snapshots, undo restores, dismiss is inert", async () => {
  const { pool } = await import("@/lib/db");
  const { recordCoachAction, getCoachAction } = await import("@/lib/coach/agent");
  const { resolveAction } = await import("@/lib/coach/action-resolve");
  const { getWorkoutByDate } = await import("@/lib/training-plans/store");
  const today = await p4Today();
  const U = "p4-resolve";
  await seedP4User(U, [
    { id: "rv-1", days: 1, type: "tempo", status: "planned", km: 10, dur: 60,
      structure: [{ label: "Rep", detail: "hard", durationMin: 5, durationSec: null }] },
    { id: "rv-2", days: 2, type: "threshold", status: "planned", km: 9, dur: 55 },
  ]);

  // Propose an ease, then accept → applies + persists the accept-time snapshot.
  const easeId = await recordCoachAction(U, {
    tool: "handle_missed_run",
    tier: 2,
    status: "proposed",
    reason: "ease back",
    params: { startDate: today, endDate: addUTC(today, 6), mode: "quality_to_easy" },
  });
  let res = await resolveAction(U, easeId, "accept");
  assert.equal(res.status, "applied");
  let w1 = await getWorkoutByDate(U, addUTC(today, 1));
  assert.equal(w1?.workoutType, "easy", "accept eased the quality day");
  const acted = await getCoachAction(U, easeId);
  const snap = acted?.beforeSnapshot as { workouts?: unknown[] };
  assert.ok((snap.workouts?.length ?? 0) >= 1, "before-snapshot captured at accept time");

  // Accept again → idempotent no-op (already applied).
  res = await resolveAction(U, easeId, "accept");
  assert.equal(res.noop, true, "second accept is a no-op");

  // Undo → restores the original tempo prescription.
  res = await resolveAction(U, easeId, "undo");
  assert.equal(res.status, "undone");
  w1 = await getWorkoutByDate(U, addUTC(today, 1));
  assert.equal(w1?.workoutType, "tempo", "undo restored the workout type");
  assert.equal(w1?.plannedDistanceKm, 10, "undo restored distance");
  assert.equal((w1?.structure ?? []).length, 1, "undo restored the rep breakdown");

  // Dismiss a fresh proposal → rejected, no mutation.
  const dropId = await recordCoachAction(U, {
    tool: "handle_missed_run",
    tier: 2,
    status: "proposed",
    reason: "ease back",
    params: { startDate: today, endDate: addUTC(today, 6), mode: "quality_to_easy" },
  });
  res = await resolveAction(U, dropId, "dismiss");
  assert.equal(res.status, "rejected");
  const w2 = await getWorkoutByDate(U, addUTC(today, 2));
  assert.equal(w2?.workoutType, "threshold", "dismiss changed nothing");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("resolveAction — injury pause creates a no-run window; undo deletes it", async () => {
  const { pool } = await import("@/lib/db");
  const { recordCoachAction } = await import("@/lib/coach/agent");
  const { resolveAction } = await import("@/lib/coach/action-resolve");
  const { getNoRunWindowsByUserId } = await import("@/lib/dashboard/no-run-windows");
  const { getWorkoutByDate } = await import("@/lib/training-plans/store");
  const today = await p4Today();
  const U = "p4-pause";
  await seedP4User(U, [
    { id: "pa-1", days: 1, type: "tempo", status: "planned", km: 10, dur: 60 },
    { id: "pa-2", days: 2, type: "easy", status: "planned", km: 6, dur: 40 },
  ]);
  const id = await recordCoachAction(U, {
    tool: "ease_or_pause_plan",
    tier: 2,
    status: "proposed",
    reason: "sharp knee pain",
    params: { action: "pause", startDate: today, endDate: addUTC(today, 3), reason: "knee" },
  });
  const res = await resolveAction(U, id, "accept");
  assert.equal(res.status, "applied");
  assert.equal(
    (await getWorkoutByDate(U, addUTC(today, 1)))?.workoutType,
    "rest",
    "pause set the day to rest",
  );
  assert.equal((await getNoRunWindowsByUserId(U)).length, 1, "a no-run window was created");

  await resolveAction(U, id, "undo");
  assert.equal(
    (await getWorkoutByDate(U, addUTC(today, 1)))?.workoutType,
    "tempo",
    "undo restored the session",
  );
  assert.equal((await getNoRunWindowsByUserId(U)).length, 0, "undo deleted the no-run window");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("no-run-windows — create / active filter / delete round-trip", async () => {
  const { pool } = await import("@/lib/db");
  const {
    createNoRunWindow,
    getNoRunWindowsByUserId,
    getActiveNoRunWindows,
    deleteNoRunWindow,
  } = await import("@/lib/dashboard/no-run-windows");
  const today = await p4Today();
  const U = "p4-nrw";
  await seedP4User(U, []);
  const future = await createNoRunWindow(U, {
    startDate: addUTC(today, 2),
    endDate: addUTC(today, 5),
    reason: "trip",
  });
  await createNoRunWindow(U, {
    startDate: addUTC(today, -10),
    endDate: addUTC(today, -7),
    reason: "old",
  });
  assert.equal((await getNoRunWindowsByUserId(U)).length, 2);
  const active = await getActiveNoRunWindows(U, today);
  assert.equal(active.length, 1, "only the not-yet-ended window is active");
  assert.equal(active[0].id, future);
  await deleteNoRunWindow(U, future);
  assert.equal((await getNoRunWindowsByUserId(U)).length, 1, "delete removed it");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("coach messages — action_id links a message to its surfaced coach_action", async () => {
  const { pool } = await import("@/lib/db");
  const { recordCoachAction } = await import("@/lib/coach/agent");
  const { addCoachMessage, getCoachMessages, setMessageAdaptations } = await import(
    "@/lib/coach/store"
  );
  const U = "p4-msg";
  await seedP4User(U, []);
  const actionId = await recordCoachAction(U, {
    tool: "ease_or_pause_plan",
    tier: 2,
    status: "proposed",
    reason: "knee pain",
  });
  await addCoachMessage(U, "coach", "Want me to ease off?", null, null, actionId);
  let msgs = await getCoachMessages(U);
  const withAction = msgs.find((m) => m.action != null);
  assert.ok(withAction, "a message carries the joined action");
  assert.equal(withAction?.action?.id, actionId);
  assert.equal(withAction?.action?.tool, "ease_or_pause_plan");
  assert.equal(withAction?.action?.status, "proposed");

  // Accept-time adaptations persist onto the linked message (survives reload).
  await setMessageAdaptations(U, actionId, [{ date: "2026-01-01", summary: "eased Tue" }]);
  msgs = await getCoachMessages(U);
  const updated = msgs.find((m) => m.action?.id === actionId);
  assert.equal(updated?.adaptations?.[0]?.summary, "eased Tue", "adaptations hydrate on reload");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("delayByRewrite — excludes the missed day itself (no duplicate when missed is today)", async () => {
  const { pool } = await import("@/lib/db");
  const { delayByRewrite } = await import("@/lib/coach/adapt");
  const { getWorkoutByDate } = await import("@/lib/training-plans/store");
  const today = await p4Today();
  const U = "p4-delay-today";
  await seedP4User(U, [
    { id: "dt-0", days: 0, type: "tempo", status: "planned", km: 9 },
    { id: "dt-1", days: 1, type: "easy", status: "planned", km: 6 },
    { id: "dt-2", days: 2, type: "long", status: "planned", km: 18 },
  ]);

  await delayByRewrite(U, today, "push today to tomorrow");
  const w0 = await getWorkoutByDate(U, today);
  assert.equal(w0?.plannedDistanceKm, 9, "the missed (today) row itself is untouched");
  const w1 = await getWorkoutByDate(U, addUTC(today, 1));
  assert.match(w1?.workoutType ?? "", /tempo/, "today's session slides onto tomorrow");
  assert.equal(w1?.plannedDistanceKm, 9);
  const w2 = await getWorkoutByDate(U, addUTC(today, 2));
  assert.equal(w2?.plannedDistanceKm, 6, "the easy ripples forward (no duplicate tempo)");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("daily state — injury_severity accumulates; buildCoachContext surfaces injury + miss", async () => {
  const { pool } = await import("@/lib/db");
  const { upsertDailyState, getRecentDailyState } = await import("@/lib/coach/agent");
  const { buildCoachContext } = await import("@/lib/coach/context");
  const today = await p4Today();
  const U = "p4-injury";
  await seedP4User(U, [
    { id: "ij-miss", days: -2, type: "tempo", status: "missed", km: 8 },
  ]);
  await upsertDailyState(U, today, { soreness: "calves" }, "chat", "calves a bit tight");
  await upsertDailyState(U, today, { injurySeverity: "severe" }, "chat", "sharp knee pain");
  const states = await getRecentDailyState(U, 10);
  const s = states.find((x) => x.date === today);
  assert.equal(s?.injurySeverity, "severe", "injury severity stored");
  assert.equal(String(s?.soreness), "calves", "earlier soreness still there (COALESCE merge)");

  // The new SELECTs (injury column, no-run windows, missed-run classify) must
  // all run without a SQL regression, and the prompt should mention both.
  const ctx = await buildCoachContext(U);
  assert.match(ctx, /INJURY GUARDRAIL/, "injury guardrail hint present");
  assert.match(ctx, /MISSED RUN/, "missed-run read present");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

// ── Generated plan contract + legacy non-run safety ───────────────────────────

function genWO(over: Record<string, unknown>) {
  return {
    date: "2026-03-01",
    description: "run",
    workoutType: "easy",
    plannedDistanceKm: 8,
    plannedDurationMin: 45,
    targetPaceMinSPerKm: null,
    targetPaceMaxSPerKm: null,
    targetHrZone: null,
    targetElevationGainM: null,
    structure: [],
    coachRationale: null,
    ...over,
  };
}

test("workout-types — isRunningType + NON_RUN_TYPES single source of truth", async () => {
  const { isRunningType, NON_RUN_TYPES } = await import(
    "@/lib/training-plans/workout-types"
  );
  for (const t of ["easy", "long", "tempo", "intervals", "race", "fartlek"]) {
    assert.equal(isRunningType(t), true, `${t} is a run`);
  }
  for (const t of ["rest", "strength", "mobility", "cross"]) {
    assert.equal(isRunningType(t), false, `${t} is not a run`);
    assert.equal(NON_RUN_TYPES.has(t), true, `${t} ∈ NON_RUN_TYPES`);
  }
  assert.equal(isRunningType(null), false);
  assert.equal(isRunningType("STRENGTH"), false, "case-insensitive");
});

test("generated workout contract — supplemental types are excluded", async () => {
  const { WORKOUT_TYPES, enforceAvailability } = await import(
    "@/lib/training-plans/generate"
  );
  for (const t of ["strength", "mobility", "cross"]) {
    assert.equal(
      (WORKOUT_TYPES as readonly string[]).includes(t),
      false,
      `${t} is not a generated workout type`,
    );
  }
  const [rest] = enforceAvailability(
    [genWO({ date: "2026-03-02", workoutType: "tempo" })],
    ["Tue"],
  );
  assert.equal(rest.workoutType, "rest", "unavailable days become rest");
  assert.doesNotMatch(rest.description, /mobility|body maintenance|cross-train|strength/i);
});

test("enforceNoRunWindows — a day inside an active window is forced to rest", async () => {
  const { pool } = await import("@/lib/db");
  const { enforceNoRunWindows } = await import("@/lib/training-plans/generate");
  const today = await p4Today();
  const U = "p5-nrw";
  await seedP4User(U, []);
  await pool.query(
    `INSERT INTO no_run_windows (id, user_id, start_date, end_date, reason)
     VALUES ('p5-w', $1, CURRENT_DATE + 1, CURRENT_DATE + 2, 'travel')`,
    [U],
  );
  const out = await enforceNoRunWindows(
    [
      genWO({ date: addUTC(today, 1), workoutType: "tempo", plannedDistanceKm: 10 }),
      genWO({ date: addUTC(today, 3), workoutType: "easy", plannedDistanceKm: 8 }),
    ],
    U,
    today,
  );
  assert.equal(out[0].workoutType, "rest", "in-window day → rest");
  assert.equal(out[0].plannedDistanceKm, 0);
  assert.doesNotMatch(out[0].description, /mobility|body maintenance|cross-train|strength/i);
  assert.equal(out[1].workoutType, "easy", "out-of-window day untouched");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("Intervals push — non-run sessions are local-only (never pushed)", async () => {
  const { pushTrainingPlanWorkoutsToIntervals } = await import(
    "@/lib/intervals/calendar"
  );
  // Only non-runs → the function early-returns an empty map WITHOUT a network
  // call (so it needs no Intervals connection). Proves the local-only filter.
  const result = await pushTrainingPlanWorkoutsToIntervals({
    userId: "nobody",
    workouts: [
      { workoutType: "strength" },
      { workoutType: "mobility" },
      { workoutType: "rest" },
    ] as unknown as Parameters<typeof pushTrainingPlanWorkoutsToIntervals>[0]["workouts"],
  });
  assert.equal(result.size, 0, "no non-run session is pushed to Intervals");
});

test("account reset deletes future published workouts from Intervals before wiping local rows", async () => {
  const { pool } = await import("@/lib/db");
  const { resetAccount } = await import("@/lib/account/reset");
  const uid = "reset-remote-cleanup";
  const today = await p4Today();
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Remote Reset', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO user_profiles (user_id, name, email, timezone)
     VALUES ($1, 'Remote Reset', $2, 'Asia/Singapore')`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO intervals_connections (user_id, athlete_id, access_token, refresh_token, expires_at)
     VALUES ($1, 'ath-reset-remote', 'tok', '', NOW() + INTERVAL '1 day')`,
    [uid],
  );
  await pool.query(
    `INSERT INTO training_plans (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ('reset-remote-plan', $1, 'pushed', CURRENT_DATE, 4, CURRENT_DATE + 13)`,
    [uid],
  );
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        intervals_event_id, published, workout_type, planned_distance_km, structure)
     VALUES ('reset-remote-wo', 'reset-remote-plan', $1, $2::date, 'Easy run',
        'ultropic:test-reset:${today}', 'evt-reset', TRUE, 'easy', 8, '[]'::jsonb)`,
    [uid, addUTC(today, 1)],
  );

  const savedEnv = {
    INTERVALS_CLIENT_ID: process.env.INTERVALS_CLIENT_ID,
    INTERVALS_CLIENT_SECRET: process.env.INTERVALS_CLIENT_SECRET,
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
  };
  const originalFetch = globalThis.fetch;
  let body: unknown = null;
  try {
    process.env.INTERVALS_CLIENT_ID = "client";
    process.env.INTERVALS_CLIENT_SECRET = "secret";
    process.env.BETTER_AUTH_URL = "https://example.com";
    globalThis.fetch = (async (_input, init) => {
      body = JSON.parse(String(init?.body ?? "null"));
      return new Response("1", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    await resetAccount(uid);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k as keyof typeof savedEnv];
      else process.env[k as keyof typeof savedEnv] = v;
    }
  }

  assert.deepEqual(body, [{ external_id: `ultropic:test-reset:${today}` }]);
  const remaining = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM training_plan_workouts WHERE user_id = $1`,
    [uid],
  );
  assert.equal(remaining.rows[0].n, 0, "local workouts wiped after remote cleanup");
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("account reset aborts and preserves identifiers when Intervals cleanup fails", async () => {
  const { pool } = await import("@/lib/db");
  const { resetAccount } = await import("@/lib/account/reset");
  const uid = "reset-remote-fail";
  const today = await p4Today();
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Remote Fail', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO user_profiles (user_id, name, email, timezone)
     VALUES ($1, 'Remote Fail', $2, 'Asia/Singapore')`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO intervals_connections (user_id, athlete_id, access_token, refresh_token, expires_at)
     VALUES ($1, 'ath-reset-fail', 'tok', '', NOW() + INTERVAL '1 day')`,
    [uid],
  );
  await pool.query(
    `INSERT INTO training_plans (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ('reset-fail-plan', $1, 'pushed', CURRENT_DATE, 4, CURRENT_DATE + 13)`,
    [uid],
  );
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        intervals_event_id, published, workout_type, planned_distance_km, structure)
     VALUES ('reset-fail-wo', 'reset-fail-plan', $1, $2::date, 'Easy run',
        'ultropic:test-fail:${today}', 'evt-fail', TRUE, 'easy', 8, '[]'::jsonb)`,
    [uid, addUTC(today, 1)],
  );

  const savedEnv = {
    INTERVALS_CLIENT_ID: process.env.INTERVALS_CLIENT_ID,
    INTERVALS_CLIENT_SECRET: process.env.INTERVALS_CLIENT_SECRET,
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
  };
  const originalFetch = globalThis.fetch;
  try {
    process.env.INTERVALS_CLIENT_ID = "client";
    process.env.INTERVALS_CLIENT_SECRET = "secret";
    process.env.BETTER_AUTH_URL = "https://example.com";
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "boom" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;

    await assert.rejects(() => resetAccount(uid), /boom/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k as keyof typeof savedEnv];
      else process.env[k as keyof typeof savedEnv] = v;
    }
  }

  const rows = await pool.query<{ workouts: number; connections: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM training_plan_workouts WHERE user_id = $1) AS workouts,
       (SELECT COUNT(*)::int FROM intervals_connections WHERE user_id = $1) AS connections`,
    [uid],
  );
  assert.equal(rows.rows[0].workouts, 1, "workout external id preserved for retry");
  assert.equal(rows.rows[0].connections, 1, "Intervals token preserved for retry");
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("generated non-run migration — include_strength is deprecated off", async () => {
  const { pool } = await import("@/lib/db");
  const result = await pool.query<{ column_default: string | null; comment: string | null }>(
    `SELECT c.column_default,
            col_description(format('%I.%I', c.table_schema, c.table_name)::regclass::oid, c.ordinal_position) AS comment
       FROM information_schema.columns c
      WHERE c.table_schema = 'public'
        AND c.table_name = 'training_configurations'
        AND c.column_name = 'include_strength'`,
  );
  assert.equal(result.rowCount, 1, "legacy column still exists for migration compatibility");
  assert.match(result.rows[0].column_default ?? "", /false/);
  assert.match(result.rows[0].comment ?? "", /Deprecated/);
});

test("replaceWindowWorkouts — carries the event_id forward when a published run becomes rest", async () => {
  const { pool } = await import("@/lib/db");
  const { replaceWindowWorkouts, getWorkoutByDate } = await import(
    "@/lib/training-plans/store"
  );
  const today = await p4Today();
  const U = "p5-carry";
  await seedP4User(U, [
    { id: "cf-1", days: 1, type: "easy", status: "planned", km: 8, dur: 45 },
  ]);
  // Simulate a prior roll-forward publish: the run has an Intervals event id.
  await pool.query(
    `UPDATE training_plan_workouts SET intervals_event_id = 'evt-cf', published = TRUE WHERE id = 'cf-1'`,
  );
  const d1 = addUTC(today, 1);
  await replaceWindowWorkouts({
    planId: `${U}-plan`,
    userId: U,
    windowStart: today,
    windowEnd: addUTC(today, 13),
    workouts: [
      genWO({ date: d1, workoutType: "rest", plannedDistanceKm: 0, plannedDurationMin: null }),
    ],
    weekByDate: { [d1]: 1 },
  });
  const w = await getWorkoutByDate(U, d1);
  assert.equal(w?.workoutType, "rest", "re-detailed run → rest");
  assert.equal(
    w?.intervalsEventId,
    "evt-cf",
    "event id carried forward so publishWindow's stale-cleanup can delete the orphan",
  );
  assert.equal(w?.published, true, "published flag carried forward");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

// ── Phase 6 — default-silent feedback gate + weekly check-in ──────────────────

type GateRowT = {
  workout_type: string | null;
  planned_distance_km: string | null;
  target_pace_min_s_per_km: number | null;
  target_pace_max_s_per_km: number | null;
  target_hr_zone: number | null;
  planned_elev: number | null;
};
function grow(over: Partial<GateRowT>): GateRowT {
  return {
    workout_type: "easy",
    planned_distance_km: null,
    target_pace_min_s_per_km: null,
    target_pace_max_s_per_km: null,
    target_hr_zone: null,
    planned_elev: null,
    ...over,
  };
}
function sess(over: Record<string, unknown>) {
  return {
    rpe: null,
    note: null,
    distanceM: null,
    movingTimeS: null,
    elevationGainM: null,
    avgPaceSPerKm: null,
    avgHr: null,
    maxHr: null,
    decoupling: null,
    hardZoneSecs: null,
    intervals: null,
    fragmentCount: 1,
    load: null,
    startLatLon: null,
    ...over,
  } as unknown as import("@/lib/runs/sessions").SessionActual;
}

test("feedback gate — shouldCommentOnSession: silent by default, speaks when it matters", async () => {
  const { shouldCommentOnSession } = await import(
    "@/lib/training-plans/feedback-gate"
  );
  const base = { phase: null, weeksToRace: null, missedThenResumed: false } as const;

  // A clean easy run says nothing.
  assert.equal(
    shouldCommentOnSession({
      row: grow({ workout_type: "easy", planned_distance_km: "8" }),
      session: sess({ distanceM: 8000 }),
      frequency: "balanced",
      ...base,
    }).comment,
    false,
    "routine easy run → silent",
  );
  // A long run is notable.
  assert.equal(
    shouldCommentOnSession({
      row: grow({ workout_type: "long", planned_distance_km: "20" }),
      session: sess({ distanceM: 20000 }),
      frequency: "balanced",
      ...base,
    }).comment,
    true,
    "long run → comment",
  );
  // A non-run is never commented.
  assert.equal(
    shouldCommentOnSession({
      row: grow({ workout_type: "strength" }),
      session: sess({}),
      frequency: "detailed",
      ...base,
    }).comment,
    false,
    "strength → never",
  );
  // The athlete left a note → always speak, even on 'minimal'.
  assert.equal(
    shouldCommentOnSession({
      row: grow({ workout_type: "easy", planned_distance_km: "8" }),
      session: sess({ distanceM: 8000, note: "legs felt heavy" }),
      frequency: "minimal",
      ...base,
    }).comment,
    true,
    "athlete note → always comment",
  );
  // Decoupling flags an easy run but is NOT flagged on a tempo (drift expected).
  assert.ok(
    shouldCommentOnSession({
      row: grow({ workout_type: "tempo", planned_distance_km: "8" }),
      session: sess({ distanceM: 8000, decoupling: 9 }),
      frequency: "balanced",
      ...base,
    }).reasons.includes("high_decoupling") === false,
    "decoupling not flagged on tempo",
  );
  // A short run explained by hitting the climb target is not flagged.
  assert.equal(
    shouldCommentOnSession({
      row: grow({ workout_type: "easy", planned_distance_km: "10", planned_elev: 300 }),
      session: sess({ distanceM: 7000, elevationGainM: 280 }),
      frequency: "balanced",
      ...base,
    }).comment,
    false,
    "terrain-explained short run → silent",
  );
  // Bare pace-off-target: dropped on 'balanced', kept on 'detailed'.
  const paceRow = grow({ workout_type: "easy", planned_distance_km: "8", target_pace_max_s_per_km: 300 });
  const paceSess = sess({ distanceM: 8000, avgPaceSPerKm: 340 });
  assert.equal(
    shouldCommentOnSession({ row: paceRow, session: paceSess, frequency: "balanced", ...base }).comment,
    false,
    "bare pace-off dropped on balanced",
  );
  assert.equal(
    shouldCommentOnSession({ row: paceRow, session: paceSess, frequency: "detailed", ...base }).comment,
    true,
    "bare pace-off kept on detailed",
  );
});

test("feedback gate — pre-race phase bumps verbosity one tier", async () => {
  const { shouldCommentOnSession } = await import(
    "@/lib/training-plans/feedback-gate"
  );
  // over_distance is a balanced signal but NOT a minimal one.
  const row = grow({ workout_type: "easy", planned_distance_km: "8" });
  const session = sess({ distanceM: 10000 }); // 10 > 8.8 → over_distance
  assert.equal(
    shouldCommentOnSession({ row, session, frequency: "minimal", phase: null, weeksToRace: null, missedThenResumed: false }).comment,
    false,
    "minimal stays silent on over_distance",
  );
  assert.equal(
    shouldCommentOnSession({ row, session, frequency: "minimal", phase: "Taper", weeksToRace: null, missedThenResumed: false }).comment,
    true,
    "capitalized Taper bumps minimal→balanced and comments",
  );
});

test("feedback gate — classifyEffortHrSignal: RPE-trusting, occasional, HR fallback", async () => {
  const { classifyEffortHrSignal } = await import(
    "@/lib/training-plans/feedback-gate"
  );
  // Logged easy (rpe 2) but a third of the run in hard HR zones.
  assert.equal(
    classifyEffortHrSignal(grow({ workout_type: "easy" }), sess({ rpe: 2, hardZoneSecs: 600, movingTimeS: 1800 }))?.kind,
    "effort_easy_hr_hard",
  );
  // Logged hard (rpe 8) on a tempo but HR barely entered hard zones, no fade.
  assert.equal(
    classifyEffortHrSignal(grow({ workout_type: "tempo" }), sess({ rpe: 8, hardZoneSecs: 20, movingTimeS: 1800, decoupling: 2 }))?.kind,
    "effort_hard_hr_easy",
  );
  // rpe>=7 on an EASY day is not a mismatch worth raising.
  assert.equal(
    classifyEffortHrSignal(grow({ workout_type: "easy" }), sess({ rpe: 8, hardZoneSecs: 20, movingTimeS: 1800 })),
    null,
  );
  // No self-report → nothing to cross-check.
  assert.equal(
    classifyEffortHrSignal(grow({ workout_type: "easy" }), sess({ rpe: null, hardZoneSecs: 600, movingTimeS: 1800 })),
    null,
  );
  // A race is supposed to feel maximal.
  assert.equal(
    classifyEffortHrSignal(grow({ workout_type: "race" }), sess({ rpe: 2, hardZoneSecs: 600, movingTimeS: 1800 })),
    null,
  );
  // No HR at all → never guess.
  assert.equal(classifyEffortHrSignal(grow({ workout_type: "easy" }), sess({ rpe: 2 })), null);
  // Raw-bpm fallback when no zone time, conservative band.
  assert.equal(
    classifyEffortHrSignal(grow({ workout_type: "easy" }), sess({ rpe: 2, avgHr: 158 }))?.kind,
    "effort_easy_hr_hard",
  );
});

test("coach cadence settings default to balanced/weekly after migration 033", async () => {
  const { getTrainingConfigurationByUserId } = await import(
    "@/lib/dashboard/user-settings"
  );
  const cfg = await getTrainingConfigurationByUserId("test-user");
  assert.equal(cfg?.coachFeedbackFrequency, "balanced");
  assert.equal(cfg?.checkInFrequency, "weekly");
});

test("weekly check-in — re-engages a quiet relationship; never cold-opens a fresh account", async () => {
  const { pool } = await import("@/lib/db");
  const { maybePostWeeklyCheckIn } = await import("@/lib/coach/weekly-checkin");
  const U = "p6-checkin";
  await seedP4User(U, []);

  // Fresh account (no coach contact EVER) → stays quiet. A "how did the week go?"
  // before any coaching has happened reads as a cold non sequitur (the reset-
  // account bug). It must wait for real coaching to speak first.
  assert.equal(
    await maybePostWeeklyCheckIn(U),
    false,
    "fresh account → no cold check-in",
  );
  assert.equal(
    (await pool.query(`SELECT 1 FROM coach_messages WHERE user_id = $1`, [U])).rowCount,
    0,
    "nothing posted to a fresh account",
  );

  // An EXISTING relationship gone quiet (last coach message 8 days ago) → re-engage.
  await pool.query(
    `INSERT INTO coach_messages (id, user_id, role, content, created_at)
     VALUES (gen_random_uuid()::text, $1, 'coach', 'Nice work this week.', NOW() - INTERVAL '8 days')`,
    [U],
  );
  assert.equal(await maybePostWeeklyCheckIn(U), true, "quiet established user → check-in fires");
  const acts = await pool.query(
    `SELECT 1 FROM coach_actions WHERE user_id = $1 AND tool = 'weekly_checkin'`,
    [U],
  );
  assert.equal(acts.rowCount, 1, "a weekly_checkin action recorded");

  // Same day → suppressed (a coach message already spoke today).
  assert.equal(await maybePostWeeklyCheckIn(U), false, "same-day re-run suppressed");

  // check_in_frequency = 'off' → never fires.
  const OFF = "p6-off";
  await seedP4User(OFF, []);
  await pool.query(
    `INSERT INTO training_configurations (user_id, check_in_frequency) VALUES ($1, 'off')`,
    [OFF],
  );
  assert.equal(await maybePostWeeklyCheckIn(OFF), false, "'off' → no check-in");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [OFF]);
});

// ── Phase 7 — course simulation + in-run fuelling + state-driven deload ───────

test("weeksToRace — null without a race, ceil weeks otherwise", async () => {
  const { weeksToRace } = await import("@/lib/training-plans/views");
  assert.equal(weeksToRace(null, "2026-06-17"), null);
  assert.equal(weeksToRace("2026-07-01", "2026-06-17"), 2);
  assert.equal(weeksToRace("2026-06-17", "2026-06-17"), 0, "race day → 0");
});

test("computeFuelingTarget — duration band × progression × tolerance, clamped", async () => {
  const { computeFuelingTarget } = await import(
    "@/lib/training-plans/fueling-targets"
  );
  const base = {
    raceDistanceKm: null,
    targetRaceTimeMinutes: null,
    weeksToRace: null,
    methodologyIsUltra: false,
    recentFuelingProse: [] as string[],
    gutToleranceMemoryCarbsPerHour: null,
  };
  assert.equal(computeFuelingTarget(base), null, "no race/duration/ultra → null");

  // Road marathon (sub-2.5h), race week → full high band.
  const road = computeFuelingTarget({
    ...base,
    raceDistanceKm: 42,
    targetRaceTimeMinutes: 140,
    weeksToRace: 2,
  });
  assert.equal(road?.carbsPerHourMin, 60);
  assert.equal(road?.carbsPerHourMax, 90);

  // Long ultra (>6h) → lower ceiling + real-food note.
  const ultra = computeFuelingTarget({
    ...base,
    raceDistanceKm: 100,
    targetRaceTimeMinutes: 600,
    weeksToRace: 2,
  });
  assert.equal(ultra?.carbsPerHourMax, 80);
  assert.match(ultra?.note ?? "", /real food/i);

  // Far out → introduce/build band.
  const early = computeFuelingTarget({
    ...base,
    raceDistanceKm: 42,
    targetRaceTimeMinutes: 140,
    weeksToRace: 14,
  });
  assert.equal(early?.carbsPerHourMax, 45, ">10wk out → build band");

  // Personal tolerance from prose caps the max (~tolerance+10).
  const tol = computeFuelingTarget({
    ...base,
    raceDistanceKm: 100,
    targetRaceTimeMinutes: 600,
    weeksToRace: 2,
    recentFuelingProse: ["managed about 40g/h, gut was ok"],
  });
  assert.ok((tol?.carbsPerHourMax ?? 99) <= 50, "tolerance caps the ceiling");

  // GI trouble → held low + gentle note.
  const gi = computeFuelingTarget({
    ...base,
    raceDistanceKm: 100,
    targetRaceTimeMinutes: 600,
    weeksToRace: 2,
    recentFuelingProse: ["felt nauseous, couldn't keep the gels down"],
  });
  assert.ok((gi?.carbsPerHourMax ?? 99) <= 50);
  assert.match(gi?.note ?? "", /gently|unsettled/i);

  // Memory override wins; absolute floor respected.
  const mem = computeFuelingTarget({
    ...base,
    raceDistanceKm: 42,
    targetRaceTimeMinutes: 140,
    weeksToRace: 2,
    gutToleranceMemoryCarbsPerHour: 35,
  });
  assert.ok((mem?.carbsPerHourMax ?? 99) <= 45);
  assert.ok((mem?.carbsPerHourMin ?? 0) >= 30, "never below the 30 g/h floor");
});

test("sanitize — late-block long-run vert floor (vert goal only), capped at the ramp", async () => {
  const { sanitizeWindowWorkouts } = await import("@/lib/training-plans/sanitize");
  const longWO = genWO({ workoutType: "long", plannedDistanceKm: 20, targetElevationGainM: 100 });
  // 3 weeks out: floor = round(30 × 20 × 0.8) = 480, capped at the macro 600.
  const near = sanitizeWindowWorkouts([longWO], {
    isVert: true,
    weeksToRace: 3,
    raceGainPerKm: 30,
    macroWeekVertM: 600,
  });
  assert.equal(near[0].targetElevationGainM, 480, "long run clamped up to the race floor");
  // Same, but the macro budget caps it lower.
  const capped = sanitizeWindowWorkouts([longWO], {
    isVert: true,
    weeksToRace: 3,
    raceGainPerKm: 30,
    macroWeekVertM: 300,
  });
  assert.equal(capped[0].targetElevationGainM, 300, "never exceeds the macro week's budget");
  // 8 weeks out: outside the specificity window → untouched.
  const far = sanitizeWindowWorkouts([longWO], {
    isVert: true,
    weeksToRace: 8,
    raceGainPerKm: 30,
    macroWeekVertM: 600,
  });
  assert.equal(far[0].targetElevationGainM, 100, "no clamp outside 4 weeks");
  // Flat goal: existing behaviour — elevation nulled.
  const flat = sanitizeWindowWorkouts([longWO], { isVert: false });
  assert.equal(flat[0].targetElevationGainM, null, "flat goal still strips elevation");
});

async function seedDeloadState(U: string) {
  const { pool } = await import("@/lib/db");
  // 3 recent days of worsening + high fatigue, with poor sleep (a second signal).
  await pool.query(
    `INSERT INTO athlete_daily_state
       (user_id, date, fatigue_level, fatigue_trajectory, sleep_quality, source, raw, updated_at)
     VALUES
       ($1, CURRENT_DATE - 1, 'high', 'worsening', 'poor', 'chat', 'wrecked', NOW()),
       ($1, CURRENT_DATE - 2, 'high', 'worsening', 'poor', 'chat', 'shattered', NOW()),
       ($1, CURRENT_DATE - 3, 'high', 'worsening', 'poor', 'chat', 'so tired', NOW())`,
    [U],
  );
}

test("classifyDeloadNeed — chronic worsening fatigue fires; one bad day doesn't", async () => {
  const { pool } = await import("@/lib/db");
  const { classifyDeloadNeed } = await import("@/lib/coach/deload-detector");
  const today = await p4Today();

  const U = "p7-deload-need";
  await seedP4User(U, []);
  await seedDeloadState(U);
  const d = await classifyDeloadNeed(U, today);
  assert.equal(d.need, true, "3 days worsening+high → deload need");
  assert.ok(d.confidence >= 0.5, "two signals → confident enough to offer");

  const ONE = "p7-deload-oneday";
  await seedP4User(ONE, []);
  await pool.query(
    `INSERT INTO athlete_daily_state (user_id, date, fatigue_level, fatigue_trajectory, source, raw, updated_at)
     VALUES ($1, CURRENT_DATE - 1, 'high', 'worsening', 'chat', 'rough day', NOW())`,
    [ONE],
  );
  assert.equal((await classifyDeloadNeed(ONE, today)).need, false, "one bad day → no deload");

  for (const u of [U, ONE]) await pool.query(`DELETE FROM "user" WHERE id = $1`, [u]);
});

test("shouldOfferDeload — gates on structured mode + no pending offer", async () => {
  const { pool } = await import("@/lib/db");
  const { shouldOfferDeload } = await import("@/lib/coach/deload-offer");
  const today = await p4Today();
  const U = "p7-deload-offer";
  await seedP4User(U, []);
  await seedDeloadState(U);

  assert.equal((await shouldOfferDeload(U, today)).offer, true, "structured + signal → offer");

  // A pending ease/deload action suppresses it.
  const { recordCoachAction } = await import("@/lib/coach/agent");
  const pendingId = await recordCoachAction(U, {
    tool: "ease_or_pause_plan",
    tier: 2,
    status: "proposed",
    reason: "x",
  });
  assert.equal((await shouldOfferDeload(U, today)).offer, false, "pending ease → no deload offer");
  await pool.query(`UPDATE coach_actions SET status = 'rejected' WHERE id = $1`, [pendingId]);

  // Flexible mode is already the off-ramp → never deload.
  await pool.query(
    `INSERT INTO training_configurations (user_id, plan_mode) VALUES ($1, 'flexible')`,
    [U],
  );
  assert.equal((await shouldOfferDeload(U, today)).offer, false, "flexible mode → no deload offer");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("deload mutation — accept strips intensity + cuts volume; undo restores", async () => {
  const { pool } = await import("@/lib/db");
  const { recordCoachAction } = await import("@/lib/coach/agent");
  const { resolveAction } = await import("@/lib/coach/action-resolve");
  const { getWorkoutByDate } = await import("@/lib/training-plans/store");
  const { getNoRunWindowsByUserId } = await import("@/lib/dashboard/no-run-windows");
  const today = await p4Today();
  const U = "p7-deload-apply";
  await seedP4User(U, [
    { id: "dl-t", days: 1, type: "tempo", status: "planned", km: 10, dur: 60,
      structure: [{ label: "Rep", detail: "hard", durationMin: 5, durationSec: null }] },
    { id: "dl-l", days: 3, type: "long", status: "planned", km: 20, dur: 120 },
  ]);
  const id = await recordCoachAction(U, {
    tool: "offer_deload",
    tier: 1,
    status: "proposed",
    reason: "chronic fatigue",
    params: { startDate: today, endDate: addUTC(today, 6) },
  });

  const res = await resolveAction(U, id, "accept");
  assert.equal(res.status, "applied");
  const t = await getWorkoutByDate(U, addUTC(today, 1));
  assert.equal(t?.workoutType, "easy", "tempo → easy");
  assert.equal(t?.plannedDistanceKm, 5, "volume halved");
  assert.equal(t?.targetPaceMinSPerKm, null, "pace stripped");
  assert.equal((t?.structure ?? []).length, 0, "reps stripped");
  const l = await getWorkoutByDate(U, addUTC(today, 3));
  assert.equal(l?.plannedDistanceKm, 12, "long cut to 60%");
  assert.equal((await getNoRunWindowsByUserId(U)).length, 0, "deload creates no no-run window");

  await resolveAction(U, id, "undo");
  const tBack = await getWorkoutByDate(U, addUTC(today, 1));
  assert.equal(tBack?.workoutType, "tempo", "undo restored the tempo");
  assert.equal(tBack?.plannedDistanceKm, 10);
  assert.equal((tBack?.structure ?? []).length, 1, "undo restored the reps");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("maybeOfferDeload — posts once, then yields to any coach message that day", async () => {
  const { pool } = await import("@/lib/db");
  const { maybeOfferDeload } = await import("@/lib/coach/deload-offer");
  const U = "p7-deload-guard";
  await seedP4User(U, []);
  await seedDeloadState(U);

  assert.equal(await maybeOfferDeload(U), true, "fires when quiet + state warrants it");
  const msgs = await pool.query(
    `SELECT 1 FROM coach_messages WHERE user_id = $1 AND role = 'coach'`,
    [U],
  );
  assert.equal(msgs.rowCount, 1, "one offer message posted");
  // It just posted a coach message today → the same-day guard suppresses a re-run
  // (and would suppress stacking on a flexible offer / feedback that spoke today).
  assert.equal(await maybeOfferDeload(U), false, "does not stack a second message today");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("race mutations — regen signal: anchor change → true, B/C race → false", async () => {
  const { pool } = await import("@/lib/db");
  const { createRace, deleteRace, getTrainingConfigurationByUserId } = await import(
    "@/lib/dashboard/user-settings"
  );
  const today = await p4Today();
  const U = "p7-anchor-signal";
  await seedP4User(U, []);
  await pool.query(
    `INSERT INTO training_configurations (user_id, goal_type) VALUES ($1, 'general')`,
    [U],
  );

  // Adding an A race moves the anchor → the route should regenerate the plan.
  const a = await createRace(U, {
    raceDate: addUTC(today, 80),
    priority: "A",
    distance: 50,
    distanceUnit: "km",
  });
  assert.equal(a.anchorChanged, true, "new A race → anchor changed");
  assert.equal(
    (await getTrainingConfigurationByUserId(U))?.goalType,
    "race",
    "config flips to a race goal",
  );

  // A B race that doesn't touch the anchor → no change, no regen.
  const b = await createRace(U, {
    raceDate: addUTC(today, 20),
    priority: "B",
    distance: 10,
    distanceUnit: "km",
  });
  assert.equal(b.anchorChanged, false, "B race leaves the anchor untouched");

  // Removing the anchor re-anchors (to general here) → regenerate.
  assert.equal(
    await deleteRace(a.race.raceId, U),
    true,
    "deleting the anchor race → changed",
  );
  assert.equal(
    (await getTrainingConfigurationByUserId(U))?.goalType,
    "general",
    "falls back to general with no future A",
  );

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
});

test("normalizeStructure — numbered labels + drifting recovery fold into one N×", async () => {
  const { normalizeStructure } = await import("@/lib/training-plans/sanitize");
  const { groupSegments } = await import("@/lib/coach/session-format");
  const rep = (n: number) => ({
    label: `Rep ${n}`,
    detail: "Hard VO2max effort",
    durationMin: 3,
    durationSec: null,
    targetPaceMinSPerKm: 335,
    targetPaceMaxSPerKm: 345,
  });
  const rec = (n: number, min: number) => ({
    label: `Recovery ${n}`,
    detail: "Easy jog",
    durationMin: min,
    durationSec: null,
    targetPaceMinSPerKm: 420,
    targetPaceMaxSPerKm: 440,
  });
  // The exact Thursday workout: numbered labels, last recovery 3 min not 2.
  const structure = [
    { label: "Warm-up", detail: "Easy", durationMin: 15, durationSec: null },
    rep(1), rec(1, 2), rep(2), rec(2, 2), rep(3), rec(3, 2),
    rep(4), rec(4, 2), rep(5), rec(5, 3),
    { label: "Cool-down", detail: "Easy", durationMin: 10, durationSec: null },
  ];
  const groups = groupSegments(normalizeStructure(structure as never));
  const repeat = groups.find((g) => g.reps > 1);
  assert.ok(repeat, "the reps fold into a repeat block");
  assert.equal(repeat!.reps, 5, "all five cycles fold (3-min recovery snapped to 2)");
  assert.deepEqual(
    repeat!.segments.map((s) => s.label),
    ["Rep", "Recovery"],
    "labels de-numbered to a single repeated cycle",
  );
  assert.equal(repeat!.segments[1].durationMin, 2, "recovery snapped to the 2-min mode");
  // Warm-up and cool-down stay their own single steps.
  assert.equal(groups[0].reps, 1);
  assert.equal(groups[groups.length - 1].reps, 1);
});

test("normalizeStructure — a paced progression is NOT collapsed", async () => {
  const { normalizeStructure } = await import("@/lib/training-plans/sanitize");
  const { groupSegments } = await import("@/lib/coach/session-format");
  // Reps at DIFFERENT paces (a progression) → different relaxed keys → no fold,
  // no snapping.
  const prog = [
    { label: "Rep 1", detail: "x", durationMin: 3, durationSec: null, targetPaceMinSPerKm: 360, targetPaceMaxSPerKm: 370 },
    { label: "Recovery 1", detail: "y", durationMin: 2, durationSec: null, targetPaceMinSPerKm: 420, targetPaceMaxSPerKm: 440 },
    { label: "Rep 2", detail: "x", durationMin: 3, durationSec: null, targetPaceMinSPerKm: 345, targetPaceMaxSPerKm: 355 },
    { label: "Recovery 2", detail: "y", durationMin: 2, durationSec: null, targetPaceMinSPerKm: 420, targetPaceMaxSPerKm: 440 },
    { label: "Rep 3", detail: "x", durationMin: 3, durationSec: null, targetPaceMinSPerKm: 330, targetPaceMaxSPerKm: 340 },
  ];
  const normalized = normalizeStructure(prog as never);
  // Durations untouched, and the differently-paced reps never merge.
  assert.deepEqual(normalized.map((s) => s.targetPaceMinSPerKm), [360, 420, 345, 420, 330]);
  const groups = groupSegments(normalized);
  assert.ok(
    !groups.some((g) => g.reps > 1 && g.segments[0].label === "Rep"),
    "differently-paced reps are not collapsed",
  );
});

test("normalizeStructure — a deliberately long recovery is left alone", async () => {
  const { normalizeStructure } = await import("@/lib/training-plans/sanitize");
  const { groupSegments } = await import("@/lib/coach/session-format");
  const rep = (n: number) => ({ label: `Rep ${n}`, detail: "x", durationMin: 3, durationSec: null, targetPaceMinSPerKm: 335, targetPaceMaxSPerKm: 345 });
  const rec = (n: number, min: number) => ({ label: `Recovery ${n}`, detail: "y", durationMin: min, durationSec: null, targetPaceMinSPerKm: 420, targetPaceMaxSPerKm: 440 });
  // Last recovery is 10 min — a real long recovery, well outside snap tolerance.
  const structure = [rep(1), rec(1, 2), rep(2), rec(2, 2), rep(3), rec(3, 2), rep(4), rec(4, 2), rep(5), rec(5, 10)];
  const normalized = normalizeStructure(structure as never);
  assert.equal(normalized[9].durationMin, 10, "the 10-min recovery is NOT shortened");
  const groups = groupSegments(normalized);
  assert.ok(groups.some((g) => g.reps === 4), "first four cycles still fold to 4×");
  assert.ok(!groups.some((g) => g.reps === 5), "but not a false 5×");
});

test("paceZones — Riegel from race seed; offsets from Zone-2", async () => {
  const { paceZones } = await import("@/lib/training-plans/generate-zones");
  // 20:00 5K → 240 s/km race pace.
  const z = paceZones({ raceTimeMinutes: 20, raceDistanceKm: 5, zone2SecPerKm: null });
  assert.equal(z?.confidence, "high");
  assert.ok(z!.vo2SecPerKm < z!.thresholdSecPerKm, "VO2max faster than LT");
  assert.ok(z!.thresholdSecPerKm < z!.marathonSecPerKm, "LT faster than MP");
  assert.ok(z!.marathonSecPerKm < z!.easySecPerKm, "MP faster than easy");
  assert.ok(
    z!.thresholdSecPerKm > 240 && z!.thresholdSecPerKm < 280,
    "LT ~4:10–4:40 for a 20-min 5K",
  );
  // Zone-2-only seed → low confidence, easy == seed.
  const z2 = paceZones({ raceTimeMinutes: null, raceDistanceKm: null, zone2SecPerKm: 360 });
  assert.equal(z2?.confidence, "low");
  assert.equal(z2!.easySecPerKm, 360);
  assert.ok(z2!.thresholdSecPerKm < 360, "LT faster than easy");
  // No seed → null (effort-based only).
  assert.equal(
    paceZones({ raceTimeMinutes: null, raceDistanceKm: null, zone2SecPerKm: null }),
    null,
  );
});

test("workout-library — prescriptions + week-session selection", async () => {
  const { prescription, pickWeekSessions, renderWeekSessions } = await import(
    "@/lib/training-plans/workout-library"
  );
  const { selectMethodology } = await import("@/lib/training-plans/methodology");
  const { paceZones } = await import("@/lib/training-plans/generate-zones");
  const z = paceZones({ raceTimeMinutes: 20, raceDistanceKm: 5, zone2SecPerKm: null });

  // Prescriptions: reps stated, paces filled, one-segment rule, 8-min hill cap.
  const vo2 = prescription("vo2max", z, { reps: 6 });
  assert.match(vo2, /6 ×/);
  assert.match(vo2, /own segment/i);
  assert.match(vo2, /\d:\d\d–\d:\d\d\/km/, "VO2 pace range filled");
  const hills = prescription("hillReps", z, { minutes: 12 });
  assert.match(hills, /8min/, "hill rep capped to 8 min");
  assert.doesNotMatch(hills, /12min/);
  // No pace seed → effort/RPE-led, with no pace clause at all.
  const ltNoPace = prescription("ltTempo", null, {});
  assert.match(ltNoPace, /RPE/, "effort/RPE-led when no pace seed");
  assert.doesNotMatch(ltNoPace, /\d:\d\d–\d:\d\d\/km/, "no pace range without a seed");

  const mk = (distanceKm: number, surface: string, gainPerKm: number | null) =>
    selectMethodology({ distanceKm, surface: surface as never, isRace: true, gainPerKm });

  // 5K → VO2max-primary; half → LT-primary; marathon → MP long-run endurance.
  assert.equal(pickWeekSessions({ methodology: mk(5, "pavement", null), phase: "build", availableDays: 4, isInTaper: false }).quality[0], "vo2max");
  assert.equal(pickWeekSessions({ methodology: mk(21.1, "pavement", null), phase: "build", availableDays: 5, isInTaper: false }).quality[0], "ltTempo");
  const mar = pickWeekSessions({ methodology: mk(42.2, "pavement", null), phase: "build", availableDays: 5, isInTaper: false });
  assert.deepEqual(mar.endurance, ["mpLongRun"]);

  // Trail ultra → climbing quality + back-to-back endurance.
  const ultra = pickWeekSessions({ methodology: mk(50, "technical_trail", 40), phase: "build", availableDays: 6, isInTaper: false });
  assert.deepEqual(ultra.endurance, ["backToBack"]);
  assert.ok(ultra.quality.includes("effortClimb"));

  // Technical trail half (overlay 0.7) folds in hill/downhill work when a
  // performance phase allows multiple quality touches.
  const trailHalf = pickWeekSessions({ methodology: mk(21.1, "technical_trail", 71), phase: "build", availableDays: 6, isInTaper: false });
  assert.equal(trailHalf.quality.length, 1, "default conservative cap keeps one quality session");
  const trailHalfSpeed = pickWeekSessions({
    methodology: mk(21.1, "technical_trail", 71),
    phase: "build",
    trainingPhaseKey: "speed_economy",
    availableDays: 6,
    isInTaper: false,
    allowMultipleQuality: true,
  });
  assert.ok(trailHalfSpeed.quality.includes("hillReps"));
  const trailHalfPb = pickWeekSessions({
    methodology: mk(21.1, "technical_trail", 71),
    phase: "build",
    trainingPhaseKey: "race_specific",
    availableDays: 6,
    isInTaper: false,
    allowMultipleQuality: true,
  });
  assert.ok(trailHalfPb.quality.includes("downhillReps"));
  assert.deepEqual(trailHalfPb.endurance, ["longRun"], "sub-50K trail blends keep one long run");

  // Quality defaults to one hard session; taper keeps a single sharpener.
  assert.equal(pickWeekSessions({ methodology: mk(5, "pavement", null), phase: "build", availableDays: 2, isInTaper: false }).quality.length, 1, "2-day athlete → 1 quality");
  assert.equal(pickWeekSessions({ methodology: mk(5, "pavement", null), phase: "taper", availableDays: 5, isInTaper: true }).quality.length, 1, "taper → 1 quality");

  // Phase scaling: a taper REDUCES volume vs peak (keeps intensity) — taper must
  // not mirror peak's rep count.
  const pick5k = (phase: string, isInTaper: boolean) =>
    pickWeekSessions({ methodology: mk(5, "pavement", null), phase, availableDays: 5, isInTaper });
  assert.match(renderWeekSessions(pick5k("peak", false), "peak", z), /6 ×/, "peak VO2 = 6 reps");
  assert.match(renderWeekSessions(pick5k("taper", true), "taper", z), /4 ×/, "taper VO2 = 4 reps (reduced)");
});

test("weekly-rhythm — places long runs, spaces quality, and repairs drift", async () => {
  const { buildWeeklyRhythm, enforceWeeklyRhythm } = await import(
    "@/lib/training-plans/weekly-rhythm"
  );

  const rhythm = buildWeeklyRhythm({
    startDate: "2026-06-22", // Monday
    days: 14,
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    preferredLongRunDay: "Sun",
    picked: { quality: ["ltTempo", "vo2max"], endurance: ["longRun"] },
  });

  const firstSunday = rhythm.find((s) => s.date === "2026-06-28");
  const nextMonday = rhythm.find((s) => s.date === "2026-06-29");
  assert.equal(firstSunday?.kind, "long", "preferred Sunday gets the long run");
  assert.equal(nextMonday?.kind, "rest", "full weeks keep a no-running rest day");
  assert.ok(
    rhythm
      .filter((s) => s.date >= "2026-06-22" && s.date <= "2026-06-28")
      .some((s) => s.kind === "rest"),
    "all-7 availability still gets one full rest day",
  );
  const hardDates = rhythm
    .filter((s) => s.kind === "quality" || s.kind === "long")
    .map((s) => s.date);
  for (let i = 1; i < hardDates.length; i += 1) {
    assert.notEqual(
      addUTC(hardDates[i - 1], 1),
      hardDates[i],
      "hard sessions are not adjacent",
    );
  }

  const drifted = [
    {
      date: "2026-06-27",
      description: "Long run",
      workoutType: "long",
      plannedDistanceKm: 18,
      plannedDurationMin: 120,
      targetPaceMinSPerKm: null,
      targetPaceMaxSPerKm: null,
      targetHrZone: null,
      targetElevationGainM: null,
      structure: [],
      coachRationale: null,
    },
    {
      date: "2026-06-28",
      description: "Easy run",
      workoutType: "easy",
      plannedDistanceKm: 8,
      plannedDurationMin: 50,
      targetPaceMinSPerKm: null,
      targetPaceMaxSPerKm: null,
      targetHrZone: 2,
      targetElevationGainM: null,
      structure: [],
      coachRationale: null,
    },
  ];
  const repaired = enforceWeeklyRhythm(
    drifted,
    rhythm.filter((s) => s.date === "2026-06-27" || s.date === "2026-06-28"),
  );
  assert.equal(
    repaired.find((w) => w.date === "2026-06-28")?.workoutType,
    "long",
    "long-run prescription is moved onto the deterministic long-run day",
  );
});

test("weekly-rhythm — unavailable day satisfies rest, race-consuming rest gets replaced", async () => {
  const { buildWeeklyRhythm } = await import("@/lib/training-plans/weekly-rhythm");
  const withUnavailable = buildWeeklyRhythm({
    startDate: "2026-06-22",
    days: 7,
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    preferredLongRunDay: "Sat",
    picked: { quality: ["ltTempo"], endurance: ["longRun"] },
  });
  assert.equal(
    withUnavailable.filter((s) => s.kind === "rest").length,
    1,
    "one unavailable day is the deterministic rest day; no extra rest is forced",
  );
  assert.equal(withUnavailable.find((s) => s.date === "2026-06-28")?.kind, "rest");

  const withRaceOnUnavailable = buildWeeklyRhythm({
    startDate: "2026-06-22",
    days: 7,
    availableDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    preferredLongRunDay: "Sat",
    picked: { quality: ["ltTempo"], endurance: ["longRun"] },
    raceDates: ["2026-06-28"],
  });
  assert.equal(withRaceOnUnavailable.find((s) => s.date === "2026-06-28")?.kind, "race");
  const replacementRestDates = withRaceOnUnavailable
    .filter((s) => s.kind === "rest")
    .map((s) => s.date);
  assert.ok(
    replacementRestDates.length >= 1,
    "if a race consumes the unavailable day, another no-running day is selected",
  );
  assert.ok(
    !replacementRestDates.includes("2026-06-28"),
    "the replacement rest does not overwrite the race",
  );
});

test("weekly-rhythm — ultra back-to-back lands on adjacent preferred weekend", async () => {
  const { buildWeeklyRhythm } = await import("@/lib/training-plans/weekly-rhythm");
  const rhythm = buildWeeklyRhythm({
    startDate: "2026-06-22",
    days: 7,
    availableDays: ["Fri", "Sat", "Sun"],
    preferredLongRunDay: "Sun",
    picked: { quality: ["effortClimb"], endurance: ["backToBack"] },
  });
  assert.equal(rhythm.find((s) => s.date === "2026-06-27")?.kind, "long");
  assert.equal(rhythm.find((s) => s.date === "2026-06-28")?.kind, "long");
  assert.equal(
    rhythm.filter((s) => s.kind === "quality").length,
    1,
    "remaining day carries the climb quality session",
  );
});

test("weekly-rhythm — Saturday preference is the main ultra back-to-back day", async () => {
  const { buildWeeklyRhythm } = await import("@/lib/training-plans/weekly-rhythm");
  const rhythm = buildWeeklyRhythm({
    startDate: "2026-06-22",
    days: 7,
    availableDays: ["Fri", "Sat", "Sun"],
    preferredLongRunDay: "Sat",
    picked: { quality: ["effortClimb"], endurance: ["backToBack"] },
  });
  assert.equal(
    rhythm.find((s) => s.date === "2026-06-27")?.reason,
    "ultra/trail endurance day 1",
    "Saturday preference starts the pair, so it is the main/longer day",
  );
  assert.equal(
    rhythm.find((s) => s.date === "2026-06-28")?.reason,
    "ultra/trail endurance day 2",
  );
  assert.notEqual(
    rhythm.find((s) => s.date === "2026-06-26")?.kind,
    "long",
    "Friday is not mislabeled as the main long run",
  );
});

test("weekly-rhythm — short partial starter weeks are easy on-ramps", async () => {
  const { buildWeeklyRhythm } = await import("@/lib/training-plans/weekly-rhythm");
  const rhythm = buildWeeklyRhythm({
    startDate: "2026-06-26", // Friday: three structured days remain.
    days: 17,
    availableDays: ["Fri", "Sat", "Sun", "Mon", "Tue", "Wed", "Thu"],
    preferredLongRunDay: "Sun",
    picked: { quality: ["ltTempo", "vo2max"], endurance: ["longRun"] },
  });
  const partial = rhythm.filter((s) => s.date <= "2026-06-28");
  assert.equal(
    partial.filter((s) => s.kind === "long" || s.kind === "quality").length,
    0,
    "Fri-Sun starter fragment has no fake short long run or quality",
  );
  assert.equal(
    rhythm.find((s) => s.date === "2026-07-05")?.kind,
    "long",
    "the following full week gets the real long run",
  );
});

test("racePrep — A/B/C plan levers + single-source taper", async () => {
  const { racePrep } = await import("@/lib/training-plans/race-prep");
  const a = racePrep("A");
  assert.equal(a.injectType, "race");
  assert.equal(a.triggersLifecycleTransition, true);
  assert.equal(a.taperLeadDays, 21); // default TAPER_WEEKS (3) * 7
  assert.equal(racePrep("A", 2).taperLeadDays, 14, "5K-anchor taper window = 2 weeks");
  assert.equal(racePrep("A", 4).taperLeadDays, 28, "ultra-anchor taper window = 4 weeks");
  const b = racePrep("B");
  assert.equal(b.injectType, "hard");
  assert.equal(b.triggersLifecycleTransition, false);
  const c = racePrep("C");
  assert.equal(c.injectType, "none");
  assert.equal(c.recoveryCostDays, 0);

  // methodologyFromRace routes a race on its own distance/surface.
  const { methodologyFromRace } = await import("@/lib/training-plans/methodology");
  assert.equal(
    methodologyFromRace({ distance: 10, distanceUnit: "km", targetSurface: "pavement", elevationGain: null, elevationUnit: null } as never).bookKey,
    "pfitzingerFRR",
  );
  assert.equal(
    methodologyFromRace({ distance: 50, distanceUnit: "km", targetSurface: "technical_trail", elevationGain: 2000, elevationUnit: "m" } as never).taperWeeks,
    4,
    "trail ultra → 4-week taper",
  );
});

// End-to-end (minus OpenAI): a real A+B+C calendar in the DB → the planning
// contract reflects it, with the taper window from the anchor's methodology.
test("getRaceCalendarForPlanning — A+B+C block from the DB", async () => {
  const { pool } = await import("@/lib/db");
  const { createRace, getUserTimezone } = await import("@/lib/dashboard/user-settings");
  const { getRaceCalendarForPlanning } = await import("@/lib/training-plans/race-calendar");
  const { todayInTimeZone } = await import("@/lib/time");
  const uid = "test-user";
  await pool.query(`DELETE FROM races WHERE user_id = $1`, [uid]);
  const today = todayInTimeZone(await getUserTimezone(uid));
  await createRace(uid, { raceDate: addUTC(today, 90), priority: "A", distance: 42.2, distanceUnit: "km" });
  await createRace(uid, { raceDate: addUTC(today, 14), priority: "B", distance: 10, distanceUnit: "km" });
  await createRace(uid, { raceDate: addUTC(today, 7), priority: "C", distance: 5, distanceUnit: "km" });

  const cal = await getRaceCalendarForPlanning(uid);
  assert.equal(cal.anchorRace?.priority, "A");
  assert.equal(cal.currentBlock?.endDate, addUTC(today, 90), "block ends on the A");
  assert.deepEqual(
    cal.racesInBlock.map((x) => x.race.priority).sort(),
    ["B", "C"],
    "B + C are in the block",
  );
  assert.equal(
    cal.racesInBlock.find((x) => x.race.priority === "B")?.prep.injectType,
    "hard",
  );
  assert.equal(cal.conflictingAnchors.length, 0);
});

test("racePriorityPolicy — close A races must be prioritised, tune-up 5Ks can pass", async () => {
  const { assessRacePriorityPolicy } = await import(
    "@/lib/training-plans/race-priority-policy"
  );
  const today = "2026-06-15";
  const baseRace: Race = {
    raceId: "a-5k",
    userId: "u",
    name: null,
    raceDate: addUTC(today, 28),
    priority: "A" as const,
    distance: 5,
    distanceUnit: "km" as const,
    elevationGain: null,
    elevationUnit: null,
    targetSurface: "pavement" as const,
    targetTimeMinutes: null,
    ambition: null,
    notes: null,
    status: "planned" as const,
    completedAt: null,
    resultTimeMinutes: null,
    resultDistance: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const closeA = assessRacePriorityPolicy({
    races: [baseRace],
    today,
    proposed: {
      raceDate: addUTC(today, 14),
      priority: "A",
      distance: 5,
      distanceUnit: "km",
      targetSurface: "pavement",
    },
  });
  assert.equal(closeA.status, "needs_priority_resolution");
  assert.equal(closeA.code, "race_priority_conflict");

  const tuneUp = assessRacePriorityPolicy({
    races: [baseRace],
    today,
    proposed: {
      raceDate: addUTC(today, 14),
      priority: "B",
      distance: 5,
      distanceUnit: "km",
      targetSurface: "pavement",
    },
  });
  assert.equal(tuneUp.status, "accepted");

  const marathonA = {
    ...baseRace,
    raceId: "a-marathon",
    raceDate: addUTC(today, 90),
    distance: 42.2,
  };
  const marathonConflict = assessRacePriorityPolicy({
    races: [marathonA],
    today,
    proposed: {
      raceDate: addUTC(today, 118),
      priority: "A",
      distance: 42.2,
      distanceUnit: "km",
      targetSurface: "pavement",
    },
  });
  assert.equal(marathonConflict.status, "needs_priority_resolution");
  assert.equal(marathonConflict.audit.requiredGapDays, 112);
});

test("racePriorityPolicy — huge tune-ups before smaller A races are blocked", async () => {
  const { assessRacePriorityPolicy } = await import(
    "@/lib/training-plans/race-priority-policy"
  );
  const today = "2026-06-15";
  const mkA = (over: Partial<Race>): Race =>
    ({
      raceId: "anchor",
      userId: "u",
      name: null,
      raceDate: addUTC(today, 90),
      priority: "A" as const,
      distance: 50,
      distanceUnit: "km" as const,
      elevationGain: 2000,
      elevationUnit: "m" as const,
      targetSurface: "technical_trail" as const,
      targetTimeMinutes: null,
      ambition: null,
      notes: null,
      status: "planned" as const,
      completedAt: null,
      resultTimeMinutes: null,
      resultDistance: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...over,
    });

  const hundredMileB = assessRacePriorityPolicy({
    races: [mkA({})],
    today,
    proposed: {
      raceDate: addUTC(today, 45),
      priority: "B",
      distance: 160.9,
      distanceUnit: "km",
      elevationGain: 6000,
      elevationUnit: "m",
      targetSurface: "technical_trail",
    },
  });
  assert.equal(hundredMileB.status, "needs_priority_resolution");
  assert.equal(hundredMileB.code, "race_burden_mismatch");
  assert.match(hundredMileB.message, /100 miler is too costly/);

  const marathonWith5kTuneUp = assessRacePriorityPolicy({
    races: [
      mkA({
        raceId: "road-marathon",
        raceDate: addUTC(today, 60),
        distance: 42.2,
        elevationGain: 0,
        targetSurface: "pavement",
      }),
    ],
    today,
    proposed: {
      raceDate: addUTC(today, 46),
      priority: "B",
      distance: 5,
      distanceUnit: "km",
      targetSurface: "pavement",
    },
  });
  assert.equal(marathonWith5kTuneUp.status, "accepted");

  const hundredMileWith50kTuneUp = assessRacePriorityPolicy({
    races: [
      mkA({
        raceId: "hundred-mile",
        raceDate: addUTC(today, 120),
        distance: 160.9,
      }),
    ],
    today,
    proposed: {
      raceDate: addUTC(today, 60),
      priority: "B",
      distance: 50,
      distanceUnit: "km",
      elevationGain: 2000,
      elevationUnit: "m",
      targetSurface: "technical_trail",
    },
  });
  assert.equal(hundredMileWith50kTuneUp.status, "accepted");

  const taperBurden = assessRacePriorityPolicy({
    races: [
      mkA({
        raceId: "hundred-mile",
        raceDate: addUTC(today, 60),
        distance: 160.9,
      }),
    ],
    today,
    proposed: {
      raceDate: addUTC(today, 40),
      priority: "C",
      distance: 50,
      distanceUnit: "km",
      elevationGain: 2000,
      elevationUnit: "m",
      targetSurface: "technical_trail",
    },
  });
  assert.equal(taperBurden.status, "rejected");
});

test("racePriorityPolicy — B/C races without an A are checked against the no-race target", async () => {
  const { assessRacePriorityPolicy } = await import(
    "@/lib/training-plans/race-priority-policy"
  );
  const today = "2026-06-15";
  const halfTarget = {
    goalType: "general",
    priorityRaceDistanceKm: 21.1,
    targetDistance: null,
    targetDistanceUnit: null,
    targetElevationGain: null,
    targetElevationUnit: null,
    targetSurface: "pavement",
  } as TrainingConfiguration;

  const shortTuneUp = assessRacePriorityPolicy({
    races: [],
    today,
    training: halfTarget,
    proposed: {
      raceDate: addUTC(today, 21),
      priority: "B",
      distance: 10,
      distanceUnit: "km",
      targetSurface: "pavement",
    },
  });
  assert.equal(shortTuneUp.status, "accepted");

  const fiftyK = assessRacePriorityPolicy({
    races: [],
    today,
    training: halfTarget,
    proposed: {
      raceDate: addUTC(today, 70),
      priority: "B",
      distance: 50,
      distanceUnit: "km",
      elevationGain: 2000,
      elevationUnit: "m",
      targetSurface: "technical_trail",
    },
  });
  assert.equal(fiftyK.status, "needs_priority_resolution");
  assert.equal(fiftyK.code, "race_priority_conflict");
  assert.equal(fiftyK.audit.reason, "tuneup_exceeds_no_race_training_target");
  assert.equal(fiftyK.audit.softAnchorDistanceKm, 21.1);
  assert.equal(fiftyK.audit.softAnchorBurdenClass, "road_half");
  assert.match(fiftyK.message, /too demanding/);
  assert.ok(fiftyK.options.some((option) => option.includes("A race")));

  const road10kTarget = {
    ...halfTarget,
    priorityRaceDistanceKm: 10,
  } as TrainingConfiguration;
  const trailMarathon = assessRacePriorityPolicy({
    races: [],
    today,
    training: road10kTarget,
    proposed: {
      raceDate: addUTC(today, 56),
      priority: "C",
      distance: 42.2,
      distanceUnit: "km",
      elevationGain: 1800,
      elevationUnit: "m",
      targetSurface: "technical_trail",
    },
  });
  assert.equal(trailMarathon.status, "needs_priority_resolution");
  assert.ok(trailMarathon.options.length >= 3, "runner gets options, not a dead end");

  const noTargetShort = assessRacePriorityPolicy({
    races: [],
    today,
    training: null,
    proposed: {
      raceDate: addUTC(today, 14),
      priority: "B",
      distance: 5,
      distanceUnit: "km",
      targetSurface: "pavement",
    },
  });
  assert.equal(noTargetShort.status, "accepted");

  const noTargetUltra = assessRacePriorityPolicy({
    races: [],
    today,
    training: null,
    proposed: {
      raceDate: addUTC(today, 60),
      priority: "B",
      distance: 50,
      distanceUnit: "km",
      targetSurface: "technical_trail",
    },
  });
  assert.equal(noTargetUltra.status, "needs_priority_resolution");
  assert.equal(noTargetUltra.audit.reason, "tuneup_without_training_anchor");
});

// ── Phase 2: coach-action atomicity ────────────────────────────────────────
// The propose→accept→undo mutators now run inside withUserLockAndTransaction so
// a partway failure leaves NOTHING behind (no half-applied plan, no orphaned
// no-run window). These exercise the real primitive + the pause/restore path.

// The transaction primitive: a throw inside the callback rolls back every write
// done through the client; a clean return commits. createNoRunWindow is the
// canary — if it ignored the passed client, the throw case would leak a row.
test("withUserLockAndTransaction: throw rolls back, return commits", async () => {
  const { pool } = await import("@/lib/db");
  const { withUserLockAndTransaction } = await import("@/lib/locks");
  const { createNoRunWindow, deleteNoRunWindow } = await import(
    "@/lib/dashboard/no-run-windows"
  );
  const uid = "p2-tx";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'P2 Tx', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );

  const countWindows = async () => {
    const r = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM no_run_windows WHERE user_id = $1`,
      [uid],
    );
    return r.rows[0].n;
  };

  // Throw after a write → rolled back.
  await assert.rejects(
    withUserLockAndTransaction(uid, { blocking: true }, async (client) => {
      await createNoRunWindow(
        uid,
        { startDate: "2030-01-01", endDate: "2030-01-07", reason: "boom" },
        client,
      );
      throw new Error("boom");
    }),
  );
  assert.equal(await countWindows(), 0, "rolled-back insert must not persist");

  // Clean return → committed.
  const ret = await withUserLockAndTransaction(
    uid,
    { blocking: true },
    async (client) => {
      await createNoRunWindow(
        uid,
        { id: "p2-w1", startDate: "2030-02-01", endDate: "2030-02-07" },
        client,
      );
      return "ok";
    },
  );
  assert.equal(ret, "ok");
  assert.equal(await countWindows(), 1, "committed insert must persist");

  // A throw AFTER a delete rolls the delete back too (row survives).
  await assert.rejects(
    withUserLockAndTransaction(uid, { blocking: true }, async (client) => {
      await deleteNoRunWindow(uid, "p2-w1", client);
      throw new Error("boom");
    }),
  );
  assert.equal(await countWindows(), 1, "rolled-back delete must not persist");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// The xact-level lock shares Postgres's advisory-lock key space with the
// session-level withUserLock, so a non-blocking attempt skips its callback while
// another holder has the lock — the concurrency claim the accept path relies on.
test("withUserLockAndTransaction: non-blocking yields to a held lock", async () => {
  const { pool } = await import("@/lib/db");
  const { withUserLockAndTransaction } = await import("@/lib/locks");
  const uid = "p2-lock";

  const holder = await pool.connect();
  try {
    await holder.query("SELECT pg_advisory_lock(hashtext($1))", [uid]);
    let ran = false;
    const result = await withUserLockAndTransaction(
      uid,
      { blocking: false },
      async () => {
        ran = true;
        return "ran";
      },
    );
    assert.equal(result, null, "should not acquire a held lock");
    assert.equal(ran, false, "callback must not run when the lock is held");
  } finally {
    await holder.query("SELECT pg_advisory_unlock(hashtext($1))", [uid]);
    holder.release();
  }
});

// The injury pause: rest-days + the no-run window commit together; Undo restores
// both; and a window-create failure (bad date) rolls the rest-days back too.
test("pause + restore are atomic (rest-days and no-run window together)", async () => {
  const { pool } = await import("@/lib/db");
  const { pausePlanInRangeTx, restoreWorkoutSnapshotsTx, snapshotRangeTx } =
    await import("@/lib/coach/adapt");
  const { withUserLockAndTransaction } = await import("@/lib/locks");
  const { getUserTimezone } = await import("@/lib/dashboard/user-settings");
  const { todayInTimeZone } = await import("@/lib/time");
  const uid = "p2-pause";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'P2 Pause', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_plans (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ('p2-plan', $1, 'generated', CURRENT_DATE, 4, CURRENT_DATE + 13)`,
    [uid],
  );
  // Two future quality days, no Intervals event id (so republish makes no network
  // call). Dates +2/+3 stay inside the window under any ±1d timezone skew.
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        workout_type, planned_distance_km, planned_duration_min, structure, status, week_number)
     VALUES
       ('p2-wo-a', 'p2-plan', $1, CURRENT_DATE + 2, 'Tempo 8k', 'p2-ext-a',
        'tempo', 8, 45, '[]'::jsonb, 'planned', 1),
       ('p2-wo-b', 'p2-plan', $1, CURRENT_DATE + 3, 'Long 20k', 'p2-ext-b',
        'long', 20, 130, '[]'::jsonb, 'planned', 1)`,
    [uid],
  );

  const start = "2000-01-01"; // clamps up to today inside the mutator
  const wideEnd = "2099-01-01"; // clamps down to the window end
  const typesById = async () => {
    const r = await pool.query<{ id: string; t: string }>(
      `SELECT id, workout_type AS t FROM training_plan_workouts WHERE user_id = $1 ORDER BY id`,
      [uid],
    );
    return Object.fromEntries(r.rows.map((x) => [x.id, x.t]));
  };
  const windowCount = async (id: string) => {
    const r = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM no_run_windows WHERE user_id = $1 AND id = $2`,
      [uid, id],
    );
    return r.rows[0].n;
  };

  // Mirror the wrapper the accept/undo path replaced: drive each *Tx core under a
  // per-user lock+tx (the standalone wrappers are gone; production wraps the same
  // way inside action-resolve). `today` is derived as the wrappers used to.
  const today = todayInTimeZone(await getUserTimezone(uid));
  const pause = (s: string, e: string, reason: string, winId: string) =>
    withUserLockAndTransaction(uid, { blocking: true }, (client) =>
      pausePlanInRangeTx(client, uid, s, e, reason, winId, today),
    );

  const before = await snapshotRangeTx(pool, uid, start, wideEnd, today);
  assert.equal(before.length, 2, "both future days captured for undo");

  // Pause → both days rest AND the window exists.
  await pause(start, wideEnd, "knee niggle", "p2-win");
  const paused = await typesById();
  assert.equal(paused["p2-wo-a"], "rest");
  assert.equal(paused["p2-wo-b"], "rest");
  assert.equal(await windowCount("p2-win"), 1, "no-run window committed with the pause");

  // Undo → both days restored AND the window deleted, in one transaction.
  await withUserLockAndTransaction(uid, { blocking: true }, (client) =>
    restoreWorkoutSnapshotsTx(client, uid, before, "p2-win"),
  );
  const restored = await typesById();
  assert.equal(restored["p2-wo-a"], "tempo");
  assert.equal(restored["p2-wo-b"], "long");
  assert.equal(await windowCount("p2-win"), 0, "no-run window removed on undo");

  // A bad window end date makes createNoRunWindow throw mid-transaction → the
  // rest-day conversions must roll back with it (no half-applied pause).
  await assert.rejects(
    pause(start, "not-a-date", "boom", "p2-win2"),
  );
  const afterFail = await typesById();
  assert.equal(afterFail["p2-wo-a"], "tempo", "pause rolled back — still tempo");
  assert.equal(afterFail["p2-wo-b"], "long", "pause rolled back — still long");
  assert.equal(await windowCount("p2-win2"), 0, "no window from the failed pause");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// resolveAction does the claim (proposed→applied) AND the mutation in ONE locked
// transaction, so a mutation failure rolls the CLAIM back too — the action stays
// 'proposed' and the runner can retry. A clean accept applies + lets undo revert.
test("resolveAction accept is atomic with its claim (fail → stays proposed)", async () => {
  const { pool } = await import("@/lib/db");
  const { recordCoachAction, getCoachAction } = await import("@/lib/coach/agent");
  const { resolveAction } = await import("@/lib/coach/action-resolve");
  const uid = "p2-resolve";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'P2 Resolve', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_plans (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ('p2r-plan', $1, 'generated', CURRENT_DATE, 4, CURRENT_DATE + 13)`,
    [uid],
  );
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        workout_type, planned_distance_km, planned_duration_min, structure, status, week_number)
     VALUES
       ('p2r-wo', 'p2r-plan', $1, CURRENT_DATE + 2, 'Tempo 8k', 'p2r-ext',
        'tempo', 8, 45, '[]'::jsonb, 'planned', 1)`,
    [uid],
  );
  const woType = async () => {
    const r = await pool.query<{ t: string }>(
      `SELECT workout_type AS t FROM training_plan_workouts WHERE id = 'p2r-wo'`,
    );
    return r.rows[0].t;
  };

  // A proposed pause whose params carry a BAD end date → createNoRunWindow throws
  // mid-transaction, so the whole accept (claim + rest-conversion + window) rolls
  // back. The action must remain 'proposed', the workout untouched.
  const badId = await recordCoachAction(uid, {
    tool: "ease_or_pause_plan",
    tier: 2,
    status: "proposed",
    reason: "knee",
    params: { action: "pause", startDate: "2000-01-01", endDate: "not-a-date", reason: "knee" },
  });
  const failed = await resolveAction(uid, badId, "accept");
  assert.equal(failed.status, "proposed");
  assert.equal(failed.error, "mutation_failed");
  assert.equal((await getCoachAction(uid, badId))?.status, "proposed", "claim rolled back");
  assert.equal(await woType(), "tempo", "no half-applied mutation");

  // A clean proposed pause → accept applies (workout becomes rest, action applied).
  const okId = await recordCoachAction(uid, {
    tool: "ease_or_pause_plan",
    tier: 2,
    status: "proposed",
    reason: "knee",
    params: { action: "pause", startDate: "2000-01-01", endDate: "2099-01-01", reason: "knee" },
  });
  const ok = await resolveAction(uid, okId, "accept");
  assert.equal(ok.status, "applied");
  assert.equal(ok.error, undefined);
  assert.equal((await getCoachAction(uid, okId))?.status, "applied");
  assert.equal(await woType(), "rest", "accept applied the pause");

  // Undo reverts the workout AND flips the action to undone.
  const undone = await resolveAction(uid, okId, "undo");
  assert.equal(undone.status, "undone");
  assert.equal((await getCoachAction(uid, okId))?.status, "undone");
  assert.equal(await woType(), "tempo", "undo restored the workout");

  // Re-accepting an already-resolved action is a no-op.
  const again = await resolveAction(uid, okId, "accept");
  assert.equal(again.noop, true);

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// ── P1a: proactive email-notify MVP ────────────────────────────────────────

// startOfLocalDayInUtc must land on LOCAL midnight (not UTC midnight) — the bug
// behind the offer same-day gates leaking by the tz offset.
test("time: startOfLocalDayInUtc is local midnight; localHourInTimeZone in range", async () => {
  const { startOfLocalDayInUtc, localHourInTimeZone, todayInTimeZone } =
    await import("@/lib/time");
  const hourIn = (d: Date, tz: string) =>
    Number(
      new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", hour12: false })
        .formatToParts(d)
        .find((p) => p.type === "hour")?.value ?? "99",
    ) % 24;
  const dateIn = (d: Date, tz: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);

  // No-DST + non-midnight-DST zones land exactly on local midnight.
  assert.equal(hourIn(startOfLocalDayInUtc("Asia/Singapore"), "Asia/Singapore"), 0);
  assert.equal(hourIn(startOfLocalDayInUtc("America/New_York"), "America/New_York"), 0);
  // Invalid zone falls back to Singapore (still a valid local midnight there).
  assert.equal(hourIn(startOfLocalDayInUtc("Not/AZone"), "Asia/Singapore"), 0);

  // Invariant that holds for EVERY zone every day (incl. fractional offsets and
  // midnight-DST zones where 00:00 may not exist): the bound is within today's
  // local calendar day — the same-day lower bound the gates rely on.
  for (const tz of [
    "Asia/Singapore",
    "America/New_York",
    "Asia/Kolkata",
    "Asia/Kathmandu",
    "America/Havana",
    "America/Santiago",
    "Pacific/Chatham",
  ]) {
    assert.equal(
      dateIn(startOfLocalDayInUtc(tz), tz),
      todayInTimeZone(tz),
      `${tz}: bound lands on today's local date`,
    );
  }

  const h = localHourInTimeZone("Asia/Singapore");
  assert.ok(h >= 0 && h <= 23, "local hour in range");
});

// The unsubscribe token must round-trip and reject tampering / garbage.
test("email-token: signs, verifies, rejects tampering", async () => {
  const { signUnsubToken, verifyUnsubToken } = await import("@/lib/coach/email-token");
  const token = signUnsubToken("user-xyz-123");
  assert.equal(verifyUnsubToken(token), "user-xyz-123");
  assert.equal(verifyUnsubToken(token + "a"), null, "tampered mac rejected");
  assert.equal(verifyUnsubToken("garbage"), null);
  assert.equal(verifyUnsubToken(""), null);
  assert.notEqual(signUnsubToken("a"), signUnsubToken("b"), "distinct users → distinct tokens");
});

// The runner's name is user-controlled, so it must be HTML-escaped where it lands
// in an email heading (same hygiene as the message preview).
test("email templates: the runner's name is HTML-escaped in headings", async () => {
  const { coachNotificationEmail, welcomeEmail } = await import("@/lib/email/templates");
  const evil = "<script>x</script>";
  const emails = [
    coachNotificationEmail({
      name: evil,
      preview: "hi",
      appUrl: "https://x",
      unsubscribeUrl: "https://x/u",
    }),
    welcomeEmail({ name: evil, appUrl: "https://x" }),
  ];
  for (const email of emails) {
    assert.ok(!email.html.includes("<script>"), "raw tag must not appear in the email");
    assert.ok(email.html.includes("&lt;script&gt;"), "name escaped in the heading");
  }
});

// Delivery bookkeeping: undelivered lookup, mark-seen, the atomic one-per-day
// email claim, and the unsubscribe pause flag.
test("delivery: undelivered/seen, daily-cap claim, pause flag", async () => {
  const { pool } = await import("@/lib/db");
  const {
    addCoachMessage,
    markCoachMessagesSeen,
    getNewestUndeliveredCoachMessage,
    claimNewestUndeliveredCoachMessage,
    revertCoachMessageDelivery,
  } = await import("@/lib/coach/store");
  const { setCoachEmailPaused } = await import("@/lib/dashboard/user-settings");
  const { startOfLocalDayInUtc } = await import("@/lib/time");
  const uid = "p1a-deliver";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'P1a', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(`INSERT INTO training_configurations (user_id) VALUES ($1)`, [uid]);

  await addCoachMessage(uid, "coach", "first message", null, null);
  await addCoachMessage(uid, "coach", "second message", null, null);
  assert.equal(
    (await getNewestUndeliveredCoachMessage(uid))?.content,
    "second message",
    "newest undelivered surfaces",
  );

  assert.equal(await markCoachMessagesSeen(uid), 2, "marks both seen");
  assert.equal(await getNewestUndeliveredCoachMessage(uid), null, "nothing undelivered now");

  // Atomic message claim (the race guard vs a concurrent in-app mark-seen): a
  // fresh message is claimed once; a second claim sees nothing; revert re-exposes.
  await addCoachMessage(uid, "coach", "third message", null, null);
  const claimed = await claimNewestUndeliveredCoachMessage(uid);
  assert.equal(claimed?.content, "third message", "claims the newest unseen");
  assert.equal(await claimNewestUndeliveredCoachMessage(uid), null, "second claim gets nothing");
  await revertCoachMessageDelivery(claimed!.id);
  assert.equal(
    (await claimNewestUndeliveredCoachMessage(uid))?.content,
    "third message",
    "revert re-exposes the message for retry",
  );
  await markCoachMessagesSeen(uid); // tidy back to all-delivered

  // Atomic daily-cap claim (exactly what notify runs): first wins, second no-ops.
  const dayStart = startOfLocalDayInUtc("Asia/Singapore");
  const claimSql = `UPDATE training_configurations SET last_coach_email_at = NOW()
     WHERE user_id = $1 AND (last_coach_email_at IS NULL OR last_coach_email_at < $2)`;
  assert.equal((await pool.query(claimSql, [uid, dayStart])).rowCount, 1, "first claim wins");
  assert.equal((await pool.query(claimSql, [uid, dayStart])).rowCount, 0, "second same-day claim no-ops");

  await setCoachEmailPaused(uid, true);
  const paused = await pool.query<{ p: boolean }>(
    `SELECT coach_email_paused AS p FROM training_configurations WHERE user_id = $1`,
    [uid],
  );
  assert.equal(paused.rows[0].p, true, "pause flag set");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// The sweep enumerates eligible users (onboarded + config + access) and runs
// without throwing; with no email configured it sends nothing.
test("proactive sweep: enumerates eligible users, sends nothing without email", async () => {
  const { pool } = await import("@/lib/db");
  const { runProactiveSweep } = await import("@/lib/coach/proactive-sweep");
  const eligible = "p1a-elig";
  const expired = "p1a-expired";
  for (const u of [eligible, expired]) {
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [u]);
    await pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Sweep', $2, true, NOW(), NOW())`,
      [u, `${u}@example.com`],
    );
    await pool.query(
      `INSERT INTO user_profiles (user_id, name, email, timezone, onboarding_completed)
       VALUES ($1, 'Sweep', $2, 'Asia/Singapore', true)`,
      [u, `${u}@example.com`],
    );
    await pool.query(`INSERT INTO training_configurations (user_id) VALUES ($1)`, [u]);
  }
  // Eligible: trialing (access). Expired: trial ended, no subscription (no access).
  await pool.query(
    `INSERT INTO user_billing (user_id, subscription_status, trial_ends_at)
     VALUES ($1, 'none', CURRENT_DATE + 14)`,
    [eligible],
  );
  await pool.query(
    `INSERT INTO user_billing (user_id, subscription_status, trial_ends_at)
     VALUES ($1, 'none', CURRENT_DATE - 30)`,
    [expired],
  );

  const result = await runProactiveSweep();
  assert.ok(result.scanned >= 1, "scanned at least the eligible user");
  assert.ok(result.eligible >= 1, "counted at least one eligible user");
  assert.equal(result.emailed, 0, "no email configured → nothing sent");
  assert.equal(result.budgetHit, false, "comfortably within the wall-clock budget");

  for (const u of [eligible, expired]) {
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [u]);
  }
});

// ── Intervals webhook plumbing ──────────────────────────────────────────────

// The inbound webhook maps a runner by their Intervals athlete_id, and only acts
// on ACTIVITY_UPLOADED events.
test("intervals webhook: athlete-id reverse lookup + trigger extraction", async () => {
  const { pool } = await import("@/lib/db");
  const { getUserIdsByAthleteId, getWatchStatus, recordDeviceConnected } =
    await import("@/lib/intervals/connections");
  const { triggerAthleteIds, connectedServiceAthleteIds } = await import(
    "@/app/api/integrations/intervals/webhook/route"
  );
  const uid = "iw-user";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'IW', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO intervals_connections
       (user_id, athlete_id, access_token, refresh_token, expires_at)
     VALUES ($1, 'i98765', 'tok', 'ref', NOW() + INTERVAL '1 day')`,
    [uid],
  );

  assert.deepEqual(await getUserIdsByAthleteId("i98765"), [uid], "maps athlete → user");
  assert.deepEqual(await getUserIdsByAthleteId("nope"), [], "unknown athlete → empty");

  // Only ACTIVITY_UPLOADED fires the refresh; ids are deduped; others ignored.
  const ids = triggerAthleteIds({
    secret: "x",
    events: [
      { athlete_id: "i98765", type: "ACTIVITY_UPLOADED" },
      { athlete_id: "i98765", type: "ACTIVITY_UPLOADED" },
      { athlete_id: "i55555", type: "ACTIVITY_ANALYZED" },
      { athlete_id: 42, type: "ACTIVITY_UPLOADED" },
      { type: "ACTIVITY_UPLOADED" },
    ],
  });
  assert.deepEqual(ids.sort(), ["42", "i98765"], "deduped upload-event athletes only");

  const connectIds = connectedServiceAthleteIds({
    events: [
      { athlete_id: "i98765", type: "CONNECTED_SERVICE" },
      { athlete_id: "i98765", type: "ACTIVITY_UPLOADED" },
    ],
  });
  assert.deepEqual(connectIds, ["i98765"], "CONNECTED_SERVICE athletes extracted");

  // Watch status: linked + no runs + no device signal → waiting, deviceConnected
  // false. After a CONNECTED_SERVICE → deviceConnected true (the new reassuring
  // "connected, waiting for your first run" state) without any activity.
  const before = await getWatchStatus(uid);
  assert.deepEqual(
    before,
    { linked: true, runsSeen: false, deviceConnected: false },
    "no runs, no device signal yet",
  );
  await recordDeviceConnected(uid);
  assert.deepEqual(
    await getWatchStatus(uid),
    { linked: true, runsSeen: false, deviceConnected: true },
    "CONNECTED_SERVICE confirms the watch before any run",
  );

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// Conversational onboarding: setupTraining (shared by the survey route AND the
// coach's set_up_training tool) validates inputs and stands up a plannable
// config — including a CUSTOM distance the survey's preset allowlist would reject.
test("setupTraining: validates + creates a plannable config (custom distance)", async () => {
  const { pool } = await import("@/lib/db");
  const { setupTraining } = await import("@/lib/training-plans/setup");
  const { getTrainingConfigurationByUserId, isPlannableConfiguration } = await import(
    "@/lib/dashboard/user-settings"
  );
  const uid = "setup-user";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Setup', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );

  const base = {
    goalType: "general" as const,
    priorityRaceDistanceKm: 80,
    ambition: "finish" as const,
    availableDays: ["Mon", "Wed", "Fri", "Sat"],
    weeklyVolumeKm: 40,
  };

  // Validation rejects bad inputs (and never persists / generates).
  assert.equal((await setupTraining(uid, { ...base, priorityRaceDistanceKm: 0 })).ok, false);
  assert.equal((await setupTraining(uid, { ...base, availableDays: [] })).ok, false);
  assert.equal(
    (await setupTraining(uid, { ...base, ambition: "bogus" as never })).ok,
    false,
    "bad ambition rejected",
  );
  assert.equal(
    (await setupTraining(uid, { ...base, weeklyVolumeKm: null })).ok,
    false,
    "missing volume rejected (no device fallback)",
  );
  const unsafeUltra = await setupTraining(uid, {
    ...base,
    goalType: "race",
    priorityRaceDistanceKm: 160.9,
    raceDistanceKm: 160.9,
    raceDate: "2026-12-05",
    surface: "technical_trail",
    availableDays: ["Mon", "Wed", "Fri"],
  });
  assert.equal(unsafeUltra.ok, false, "100 miles on 3 days is rejected");
  assert.match(
    unsafeUltra.ok ? "" : unsafeUltra.error,
    /100-mile plan on only 3 running days/i,
  );
  assert.equal(await getTrainingConfigurationByUserId(uid), null, "nothing persisted on failure");

  const highNoConfirm = await setupTraining(uid, {
    ...base,
    weeklyVolumeKm: 500,
  });
  assert.equal(highNoConfirm.ok, false, "extreme self-report requires confirmation");
  assert.equal(
    highNoConfirm.ok ? "" : highNoConfirm.code,
    "weekly_volume_unusual",
    "structured unusual-volume code returned",
  );
  assert.equal(
    await getTrainingConfigurationByUserId(uid),
    null,
    "unconfirmed extreme volume does not persist setup",
  );

  const highConfirmed = await setupTraining(uid, {
    ...base,
    weeklyVolumeKm: 500,
    confirmUnusualVolume: true,
  });
  assert.equal(highConfirmed.ok, true, "confirmed high-volume setup accepted");
  let highCfg = await getTrainingConfigurationByUserId(uid);
  const highInputs = await getOnboardingInputsByUserId(uid);
  assert.equal(highInputs?.weeklyVolumeRawKm, 500, "raw self-report preserved");
  assert.equal(highInputs?.weeklyVolumeKm, 250, "planning value is capped");
  assert.equal(highCfg?.weeklyVolumeRawKm, 500, "raw value mirrored to config");
  assert.equal(highCfg?.weeklyVolumeSanityStatus, "capped", "cap audit status mirrored");

  // A valid custom-distance (80 km) setup → plannable config persisted. (The
  // generation kick is best-effort — after() needs a request scope this test
  // lacks — so ok:true means "config set up", which is the contract that matters.)
  const ok = await setupTraining(uid, base);
  assert.equal(ok.ok, true, "valid custom-distance setup accepted");
  const cfg = await getTrainingConfigurationByUserId(uid);
  assert.ok(cfg && isPlannableConfiguration(cfg), "config is now plannable");
  assert.equal(cfg?.priorityRaceDistanceKm, 80, "custom distance persisted");
  assert.equal(cfg?.goalType, "general");

  // A FULLY-specified race (date + target time) → a complete, plannable RACE.
  await setupTraining(uid, {
    ...base,
    goalType: "race",
    priorityRaceDistanceKm: 42.2,
    raceDistanceKm: 42.2,
    raceDate: "2026-12-06",
    raceTargetTimeMinutes: 240,
  });
  const raceCfg = await getTrainingConfigurationByUserId(uid);
  assert.ok(raceCfg && isPlannableConfiguration(raceCfg), "full race is plannable");
  assert.equal(raceCfg?.goalType, "race", "fully-dated race stays a race");

  // A dated race with NO target time is STILL a plannable race — the plan paces
  // by effort/RPE so the runner can "see where they land" (goal time optional).
  await setupTraining(uid, {
    ...base,
    goalType: "race",
    priorityRaceDistanceKm: 42.2,
    raceDistanceKm: 42.2,
    raceDate: "2026-12-06", // no target time
  });
  const noTimeCfg = await getTrainingConfigurationByUserId(uid);
  assert.ok(noTimeCfg && isPlannableConfiguration(noTimeCfg), "dated race is plannable without a time");
  assert.equal(noTimeCfg?.goalType, "race", "stays a race, paced by effort");
  assert.equal(noTimeCfg?.targetRaceTimeMinutes ?? null, null, "no goal time stored");

  // But a race with no DATE is still general fitness at the distance (no race to
  // periodize toward) — and always plannable.
  await setupTraining(uid, {
    ...base,
    goalType: "race",
    priorityRaceDistanceKm: 42.2,
    raceDistanceKm: 42.2, // no date
  });
  const noDateCfg = await getTrainingConfigurationByUserId(uid);
  assert.ok(noDateCfg && isPlannableConfiguration(noDateCfg), "dateless race → plannable general");
  assert.equal(noDateCfg?.goalType, "general", "no date → general fitness at the distance");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// Notification prefs: the config exposes them, and set_notifications (shared with
// the dashboard route) can mute AND re-enable emails — the re-subscribe path the
// unsubscribe link never offered back — plus change the check-in cadence.
test("set_notifications: mute + re-subscribe emails, change check-in cadence", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const { getTrainingConfigurationByUserId } = await import("@/lib/dashboard/user-settings");
  const uid = "notif-user";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Notif', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(`INSERT INTO training_configurations (user_id) VALUES ($1)`, [uid]);

  // Defaults: emails on (not paused), weekly check-ins — and the config exposes them.
  let cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.coachEmailPaused, false, "default: emails on");
  assert.equal(cfg?.checkInFrequency, "weekly", "default: weekly check-ins");

  // Mute emails + go fortnightly.
  await TOOL_HANDLERS.set_notifications(uid, {
    email_notifications: false,
    check_in_frequency: "biweekly",
  });
  cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.coachEmailPaused, true, "emails muted");
  assert.equal(cfg?.checkInFrequency, "biweekly", "cadence changed");

  // RE-SUBSCRIBE — the gap Codex flagged (unsubscribe was one-way).
  await TOOL_HANDLERS.set_notifications(uid, { email_notifications: true });
  cfg = await getTrainingConfigurationByUserId(uid);
  assert.equal(cfg?.coachEmailPaused, false, "emails re-enabled (re-subscribe works)");
  assert.equal(cfg?.checkInFrequency, "biweekly", "cadence untouched by a partial update");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// reschedule_workout rotates a session between fixed-date rows (never changing
// workout_date — the orphan-safety point) and is undoable.
test("reschedule_workout tool: swap rotates content, keeps dates, undoes", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const { resolveAction } = await import("@/lib/coach/action-resolve");
  const uid = "resched";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Resched', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_plans (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ('rs-plan', $1, 'generated', CURRENT_DATE, 4, CURRENT_DATE + 13)`,
    [uid],
  );
  const { rows: dd } = await pool.query<{ d3: string; d4: string }>(
    `SELECT (CURRENT_DATE + 3)::text AS d3, (CURRENT_DATE + 4)::text AS d4`,
  );
  const { d3, d4 } = dd[0];
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        workout_type, planned_distance_km, structure, status, week_number)
     VALUES
       ('rs-long', 'rs-plan', $1, $2::date, 'Long 20k', 'rs-ext-a', 'long', 20, '[]'::jsonb, 'planned', 1),
       ('rs-rest', 'rs-plan', $1, $3::date, 'Rest', 'rs-ext-b', 'rest', NULL, '[]'::jsonb, 'planned', 1)`,
    [uid, d3, d4],
  );

  // Swap the long run (d3) with the rest day (d4).
  const res = await TOOL_HANDLERS.reschedule_workout(uid, {
    from_date: d3,
    to_date: d4,
    mode: "swap",
  });
  const typeAndDate = async (id: string) => {
    const r = await pool.query<{ t: string; d: string }>(
      `SELECT workout_type AS t, workout_date::text AS d FROM training_plan_workouts WHERE id = $1`,
      [id],
    );
    return r.rows[0];
  };
  const longRow = await typeAndDate("rs-long");
  const restRow = await typeAndDate("rs-rest");
  assert.equal(longRow.t, "rest", "the long-run row (d3) now holds rest");
  assert.equal(restRow.t, "long", "the rest row (d4) now holds the long run");
  // The orphan-safety invariant: workout_date NEVER changed.
  assert.equal(longRow.d, d3, "d3 row keeps its date");
  assert.equal(restRow.d, d4, "d4 row keeps its date");

  // Undo restores both days.
  const actionId = res.action?.id;
  assert.ok(actionId, "reschedule surfaced an undo action");
  const undone = await resolveAction(uid, actionId!, "undo");
  assert.equal(undone.status, "undone");
  assert.equal((await typeAndDate("rs-long")).t, "long", "undo restored the long run to d3");
  assert.equal((await typeAndDate("rs-rest")).t, "rest", "undo restored rest to d4");

  // "move" puts the session on to_date and rests from_date.
  await TOOL_HANDLERS.reschedule_workout(uid, { from_date: d3, to_date: d4, mode: "move" });
  assert.equal((await typeAndDate("rs-long")).t, "rest", "move: from_date rested");
  assert.equal((await typeAndDate("rs-rest")).t, "long", "move: to_date got the session");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("reschedule_workout policy: rejects new hard-day compression", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "resched-stress";
  await seedP4User(uid, [
    { id: "stress-long", days: 1, type: "long", status: "planned", km: 18 },
    { id: "stress-rest", days: 2, type: "rest", status: "planned" },
    { id: "stress-int", days: 3, type: "intervals", status: "planned", km: 10 },
  ]);
  const today = await p4Today();
  const fromDate = addUTC(today, 3);
  const toDate = addUTC(today, 2);

  const res = await TOOL_HANDLERS.reschedule_workout(uid, {
    from_date: fromDate,
    to_date: toDate,
    mode: "move",
  });
  assert.match(res.output, /hard training too closely/i);
  const rows = await pool.query<{ id: string; t: string | null }>(
    `SELECT id, workout_type AS t
     FROM training_plan_workouts
     WHERE user_id = $1
     ORDER BY workout_date`,
    [uid],
  );
  assert.deepEqual(
    rows.rows.map((r) => [r.id, r.t]),
    [
      ["stress-long", "long"],
      ["stress-rest", "rest"],
      ["stress-int", "intervals"],
    ],
    "unsafe reschedule did not mutate the plan",
  );
  const audit = await pool.query<{ accepted: boolean; reason: string }>(
    `SELECT (params->'policy'->>'accepted')::boolean AS accepted,
            params->'policy'->'stressPattern'->>'reason' AS reason
     FROM coach_actions
     WHERE user_id = $1 AND tool = 'reschedule_workout'
     ORDER BY created_at DESC LIMIT 1`,
    [uid],
  );
  assert.equal(audit.rows[0].accepted, false);
  assert.equal(audit.rows[0].reason, "hard_after_long_or_race");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("coach stress policy: rejects removing the week's only rest day", async () => {
  const { pool } = await import("@/lib/db");
  const { validateAdjustStressPattern } = await import("@/lib/coach/stress-pattern");
  const uid = "rest-policy-adjust";
  await seedP4User(uid, []);
  const today = await p4Today();
  const dow = (new Date(`${today}T00:00:00.000Z`).getUTCDay() + 6) % 7;
  const nextMonday = addUTC(today, ((7 - dow) % 7) || 7);
  const types = ["easy", "intervals", "easy", "easy", "easy", "long", "rest"];
  for (let i = 0; i < 7; i += 1) {
    await pool.query(
      `INSERT INTO training_plan_workouts
         (id, plan_id, user_id, workout_date, description, intervals_external_id,
          workout_type, planned_distance_km, planned_duration_min, structure, status, week_number)
       VALUES ($1, $2 || '-plan', $2, $3::date, 'run', 'ext-' || $1,
               $4, $5, $6, '[]'::jsonb, 'planned', 1)`,
      [
        `rest-policy-${i}`,
        uid,
        addUTC(nextMonday, i),
        types[i],
        types[i] === "rest" ? null : 8,
        types[i] === "rest" ? null : 50,
      ],
    );
  }

  const outcome = await validateAdjustStressPattern(uid, [
    {
      date: addUTC(nextMonday, 6),
      type: "easy",
      description: "Easy run",
      planned_distance_km: null,
      planned_duration_min: null,
    },
  ]);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "no_rest_day");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("handle_missed_run policy: skips missed easy runs instead of shifting plan", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "missed-easy-skip";
  await seedP4User(uid, [
    { id: "miss-easy", days: -1, type: "easy", status: "missed", km: 7 },
    { id: "next-run", days: 1, type: "threshold", status: "planned", km: 10 },
  ]);
  const missedDate = addUTC(await p4Today(), -1);

  const res = await TOOL_HANDLERS.handle_missed_run(uid, {
    missed_date: missedDate,
    disposition: "delay_1_day",
    reason: "I missed yesterday but want to stay on track",
  });
  assert.match(res.output, /missed easy\/recovery run/i);
  const next = await pool.query<{ t: string | null }>(
    `SELECT workout_type AS t FROM training_plan_workouts WHERE id = 'next-run'`,
  );
  assert.equal(next.rows[0].t, "threshold", "next key session was not displaced");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("injury pause stores reason_kind and return-to-run offer is proposed", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const { resolveAction } = await import("@/lib/coach/action-resolve");
  const { maybeOfferReturnToRun } = await import("@/lib/coach/return-to-run-offer");
  const uid = "injury-return";
  await seedP4User(uid, [
    { id: "inj-today", days: 0, type: "threshold", status: "planned", km: 10 },
    { id: "inj-next", days: 1, type: "long", status: "planned", km: 16 },
  ]);
  const today = await p4Today();

  const pause = await TOOL_HANDLERS.ease_or_pause_plan(uid, {
    action: "pause",
    reason_kind: "injury",
    reason: "sharp calf pain",
    start_date: today,
    end_date: addUTC(today, 2),
    notes: null,
  });
  assert.ok(pause.action?.id, "pause surfaced an accept card");
  const accepted = await resolveAction(uid, pause.action!.id, "accept");
  assert.equal(accepted.status, "applied");
  const window = await pool.query<{ k: string | null }>(
    `SELECT reason_kind AS k FROM no_run_windows WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [uid],
  );
  assert.equal(window.rows[0].k, "injury");

  await pool.query(
    `UPDATE no_run_windows
     SET start_date = CURRENT_DATE - 6, end_date = CURRENT_DATE - 1
     WHERE user_id = $1`,
    [uid],
  );
  const offered = await maybeOfferReturnToRun(uid);
  assert.equal(offered, true, "post-injury no-run window triggers return-to-run offer");
  const action = await pool.query<{ tool: string; mode: string }>(
    `SELECT tool, params->>'mode' AS mode
     FROM coach_actions
     WHERE user_id = $1
     ORDER BY created_at DESC LIMIT 1`,
    [uid],
  );
  assert.equal(action.rows[0].tool, "return_to_run");
  assert.equal(action.rows[0].mode, "quality_to_easy");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("offer_deload accept: severe severity applies deeper easy recovery", async () => {
  const { pool } = await import("@/lib/db");
  const { recordCoachAction } = await import("@/lib/coach/agent");
  const { resolveAction } = await import("@/lib/coach/action-resolve");
  const uid = "deload-severe";
  await seedP4User(uid, [
    { id: "deload-quality", days: 1, type: "threshold", status: "planned", km: 10, dur: 150 },
  ]);
  const today = await p4Today();
  const actionId = await recordCoachAction(uid, {
    tool: "offer_deload",
    tier: 1,
    status: "proposed",
    reason: "fatigue worsening",
    params: {
      startDate: today,
      endDate: addUTC(today, 6),
      severity: "severe",
      signals: ["fatigue worsening and high for several days"],
    },
  });

  const accepted = await resolveAction(uid, actionId, "accept");
  assert.equal(accepted.status, "applied");
  const workout = await pool.query<{ t: string | null; km: string | null; min: number | null }>(
    `SELECT workout_type AS t, planned_distance_km AS km, planned_duration_min AS min
     FROM training_plan_workouts WHERE id = 'deload-quality'`,
  );
  assert.equal(workout.rows[0].t, "easy");
  assert.equal(Number(workout.rows[0].km), 4);
  assert.equal(workout.rows[0].min, 60, "severe recovery run is capped at 60 minutes");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("adjust_plan policy: rejects supplemental and unknown workout types", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "adjust-policy-reject";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Adjust Reject', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_plans
       (id, user_id, status, plan_start_date, total_weeks, published_through,
        methodology_key, book_schedule_key, volume_rule_version)
     VALUES ('adj-reject-plan', $1, 'generated', CURRENT_DATE, 4, CURRENT_DATE + 13,
             'pfitzingerFRR', 'frr-half-31-47', 'book-backbone-v1')`,
    [uid],
  );
  const today = await p4Today();
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        workout_type, planned_distance_km, structure, status, week_number)
     VALUES ('adj-reject-wo', 'adj-reject-plan', $1, $2::date, 'Easy 8k',
        'adj-reject-ext', 'easy', 8, '[]'::jsonb, 'planned', 1)`,
    [uid, today],
  );

  const supplemental = await TOOL_HANDLERS.adjust_plan(uid, {
    reason: "add body maintenance",
    changes: [
      {
        date: today,
        type: "strength",
        description: "Body maintenance strength session",
        planned_distance_km: null,
        planned_duration_min: 30,
      },
    ],
  });
  assert.match(supplemental.output, /Do not change the plan/i);
  let row = await pool.query<{ t: string; d: string }>(
    `SELECT workout_type AS t, description AS d FROM training_plan_workouts WHERE id = 'adj-reject-wo'`,
  );
  assert.equal(row.rows[0].t, "easy", "supplemental edit did not persist");
  assert.equal(row.rows[0].d, "Easy 8k");

  const unknown = await TOOL_HANDLERS.adjust_plan(uid, {
    reason: "make this a custom workout",
    changes: [
      {
        date: today,
        type: "plyometrics",
        description: "Custom plyometrics",
        planned_distance_km: null,
        planned_duration_min: 20,
      },
    ],
  });
  assert.match(unknown.output, /Do not change the plan/i);
  const audit = await pool.query<{ accepted: boolean; kind: string }>(
    `SELECT (params->'policy'->>'accepted')::boolean AS accepted,
            params->'policy'->>'actionKind' AS kind
     FROM coach_actions
     WHERE user_id = $1 AND tool = 'adjust_plan'
     ORDER BY created_at DESC LIMIT 1`,
    [uid],
  );
  assert.equal(audit.rows[0].accepted, false, "rejected decision audited");
  assert.equal(audit.rows[0].kind, "near_term_adaptation");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("adjust_plan policy: enforces macro load and allows recovery reductions", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "adjust-policy-load";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Adjust Load', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO user_profiles (user_id, name, email, timezone)
     VALUES ($1, 'Adjust Load', $2, 'Asia/Singapore')`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_plans
       (id, user_id, status, plan_start_date, total_weeks, published_through,
        methodology_key, book_schedule_key, volume_rule_version)
     VALUES ('adj-load-plan', $1, 'generated', CURRENT_DATE, 4, CURRENT_DATE + 13,
             'pfitzingerFRR', 'frr-half-31-47', 'book-backbone-v1')`,
    [uid],
  );
  const today = await p4Today();
  const weekStart = addUTC(
    today,
    -((new Date(`${today}T00:00:00.000Z`).getUTCDay() + 6) % 7),
  );
  await pool.query(
    `INSERT INTO training_plan_weeks
       (id, plan_id, user_id, week_number, start_date, phase, target_km,
        long_run_km, target_duration_min, long_run_duration_min)
     VALUES ('adj-load-week', 'adj-load-plan', $1, 1, $2::date, 'build',
        10, 8, 60, 50)`,
    [uid, weekStart],
  );
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        workout_type, planned_distance_km, planned_duration_min,
        target_pace_min_s_per_km, target_pace_max_s_per_km, target_hr_zone,
        target_elevation_gain_m, structure, status, week_number)
     VALUES ('adj-load-wo', 'adj-load-plan', $1, $2::date, 'Threshold 8k',
        'adj-load-ext', 'threshold', 8, 50, 250, 270, 4, 120,
        $3::jsonb, 'planned', 1)`,
    [
      uid,
      today,
      JSON.stringify([{ label: "Threshold", detail: "hard", durationMin: 20 }]),
    ],
  );

  const tooMuch = await TOOL_HANDLERS.adjust_plan(uid, {
    reason: "make it harder",
    changes: [
      {
        date: today,
        type: null,
        description: null,
        planned_distance_km: 12,
        planned_duration_min: null,
      },
    ],
  });
  assert.match(tooMuch.output, /book-derived plan envelope/i);
  let row = await pool.query<{ km: string; t: string }>(
    `SELECT planned_distance_km AS km, workout_type AS t
     FROM training_plan_workouts WHERE id = 'adj-load-wo'`,
  );
  assert.equal(Number(row.rows[0].km), 8, "macro-breaking increase rejected");
  assert.equal(row.rows[0].t, "threshold");

  const tooLong = await TOOL_HANDLERS.adjust_plan(uid, {
    reason: "make it harder",
    changes: [
      {
        date: today,
        type: null,
        description: null,
        planned_distance_km: null,
        planned_duration_min: 70,
      },
    ],
  });
  assert.match(tooLong.output, /time envelope/i);
  const audit = await pool.query<{ min: number; accepted: boolean }>(
    `SELECT (params->'policy'->>'weeklyLoadDeltaMin')::int AS min,
            (params->'policy'->>'accepted')::boolean AS accepted
     FROM coach_actions
     WHERE user_id = $1 AND tool = 'adjust_plan'
     ORDER BY created_at DESC LIMIT 1`,
    [uid],
  );
  assert.equal(audit.rows[0].accepted, false);
  assert.equal(audit.rows[0].min, 20, "duration delta is audited");

  const reduced = await TOOL_HANDLERS.adjust_plan(uid, {
    reason: "fatigue is high; ease this",
    changes: [
      {
        date: today,
        type: "easy",
        description: "Easy 5k because fatigue is high",
        planned_distance_km: 5,
        planned_duration_min: 35,
      },
    ],
  });
  assert.match(reduced.output, /Applied/i);
  assert.match(reduced.output, /watch calendar/i, "watch-sync failure is surfaced");
  const pushState = await pool.query<{ status: string; err: string | null }>(
    `SELECT status, push_error AS err FROM training_plans WHERE id = 'adj-load-plan'`,
  );
  assert.equal(pushState.rows[0].status, "push_failed");
  assert.match(pushState.rows[0].err ?? "", /Intervals\.icu/i);
  const edited = await pool.query<{
    km: string;
    t: string;
    structure: unknown[];
    pace_min: number | null;
    pace_max: number | null;
    hr: number | null;
    elev: number | null;
  }>(
    `SELECT planned_distance_km AS km, workout_type AS t, structure,
            target_pace_min_s_per_km AS pace_min,
            target_pace_max_s_per_km AS pace_max,
            target_hr_zone AS hr,
            target_elevation_gain_m AS elev
     FROM training_plan_workouts WHERE id = 'adj-load-wo'`,
  );
  assert.equal(edited.rows[0].t, "easy", "recovery edit downgraded intensity");
  assert.equal(Number(edited.rows[0].km), 5, "recovery edit reduced load");
  assert.deepEqual(edited.rows[0].structure, [], "stale threshold structure cleared");
  assert.equal(edited.rows[0].pace_min, null, "stale pace target cleared");
  assert.equal(edited.rows[0].pace_max, null, "stale pace target cleared");
  assert.equal(edited.rows[0].hr, null, "stale HR target cleared");
  assert.equal(edited.rows[0].elev, null, "stale elevation target cleared");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// ease_or_pause_plan frames by reason_kind: injury MUST keep the physio safety
// advice; travel/life must drop all medical framing.
test("ease_or_pause_plan: injury keeps physio advice, travel drops it", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "pause-kind";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Pause', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  const today = await p4Today();
  const range = { start_date: today, end_date: addUTC(today, 5) };

  const injury = await TOOL_HANDLERS.ease_or_pause_plan(uid, {
    action: "pause",
    reason: "sharp knee pain",
    reason_kind: "injury",
    ...range,
  });
  assert.match(injury.output, /physiotherapist/i, "injury → recommend a physio");

  const def = await TOOL_HANDLERS.ease_or_pause_plan(uid, {
    action: "pause",
    reason: "knee",
    ...range,
  });
  assert.match(def.output, /physiotherapist/i, "default (no kind) → still injury-safe");

  const travel = await TOOL_HANDLERS.ease_or_pause_plan(uid, {
    action: "ease",
    reason: "in Tokyo for work",
    reason_kind: "travel",
    ...range,
  });
  assert.ok(
    !/physiotherapist|diagnos|doctor/i.test(travel.output),
    "travel → no medical framing",
  );
  assert.match(travel.output, /trip|away/i, "travel → supportive framing");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// log_run records a run that didn't sync, against that day's planned session,
// and marks it complete with the runner's metrics.
test("log_run tool: logs a manual run against the day's session", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "logrun-user";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Log', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_plans (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ('lr-plan', $1, 'generated', CURRENT_DATE, 4, CURRENT_DATE + 13)`,
    [uid],
  );
  const { rows: dr } = await pool.query<{ d: string }>(`SELECT CURRENT_DATE::text AS d`);
  const day = dr[0].d;
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        workout_type, planned_distance_km, planned_duration_min, structure, status, week_number)
     VALUES ('lr-wo', 'lr-plan', $1, $2::date, 'Easy 10k', 'lr-ext',
        'easy', 10, 55, '[]'::jsonb, 'planned', 1)`,
    [uid, day],
  );

  const res = await TOOL_HANDLERS.log_run(uid, {
    date: day,
    distance_km: 10,
    duration_min: 55,
    rpe: 4,
    notes: "felt easy",
  });
  assert.ok(typeof res.output === "string" && res.output.length > 0);

  const wo = await pool.query<{ status: string; act: string | null }>(
    `SELECT status, completed_activity_id AS act FROM training_plan_workouts WHERE id = 'lr-wo'`,
  );
  assert.equal(wo.rows[0].status, "completed", "session marked done");
  assert.ok(wo.rows[0].act, "a manual activity was attached");
  const act = await pool.query<{ source: string }>(
    `SELECT source FROM intervals_activities WHERE id = $1`,
    [wo.rows[0].act],
  );
  assert.equal(act.rows[0]?.source, "manual", "activity is a manual log");

  // A day with no planned session → graceful no-op (still a string reply).
  const none = await TOOL_HANDLERS.log_run(uid, { date: addUTC(day, 9), distance_km: 5 });
  assert.ok(typeof none.output === "string" && none.output.length > 0);

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// update_training changes only the fields the runner mentions on an EXISTING
// config (COALESCE merge), leaving the rest alone — then rebuilds the plan.
test("update_training tool: partial change merges, preserves the rest", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const { updateTrainingPreferences } = await import("@/lib/dashboard/user-settings");
  const uid = "upd-train";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Upd', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, available_days, race_ambition, priority_race_distance_km, reported_weekly_volume_km)
     VALUES ($1, ARRAY['Mon','Wed']::text[], 'finish', 21.1, 30)`,
    [uid],
  );

  const highNoConfirm = await TOOL_HANDLERS.update_training(uid, {
    weekly_volume_km: 500,
  });
  assert.match(
    highNoConfirm.output,
    /confirm whether that weekly volume is correct/i,
    "coach asks before accepting an extreme weekly volume",
  );
  const volumeRow = await pool.query<{ vol: string; raw: string | null }>(
    `SELECT reported_weekly_volume_km AS vol, weekly_volume_raw_km AS raw
     FROM training_configurations WHERE user_id = $1`,
    [uid],
  );
  assert.equal(Number(volumeRow.rows[0].vol), 30, "unconfirmed high volume does not mutate");
  assert.equal(volumeRow.rows[0].raw, null, "raw high value not persisted before confirmation");

  await TOOL_HANDLERS.update_training(uid, {
    weekly_volume_km: 500,
    available_days: ["Mon", "Wed", "Fri", "Sat"],
    confirm_unusual_volume: true,
  });
  const confirmedVolumeRow = await pool.query<{ vol: string; raw: string | null; status: string | null }>(
    `SELECT reported_weekly_volume_km AS vol, weekly_volume_raw_km AS raw,
            weekly_volume_sanity_status AS status
     FROM training_configurations WHERE user_id = $1`,
    [uid],
  );
  assert.equal(Number(confirmedVolumeRow.rows[0].vol), 250, "confirmed high volume stores planning cap");
  assert.equal(Number(confirmedVolumeRow.rows[0].raw), 500, "confirmed high volume preserves raw value");
  assert.equal(confirmedVolumeRow.rows[0].status, "capped", "confirmed high volume stores cap status");

  // Change days + ambition + volume; distance must be untouched.
  await TOOL_HANDLERS.update_training(uid, {
    available_days: ["Mon", "Wed", "Fri", "Sat"],
    ambition: "personal_best",
    weekly_volume_km: 45,
    preferred_long_run_day: "Sat",
  });
  const a = await pool.query<{
    days: string[];
    long_day: string | null;
    amb: string;
    dist: string;
    vol: string;
    src: string;
  }>(
    `SELECT available_days AS days, preferred_long_run_day AS long_day,
            race_ambition AS amb, priority_race_distance_km AS dist,
            reported_weekly_volume_km AS vol, reported_weekly_volume_km_source AS src
     FROM training_configurations WHERE user_id = $1`,
    [uid],
  );
  assert.deepEqual([...a.rows[0].days].sort(), ["Fri", "Mon", "Sat", "Wed"], "days updated");
  assert.equal(a.rows[0].long_day, "Sat", "preferred long-run day updated");
  assert.equal(a.rows[0].amb, "personal_best", "ambition updated");
  assert.equal(Number(a.rows[0].vol), 45, "volume updated");
  assert.equal(a.rows[0].src, "self_reported", "volume re-stamped as self-reported");
  assert.equal(Number(a.rows[0].dist), 21.1, "distance preserved (not passed)");

  // Change only the surface; everything else stays.
  await TOOL_HANDLERS.update_training(uid, { surface: "runnable_trail" });
  const b = await pool.query<{ surf: string; amb: string; dist: string }>(
    `SELECT target_surface AS surf, race_ambition AS amb, priority_race_distance_km AS dist
     FROM training_configurations WHERE user_id = $1`,
    [uid],
  );
  assert.equal(b.rows[0].surf, "runnable_trail", "surface updated");
  assert.equal(b.rows[0].amb, "personal_best", "ambition preserved");
  assert.equal(Number(b.rows[0].dist), 21.1, "distance still preserved");

  // No config row → no-op (the handler then suggests set_up_training).
  assert.equal(await updateTrainingPreferences("no-such-user", { weeklyVolumeKm: 20 }), false);

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("update_training tool: race distance update keeps target, priority, and anchor in sync", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const { upsertSurveyRace } = await import("@/lib/dashboard/user-settings");
  const uid = "upd-train-race-distance";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Upd Race', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, goal_type, race_date, target_distance, target_distance_unit,
        priority_race_distance_km, target_surface, target_elevation_gain,
        target_elevation_unit, race_ambition)
     VALUES ($1, 'race', CURRENT_DATE + 120, 42.2, 'km', 42.2,
             'pavement', 0, 'm', 'personal_best')`,
    [uid],
  );
  await upsertSurveyRace(uid, {
    raceDate: addUTC(await p4Today(), 120),
    distanceKm: 42.2,
    elevationGainM: 0,
    targetSurface: "pavement",
    targetTimeMinutes: null,
    ambition: "personal_best",
  });

  await TOOL_HANDLERS.update_training(uid, {
    distance_km: 21.1,
    surface: "technical_trail",
    elevation_gain_m: 800,
  });

  const cfg = await pool.query<{
    target: string;
    priority: string;
    surface: string;
    anchor: string;
  }>(
    `SELECT target_distance AS target, priority_race_distance_km AS priority,
            target_surface AS surface, anchor_race_id AS anchor
     FROM training_configurations WHERE user_id = $1`,
    [uid],
  );
  assert.equal(Number(cfg.rows[0].target), 21.1, "race target distance updated");
  assert.equal(Number(cfg.rows[0].priority), 21.1, "priority distance mirrored");
  assert.equal(cfg.rows[0].surface, "technical_trail", "surface updated");

  const race = await pool.query<{ distance: string; surface: string }>(
    `SELECT distance, target_surface AS surface FROM races WHERE race_id = $1`,
    [cfg.rows[0].anchor],
  );
  assert.equal(Number(race.rows[0].distance), 21.1, "anchor race distance synced");
  assert.equal(race.rows[0].surface, "technical_trail", "anchor race surface synced");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("update_training tool: rejects infeasible availability before mutating", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "upd-train-availability";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Upd Availability', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, goal_type, race_date, target_distance, target_distance_unit,
        priority_race_distance_km, target_surface, target_elevation_gain,
        target_elevation_unit, race_ambition, available_days,
        reported_weekly_volume_km)
     VALUES ($1, 'race', CURRENT_DATE + 180, 50, 'km', 50,
             'technical_trail', 2000, 'm', 'finish',
             ARRAY['Mon','Wed','Fri','Sat']::text[], 45)`,
    [uid],
  );

  const res = await TOOL_HANDLERS.update_training(uid, {
    distance_km: 160.9,
    available_days: ["Mon", "Wed", "Fri"],
    surface: "technical_trail",
    ambition: "finish",
  });
  assert.match(res.output, /can't responsibly build a normal 100-mile plan/i);

  const cfg = await pool.query<{ dist: string; days: string[] }>(
    `SELECT priority_race_distance_km AS dist, available_days AS days
     FROM training_configurations WHERE user_id = $1`,
    [uid],
  );
  assert.equal(Number(cfg.rows[0].dist), 50, "distance was not mutated");
  assert.deepEqual(
    [...cfg.rows[0].days].sort(),
    ["Fri", "Mon", "Sat", "Wed"],
    "available days were not mutated",
  );

  const action = await pool.query<{
    status: string;
    params: { feasibility?: { status?: string } };
  }>(
    `SELECT status, params FROM coach_actions
     WHERE user_id = $1 AND tool = 'update_training'
     ORDER BY created_at DESC LIMIT 1`,
    [uid],
  );
  assert.equal(action.rows[0].status, "rejected");
  assert.equal(action.rows[0].params.feasibility?.status, "infeasible");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// Free start: resolveStructuredStart maps the choice to a date, and the
// generation guardrail turns the day(s) before structured training into free
// (rest) days — so a plan built at 10pm never serves a must-do session today.
test("free-start: start resolution + today becomes a free day", async () => {
  const { pool } = await import("@/lib/db");
  const { resolveStructuredStart, applyFreeStartDays } = await import(
    "@/lib/training-plans/free-start"
  );
  const { getUserTimezone } = await import("@/lib/dashboard/user-settings");
  const { todayInTimeZone, shiftDays } = await import("@/lib/time");

  // Pure resolution.
  const t = "2026-06-17";
  assert.equal(resolveStructuredStart(t, "today"), t, "today → today");
  assert.equal(resolveStructuredStart(t, undefined), "2026-06-18", "default → tomorrow");
  assert.equal(resolveStructuredStart(t, "tomorrow"), "2026-06-18");
  const nm = resolveStructuredStart(t, "next_monday");
  assert.ok(nm > t, "next monday is in the future");
  assert.equal(new Date(`${nm}T00:00:00.000Z`).getUTCDay(), 1, "next monday lands on a Monday");

  // The guardrail.
  const uid = "free-start";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Free', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_plans (id, user_id, status, plan_start_date, total_weeks, published_through)
     VALUES ('fs-plan', $1, 'generated', CURRENT_DATE, 4, CURRENT_DATE + 13)`,
    [uid],
  );
  const today = todayInTimeZone(await getUserTimezone(uid));
  const tomorrow = shiftDays(today, 1);
  await pool.query(
    `INSERT INTO training_plan_workouts
       (id, plan_id, user_id, workout_date, description, intervals_external_id,
        workout_type, planned_distance_km, structure, status, week_number)
     VALUES
       ('fs-today', 'fs-plan', $1, $2::date, 'Long 20k', 'fs-a', 'long', 20, '[]'::jsonb, 'planned', 1),
       ('fs-tmrw', 'fs-plan', $1, $3::date, 'Tempo 8k', 'fs-b', 'tempo', 8, '[]'::jsonb, 'planned', 1)`,
    [uid, today, tomorrow],
  );
  const rowOf = async (id: string) => {
    const r = await pool.query<{ t: string; d: string }>(
      `SELECT workout_type AS t, description AS d FROM training_plan_workouts WHERE id = $1`,
      [id],
    );
    return r.rows[0];
  };

  // Default (tomorrow): today is freed, tomorrow untouched.
  await applyFreeStartDays(uid);
  const todayRow = await rowOf("fs-today");
  assert.equal(todayRow.t, "rest", "today became a free day");
  assert.doesNotMatch(todayRow.d, /mobility|body maintenance|cross-train|strength/i);
  assert.equal((await rowOf("fs-tmrw")).t, "tempo", "tomorrow's session is untouched");

  // A later structured start frees more days.
  await applyFreeStartDays(uid, shiftDays(today, 2));
  const tomorrowRow = await rowOf("fs-tmrw");
  assert.equal(tomorrowRow.t, "rest", "tomorrow also freed when start is +2");
  assert.doesNotMatch(tomorrowRow.d, /mobility|body maintenance|cross-train|strength/i);

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("structured start policy: next Monday skips current week; partial starts prorate week 1", async () => {
  const { resolveStructuredStart, freeStartWorkout } = await import(
    "@/lib/training-plans/free-start"
  );
  const {
    macroStartDateForStructuredStart,
    proratePartialStartWeek,
    resolveEffectiveStructuredStart,
  } = await import("@/lib/training-plans/generate-macro");
  const { rollingWindowDays, rollingWindowEnd } = await import(
    "@/lib/training-plans/window-range"
  );

  const today = "2026-06-18"; // Thursday.
  const currentMonday = "2026-06-15";
  const nextMonday = resolveStructuredStart(today, "next_monday");

  assert.equal(nextMonday, "2026-06-22");
  assert.equal(
    macroStartDateForStructuredStart(nextMonday),
    nextMonday,
    "next_monday starts the macro plan next week, leaving no current-week macro target",
  );
  assert.equal(
    macroStartDateForStructuredStart(today),
    currentMonday,
    "today midweek keeps the current Monday macro anchor",
  );
  assert.equal(
    resolveEffectiveStructuredStart(today, "2026-06-10"),
    today,
    "past structured starts are treated as already started",
  );
  assert.equal(
    rollingWindowEnd("2026-06-17", "2026-06-17"),
    "2026-07-05",
    "Wednesday structured starts show the partial week plus two full weeks",
  );
  assert.equal(
    rollingWindowDays("2026-06-17", "2026-06-17"),
    19,
    "Wednesday start stores 5 partial-week days + 14 full-week days",
  );
  assert.equal(
    rollingWindowEnd(nextMonday, nextMonday),
    "2026-07-05",
    "Monday structured starts show exactly two Monday-Sunday weeks",
  );
  assert.equal(rollingWindowDays(nextMonday, nextMonday), 14);
  assert.equal(
    rollingWindowEnd(today, resolveStructuredStart(today, "tomorrow")),
    "2026-07-05",
    "tomorrow starts preserve the free day and still include two full weeks after the partial week",
  );
  assert.equal(rollingWindowDays(today, resolveStructuredStart(today, "tomorrow")), 18);

  const weeks = [
    {
      id: "w1",
      weekNumber: 1,
      startDate: currentMonday,
      phase: "build",
      targetKm: 70,
      longRunKm: 28,
      targetDurationMin: 420,
      longRunDurationMin: 180,
      targetElevationGainM: 700,
      focus: null,
      coachNote: null,
    },
    {
      id: "w2",
      weekNumber: 2,
      startDate: nextMonday,
      phase: "build",
      targetKm: 77,
      longRunKm: 31,
      targetDurationMin: 462,
      longRunDurationMin: 198,
      targetElevationGainM: 770,
      focus: null,
      coachNote: null,
    },
  ];

  const todayStart = proratePartialStartWeek(weeks, today);
  assert.equal(todayStart[0].targetKm, 40, "Thu-Sun leaves 4/7 of 70 km");
  assert.equal(todayStart[0].longRunKm, 16, "long run prorated with the week");
  assert.equal(todayStart[0].targetDurationMin, 240, "time target prorated");
  assert.equal(todayStart[0].longRunDurationMin, 103, "long-run time prorated");
  assert.equal(todayStart[0].targetElevationGainM, 400, "vert target prorated");
  assert.equal(todayStart[1].targetKm, 77, "future full weeks are untouched");

  const tomorrowStart = proratePartialStartWeek(
    weeks,
    resolveStructuredStart(today, "tomorrow"),
  );
  assert.equal(tomorrowStart[0].targetKm, 30, "Fri-Sun leaves 3/7 of 70 km");
  assert.equal(
    tomorrowStart[0].longRunKm,
    null,
    "short starter fragments do not carry a fake long-run target",
  );
  assert.equal(tomorrowStart[0].targetDurationMin, 180);
  assert.equal(tomorrowStart[0].longRunDurationMin, null);
  assert.equal(tomorrowStart[0].targetElevationGainM, 300);

  const free = freeStartWorkout(today, today, resolveStructuredStart(today, "tomorrow"));
  assert.equal(free.workoutType, "rest");
  assert.equal(free.targetElevationGainM, null, "pre-start free days never carry vert");
  assert.equal(free.plannedDistanceKm, null);
  assert.deepEqual(free.structure, []);
});

test("structured start persistence: no-start regens preserve; explicit in-flight starts update", async () => {
  const { pool } = await import("@/lib/db");
  const { enqueuePlan, getTrainingPlanById } = await import(
    "@/lib/training-plans/store"
  );
  const uid = "structured-start";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Start', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );

  const first = await enqueuePlan(uid, { structuredStartDate: "2026-06-22" });
  let plan = await getTrainingPlanById(first.planId, uid);
  assert.equal(plan?.structuredStartDate, "2026-06-22", "initial explicit start persisted");

  const noStart = await enqueuePlan(uid);
  assert.equal(noStart.alreadyInFlight, true, "fresh queued job is collapsed");
  plan = await getTrainingPlanById(first.planId, uid);
  assert.equal(
    plan?.structuredStartDate,
    "2026-06-22",
    "regen without a start preserves the existing structured start",
  );

  const movedEarlier = await enqueuePlan(uid, { structuredStartDate: "2026-06-18" });
  assert.equal(movedEarlier.alreadyInFlight, true, "explicit edit also collapses");
  plan = await getTrainingPlanById(first.planId, uid);
  assert.equal(
    plan?.structuredStartDate,
    "2026-06-18",
    "new explicit start is persisted even while the job is in flight",
  );

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// The coach can manage the race calendar through chat: add / update (merging
// onto the current race) / complete / remove, each via the manage_races tool.
test("manage_races tool: add, update (merge), complete, remove", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "races-tool";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Races', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(`INSERT INTO training_configurations (user_id) VALUES ($1)`, [uid]);
  const today = await p4Today();

  // ADD an A (goal) race.
  await TOOL_HANDLERS.manage_races(uid, {
    action: "add",
    race_date: addUTC(today, 90),
    priority: "A",
    distance_km: 42.2,
    name: "City Marathon",
    target_time_minutes: 240,
  });
  const added = await pool.query<{ race_id: string; distance: string; name: string }>(
    `SELECT race_id, distance, name FROM races WHERE user_id = $1`,
    [uid],
  );
  assert.equal(added.rowCount, 1, "race added");
  const raceId = added.rows[0].race_id;
  assert.equal(Number(added.rows[0].distance), 42.2);
  assert.equal(added.rows[0].name, "City Marathon");

  // UPDATE just the time — name + distance must be preserved by the merge.
  await TOOL_HANDLERS.manage_races(uid, {
    action: "update",
    race_id: raceId,
    target_time_minutes: 225,
  });
  const updated = await pool.query<{ t: number; name: string; distance: string }>(
    `SELECT target_time_minutes AS t, name, distance FROM races WHERE race_id = $1`,
    [raceId],
  );
  assert.equal(updated.rows[0].t, 225, "time updated");
  assert.equal(updated.rows[0].name, "City Marathon", "name preserved on merge");
  assert.equal(Number(updated.rows[0].distance), 42.2, "distance preserved on merge");

  // COMPLETE it.
  await TOOL_HANDLERS.manage_races(uid, {
    action: "complete",
    race_id: raceId,
    status: "completed",
    result_time_minutes: 230,
  });
  const done = await pool.query<{ status: string }>(
    `SELECT status FROM races WHERE race_id = $1`,
    [raceId],
  );
  assert.equal(done.rows[0].status, "completed", "marked completed");

  // ADD a B race, then REMOVE it.
  await TOOL_HANDLERS.manage_races(uid, {
    action: "add",
    race_date: addUTC(today, 30),
    priority: "B",
    distance_km: 10,
  });
  const b = await pool.query<{ race_id: string }>(
    `SELECT race_id FROM races WHERE user_id = $1 AND priority = 'B'`,
    [uid],
  );
  await TOOL_HANDLERS.manage_races(uid, { action: "remove", race_id: b.rows[0].race_id });
  const gone = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM races WHERE race_id = $1`,
    [b.rows[0].race_id],
  );
  assert.equal(gone.rows[0].n, 0, "race removed");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("manage_races tool: race priority conflicts do not mutate calendar", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const { createRace } = await import("@/lib/dashboard/user-settings");
  const uid = "races-tool-conflict";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Races Conflict', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(`INSERT INTO training_configurations (user_id) VALUES ($1)`, [uid]);
  const today = await p4Today();
  await createRace(uid, {
    raceDate: addUTC(today, 90),
    priority: "A",
    distance: 50,
    distanceUnit: "km",
    elevationGain: 2000,
    elevationUnit: "m",
    targetSurface: "technical_trail",
  });

  const result = await TOOL_HANDLERS.manage_races(uid, {
    action: "add",
    race_date: addUTC(today, 45),
    priority: "B",
    distance_km: 160.9,
    elevation_gain_m: 6000,
    surface: "technical_trail",
  });
  assert.match(result.output, /too costly/);

  const b = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM races WHERE user_id = $1 AND priority = 'B'`,
    [uid],
  );
  assert.equal(b.rows[0].n, 0, "conflicting B race was not inserted");

  const action = await pool.query<{ status: string; reason: string | null }>(
    `SELECT status, reason FROM coach_actions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [uid],
  );
  assert.equal(action.rows[0].status, "rejected");
  assert.equal(action.rows[0].reason, "race priority conflict");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

test("manage_races tool: no-race target blocks oversized B/C races", async () => {
  const { pool } = await import("@/lib/db");
  const { TOOL_HANDLERS } = await import("@/lib/coach/tool-handlers");
  const uid = "races-tool-soft-anchor";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Races Soft Anchor', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO training_configurations
       (user_id, goal_type, priority_race_distance_km, target_surface)
     VALUES ($1, 'general', 21.1, 'pavement')`,
    [uid],
  );
  const today = await p4Today();

  const result = await TOOL_HANDLERS.manage_races(uid, {
    action: "add",
    race_date: addUTC(today, 70),
    priority: "B",
    distance_km: 50,
    elevation_gain_m: 2000,
    surface: "technical_trail",
  });
  assert.match(result.output, /too demanding/);
  assert.match(result.output, /A race/);

  const races = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM races WHERE user_id = $1`,
    [uid],
  );
  assert.equal(races.rows[0].n, 0, "oversized B race was not inserted");

  const action = await pool.query<{ params: { policy?: { racePriority?: { reason?: string } } } }>(
    `SELECT params FROM coach_actions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [uid],
  );
  assert.equal(
    action.rows[0].params.policy?.racePriority?.reason,
    "tuneup_exceeds_no_race_training_target",
  );

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
});

// Resetting an account must wipe ALL training data AND the coach's history +
// MEMORY (chat, actions, daily state, durable facts, races, no-run windows) —
// while keeping the user, profile, and billing. The bug: athlete_memory survived,
// so the coach kept "remembering" the plan a runner described before resetting.
test("account reset: clears training data + coach memory, keeps user/billing", async () => {
  const { pool } = await import("@/lib/db");
  const { resetAccount } = await import("@/lib/account/reset");
  const { recordCoachAction, getAthleteMemory } = await import("@/lib/coach/agent");
  const { addCoachMessage } = await import("@/lib/coach/store");
  const { createRace } = await import("@/lib/dashboard/user-settings");
  const { createNoRunWindow } = await import("@/lib/dashboard/no-run-windows");
  const uid = "reset-user";
  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Reset', $2, true, NOW(), NOW())`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO user_profiles (user_id, name, email, timezone, onboarding_completed)
     VALUES ($1, 'Reset', $2, 'Asia/Singapore', true)`,
    [uid, `${uid}@example.com`],
  );
  await pool.query(
    `INSERT INTO user_billing (user_id, subscription_status, trial_ends_at)
     VALUES ($1, 'none', CURRENT_DATE + 14)`,
    [uid],
  );
  await pool.query(`INSERT INTO training_configurations (user_id) VALUES ($1)`, [uid]);
  await pool.query(
    `INSERT INTO intervals_connections (user_id, athlete_id, access_token, refresh_token, expires_at)
     VALUES ($1, 'ath-reset', 'tok', 'ref', NOW() + INTERVAL '1 day')`,
    [uid],
  );
  // The coach's memory + history — the bit that was leaking.
  await pool.query(
    `INSERT INTO athlete_memory (user_id, key, value, kind)
     VALUES ($1, 'plan_preference', 'wants a flat road marathon build', 'preference')`,
    [uid],
  );
  await pool.query(
    `INSERT INTO athlete_daily_state (user_id, date, fatigue_level)
     VALUES ($1, CURRENT_DATE, 'high')`,
    [uid],
  );
  await recordCoachAction(uid, { tool: "adjust_plan", tier: 1, status: "applied" });
  await addCoachMessage(uid, "coach", "How's training going?", null, null);
  await createRace(uid, { raceDate: addUTC(await p4Today(), 60), priority: "A", distance: 42.2 });
  await createNoRunWindow(uid, {
    startDate: await p4Today(),
    endDate: addUTC(await p4Today(), 5),
  });

  const cleared = [
    "coach_messages",
    "coach_actions",
    "athlete_daily_state",
    "athlete_memory",
    "training_plans",
    "intervals_activities",
    "intervals_wellness",
    "intervals_connections",
    "onboarding_inputs",
    "no_run_windows",
    "training_configurations",
    "races",
  ];
  const count = async (table: string) => {
    const r = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM ${table} WHERE user_id = $1`,
      [uid],
    );
    return r.rows[0].n;
  };
  // Sanity: we actually seeded the leaky ones.
  assert.ok((await getAthleteMemory(uid)).length > 0, "seeded a durable memory");
  assert.ok((await count("races")) > 0 && (await count("coach_actions")) > 0, "seeded coach state");

  await resetAccount(uid);

  for (const table of cleared) {
    assert.equal(await count(table), 0, `${table} not cleared by reset`);
  }
  assert.deepEqual(await getAthleteMemory(uid), [], "coach memory wiped — no lingering preferences");

  // Kept: the account itself, billing/trial, and the profile (onboarding reset).
  const kept = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM "user" WHERE id = $1`,
    [uid],
  );
  assert.equal(kept.rows[0].n, 1, "user account preserved");
  assert.equal(await count("user_billing"), 1, "billing/trial preserved");
  const prof = await pool.query<{ done: boolean }>(
    `SELECT onboarding_completed AS done FROM user_profiles WHERE user_id = $1`,
    [uid],
  );
  assert.equal(prof.rows[0]?.done, false, "profile kept, onboarding flipped back to not-done");

  await pool.query(`DELETE FROM "user" WHERE id = $1`, [uid]);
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
    "races",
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

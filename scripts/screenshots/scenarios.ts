import type pg from "pg";

export type CaptureTarget = {
  name: string;
  path: string;
  selector: string;
};

export type Scenario = {
  id: string;
  description: string;
  user: {
    name: string;
    email: string;
    password: string;
  };
  captures: CaptureTarget[];
  seed: (pool: pg.Pool, userId: string) => Promise<void>;
};

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

function ymd(date: Date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return ymd(d);
}

function mondayOf(date: string) {
  const d = parseUTC(date);
  const dow = (d.getUTCDay() + 6) % 7;
  return addDays(date, -dow);
}

function dateAtTime(date: string, time = "06:45") {
  return `${date} ${time}:00+00`;
}

function structure(effort: string) {
  return JSON.stringify([
    {
      label: "Main set",
      detail: effort,
      durationMin: 35,
    },
  ]);
}

async function seedMonthsImprovingMissedDays(pool: pg.Pool, userId: string) {
  const today = ymd(new Date());
  const thisMonday = mondayOf(today);
  const lastMonday = addDays(thisMonday, -7);
  const nextMonday = addDays(thisMonday, 7);
  const planStart = addDays(thisMonday, -70);
  const raceDate = addDays(today, 92);
  const raceId = "scenario-race-1";
  const planId = "scenario-plan-1";

  await pool.query(`UPDATE "user" SET "emailVerified" = TRUE WHERE id = $1`, [
    userId,
  ]);

  await pool.query(
    `INSERT INTO user_profiles
       (user_id, name, email, postal_code, latitude, longitude, timezone, onboarding_completed, country_code)
     VALUES ($1, 'Aisha Tan', 'scenario-runner@ultropic.local', '238801',
       1.3048, 103.8318, 'Asia/Singapore', TRUE, 'SG')`,
    [userId],
  );

  await pool.query(
    `INSERT INTO races
       (race_id, user_id, name, race_date, priority, distance, distance_unit,
        elevation_gain, elevation_unit, target_surface, target_time_minutes,
        ambition, status)
     VALUES ($1, $2, 'Standard Chartered Singapore Marathon', $3, 'A',
       42.2, 'km', 250, 'm', 'pavement', 235, 'personal_best', 'planned')`,
    [raceId, userId, raceDate],
  );

  await pool.query(
    `INSERT INTO races
       (race_id, user_id, name, race_date, priority, distance, distance_unit,
        elevation_gain, elevation_unit, target_surface, target_time_minutes,
        ambition, status)
     VALUES ('scenario-race-2', $1, 'Marina Bay tune-up half', $2, 'B',
       21.1, 'km', 80, 'm', 'pavement', 105, 'finish_strong', 'planned')`,
    [userId, addDays(today, 35)],
  );

  await pool.query(
    `INSERT INTO races
       (race_id, user_id, name, race_date, priority, distance, distance_unit,
        elevation_gain, elevation_unit, target_surface, target_time_minutes,
        ambition, status)
     VALUES ('scenario-race-3', $1, 'East Coast 10K rust-buster', $2, 'C',
       10, 'km', 30, 'm', 'pavement', 49, 'finish_strong', 'planned')`,
    [userId, addDays(today, 17)],
  );

  await pool.query(
    `INSERT INTO training_configurations
       (user_id, goals_description, target_distance, target_distance_unit,
        target_elevation_gain, target_elevation_unit, target_race_time_minutes,
        target_surface, race_ambition, race_date, goal_type,
        priority_race_distance_km, available_days, reported_weekly_volume_km,
        reported_weekly_volume_km_source, reported_weekly_volume_km_captured_at,
        reported_weekly_duration_min, reported_weekly_duration_source,
        reported_weekly_duration_captured_at, plan_mode, min_runs_per_week,
        fun_vs_competition, all_or_nothing_risk, anchor_race_id,
        readiness_hard_effort_frequency, readiness_recent_long_run_km,
        readiness_trail_vert_exposure, readiness_has_niggle)
     VALUES ($1, 'Run a confident marathon after a steady build', 42.2, 'km',
        250, 'm', 235, 'pavement', 'personal_best', $2, 'race',
        42.2, ARRAY['Mon','Wed','Fri','Sun'], 46, 'device', NOW() - INTERVAL '1 day',
        310, 'device', NOW() - INTERVAL '1 day', 'structured', 4,
        'competitive', FALSE, $3, 'weekly', 24, 'some', FALSE)`,
    [userId, raceDate, raceId],
  );

  await pool.query(
    `INSERT INTO onboarding_inputs
       (user_id, goal_type, priority_race_distance_km, ambition, available_days,
        weekly_volume_km, weekly_volume_km_source, weekly_volume_km_captured_at,
        weekly_duration_min, weekly_duration_source, weekly_duration_captured_at,
        zone2_pace_s_per_km, zone2_pace_source, zone2_pace_captured_at,
        upcoming_race_distance_km, upcoming_race_surface, upcoming_race_date,
        readiness_hard_effort_frequency, readiness_recent_long_run_km,
        readiness_trail_vert_exposure, readiness_has_niggle)
     VALUES ($1, 'race', 42.2, 'personal_best', ARRAY['Mon','Wed','Fri','Sun'],
        46, 'device', NOW() - INTERVAL '1 day',
        310, 'device', NOW() - INTERVAL '1 day',
        345, 'device', NOW() - INTERVAL '1 day',
        42.2, 'pavement', $2, 'weekly', 24, 'some', FALSE)`,
    [userId, raceDate],
  );

  await pool.query(
    `INSERT INTO training_plans
       (id, user_id, status, plan_start_date, structured_start_date,
        total_weeks, published_through, requested_at)
     VALUES ($1, $2, 'generated', $3, $3, 20, $4, NOW() - INTERVAL '20 days')`,
    [planId, userId, planStart, addDays(nextMonday, 13)],
  );

  for (let weekNumber = 1; weekNumber <= 20; weekNumber += 1) {
    const start = addDays(planStart, (weekNumber - 1) * 7);
    const isLastWeek = start === lastMonday;
    const isCurrentWeek = start === thisMonday;
    const isNextWeek = start === nextMonday;
    const phase = isCurrentWeek ? "recovery" : weekNumber < 6 ? "base" : "build";
    const km = isCurrentWeek ? 34 : isLastWeek ? 48 : Math.min(58, 34 + weekNumber * 1.4);
    const longKm = isCurrentWeek ? 14 : isLastWeek ? 19 : Math.min(24, 12 + weekNumber * 0.7);
    const elev = isCurrentWeek ? 220 : isLastWeek ? 330 : Math.round(180 + weekNumber * 12);
    const focus = isLastWeek
      ? "Peak aerobic build"
      : isCurrentWeek
        ? "Absorb and reset"
        : isNextWeek
          ? "Resume steady build"
          : weekNumber < 6
            ? "Aerobic base"
            : "Marathon-specific durability";
    const note = isLastWeek
      ? "Strong block; keep rhythm and absorb the work."
      : isCurrentWeek
        ? "Missed days are handled by easing back in, not making up miles."
        : isNextWeek
          ? "Return to normal loading if the easy re-entry feels good."
          : "Keep the work repeatable and bank another steady week.";
    const min = Math.round(km * 6.3);
    const longMin = Math.round(longKm * 6);
    await pool.query(
      `INSERT INTO training_plan_weeks
         (id, plan_id, user_id, week_number, start_date, phase, target_km,
          long_run_km, focus, coach_note, target_elevation_gain_m,
          target_duration_min, long_run_duration_min)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        `scenario-week-${weekNumber}`,
        planId,
        userId,
        weekNumber,
        start,
        phase,
        km,
        longKm,
        focus,
        note,
        elev,
        min,
        longMin,
      ],
    );
  }

  const activityRows: unknown[][] = [];
  for (let week = 10; week >= 2; week -= 1) {
    const weekStart = addDays(thisMonday, -week * 7);
    const baseKm = 28 + (10 - week) * 2.2;
    const days = [0, 2, 4, 6];
    for (let i = 0; i < days.length; i += 1) {
      const date = addDays(weekStart, days[i]);
      const distanceKm = i === 3 ? baseKm * 0.38 : baseKm * 0.18;
      const pace = Math.max(308, 374 - (10 - week) * 4 - i * 3);
      const movingSeconds = Math.round(distanceKm * pace);
      activityRows.push([
        `scenario-act-${week}-${i}`,
        userId,
        "scenario-athlete",
        date,
        dateAtTime(date),
        "Run",
        i === 3 ? "Long run" : i === 1 ? "Steady run" : "Easy run",
        Math.round(distanceKm * 1000),
        movingSeconds,
        movingSeconds + 120,
        Math.round(distanceKm * 5),
        Math.round(136 + i * 6 + (10 - week) * 0.5),
        Math.round(158 + i * 5),
        pace,
        Math.round(distanceKm * 7),
        4.8 - (10 - week) * 0.18,
      ]);
    }
  }

  const completedDate = addDays(lastMonday, 1);
  activityRows.push([
    "scenario-act-last-tue",
    userId,
    "scenario-athlete",
    completedDate,
    dateAtTime(completedDate),
    "Run",
    "Steady progression run",
    12_800,
    4_260,
    4_380,
    70,
    151,
    171,
    333,
    80,
    3.2,
  ]);

  for (const row of activityRows) {
    await pool.query(
      `INSERT INTO intervals_activities
         (id, user_id, athlete_id, start_date, start_time, type, name,
          distance_m, moving_time_s, elapsed_time_s, total_elevation_gain_m,
          average_heartrate, max_heartrate, average_pace_s_per_km,
          icu_training_load, decoupling, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'intervals')`,
      row,
    );
  }

  for (let day = 90; day >= 0; day -= 1) {
    const date = addDays(today, -day);
    const progress = (90 - day) / 90;
    const ctl = 28 + progress * 24;
    const atl = ctl + (day < 8 ? 8 - day * 0.7 : 3 + Math.sin(day / 6) * 4);
    await pool.query(
      `INSERT INTO intervals_wellness
         (user_id, date, ctl, atl, form, resting_hr, hrv)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        userId,
        date,
        Math.round(ctl * 10) / 10,
        Math.round(atl * 10) / 10,
        Math.round((ctl - atl) * 10) / 10,
        Math.round(54 - progress * 7 + Math.sin(day / 9)),
        Math.round(55 + progress * 12),
      ],
    );
  }

  const workouts = [
    ["scenario-wo-last-tue", completedDate, "12 km steady progression run", "tempo", 12, 70, "completed", "scenario-act-last-tue", 10, "A controlled quality session to finish the build.", "You handled the progression well; keep the next few days easy so the adaptation sticks."],
    ["scenario-wo-last-thu", addDays(lastMonday, 3), "45 min easy aerobic run", "easy", 8, 45, "missed", null, 10, "Aerobic support without extra stress.", null],
    ["scenario-wo-last-sat", addDays(lastMonday, 5), "75 min medium-long run", "long", 14, 75, "missed", null, 10, "Endurance support before the recovery week.", null],
    ["scenario-wo-today", today, "Recovery run on a flat route; keep it relaxed and finish fresh.", "recovery", 6, 35, "planned", null, 11, "Two missed days after a strong block are a signal to resume gently, not stack make-up miles.", null],
    ["scenario-wo-wed", addDays(thisMonday, 2), "45 min easy run with light strides if you feel smooth", "easy", 8, 45, "planned", null, 11, "Check that the rhythm is back before quality returns.", null],
    ["scenario-wo-fri", addDays(thisMonday, 4), "Tempo tune-up, shortened if fatigue lingers", "tempo", 10, 55, "planned", null, 11, "A controlled re-entry to quality after the missed block.", null],
    ["scenario-wo-next-long", addDays(nextMonday, 6), "Long run; steady endurance, no hero finish", "long", 21, 125, "planned", null, 12, "Resume the build only after the recovery week lands.", null],
  ] as const;

  for (const w of workouts) {
    await pool.query(
      `INSERT INTO training_plan_workouts
         (id, plan_id, user_id, workout_date, description, intervals_external_id,
          workout_type, planned_distance_km, planned_duration_min,
          target_elevation_gain_m, structure, status, completed_activity_id,
          week_number, coach_rationale, coach_feedback)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10::jsonb, $11, $12, $13, $14, $15)`,
      [
        w[0],
        planId,
        userId,
        w[1],
        w[2],
        `scenario-ext-${w[0]}`,
        w[3],
        w[4],
        w[5],
        structure(w[3] === "tempo" ? "comfortably hard, never straining" : "easy conversational effort"),
        w[6],
        w[7],
        w[8],
        w[9],
        w[10],
      ],
    );
  }

  await pool.query(
    `INSERT INTO athlete_daily_state
       (user_id, date, fatigue_level, fatigue_trajectory, work_stress,
        sleep_quality, motivation, source, raw)
     VALUES
       ($1, $2, 'high', 'worsening', 'moderate', 'poor', 'flat', 'chat',
        'Felt flat after missing two sessions and sleeping badly.'),
       ($1, $3, 'moderate', 'improving', 'moderate', 'okay', 'returning', 'chat',
        'Feeling a bit more normal today.')`,
    [userId, addDays(today, -1), today],
  );

  await pool.query(
    `INSERT INTO coach_messages (id, user_id, role, content, created_at, delivered_at)
     VALUES
       ('scenario-msg-user', $1, 'user',
        'I missed two sessions after things had been going well. Should I make them up?',
        NOW() - INTERVAL '1 hour', NOW() - INTERVAL '1 hour'),
       ('scenario-msg-coach', $1, 'coach',
        'No need to make them up. Your fitness has been trending up for months, and the marathon build still has room around the tune-up race. Absorb the missed days with an easy recovery run today, then we check how you feel before bringing quality back.',
        NOW() - INTERVAL '50 minutes', NULL)`,
    [userId],
  );

  await pool.query(
    `INSERT INTO intervals_connections
       (user_id, athlete_id, access_token, refresh_token, expires_at, device_connected_at)
     VALUES ($1, 'scenario-athlete', 'screenshot-access', 'screenshot-refresh',
       NOW() + INTERVAL '1 year', NOW() - INTERVAL '90 days')`,
    [userId],
  );

  await pool.query(
    `INSERT INTO user_billing
       (user_id, subscription_status, billing_exempt, trial_ends_at)
     VALUES ($1, 'none', TRUE, NOW() + INTERVAL '14 days')
     ON CONFLICT (user_id) DO UPDATE
       SET billing_exempt = TRUE, updated_at = NOW()`,
    [userId],
  );
}

export const scenarios: Record<string, Scenario> = {
  "months-improving-missed-days": {
    id: "months-improving-missed-days",
    description:
      "Internal sample fixture: improving runner history plus two missed days.",
    user: {
      name: "Aisha Tan",
      email: "scenario-runner@ultropic.local",
      password: "ScreenshotDemo123!",
    },
    captures: [
      {
        name: "progress",
        path: "/progress",
        selector: '[data-screenshot-target="progress"]',
      },
      {
        name: "race-calendar",
        path: "/races",
        selector: '[data-screenshot-target="races"]',
      },
      {
        name: "today-adjusted",
        path: "/today",
        selector: '[data-screenshot-target="today"]',
      },
      {
        name: "coach-context",
        path: "/coach",
        selector: '[data-screenshot-target="coach"]',
      },
    ],
    seed: seedMonthsImprovingMissedDays,
  },
};

export function getScenario(id: string) {
  const scenario = scenarios[id];
  if (!scenario) {
    throw new Error(
      `Unknown screenshot scenario "${id}". Available: ${Object.keys(scenarios).join(", ")}`,
    );
  }
  return scenario;
}

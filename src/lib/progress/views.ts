import { pool } from "@/lib/db";
import {
  getTrainingConfigurationByUserId,
  getUserTimezone,
} from "@/lib/dashboard/user-settings";
import { todayInTimeZone } from "@/lib/time";
import { getRaceInfo } from "@/lib/training-plans/views";
import { displayModeFor, type PlanDisplayMode } from "@/lib/training-plans/display";

export type FitnessPoint = {
  date: string;
  ctl: number | null;
  atl: number | null;
  form: number | null;
};

export type WeeklyVolume = {
  weekStart: string;
  label: string;
  km: number;
  durationMin: number;
};

export type ProgressView = {
  fitness: FitnessPoint[];
  weekly: WeeklyVolume[];
  currentCtl: number | null;
  currentAtl: number | null;
  currentForm: number | null;
  ctlChange4w: number | null;
  restingHr: number | null;
  restingHrChange4w: number | null;
  decoupling4w: number | null;
  decouplingChange4w: number | null;
  hasDecoupling: boolean;
  weeksToRace: number | null;
  raceLabel: string | null;
  displayMode: PlanDisplayMode;
  hasFitness: boolean;
  hasVolume: boolean;
};

function num(v: string | number | null): number | null {
  if (v === null) return null;
  const n = typeof v === "number" ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

function addDays(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function mondayOf(date: string) {
  const d = parseUTC(date);
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}

function shortLabel(date: string) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(parseUTC(date));
}

export async function getProgressView(userId: string): Promise<ProgressView> {
  const today = todayInTimeZone(await getUserTimezone(userId));

  const [wellnessRes, activityRes, race, training] = await Promise.all([
    pool.query<{
      date: string | Date;
      ctl: string | null;
      atl: string | null;
      form: string | null;
      resting_hr: number | null;
    }>(
      `SELECT date, ctl, atl, form, resting_hr
       FROM intervals_wellness
       WHERE user_id = $1 AND date >= CURRENT_DATE - 90
       ORDER BY date ASC`,
      [userId],
    ),
    pool.query<{
      start_date: string | Date;
      distance_m: string | null;
      moving_time_s: number | null;
      decoupling: string | null;
    }>(
      `SELECT start_date, distance_m, moving_time_s, decoupling
       FROM intervals_activities
       WHERE user_id = $1 AND start_date >= CURRENT_DATE - 77
       ORDER BY start_date ASC`,
      [userId],
    ),
    getRaceInfo(userId),
    getTrainingConfigurationByUserId(userId),
  ]);

  const fitness: FitnessPoint[] = wellnessRes.rows
    .map((r) => {
      const date = r.date instanceof Date ? r.date.toISOString().slice(0, 10) : r.date;
      const ctl = num(r.ctl);
      const atl = num(r.atl);
      return {
        date,
        ctl,
        atl,
        form: num(r.form) ?? (ctl !== null && atl !== null ? ctl - atl : null),
      };
    })
    .filter((p) => p.ctl !== null || p.atl !== null);

  const withCtl = fitness.filter((p) => p.ctl !== null);
  const currentPoint = withCtl[withCtl.length - 1] ?? null;
  const currentCtl = currentPoint?.ctl ?? null;
  const currentAtl = currentPoint?.atl ?? null;
  const currentForm = currentPoint?.form ?? null;

  // CTL ~28 days ago (closest point at/just before the cutoff date).
  const cutoff = addDays(today, -28);
  const priorPoint =
    [...withCtl].reverse().find((p) => p.date <= cutoff) ?? withCtl[0] ?? null;
  const ctlChange4w =
    currentCtl !== null && priorPoint?.ctl != null
      ? Math.round((currentCtl - priorPoint.ctl) * 10) / 10
      : null;

  const rhrSeries = wellnessRes.rows
    .map((r) => ({
      date: r.date instanceof Date ? r.date.toISOString().slice(0, 10) : r.date,
      rhr: r.resting_hr,
    }))
    .filter((p) => p.rhr !== null) as { date: string; rhr: number }[];
  const restingHr = rhrSeries[rhrSeries.length - 1]?.rhr ?? null;
  const priorRhr =
    [...rhrSeries].reverse().find((p) => p.date <= cutoff)?.rhr ??
    rhrSeries[0]?.rhr ??
    null;
  const restingHrChange4w =
    restingHr !== null && priorRhr !== null ? restingHr - priorRhr : null;

  // Weekly volume: last 11 weeks (Mon-based buckets).
  const buckets = new Map<string, { km: number; min: number }>();
  for (const row of activityRes.rows) {
    const date =
      row.start_date instanceof Date
        ? row.start_date.toISOString().slice(0, 10)
        : row.start_date;
    const km = (num(row.distance_m) ?? 0) / 1000;
    const min = row.moving_time_s != null ? row.moving_time_s / 60 : 0;
    const wk = mondayOf(date);
    const current = buckets.get(wk) ?? { km: 0, min: 0 };
    buckets.set(wk, { km: current.km + km, min: current.min + min });
  }
  const thisMonday = mondayOf(today);
  const weekly: WeeklyVolume[] = [];
  for (let i = 10; i >= 0; i -= 1) {
    const weekStart = addDays(thisMonday, -i * 7);
    weekly.push({
      weekStart,
      label: shortLabel(weekStart),
      km: Math.round((buckets.get(weekStart)?.km ?? 0) * 10) / 10,
      durationMin: Math.round(buckets.get(weekStart)?.min ?? 0),
    });
  }

  // Aerobic decoupling: 4-week average vs the prior 4 weeks (per-run, noisy, so
  // averaged). Lower is better; a rise hints at fatigue / under-fuelling / heat.
  const cut28 = addDays(today, -28);
  const cut56 = addDays(today, -56);
  const dcRecent: number[] = [];
  const dcPrior: number[] = [];
  for (const row of activityRes.rows) {
    const dc = num(row.decoupling);
    if (dc === null) continue;
    const date =
      row.start_date instanceof Date
        ? row.start_date.toISOString().slice(0, 10)
        : row.start_date;
    if (date > cut28) dcRecent.push(dc);
    else if (date > cut56) dcPrior.push(dc);
  }
  const avg = (a: number[]) =>
    a.length ? Math.round((a.reduce((s, x) => s + x, 0) / a.length) * 10) / 10 : null;
  const decoupling4w = avg(dcRecent);
  const decouplingPrior = avg(dcPrior);
  const decouplingChange4w =
    decoupling4w !== null && decouplingPrior !== null
      ? Math.round((decoupling4w - decouplingPrior) * 10) / 10
      : null;

  return {
    fitness,
    weekly,
    currentCtl,
    currentAtl,
    currentForm,
    ctlChange4w,
    restingHr,
    restingHrChange4w,
    decoupling4w,
    decouplingChange4w,
    hasDecoupling: dcRecent.length > 0 || dcPrior.length > 0,
    weeksToRace: race.weeksToRace,
    raceLabel: race.label,
    displayMode: displayModeFor(training),
    hasFitness: withCtl.length > 0,
    hasVolume: weekly.some((w) => w.km > 0 || w.durationMin > 0),
  };
}

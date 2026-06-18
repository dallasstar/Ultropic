import type { MetricSource } from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import {
  getRecentWeeklyDurationMin,
  getRecentWeeklyVolumeKm,
} from "@/lib/training-plans/history-summary";

// Reconciliation: self-reported survey values vs real device-recorded data.
// Rule (per onboarding design): trust the self-report at plan-creation time;
// only let device data take over once the self-report is at least a week old AND
// we have a robust device baseline. The device baseline is a TRAILING ~4-week
// average (getRecentWeeklyVolumeKm), and we require activity present in several
// of those weeks — so a single easy/sick/travel week can't flip and collapse
// the plan. Pure decision in chooseEffectiveMetric(); DB lookups around it.

const RECONCILE = {
  minWeeksSinceReport: 1, // self-report must be >= this old before device wins
  minDeviceWeeks: 3, // ...and >= this many of the last 4 weeks have activity
  weekMs: 7 * 86_400_000,
};

export type SelfReport = {
  value: number | null;
  source: MetricSource | null;
  capturedAt: Date | null;
};

export type EffectiveMetric = { value: number | null; source: MetricSource | null };

/**
 * Pure choice between a frozen self-report and current device data. Device wins
 * only when the self-report is stale enough AND the device baseline is robust.
 */
export function chooseEffectiveMetric(args: {
  reported: number | null;
  reportedSource: MetricSource | null;
  reportedCapturedAt: Date | null;
  device: number | null;
  deviceWeeks: number;
  nowMs: number;
}): EffectiveMetric {
  const { reported, reportedSource, reportedCapturedAt, device, deviceWeeks, nowMs } = args;

  // No self-report → device value (or nothing).
  if (reported == null) {
    return device != null
      ? { value: device, source: "device" }
      : { value: null, source: null };
  }

  // Have a self-report: device only takes over once it's both old and robust.
  if (device != null && reportedCapturedAt != null) {
    const weeksSince = (nowMs - reportedCapturedAt.getTime()) / RECONCILE.weekMs;
    if (
      weeksSince >= RECONCILE.minWeeksSinceReport &&
      deviceWeeks >= RECONCILE.minDeviceWeeks
    ) {
      return { value: device, source: "device" };
    }
  }
  return { value: reported, source: reportedSource ?? "self_reported" };
}

/**
 * How many of the last 4 weeks have real device-recorded running. Filters
 * source='intervals' explicitly — getRecentWeeklyVolumeKm does NOT, so manual
 * entries must not be counted as "device" data here.
 */
export async function countDeviceActivityWeeks(userId: string): Promise<number> {
  const result = await pool.query<{ weeks: string | null }>(
    `SELECT COUNT(DISTINCT date_trunc('week', start_date)) AS weeks
     FROM intervals_activities
     WHERE user_id = $1 AND source = 'intervals'
       AND start_date >= CURRENT_DATE - 28 AND distance_m IS NOT NULL`,
    [userId],
  );
  return Number(result.rows[0]?.weeks ?? 0);
}

/**
 * The weekly volume the plan engine should build from, reconciling the survey's
 * self-report against real device history. Pass the self-report captured in
 * onboarding_inputs; the engine freezes the result into training_configurations.
 */
export async function getEffectiveWeeklyVolumeKm(
  userId: string,
  selfReport: SelfReport,
): Promise<EffectiveMetric> {
  const [device, deviceWeeks] = await Promise.all([
    getRecentWeeklyVolumeKm(userId),
    countDeviceActivityWeeks(userId),
  ]);
  return chooseEffectiveMetric({
    reported: selfReport.value,
    reportedSource: selfReport.source,
    reportedCapturedAt: selfReport.capturedAt,
    device,
    deviceWeeks,
    nowMs: Date.now(),
  });
}

/**
 * Time-on-feet counterpart to weekly distance. Used for trail/ultra display and
 * audit, while km remains the book-tier safety input.
 */
export async function getEffectiveWeeklyDurationMin(
  userId: string,
  selfReport: SelfReport,
): Promise<EffectiveMetric> {
  const [device, deviceWeeks] = await Promise.all([
    getRecentWeeklyDurationMin(userId),
    countDeviceActivityWeeks(userId),
  ]);
  return chooseEffectiveMetric({
    reported: selfReport.value,
    reportedSource: selfReport.source,
    reportedCapturedAt: selfReport.capturedAt,
    device,
    deviceWeeks,
    nowMs: Date.now(),
  });
}

/**
 * Zone 2 pace counterpart. Stored and reconciled now; a device-derived pace
 * baseline isn't computed yet, so today this returns the self-report. Wiring a
 * device pace in later needs no schema or signature change.
 */
export function getEffectiveZone2PaceSPerKm(selfReport: SelfReport): EffectiveMetric {
  return chooseEffectiveMetric({
    reported: selfReport.value,
    reportedSource: selfReport.source,
    reportedCapturedAt: selfReport.capturedAt,
    device: null,
    deviceWeeks: 0,
    nowMs: Date.now(),
  });
}

import { NextResponse } from "next/server";

import { pool } from "@/lib/db";
import {
  fetchActivityIntervalsRaw,
  parseActivityIntervals,
} from "@/lib/intervals/activity-detail";
import { getSession } from "@/lib/session";

// TEMP staging-only diagnostic to pin the undocumented shape of
// GET /activity/{id}?intervals=true against real data, then confirm the parser.
// Inert (404) anywhere APP_ENV !== "staging" (i.e. production + local). Remove
// once field names are pinned. Returns the owner's own data to the owner only.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (process.env.APP_ENV !== "staging") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const userId = session.user.id;

  const url = new URL(request.url);
  let activityId = url.searchParams.get("activityId");

  if (!activityId) {
    const recent = await pool.query<{ id: string }>(
      `SELECT id FROM intervals_activities
       WHERE user_id = $1
       ORDER BY (type ILIKE '%run%') DESC, start_date DESC
       LIMIT 1`,
      [userId],
    );
    activityId = recent.rows[0]?.id ?? null;
  }

  if (!activityId) {
    return NextResponse.json({ error: "no activity found" }, { status: 404 });
  }

  const payload = await fetchActivityIntervalsRaw(userId, activityId);
  if (!payload) {
    return NextResponse.json(
      { activityId, error: "fetch failed (not linked / scope / 4xx)" },
      { status: 502 },
    );
  }

  const rawIntervals = Array.isArray(payload.icu_intervals)
    ? payload.icu_intervals
    : Array.isArray(payload.intervals)
      ? payload.intervals
      : Array.isArray(payload.laps)
        ? payload.laps
        : [];
  const firstInterval =
    rawIntervals[0] && typeof rawIntervals[0] === "object"
      ? (rawIntervals[0] as Record<string, unknown>)
      : null;

  return NextResponse.json({
    activityId,
    rawTopLevelKeys: Object.keys(payload),
    intervalCount: rawIntervals.length,
    firstIntervalKeys: firstInterval ? Object.keys(firstInterval) : [],
    sampleFirstInterval: firstInterval,
    hrZoneTimes: payload.icu_hr_zone_times ?? payload.hr_zone_times ?? null,
    maxHeartrate: payload.max_heartrate ?? payload.icu_max_hr ?? null,
    parsed: parseActivityIntervals(payload),
  });
}

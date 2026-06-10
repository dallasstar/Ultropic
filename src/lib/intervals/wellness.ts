import { getUserTimezone } from "@/lib/dashboard/user-settings";
import { pool } from "@/lib/db";
import { requireIntervalsConfig } from "@/lib/intervals/config";
import {
  getConnectionByUserId,
  getValidAccessToken,
} from "@/lib/intervals/connections";
import { shiftDays, todayInTimeZone } from "@/lib/time";

type RawWellness = Record<string, unknown>;

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function toInt(value: unknown): number | null {
  const num = toNumber(value);
  return num === null ? null : Math.round(num);
}

function normalizeWellness(raw: RawWellness) {
  // Intervals wellness records are keyed by date in the `id` field.
  const date =
    typeof raw.id === "string"
      ? raw.id.slice(0, 10)
      : typeof raw.date === "string"
        ? raw.date.slice(0, 10)
        : null;
  if (!date) {
    return null;
  }

  const ctl = toNumber(raw.ctl);
  const atl = toNumber(raw.atl);
  const form =
    toNumber(raw.form) ?? (ctl !== null && atl !== null ? ctl - atl : null);

  return {
    date,
    ctl,
    atl,
    form,
    restingHr: toInt(raw.restingHR ?? raw.resting_hr),
    hrv: toNumber(raw.hrv),
    sleepSecs: toInt(raw.sleepSecs ?? raw.sleep_secs),
    raw,
  };
}

async function getContext(userId: string) {
  const config = requireIntervalsConfig();
  const [accessToken, connection] = await Promise.all([
    getValidAccessToken(userId),
    getConnectionByUserId(userId),
  ]);

  if (!accessToken || !connection) {
    throw new Error("Intervals.icu is not linked.");
  }

  return {
    accessToken,
    athleteId: connection.athleteId,
    apiBaseUrl: config.apiBaseUrl,
  };
}

/**
 * Fetch the athlete's recent daily wellness (CTL/ATL/form, resting HR, HRV,
 * sleep) and upsert it into intervals_wellness. Idempotent on (user_id, date).
 * Returns the number of days stored.
 */
export async function syncWellness(
  userId: string,
  options?: { sinceDays?: number },
) {
  const sinceDays = options?.sinceDays ?? 90;
  const [{ accessToken, athleteId, apiBaseUrl }, tz] = await Promise.all([
    getContext(userId),
    getUserTimezone(userId),
  ]);

  // Same local-date window as syncActivities: Intervals filters on the
  // athlete's local date, so derive the bounds from their timezone (UTC dates
  // excluded the current SGT morning) and pad newest forward.
  const today = todayInTimeZone(tz);
  const url = `${apiBaseUrl}/athlete/${encodeURIComponent(
    athleteId,
  )}/wellness?oldest=${shiftDays(today, -sinceDays)}&newest=${shiftDays(today, 2)}`;

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `Intervals wellness fetch failed (${response.status})${
        text ? `: ${text.slice(0, 200)}` : ""
      }`,
    );
  }

  const payload = (await response.json().catch(() => null)) as
    | RawWellness[]
    | null;
  const records = Array.isArray(payload) ? payload : [];

  let stored = 0;
  for (const raw of records) {
    const wellness = normalizeWellness(raw);
    if (!wellness) {
      continue;
    }

    await pool.query(
      `INSERT INTO intervals_wellness (
         user_id, date, ctl, atl, form, resting_hr, hrv, sleep_secs, raw, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW()
       )
       ON CONFLICT (user_id, date) DO UPDATE SET
         ctl = EXCLUDED.ctl,
         atl = EXCLUDED.atl,
         form = EXCLUDED.form,
         resting_hr = EXCLUDED.resting_hr,
         hrv = EXCLUDED.hrv,
         sleep_secs = EXCLUDED.sleep_secs,
         raw = EXCLUDED.raw,
         updated_at = NOW()`,
      [
        userId,
        wellness.date,
        wellness.ctl,
        wellness.atl,
        wellness.form,
        wellness.restingHr,
        wellness.hrv,
        wellness.sleepSecs,
        JSON.stringify(wellness.raw),
      ],
    );
    stored += 1;
  }

  return stored;
}

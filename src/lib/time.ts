// Time-zone helpers. Ultropic stores workout dates as calendar-day strings
// (YYYY-MM-DD); "today" must be the user's local calendar day, not UTC.
// Default to Singapore — the app's core market — so a user who hasn't picked a
// zone still sees the correct day in SEA rather than the server's UTC day.

export const DEFAULT_TIMEZONE = "Asia/Singapore";

/** True if `tz` is a usable IANA time-zone identifier. */
export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function formatYmd(timeZone: string, date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * The current calendar date (YYYY-MM-DD) in the given IANA time zone.
 * Falls back to Singapore time if the zone is missing or invalid.
 */
export function todayInTimeZone(timeZone: string | null | undefined): string {
  try {
    return formatYmd(timeZone || DEFAULT_TIMEZONE);
  } catch {
    return formatYmd(DEFAULT_TIMEZONE);
  }
}

/** Shift a YYYY-MM-DD date string by `days` (pure calendar math, UTC-safe). */
export function shiftDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The wall-clock offset of `timeZone` from UTC at `date`, in milliseconds. */
function tzOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const g = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  // The same instant rendered as if its wall-clock time were UTC, minus the real
  // instant, is the zone's offset. (hour can format as "24" at midnight → % 24.)
  const asIfUtc = Date.UTC(
    g("year"),
    g("month") - 1,
    g("day"),
    g("hour") % 24,
    g("minute"),
    g("second"),
  );
  return asIfUtc - date.getTime();
}

/**
 * The UTC `Date` for the START of the current local calendar day in `timeZone`.
 *
 * Use this to bound "today" against a timestamptz column —
 * `created_at >= startOfLocalDayInUtc(tz)` — instead of `created_at >= today::date`,
 * which compares against UTC midnight and so mis-bounds a non-UTC day by the
 * zone's offset (e.g. an 8-hour hole at the start of the day in Singapore).
 * Defaults to Singapore. Two-pass to stay correct across a DST boundary.
 */
export function startOfLocalDayInUtc(timeZone: string | null | undefined): Date {
  const tz =
    timeZone && isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const ymd = todayInTimeZone(tz);
  const guess = new Date(`${ymd}T00:00:00.000Z`);
  const offset = tzOffsetMs(guess, tz);
  let result = new Date(guess.getTime() - offset);
  const offset2 = tzOffsetMs(result, tz);
  if (offset2 !== offset) {
    result = new Date(guess.getTime() - offset2);
  }
  // Clamp onto the target local date. The two-pass can land on the ADJACENT day
  // for the rare zone whose DST transition is exactly at local midnight (local
  // 00:00 then doesn't exist or occurs twice). Nudge in 30-min steps until the
  // local date matches — landing within the correct local day, which is all a
  // same-day lower bound needs. For every normal zone this loop never runs.
  for (let i = 0; i < 6 && formatYmd(tz, result) !== ymd; i += 1) {
    const step = formatYmd(tz, result) < ymd ? 1 : -1;
    result = new Date(result.getTime() + step * 30 * 60_000);
  }
  return result;
}

/** The current local hour (0–23) in `timeZone`. Defaults to Singapore. */
export function localHourInTimeZone(timeZone: string | null | undefined): number {
  const tz =
    timeZone && isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour12: false,
    hour: "2-digit",
  }).formatToParts(new Date()).find((p) => p.type === "hour")?.value;
  return hour ? Number(hour) % 24 : 12;
}

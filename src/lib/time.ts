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

function formatYmd(timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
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

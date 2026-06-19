import type { WeekdayAbbr } from "@/lib/dashboard/user-settings";

export const WEEKDAYS: WeekdayAbbr[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const DAY_SET = new Set<string>(WEEKDAYS);

export function normalizeAvailableRunDays(
  days: string[] | null | undefined,
): WeekdayAbbr[] {
  const seen = new Set<string>();
  const input = Array.isArray(days) ? days : [];
  for (const day of input) {
    if (DAY_SET.has(day)) seen.add(day);
  }
  return WEEKDAYS.filter((day) => seen.has(day));
}

export function selectedRunDaysOrAll(
  days: string[] | null | undefined,
): WeekdayAbbr[] {
  const normalized = normalizeAvailableRunDays(days);
  return normalized.length > 0 ? normalized : WEEKDAYS;
}

export function hasUnavailableRestPreference(
  days: string[] | null | undefined,
): boolean {
  const normalized = normalizeAvailableRunDays(days);
  return normalized.length > 0 && normalized.length < WEEKDAYS.length;
}

export function effectiveRunDayCount(days: string[] | null | undefined): number {
  const selected = selectedRunDaysOrAll(days);
  return Math.min(6, selected.length);
}

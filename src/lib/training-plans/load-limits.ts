export const MAX_LONG_RUN_DURATION_MIN = 5 * 60;

export function capLongRunDurationMin(
  minutes: number | null | undefined,
): number | null {
  if (minutes == null) return null;
  return Math.min(minutes, MAX_LONG_RUN_DURATION_MIN);
}

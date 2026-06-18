const FULL_VISIBLE_WEEKS = 2;
const DAYS_PER_WEEK = 7;
const MONDAY = 1;

function parseUTC(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

export function addDaysUTC(date: string, days: number) {
  const d = parseUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daySpanInclusive(start: string, end: string) {
  return (
    Math.round(
      (parseUTC(end).getTime() - parseUTC(start).getTime()) / 86_400_000,
    ) + 1
  );
}

export function effectiveWindowStructuredStart(
  windowStart: string,
  structuredStartDate: string | null | undefined,
) {
  return structuredStartDate && structuredStartDate > windowStart
    ? structuredStartDate
    : windowStart;
}

function twoFullWeekEndFrom(anchor: string) {
  const day = parseUTC(anchor).getUTCDay();
  if (day === MONDAY) {
    return addDaysUTC(anchor, FULL_VISIBLE_WEEKS * DAYS_PER_WEEK - 1);
  }
  const daysThroughPartialWeek = (DAYS_PER_WEEK - day) % DAYS_PER_WEEK;
  return addDaysUTC(
    anchor,
    daysThroughPartialWeek + FULL_VISIBLE_WEEKS * DAYS_PER_WEEK,
  );
}

/**
 * The runner-facing rolling window always includes two complete Monday-Sunday
 * weeks. If the first structured week is partial, keep that partial week too.
 */
export function rollingWindowEnd(
  windowStart: string,
  structuredStartDate?: string | null,
) {
  return twoFullWeekEndFrom(
    effectiveWindowStructuredStart(windowStart, structuredStartDate),
  );
}

export function rollingWindowDays(
  windowStart: string,
  structuredStartDate?: string | null,
) {
  return daySpanInclusive(
    windowStart,
    rollingWindowEnd(windowStart, structuredStartDate),
  );
}

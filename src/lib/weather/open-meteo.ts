// Live heat-awareness via Open-Meteo (free, keyless). Network responses are
// cached with Next's fetch data cache so repeated renders are cheap.

import { isScreenshotMode } from "@/lib/screenshot-mode";

export type LatLon = { lat: number; lon: number; label: string };

// Sensible default for the SEA-focused MVP when geocoding is unavailable.
const SINGAPORE: LatLon = { lat: 1.3521, lon: 103.8198, label: "Singapore" };

const GEOCODE_TTL = 60 * 60 * 24; // 24h
const FORECAST_TTL = 60 * 60 * 3; // 3h

export async function resolveLocation(
  postalCode: string | null,
): Promise<LatLon> {
  const query = postalCode?.trim();
  if (query) {
    try {
      const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
        query,
      )}&count=1&country=SG&format=json`;
      const res = await fetch(url, { next: { revalidate: GEOCODE_TTL } });
      if (res.ok) {
        const data = (await res.json()) as {
          results?: { latitude?: number; longitude?: number; name?: string }[];
        };
        const r = data.results?.[0];
        if (typeof r?.latitude === "number" && typeof r?.longitude === "number") {
          return { lat: r.latitude, lon: r.longitude, label: r.name ?? "Singapore" };
        }
      }
    } catch {
      // fall through to default
    }
  }
  return SINGAPORE;
}

export type DayHeat = {
  date: string;
  tempMaxC: number | null;
  feelsMaxC: number | null;
};

/**
 * Daily max temperature and apparent (feels-like) temperature for the next
 * ~16 days, keyed by local date. Empty map on failure.
 */
export async function getDailyHeat(loc: LatLon): Promise<Map<string, DayHeat>> {
  const map = new Map<string, DayHeat>();
  if (isScreenshotMode()) {
    const today = new Date();
    for (let i = -7; i <= 21; i += 1) {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i));
      const date = d.toISOString().slice(0, 10);
      map.set(date, {
        date,
        tempMaxC: 31,
        feelsMaxC: 34,
      });
    }
    return map;
  }
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&daily=temperature_2m_max,apparent_temperature_max&timezone=auto&forecast_days=16`;
    const res = await fetch(url, { next: { revalidate: FORECAST_TTL } });
    if (!res.ok) {
      return map;
    }
    const data = (await res.json()) as {
      daily?: {
        time?: string[];
        temperature_2m_max?: number[];
        apparent_temperature_max?: number[];
      };
    };
    const dates = data.daily?.time ?? [];
    const tMax = data.daily?.temperature_2m_max ?? [];
    const aMax = data.daily?.apparent_temperature_max ?? [];
    for (let i = 0; i < dates.length; i += 1) {
      map.set(dates[i], {
        date: dates[i],
        tempMaxC: typeof tMax[i] === "number" ? tMax[i] : null,
        feelsMaxC: typeof aMax[i] === "number" ? aMax[i] : null,
      });
    }
  } catch {
    // return whatever we have (possibly empty)
  }
  return map;
}

export type HeatInfo = {
  note: string;
  short: string;
  paceAdjustSecPerKm: number;
  level: "none" | "moderate" | "high";
};

/**
 * Turn a day's forecast into a FACTUAL heat readout. Uses feels-like (which
 * accounts for humidity). Deliberately no "run before 7:30am" guidance — the
 * athlete decides when they run; we just surface the day's temperature so it's
 * visible. Only returns a value when it's genuinely warm (≥29°C feels-like), so
 * the badge isn't noise on a mild day. Null for non-running sessions / no data.
 */
export function assessHeat(
  day: DayHeat | undefined,
  isRunning: boolean,
): HeatInfo | null {
  if (!isRunning || !day) {
    return null;
  }
  const feels = day.feelsMaxC ?? day.tempMaxC;
  if (feels === null || feels < 29) {
    return null;
  }
  const feelsR = Math.round(feels);
  const tempR = day.tempMaxC !== null ? Math.round(day.tempMaxC) : feelsR;
  return {
    level: feels >= 33 ? "high" : "moderate",
    paceAdjustSecPerKm: feels >= 33 ? 20 : 12,
    short: `${tempR}°C`,
    note: `${tempR}°C · feels ${feelsR}°C`,
  };
}

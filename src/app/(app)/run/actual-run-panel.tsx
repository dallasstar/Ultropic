import { formatPace } from "@/lib/coach/session-format";
import type { RunDetailActual } from "@/lib/runs/detail";

// Presentational: the actual recorded run — summary stats + lap-by-lap table.
// No client/server-only deps, so it renders inline on Today and on /run/[id].

function dur(seconds: number | null): string {
  if (!seconds || seconds <= 0) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m === 0) return `${s}s`;
  return s === 0 ? `${m}:00` : `${m}:${s.toString().padStart(2, "0")}`;
}

// Format one lap's distance in a unit chosen for the whole column, so a table
// of ~1km auto-splits doesn't flip between "999 m", "1000 m" and "1.00 km".
// In km, 2 decimals collapses GPS noise (995–1004 m all read "1.00 km").
function dist(meters: number | null, useKm: boolean): string {
  if (!meters || meters <= 0) return "—";
  return useKm
    ? `${(meters / 1000).toFixed(2)} km`
    : `${Math.round(meters / 10) * 10} m`;
}

function elev(meters: number | null): string {
  if (!meters || meters < 1) return "—";
  return `↑${Math.round(meters)} m`;
}

export default function ActualRunPanel({
  actual,
  heading = "What you actually did",
  showStats = true,
}: {
  actual: RunDetailActual;
  heading?: string;
  showStats?: boolean;
}) {
  const stats: { k: string; v: string }[] = [];
  if (actual.distanceKm != null)
    stats.push({ k: "Distance", v: `${actual.distanceKm.toFixed(2)} km` });
  if (actual.elevationGainM != null && actual.elevationGainM > 0)
    stats.push({ k: "Elevation", v: `↑${Math.round(actual.elevationGainM)} m` });
  if (actual.durationMin != null)
    stats.push({ k: "Time", v: `${actual.durationMin} min` });
  if (actual.avgPace) stats.push({ k: "Avg pace", v: actual.avgPace });
  if (actual.avgHr != null) stats.push({ k: "Avg HR", v: `${actual.avgHr} bpm` });
  if (actual.maxHr != null) stats.push({ k: "Max HR", v: `${actual.maxHr} bpm` });
  if (actual.hardZoneSecs)
    stats.push({ k: "Hard HR zones", v: dur(actual.hardZoneSecs) });
  if (actual.load != null) stats.push({ k: "Load", v: String(actual.load) });
  if (actual.decoupling != null)
    stats.push({ k: "Decoupling", v: `${actual.decoupling.toFixed(1)}%` });
  if (actual.rpe != null) stats.push({ k: "Effort (RPE)", v: `${actual.rpe}/10` });

  // One unit for the whole Dist column: km once any lap is ~1km or longer.
  const useKm = actual.laps.some((l) => (l.distanceM ?? 0) >= 950);

  return (
    <div className="run-panel actual">
      <div className="run-panel-h">{heading}</div>
      {showStats && stats.length > 0 ? (
        <div className="run-stats">
          {stats.map((s) => (
            <div className="run-stat" key={s.k}>
              <span className="rv">{s.v}</span>
              <span className="rk">{s.k}</span>
            </div>
          ))}
        </div>
      ) : null}
      {actual.laps.length > 0 ? (
        <table className="run-laps">
          <thead>
            <tr>
              <th>#</th>
              <th>Dist</th>
              <th>Elev</th>
              <th>Time</th>
              <th>Pace</th>
              <th>HR</th>
              <th>Max</th>
            </tr>
          </thead>
          <tbody>
            {actual.laps.map((l, i) => (
              <tr key={i}>
                <td className="lx">{l.label || i + 1}</td>
                <td>{dist(l.distanceM, useKm)}</td>
                <td>{elev(l.elevationGainM)}</td>
                <td>{dur(l.movingTimeS)}</td>
                <td>{formatPace(l.paceSPerKm) ?? "—"}</td>
                <td>{l.avgHr ?? "—"}</td>
                <td>{l.maxHr ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : actual.isManual ? null : (
        <p className="run-empty">
          Lap-by-lap detail isn’t available for this run yet.
        </p>
      )}
      {actual.note ? <p className="run-note">“{actual.note}”</p> : null}
      {actual.likelyRoute ? (
        <p className="run-manual-tag">Looks like: {actual.likelyRoute}</p>
      ) : null}
      {actual.parts > 1 ? (
        <p className="run-manual-tag">
          Recorded in {actual.parts} parts (a stop/restart) — shown here as one
          session.
        </p>
      ) : null}
      {actual.isManual ? (
        <p className="run-manual-tag">Logged manually</p>
      ) : null}
    </div>
  );
}

import type { RouteSuggestion } from "@/lib/routes/recommend";

// Presentational list of route options for a session — used inline on Today
// and in the run-detail "Suggested routes" block. No hooks/server deps, so it
// renders from both server and client components.

export default function RouteSuggestions({
  routes,
  compact = false,
}: {
  routes: RouteSuggestion[];
  compact?: boolean;
}) {
  if (routes.length === 0) return null;
  const shown = compact ? routes.slice(0, 2) : routes;
  return (
    <ul className="route-suggs">
      {shown.map((s, i) => {
        return (
          <li className="route-sugg" key={i}>
            <div className="rs-body">
              <div className="rs-head">
                <span className="rs-title">{s.title}</span>
                {s.mapHref || s.gpxId ? (
                  <span className="rs-links">
                    {s.mapHref ? (
                      <a className="rs-map" href={s.mapHref}>
                        Map ↗
                      </a>
                    ) : null}
                    {s.gpxId ? (
                      <a
                        className="rs-map"
                        href={`/api/routes/gpx/${s.gpxId}`}
                        download
                      >
                        GPX ↓
                      </a>
                    ) : null}
                  </span>
                ) : null}
              </div>
              {s.detail ? <div className="rs-detail">{s.detail}</div> : null}
              {s.approach ? <div className="rs-hint">{s.approach}</div> : null}
              {s.note ? <div className="rs-note">{s.note}</div> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

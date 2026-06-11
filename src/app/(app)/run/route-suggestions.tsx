import type { RouteSuggestion } from "@/lib/routes/recommend";

// Presentational list of route options for a session — used inline on Today
// and in the run-detail "Where to run it" block. No hooks/server deps, so it
// renders from both server and client components.

function mapsHref(s: RouteSuggestion): string | null {
  if (!s.start) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${s.start[0]},${s.start[1]}`;
}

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
        const href = mapsHref(s);
        return (
          <li className="route-sugg" key={i}>
            <div className="rs-head">
              <span className="rs-title">{s.title}</span>
              {href ? (
                <a
                  className="rs-map"
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Start point ↗
                </a>
              ) : null}
            </div>
            <div className="rs-detail">{s.detail}</div>
            {s.pcnHint ? <div className="rs-hint">{s.pcnHint}</div> : null}
            {s.note ? <div className="rs-note">{s.note}</div> : null}
          </li>
        );
      })}
    </ul>
  );
}

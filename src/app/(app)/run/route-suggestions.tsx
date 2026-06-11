import type { RouteSuggestion } from "@/lib/routes/recommend";

// Presentational list of route options for a session — used inline on Today
// and in the run-detail "Where to run it" block. No hooks/server deps, so it
// renders from both server and client components.

function mapsHref(s: RouteSuggestion): string | null {
  if (!s.start) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${s.start[0]},${s.start[1]}`;
}

// Inline route-shape thumbnail: the trace as an SVG polyline (equirectangular
// projection, auto-fit). No map tiles, no keys — runners recognise MacRitchie
// by its shape. The dot marks the start.
function ShapePreview({ pts }: { pts: [number, number][] }) {
  if (pts.length < 2) return null;
  const W = 84;
  const H = 52;
  const PAD = 4;
  const kx = Math.cos((pts[0][0] * Math.PI) / 180);
  const xs = pts.map((p) => p[1] * kx);
  const ys = pts.map((p) => p[0]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const scale = Math.min(
    (W - 2 * PAD) / Math.max(maxX - minX, 1e-9),
    (H - 2 * PAD) / Math.max(maxY - minY, 1e-9),
  );
  const ox = (W - (maxX - minX) * scale) / 2;
  const oy = (H - (maxY - minY) * scale) / 2;
  const px = (i: number) => (xs[i] - minX) * scale + ox;
  const py = (i: number) => H - ((ys[i] - minY) * scale + oy);
  const points = pts.map((_, i) => `${px(i).toFixed(1)},${py(i).toFixed(1)}`).join(" ");
  return (
    <svg
      className="rs-preview"
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      aria-hidden="true"
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={px(0)} cy={py(0)} r="2.4" fill="currentColor" />
    </svg>
  );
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
            <div className="rs-body">
              <div className="rs-head">
                <span className="rs-title">{s.title}</span>
                <span className="rs-links">
                  {s.gpxId ? (
                    <a className="rs-map" href={`/routes/${s.gpxId}/map`}>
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
                </span>
              </div>
              <div className="rs-detail">{s.detail}</div>
              {s.approach ? <div className="rs-hint">{s.approach}</div> : null}
              {!s.approach && s.pcnHint ? (
                <div className="rs-hint">{s.pcnHint}</div>
              ) : null}
              {s.note ? <div className="rs-note">{s.note}</div> : null}
            </div>
            {!compact && s.preview ? <ShapePreview pts={s.preview} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

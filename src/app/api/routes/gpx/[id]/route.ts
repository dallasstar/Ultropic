import { routesData } from "@/lib/routes/data";
import { requireSession } from "@/lib/session";

// GPX download of a curated route (course file for navigation — the structured
// workout itself still reaches the watch via Intervals). Static data, but
// session-gated like the rest of the app surface.

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await requireSession();
  const { id } = await params;
  const route =
    routesData.paths.find((p) => p.id === id) ??
    routesData.hills.find((h) => h.id === id);
  if (!route) {
    return new Response("Not found", { status: 404 });
  }

  const pts = route.pts
    .map(
      ([lat, lon]) =>
        `<trkpt lat="${lat.toFixed(5)}" lon="${lon.toFixed(5)}"></trkpt>`,
    )
    .join("");
  const gpx =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Ultropic">` +
    `<trk><name>${route.name.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</name>` +
    `<trkseg>${pts}</trkseg></trk></gpx>`;

  return new Response(gpx, {
    headers: {
      "Content-Type": "application/gpx+xml",
      "Content-Disposition": `attachment; filename="${id}.gpx"`,
      "Cache-Control": "private, max-age=86400",
    },
  });
}

import Link from "next/link";
import { notFound } from "next/navigation";

import { routesData } from "@/lib/routes/data";
import { requireUserId } from "@/lib/session";

import RouteMap from "./route-map";

// Real-map view of a curated route (linked from "Suggested routes"). Self-
// hosted Leaflet + OSM tiles: external services (plot-a-route, CalTopo) have
// no stable load-GPX-by-URL entry point, and our GPX endpoint is session-
// gated so they couldn't fetch it anyway.
export default async function RouteMapPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireUserId();
  const { id } = await params;
  const route =
    routesData.paths.find((p) => p.id === id) ??
    routesData.hills.find((h) => h.id === id);
  if (!route) {
    notFound();
  }

  const distanceKm = (route.distanceM / 1000).toFixed(1);

  return (
    <div className="route-map-view">
      <header className="top">
        <div>
          <Link className="run-back" href="/today">
            ← Back
          </Link>
          <h1>{route.name}</h1>
          <p className="meta">
            {distanceKm} km · GPX below loads onto your watch with full
            elevation detail
          </p>
        </div>
        <a className="rs-map" href={`/api/routes/gpx/${route.id}`} download>
          GPX ↓
        </a>
      </header>
      <RouteMap pts={route.pts} start={route.start} />
      <p className="route-map-attr">
        Map © OpenStreetMap contributors · {routesData.attribution}
      </p>
    </div>
  );
}

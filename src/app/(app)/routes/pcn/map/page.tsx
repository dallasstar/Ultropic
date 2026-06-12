import Link from "next/link";
import { notFound } from "next/navigation";

import { closestPointDistM, nearestPcn, routesData } from "@/lib/routes/data";
import { requireUserId } from "@/lib/session";

import PcnMap from "./pcn-map";

// Park-connector map: the network around a public access node (passed as an
// index `n` into the graph — never the user's home coordinates). We show the
// connectors within ~5 km, centred on the access point. No single route line
// and no GPX — a PCN run is "pick a direction and turn back", so the map is
// the orientation, not a course file.
const RADIUS_M = 5000;

export default async function PcnMapPage({
  searchParams,
}: {
  searchParams: Promise<{ n?: string }>;
}) {
  await requireUserId();
  const { n } = await searchParams;
  const idx = Number.parseInt(n ?? "", 10);
  const anchor = routesData.pcnGraph.nodes[idx];
  if (!Number.isInteger(idx) || !anchor) {
    notFound();
  }

  const segments = routesData.pcn
    .filter((seg) => closestPointDistM(anchor, seg.pts) <= RADIUS_M)
    .map((seg) => seg.pts);
  const name = nearestPcn(anchor)?.park ?? "Park connectors";

  return (
    <div className="route-map-view">
      <header className="top">
        <div>
          <Link className="run-back" href="/today">
            ← Back
          </Link>
          <h1>{name}</h1>
          <p className="meta">
            Park-connector network near you — start at the marker, run out and
            back along the paths. Pick a direction at junctions.
          </p>
        </div>
      </header>
      <PcnMap segments={segments} anchor={anchor} />
      <p className="route-map-attr">
        Map © OpenStreetMap contributors · {routesData.attribution}
      </p>
    </div>
  );
}

"use client";

import { useEffect, useRef } from "react";

import { loadLeaflet, type LeafletMap } from "../../leaflet";

// The route polyline on OpenStreetMap tiles with a start marker, fit to bounds.

export default function RouteMap({
  pts,
  start,
}: {
  pts: [number, number][];
  start: [number, number];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadLeaflet()
      .then((L) => {
        if (cancelled || !containerRef.current || mapRef.current) return;
        const map = L.map(containerRef.current);
        mapRef.current = map;
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: "© OpenStreetMap contributors",
        }).addTo(map);
        const line = L.polyline(pts, {
          color: "#0f766e",
          weight: 4,
          opacity: 0.9,
        });
        line.addTo(map);
        L.circleMarker(start, {
          radius: 6,
          color: "#0f766e",
          fillColor: "#ffffff",
          fillOpacity: 1,
          weight: 3,
        }).addTo(map);
        map.fitBounds(line.getBounds(), { padding: [24, 24] });
      })
      .catch(() => {
        // tiles/script blocked — the page still shows name, distance and GPX
      });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [pts, start]);

  return <div className="route-map-canvas" ref={containerRef} />;
}

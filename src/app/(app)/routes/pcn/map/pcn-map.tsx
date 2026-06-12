"use client";

import { useEffect, useRef } from "react";

import { loadLeaflet, type LeafletMap } from "../../leaflet";

// Draws the park-connector segments near the access point + a marker at it,
// centred for a runnable radius.

export default function PcnMap({
  segments,
  anchor,
}: {
  segments: [number, number][][];
  anchor: [number, number];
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
        for (const seg of segments) {
          if (seg.length >= 2) {
            L.polyline(seg, {
              color: "#0f766e",
              weight: 3,
              opacity: 0.85,
            }).addTo(map);
          }
        }
        L.circleMarker(anchor, {
          radius: 7,
          color: "#0f766e",
          fillColor: "#ffffff",
          fillOpacity: 1,
          weight: 3,
        }).addTo(map);
        map.setView(anchor, 15);
      })
      .catch(() => {
        // tiles/script blocked — page still shows the name + guidance text
      });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [segments, anchor]);

  return <div className="route-map-canvas" ref={containerRef} />;
}

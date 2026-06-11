"use client";

import { useEffect, useRef } from "react";

// Leaflet from the CDN (pinned), initialised client-side: the route polyline
// on OpenStreetMap tiles with a start marker. No npm dependency, no API key.

const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";

type LeafletGlobal = {
  map: (el: HTMLElement) => LeafletMap;
  tileLayer: (url: string, opts: object) => { addTo: (m: LeafletMap) => void };
  polyline: (
    pts: [number, number][],
    opts: object,
  ) => { addTo: (m: LeafletMap) => void; getBounds: () => unknown };
  circleMarker: (
    p: [number, number],
    opts: object,
  ) => { addTo: (m: LeafletMap) => void };
};

type LeafletMap = {
  fitBounds: (b: unknown, opts?: object) => void;
  remove: () => void;
};

declare global {
  interface Window {
    L?: LeafletGlobal;
  }
}

function loadLeaflet(): Promise<LeafletGlobal> {
  return new Promise((resolve, reject) => {
    if (window.L) {
      resolve(window.L);
      return;
    }
    if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = LEAFLET_CSS;
      document.head.appendChild(css);
    }
    const existing = document.querySelector(`script[src="${LEAFLET_JS}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(window.L as LeafletGlobal));
      existing.addEventListener("error", reject);
      return;
    }
    const script = document.createElement("script");
    script.src = LEAFLET_JS;
    script.async = true;
    script.onload = () => resolve(window.L as LeafletGlobal);
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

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

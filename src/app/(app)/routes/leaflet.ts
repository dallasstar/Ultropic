// Shared Leaflet loader for the route + park-connector map views. One module
// so the `Window.L` global is declared exactly once (two declarations with
// same-named-but-distinct types collide). Pinned CDN + OSM tiles: no npm
// dependency, no API key.

const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";

export type LeafletMap = {
  fitBounds: (b: unknown, opts?: object) => void;
  setView: (p: [number, number], z: number) => void;
  remove: () => void;
};

export type LeafletPolyline = {
  addTo: (m: LeafletMap) => void;
  getBounds: () => unknown;
};

export type LeafletGlobal = {
  map: (el: HTMLElement) => LeafletMap;
  tileLayer: (url: string, opts: object) => { addTo: (m: LeafletMap) => void };
  polyline: (pts: [number, number][], opts: object) => LeafletPolyline;
  circleMarker: (
    p: [number, number],
    opts: object,
  ) => { addTo: (m: LeafletMap) => void };
};

declare global {
  interface Window {
    L?: LeafletGlobal;
  }
}

export function loadLeaflet(): Promise<LeafletGlobal> {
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

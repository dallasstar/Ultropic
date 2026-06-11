// OneMap (Singapore Land Authority) geocoding. Singapore's 6-digit postal
// codes identify individual buildings, but generic geocoders (Open-Meteo)
// can't resolve them — OneMap is the authoritative, free, no-key source.
// Used at profile-save time only; results are stored on user_profiles.

const ONEMAP_SEARCH = "https://www.onemap.gov.sg/api/common/elastic/search";

// Sanity bounds: greater Singapore. A geocode outside this box is a bad hit.
const SG_BOUNDS = { latMin: 1.1, latMax: 1.5, lonMin: 103.5, lonMax: 104.2 };

type OneMapResponse = {
  found?: number;
  results?: { LATITUDE?: string; LONGITUDE?: string }[];
};

/**
 * Geocode a Singapore postal code to coordinates. Returns null on any failure
 * (non-SG code, OneMap down, out-of-bounds result) — callers treat coordinates
 * as best-effort enrichment, never a hard requirement.
 */
export async function geocodeSingaporePostal(
  postalCode: string,
): Promise<{ lat: number; lon: number } | null> {
  const query = postalCode.trim();
  if (!/^\d{5,6}$/.test(query)) {
    return null;
  }
  try {
    const url = `${ONEMAP_SEARCH}?searchVal=${encodeURIComponent(
      query,
    )}&returnGeom=Y&getAddrDetails=N&pageNum=1`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(4_000),
      // Postal → coordinates never changes; cache aggressively.
      next: { revalidate: 60 * 60 * 24 * 30 },
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as OneMapResponse;
    const hit = data.results?.[0];
    const lat = Number.parseFloat(hit?.LATITUDE ?? "");
    const lon = Number.parseFloat(hit?.LONGITUDE ?? "");
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return null;
    }
    if (
      lat < SG_BOUNDS.latMin ||
      lat > SG_BOUNDS.latMax ||
      lon < SG_BOUNDS.lonMin ||
      lon > SG_BOUNDS.lonMax
    ) {
      return null;
    }
    return { lat, lon };
  } catch {
    return null;
  }
}

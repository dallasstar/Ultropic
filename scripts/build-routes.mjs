// Build the curated-routes dataset: data/routes-src/* -> src/data/routes.json
//
// Reads the owner's curation spreadsheet (Running Paths.xlsx), the GPX traces,
// and the NParks park-connector GeoJSON; computes distance and elevation gain
// ourselves (GPX <ele> is untrusted and often absent); and emits one compact
// JSON asset the app imports. Re-run whenever curation changes:
//
//   node scripts/build-routes.mjs
//
// Elevation comes from the SRTM 30 m DEM via Open Topo Data (free, ~1 req/s,
// 100 points/req), cached in data/routes-src/.elevation-cache.json so re-runs
// are instant. Gain uses a small hysteresis threshold — accurate but not
// oversmoothed — and hill paths get uphill-leg stats (length/gain/grade of the
// outbound climb), since every hill is traced up AND down.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

const SRC = "data/routes-src";
const OUT = "src/data/routes.json";
const SUMMARY = "data/routes-summary.md";
const CACHE_FILE = path.join(SRC, ".elevation-cache.json");

const RESAMPLE_M = 20; // metric computation spacing
const RUNTIME_PT_M = 50; // stored geometry spacing (proximity math)
const PROFILE_STEP_M = 100; // cumulative distance/gain profile spacing
const HYSTERESIS_M = 2; // climb counts once cumulative rise exceeds this
const PCN_TOLERANCE_M = 18; // Douglas-Peucker tolerance for connectors

// Per-file curation overrides the spreadsheet doesn't carry yet. The xlsx will
// grow `lit`/`hours`/`notes` columns later; until then this map fills the gaps
// the owner called out.
const OVERRIDES = {
  "pulau_ubin.gpx": { notes: "Island route — short bumboat ride from Changi Point" },
  "rail_corridor.gpx": { tempoSuitable: true },
  "east_coast_park.gpx": { tempoSuitable: true },
};

// ---------------------------------------------------------------- geometry

const R = 6371000;
function haversineM(a, b) {
  const dLat = ((b[0] - a[0]) * Math.PI) / 180;
  const dLon = ((b[1] - a[1]) * Math.PI) / 180;
  const la1 = (a[0] * Math.PI) / 180;
  const la2 = (b[0] * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function resample(points, stepM) {
  if (points.length < 2) return points.slice();
  const out = [points[0]];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    let prev = points[i - 1];
    const cur = points[i];
    let seg = haversineM(prev, cur);
    while (carry + seg >= stepM) {
      const t = (stepM - carry) / seg;
      const p = [prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t];
      out.push(p);
      seg = haversineM(p, cur);
      prev = p;
      carry = 0;
    }
    carry += seg;
  }
  out.push(points[points.length - 1]);
  return out;
}

function pathLengthM(points) {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += haversineM(points[i - 1], points[i]);
  return d;
}

// Perpendicular distance (m) from p to segment a-b on an equirectangular plane
// — fine at Singapore extents.
function perpDistM(p, a, b) {
  const k = Math.cos((a[0] * Math.PI) / 180) * 111320;
  const ax = a[1] * k, ay = a[0] * 110540;
  const bx = b[1] * k, by = b[0] * 110540;
  const px = p[1] * k, py = p[0] * 110540;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function douglasPeucker(points, toleranceM) {
  if (points.length <= 2) return points.slice();
  let maxD = 0, idx = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpDistM(points[i], points[0], points[points.length - 1]);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD <= toleranceM) return [points[0], points[points.length - 1]];
  const left = douglasPeucker(points.slice(0, idx + 1), toleranceM);
  const right = douglasPeucker(points.slice(idx), toleranceM);
  return left.slice(0, -1).concat(right);
}

const round5 = (n) => Math.round(n * 1e5) / 1e5;

// ------------------------------------------------------------------- xlsx

function unzipEntry(zipPath, entry) {
  return execFileSync("unzip", ["-p", zipPath, entry], {
    maxBuffer: 64 * 1024 * 1024,
  }).toString("utf8");
}

function parseXlsx(zipPath) {
  const wb = unzipEntry(zipPath, "xl/workbook.xml");
  const rels = unzipEntry(zipPath, "xl/_rels/workbook.xml.rels");
  let shared = [];
  try {
    const ss = unzipEntry(zipPath, "xl/sharedStrings.xml");
    shared = [...ss.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
      [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""),
    );
  } catch {
    // workbook with no shared strings
  }
  const relMap = {};
  for (const m of rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
    relMap[m[1]] = m[2];
  }
  const sheets = {};
  for (const m of wb.matchAll(/<sheet[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const target = relMap[m[2]].replace(/^\//, "").replace(/^xl\//, "");
    const xml = unzipEntry(zipPath, "xl/" + target);
    const rows = [];
    const colIdx = (letters) => {
      let n = 0;
      for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
      return n - 1;
    };
    for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cm of rm[1].matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1] ?? "";
        const body = cm[2] ?? "";
        const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? body.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1] ?? "";
        const val = /t="s"/.test(attrs) && v !== "" ? shared[Number(v)] : v;
        // Place by the cell's r= reference — sparse columns (gain_override is
        // filled for only some rows) must land at their true index, not be
        // compacted into whatever position the row happens to emit.
        const ref = attrs.match(/r="([A-Z]+)\d+"/)?.[1];
        cells[ref ? colIdx(ref) : cells.length] = val;
      }
      rows.push(
        Array.from(cells, (c) =>
          (c ?? "")
            .toString()
            .replaceAll("&amp;", "&")
            .replaceAll("&lt;", "<")
            .replaceAll("&gt;", ">")
            .replaceAll("&quot;", '"')
            .replaceAll("&#39;", "'")
            .trim(),
        ),
      );
    }
    sheets[m[1]] = rows;
  }
  return sheets;
}

// -------------------------------------------------------------------- gpx

function parseGpx(file) {
  const xml = readFileSync(path.join(SRC, file), "utf8");
  const pts = [];
  for (const m of xml.matchAll(/<(?:trkpt|rtept)\s+lat="([-\d.]+)"\s+lon="([-\d.]+)"/g)) {
    pts.push([Number(m[1]), Number(m[2])]);
  }
  if (pts.length < 2) throw new Error(`No track/route points in ${file}`);
  return pts;
}

// -------------------------------------------------- open location code (+)

const OLC_ALPHABET = "23456789CFGHJMPQRVWX";
function decodePlusCode(shortCode, refLat, refLon) {
  // Recover the 4 leading chars from the reference (all of Singapore sits in
  // one 1°x1° cell, so simple prefixing is exact here), then decode.
  const clean = shortCode.toUpperCase().replace(/\s.*$/, "");
  const prefix = encodeOlcPrefix(refLat, refLon);
  const full = (prefix + clean).replace("+", "");
  let lat = -90, lon = -180, res = 20;
  for (let i = 0; i + 1 < full.length; i += 2) {
    lat += OLC_ALPHABET.indexOf(full[i]) * res;
    lon += OLC_ALPHABET.indexOf(full[i + 1]) * res;
    res /= 20;
  }
  // centre of the final cell
  res *= 20;
  return { lat: lat + res / 2, lon: lon + res / 2 };
}
function encodeOlcPrefix(lat, lon) {
  let la = lat + 90, lo = lon + 180, out = "", res = 20;
  for (let i = 0; i < 2; i++) {
    const li = Math.floor(la / res), oi = Math.floor(lo / res);
    out += OLC_ALPHABET[li] + OLC_ALPHABET[oi];
    la -= li * res; lo -= oi * res; res /= 20;
  }
  return out;
}

// -------------------------------------------------------------- elevation

function loadCache() {
  return existsSync(CACHE_FILE) ? JSON.parse(readFileSync(CACHE_FILE, "utf8")) : {};
}
const cacheKey = (p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;

// Global pacing across ALL calls (the public API allows ~1 req/s; per-call
// pacing alone let consecutive routes' batches fire back-to-back) + 429 retry.
let lastFetchAt = 0;
async function pacedFetch(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = lastFetchAt + 1200 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastFetchAt = Date.now();
    const res = await fetch(url, {
      headers: { "User-Agent": "ultropic-route-builder (one-time seed)" },
    });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
      continue;
    }
    return res;
  }
  throw new Error("Elevation API: rate-limited after retries");
}

async function fetchElevations(points) {
  const cache = loadCache();
  const missing = points.filter((p) => cache[cacheKey(p)] === undefined);
  const unique = [...new Map(missing.map((p) => [cacheKey(p), p])).values()];
  if (unique.length) {
    console.log(`Fetching elevation for ${unique.length} points (SRTM 30m via Open Topo Data)...`);
    for (let i = 0; i < unique.length; i += 100) {
      const batch = unique.slice(i, i + 100);
      const locs = batch.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join("|");
      const res = await pacedFetch(`https://api.opentopodata.org/v1/srtm30m?locations=${locs}`);
      if (!res.ok) throw new Error(`Elevation API ${res.status}: ${await res.text()}`);
      const data = await res.json();
      data.results.forEach((r, j) => {
        if (typeof r.elevation !== "number") throw new Error(`No DEM coverage at ${locs.split("|")[j]}`);
        cache[cacheKey(batch[j])] = r.elevation;
      });
      writeFileSync(CACHE_FILE, JSON.stringify(cache));
      process.stdout.write(`  ${Math.min(i + 100, unique.length)}/${unique.length}\r`);
    }
    console.log("");
  }
  return points.map((p) => cache[cacheKey(p)]);
}

// SRTM is a surface model: tree canopy and structures read as terrain, which
// inflates gain on flat, tree-lined routes (East Coast Park "climbs" hundreds
// of metres of palm trees). A short MEDIAN filter (~100 m window) removes
// those 1–2-sample spikes while leaving real climbs — which span hundreds of
// metres — intact. Median is edge-preserving: this is noise removal, not the
// oversmoothing the curation explicitly forbids.
function medianFilter(values, k = 5) {
  const half = Math.floor(k / 2);
  return values.map((_, i) => {
    const w = values
      .slice(Math.max(0, i - half), Math.min(values.length, i + half + 1))
      .slice()
      .sort((a, b) => a - b);
    return w[Math.floor(w.length / 2)];
  });
}

// Gain with hysteresis: a climb registers once the cumulative rise since the
// last counted low exceeds HYSTERESIS_M; descents reset the anchor. Kills DEM
// noise without flattening genuine rollers. Returns total gain + a cumulative
// gain series aligned to the points.
// Short, steep hand-curated hill features (stairs!) sit at the same length
// scale as the default filter window — they get a gentler median so a real
// 120 m staircase isn't clipped like canopy noise.
function gainSeries(rawElevations, medianK = 5) {
  const elevations = medianFilter(rawElevations, medianK);
  const { hysteresisM, reliefPerKm } = adaptiveHysteresis(elevations);
  const counted = gainSeriesInner(elevations, hysteresisM);
  return { ...counted, hysteresisM, reliefPerKm };
}

function gainSeriesInner(elevations, hysteresisM = HYSTERESIS_M) {
  let gain = 0;
  let anchor = elevations[0];
  const cum = [0];
  for (let i = 1; i < elevations.length; i++) {
    const e = elevations[i];
    if (e < anchor) {
      anchor = e;
    } else if (e - anchor >= hysteresisM) {
      gain += e - anchor;
      anchor = e;
    }
    cum.push(gain);
  }
  return { totalGain: gain, cum };
}

// Wide moving average — the macro profile. A ~±200 m window preserves any
// real hill (they span hundreds of metres) while canopy texture averages out.
function movingAvg(values, k) {
  const half = Math.floor(k / 2);
  return values.map((_, i) => {
    const lo = Math.max(0, i - half);
    const hi = Math.min(values.length, i + half + 1);
    let sum = 0;
    for (let j = lo; j < hi; j++) sum += values[j];
    return sum / (hi - lo);
  });
}

// ADAPTIVE hysteresis: the counting threshold must sit above the local noise
// floor, and the noise floor is only visible relative to the route's real
// relief. Relief = gain/km of the macro (strongly smoothed) profile:
//   - rolling/hilly terrain (relief ≥ 8 m/km): keep the sensitive 2 m — the
//     texture there is real running terrain (MacRitchie's rollers);
//   - engineered-flat corridors (relief ≤ 3 m/km): 6 m — on a railway grade
//     or a beach park, sub-6 m wiggles are canopy/DSM artifact, not climbing;
//   - linear in between.
// Fixes the ~15–20 m/km phantom vert on Rail Corridor / East Coast / JLG
// without touching genuinely hilly routes (their relief keeps them at 2 m).
// Tuned against the library: relief ≥ 8 (every real trail/hill route) keeps
// full 2 m sensitivity; the 4.5–8 band (engineered corridors whose LONG-
// wavelength DSM artifact masquerades as mild rolling) gets pushed harder.
const HYSTERESIS_FLAT_M = 7;
const FLAT_RELIEF_PER_KM = 4.5;
const HILLY_RELIEF_PER_KM = 8;

function adaptiveHysteresis(elevations) {
  const distKm = ((elevations.length - 1) * RESAMPLE_M) / 1000;
  if (distKm <= 0.3) {
    // Too short to estimate relief (stairs!) — stay sensitive.
    return { hysteresisM: HYSTERESIS_M, reliefPerKm: null };
  }
  const macro = movingAvg(elevations, 21);
  const macroGain = gainSeriesInner(macro, 1).totalGain;
  const relief = macroGain / distKm;
  let h;
  if (relief <= FLAT_RELIEF_PER_KM) h = HYSTERESIS_FLAT_M;
  else if (relief >= HILLY_RELIEF_PER_KM) h = HYSTERESIS_M;
  else
    h =
      HYSTERESIS_FLAT_M -
      ((relief - FLAT_RELIEF_PER_KM) / (HILLY_RELIEF_PER_KM - FLAT_RELIEF_PER_KM)) *
        (HYSTERESIS_FLAT_M - HYSTERESIS_M);
  return { hysteresisM: Math.round(h * 10) / 10, reliefPerKm: Math.round(relief * 10) / 10 };
}

// Loop vs out-and-back: both close (end ≈ start); an out-and-back's second
// half retraces its first half.
function classifyShape(pts) {
  const closes = haversineM(pts[0], pts[pts.length - 1]) < 120;
  const half = Math.floor(pts.length / 2);
  const first = pts.slice(0, half);
  let retraced = 0;
  const sampled = pts.slice(half).filter((_, i) => i % 3 === 0);
  for (const p of sampled) {
    let best = Infinity;
    for (let i = 0; i < first.length; i += 2) {
      const d = haversineM(p, first[i]);
      if (d < best) best = d;
      if (best < 30) break;
    }
    if (best < 30) retraced++;
  }
  const frac = sampled.length ? retraced / sampled.length : 0;
  if (frac > 0.6) return "out_and_back";
  return closes ? "loop" : "out_and_back";
}

// ------------------------------------------------------------------- main

async function main() {
  const sheets = parseXlsx(path.join(SRC, "Running Paths.xlsx"));
  const tabNames = Object.keys(sheets);
  const findTab = (frag) => tabNames.find((n) => n.toLowerCase().includes(frag));
  const pathsTab = sheets[findTab("running")];
  const hillsTab = sheets[findTab("hill")];
  const tracksTab = sheets[findTab("track")];
  console.log("Tabs:", tabNames.join(" | "));

  // Header-indexed access: columns are found by name, so the owner can add
  // curation columns (gain_override today; lit/hours/notes later) in any order.
  const headerOf = (tab) => {
    const map = {};
    (tab[0] ?? []).forEach((h, i) => {
      if (h) map[h.toLowerCase().trim()] = i;
    });
    return map;
  };
  const dataRows = (tab) => tab.slice(1).filter((r) => r.some((c) => c !== ""));

  // ---- curated paths ----
  const buildDiag = new Map(); // file -> { hysteresisM, reliefPerKm, override } for the summary
  const paths = [];
  const pathsHdr = headerOf(pathsTab);
  for (const r of dataRows(pathsTab)) {
    const name = r[pathsHdr["name of path"] ?? 0];
    const surface = r[pathsHdr["surface"] ?? 1];
    const file = r[pathsHdr["file"] ?? 2];
    if (!file?.endsWith(".gpx")) continue;
    const overrideRaw =
      pathsHdr["gain_override"] != null ? r[pathsHdr["gain_override"]] : "";
    const gainOverride = Number.parseFloat(overrideRaw);
    const raw = parseGpx(file);
    const pts = resample(raw, RESAMPLE_M);
    const elev = await fetchElevations(pts);
    let { totalGain, cum, hysteresisM, reliefPerKm } = gainSeries(elev);
    const distanceM = pathLengthM(pts);
    const kind = classifyShape(pts);

    // gain_override: the owner's ground truth beats the DEM (the escape hatch
    // for long-wavelength DSM artifact the adaptive threshold can't separate —
    // Rail Corridor). Applied to the PROFILE, not just the headline, via a
    // TRUST-WEIGHTED blend: α = override/computed is the fraction of the
    // computed signal that was real. The corrected curve is
    //   g'(d) = α · (g(d) · override/computed)  +  (1 − α) · (override · d/L)
    // — when the override is close to computed (α→1) the route keeps its
    // measured shape (real hills keep their lumps); when artifact dominates
    // (α small, the very reason the owner overrode) the distribution leans
    // uniform-by-distance instead of trusting noise concentrations. A naive
    // per-km subtraction concentrated the surviving gain wherever the artifact
    // was densest (the urban south end of the Rail Corridor), crediting a
    // 5.5 km partial with half the whole route's climbing. Monotone by
    // construction; hits the override exactly at full distance.
    const hasOverride =
      Number.isFinite(gainOverride) && gainOverride > 0 && totalGain > 0;
    if (hasOverride) {
      const alpha = Math.min(1, gainOverride / totalGain);
      const ratio = gainOverride / totalGain;
      cum = cum.map((g, i) => {
        const d = Math.min(i * RESAMPLE_M, distanceM);
        return alpha * (g * ratio) + (1 - alpha) * ((gainOverride * d) / distanceM);
      });
      totalGain = gainOverride;
    }
    buildDiag.set(file, { hysteresisM, reliefPerKm, override: hasOverride });
    // cumulative [distM, gainM] profile so partial distances get honest gain
    const profile = [];
    for (let d = PROFILE_STEP_M; d < distanceM; d += PROFILE_STEP_M) {
      const idx = Math.min(cum.length - 1, Math.round(d / RESAMPLE_M));
      profile.push([Math.round(d), Math.round(cum[idx])]);
    }
    profile.push([Math.round(distanceM), Math.round(totalGain)]);
    const o = OVERRIDES[file] ?? {};
    paths.push({
      id: file.replace(/\.gpx$/, ""),
      name,
      surface: /trail/i.test(surface) ? "trail" : /road/i.test(surface) ? "road" : "mixed",
      kind,
      distanceM: Math.round(distanceM),
      gainM: Math.round(totalGain),
      start: [round5(raw[0][0]), round5(raw[0][1])],
      pts: resample(raw, RUNTIME_PT_M).map(([a, b]) => [round5(a), round5(b)]),
      profile,
      ...(o.tempoSuitable ? { tempoSuitable: true } : {}),
      ...(o.notes ? { notes: o.notes } : {}),
    });
  }

  // ---- hill repeat paths ----
  const hills = [];
  const hillsHdr = headerOf(hillsTab);
  for (const r of dataRows(hillsTab)) {
    const name = r[hillsHdr["path"] ?? 0];
    const file = r[hillsHdr["file"] ?? 1];
    if (!file?.endsWith(".gpx")) continue;
    const raw = parseGpx(file);
    const pts = resample(raw, RESAMPLE_M);
    const elev = await fetchElevations(pts);
    const { totalGain, hysteresisM, reliefPerKm } = gainSeries(elev, 3);
    const distanceM = pathLengthM(pts);
    buildDiag.set(file, { hysteresisM, reliefPerKm });
    // Hills are traced up then down — the outbound half is the climb.
    const halfIdx = Math.floor(pts.length / 2);
    const upLengthM = pathLengthM(pts.slice(0, halfIdx + 1));
    const up = gainSeries(elev.slice(0, halfIdx + 1), 3);
    const o = OVERRIDES[file] ?? {};
    hills.push({
      id: file.replace(/\.gpx$/, ""),
      name,
      distanceM: Math.round(distanceM),
      gainM: Math.round(totalGain),
      uphill: {
        lengthM: Math.round(upLengthM),
        gainM: Math.round(up.totalGain),
        avgGradePct: Math.round((up.totalGain / upLengthM) * 1000) / 10,
      },
      start: [round5(raw[0][0]), round5(raw[0][1])],
      pts: resample(raw, RUNTIME_PT_M).map(([a, b]) => [round5(a), round5(b)]),
      ...(o.notes ? { notes: o.notes } : {}),
    });
  }

  // ---- flat interval tracks (plus codes -> coordinates) ----
  const tracks = [];
  const tracksHdr = headerOf(tracksTab);
  for (const r of dataRows(tracksTab)) {
    const name = r[tracksHdr["name"] ?? 0];
    const plusCode = r[tracksHdr["plus code"] ?? 1];
    if (!plusCode || !plusCode.includes("+")) continue;
    const { lat, lon } = decodePlusCode(plusCode, 1.3521, 103.8198);
    if (lat < 1.1 || lat > 1.5 || lon < 103.5 || lon > 104.2) {
      throw new Error(`Plus code ${plusCode} (${name}) decoded outside Singapore: ${lat},${lon}`);
    }
    tracks.push({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, lat: round5(lat), lon: round5(lon) });
  }

  // ---- park connectors (names + simplified geometry; v1 = naming/proximity) ----
  const geo = JSON.parse(readFileSync(path.join(SRC, "sg_park_connectors.geojson"), "utf8"));
  const pcn = [];
  const rawSegs = []; // { park, latlon (full res), lenM } for the graph
  for (const f of geo.features) {
    const park = f.properties?.PARK ?? "Park Connector";
    const loop = f.properties?.PCN_LOOP ?? null;
    const lines =
      f.geometry.type === "LineString" ? [f.geometry.coordinates]
      : f.geometry.type === "MultiLineString" ? f.geometry.coordinates
      : [];
    for (const line of lines) {
      const latlon = line.map(([lon, lat]) => [lat, lon]);
      if (latlon.length < 2 || pathLengthM(latlon) < 60) continue;
      rawSegs.push({ park, latlon, lenM: pathLengthM(latlon) });
      pcn.push({
        park,
        loop,
        pts: douglasPeucker(latlon, PCN_TOLERANCE_M).map(([a, b]) => [round5(a), round5(b)]),
      });
    }
  }

  // ---- PCN connectivity graph ----
  // NParks lines meet at T-junctions mid-polyline, not at shared endpoints
  // (endpoint-only snapping left 157 islands). So: snap EVERY vertex into
  // grid-clustered nodes (~20 m) and emit an edge between consecutive distinct
  // nodes along each line — segments then split naturally wherever another
  // line's vertex lands in the same cluster. Lengths accumulate from the
  // full-resolution geometry. A* runs over this at request time.
  const SNAP_M_GRAPH = 20;
  const KX = 111320 * Math.cos((1.35 * Math.PI) / 180);
  const KY = 110540;
  const nodes = [];
  const grid = new Map();
  const cellOf = (p) =>
    `${Math.round((p[0] * KY) / SNAP_M_GRAPH)},${Math.round((p[1] * KX) / SNAP_M_GRAPH)}`;
  const nodeFor = (p) => {
    const cy = Math.round((p[0] * KY) / SNAP_M_GRAPH);
    const cx = Math.round((p[1] * KX) / SNAP_M_GRAPH);
    let best = -1;
    let bestD = SNAP_M_GRAPH + 2;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = grid.get(`${cy + dy},${cx + dx}`);
        if (!bucket) continue;
        for (const i of bucket) {
          const d = haversineM(nodes[i], p);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      }
    }
    if (best >= 0) return best;
    const idx = nodes.push([round5(p[0]), round5(p[1])]) - 1;
    const key = cellOf(p);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(idx);
    return idx;
  };
  const parkNames = [];
  const parkIdx = new Map();
  const edgeMap = new Map(); // "a-b" -> [a, b, lenM, parkIdx] (keep shortest)
  for (const seg of rawSegs) {
    let pi = parkIdx.get(seg.park);
    if (pi === undefined) {
      pi = parkNames.length;
      parkNames.push(seg.park);
      parkIdx.set(seg.park, pi);
    }
    let prevNode = nodeFor(seg.latlon[0]);
    let acc = 0;
    for (let i = 1; i < seg.latlon.length; i++) {
      acc += haversineM(seg.latlon[i - 1], seg.latlon[i]);
      const n = nodeFor(seg.latlon[i]);
      if (n !== prevNode) {
        const [a, b] = n < prevNode ? [n, prevNode] : [prevNode, n];
        const key = `${a}-${b}`;
        const lenM = Math.max(1, Math.round(acc));
        const existing = edgeMap.get(key);
        if (!existing || existing[2] > lenM) {
          edgeMap.set(key, [a, b, lenM, pi]);
        }
        prevNode = n;
        acc = 0;
      }
    }
  }
  let edges = [...edgeMap.values()];

  // Bridge pass: the data stops at kerbs and resumes across the junction, so
  // the raw network is hundreds of islands. Runners cross roads — connect
  // nodes in DIFFERENT components within BRIDGE_M, park index -1 (a road
  // crossing shouldn't appear in "via the X" copy). 90 m covers dual
  // carriageways; the copy is park-level + approximate distance (never
  // turn-by-turn), so an occasional over-eager link is tolerable, while true
  // islands (Coney, Ubin) stay unbridged.
  const BRIDGE_M = 90;
  {
    const parent = nodes.map((_, i) => i);
    const find = (x) => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };
    for (const [a, b] of edges) union(a, b);

    const rings = Math.ceil(BRIDGE_M / SNAP_M_GRAPH) + 1;
    const bridges = [];
    // Iterate: each pass collects the nearest cross-component pair per node,
    // applies them shortest-first (skipping ones an earlier application
    // already connected), and repeats until no pass adds anything — so a
    // component can stitch to neighbours at every junction it truly meets.
    for (let pass = 0; pass < 12; pass++) {
      const candidates = [];
      for (let i = 0; i < nodes.length; i++) {
        const cy = Math.round((nodes[i][0] * KY) / SNAP_M_GRAPH);
        const cx = Math.round((nodes[i][1] * KX) / SNAP_M_GRAPH);
        let best = -1;
        let bestD = BRIDGE_M + 1;
        for (let dy = -rings; dy <= rings; dy++) {
          for (let dx = -rings; dx <= rings; dx++) {
            const bucket = grid.get(`${cy + dy},${cx + dx}`);
            if (!bucket) continue;
            for (const j of bucket) {
              if (j === i || find(i) === find(j)) continue;
              const d = haversineM(nodes[i], nodes[j]);
              if (d < bestD) {
                bestD = d;
                best = j;
              }
            }
          }
        }
        if (best >= 0) candidates.push([bestD, i, best]);
      }
      candidates.sort((a, b) => a[0] - b[0]);
      let added = 0;
      for (const [d, i, j] of candidates) {
        if (find(i) === find(j)) continue;
        bridges.push([Math.min(i, j), Math.max(i, j), Math.max(1, Math.round(d)), -1]);
        union(i, j);
        added++;
      }
      if (added === 0) break;
    }
    edges = edges.concat(bridges);
    console.log(`PCN graph: ${nodes.length} nodes, ${edges.length} edges (${bridges.length} road-crossing bridges)`);
  }

  const out = {
    generatedAt: new Date().toISOString().slice(0, 10),
    dem: "SRTM 30m via Open Topo Data",
    attribution: "Park connector data © NParks via data.gov.sg (Singapore Open Data Licence)",
    paths,
    hills,
    tracks,
    pcn,
    pcnGraph: { nodes, edges, parks: parkNames },
  };
  writeFileSync(OUT, JSON.stringify(out));
  const kb = Math.round(Buffer.byteLength(JSON.stringify(out)) / 1024);

  // ---- summary for the owner's eyeball pass ----
  const fmtKm = (m) => (m / 1000).toFixed(1);
  let md = `# Curated routes — computed metrics (${out.generatedAt})\n\nDEM: ${out.dem}; median filter + ADAPTIVE hysteresis (2 m hilly → ${HYSTERESIS_FLAT_M} m flat, by macro relief). Distances from track geometry.\n\n## Running paths\n\n| Path | Surface | Shape | Distance | Gain | Gain/km | Relief | Hyst |\n|---|---|---|---|---|---|---|---|\n`;
  for (const p of paths) {
    const d = buildDiag.get(`${p.id}.gpx`) ?? {};
    md += `| ${p.name} | ${p.surface} | ${p.kind.replaceAll("_", "-")} | ${fmtKm(p.distanceM)} km | ${p.gainM} m | ${(p.gainM / (p.distanceM / 1000)).toFixed(1)} | ${d.reliefPerKm ?? "—"} | ${d.override ? "override" : `${d.hysteresisM ?? "—"} m`} |\n`;
  }
  md += `\n## Hill repeat paths\n\n| Path | Full | Gain | Uphill leg | Up gain | Avg grade |\n|---|---|---|---|---|---|\n`;
  for (const h of hills) {
    md += `| ${h.name} | ${fmtKm(h.distanceM)} km | ${h.gainM} m | ${(h.uphill.lengthM / 1000).toFixed(2)} km | ${h.uphill.gainM} m | ${h.uphill.avgGradePct}% |\n`;
  }
  md += `\n## Tracks (${tracks.length})\n\n${tracks.map((t) => `- ${t.name} (${t.lat}, ${t.lon})`).join("\n")}\n\nPCN segments: ${pcn.length}. Output: ${kb} KB → ${OUT}\n`;
  writeFileSync(SUMMARY, md);
  console.log(md);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

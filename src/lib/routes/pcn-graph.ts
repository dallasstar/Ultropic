import { haversineM, routesData, type LatLon } from "./data";

// A* over the park-connector network (built by scripts/build-routes.mjs:
// vertex-snapped nodes, edges carrying park names, plus unnamed road-crossing
// bridges). Used for "get there" copy — approximate distance + the ordered
// park names along the way — never turn-by-turn. The network has genuine
// islands; callers must treat null as "no useful PCN route" and fall back to
// plain straight-line proximity.

const MAX_WALK_TO_NETWORK_M = 600;

type AdjEntry = { node: number; lenM: number; park: number };

let adjacency: AdjEntry[][] | null = null;

function getAdjacency(): AdjEntry[][] {
  if (adjacency) return adjacency;
  const g = routesData.pcnGraph;
  adjacency = g.nodes.map(() => []);
  for (const [a, b, lenM, park] of g.edges) {
    adjacency[a].push({ node: b, lenM, park });
    adjacency[b].push({ node: a, lenM, park });
  }
  return adjacency;
}

function nearestNode(p: LatLon): { idx: number; distM: number } | null {
  const nodes = routesData.pcnGraph.nodes;
  let best = -1;
  let bestD = MAX_WALK_TO_NETWORK_M + 1;
  for (let i = 0; i < nodes.length; i++) {
    const d = haversineM(p, nodes[i]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best >= 0 ? { idx: best, distM: bestD } : null;
}

// Minimal binary min-heap keyed by f-score.
class Heap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size() {
    return this.vals.length;
  }
  push(key: number, val: number) {
    const k = this.keys;
    const v = this.vals;
    k.push(key);
    v.push(val);
    let i = v.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop(): number {
    const k = this.keys;
    const v = this.vals;
    const top = v[0];
    const lastK = k.pop() as number;
    const lastV = v.pop() as number;
    if (v.length > 0) {
      k[0] = lastK;
      v[0] = lastV;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < v.length && k[l] < k[m]) m = l;
        if (r < v.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Nearest network node within `maxM` of a point (for PCN-as-route eligibility). */
export function nearestNodeWithin(
  point: LatLon,
  maxM: number,
): { idx: number; distM: number; coord: LatLon } | null {
  const nodes = routesData.pcnGraph.nodes;
  let best = -1;
  let bestD = maxM + 1;
  for (let i = 0; i < nodes.length; i++) {
    const d = haversineM(point, nodes[i]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best >= 0
    ? { idx: best, distM: bestD, coord: nodes[best] }
    : null;
}

/**
 * Farthest point reachable from a node by shortest path, capped at `capM`.
 * An out-and-back of total length T needs a point ~T/2 away, so this gates
 * "is the connector network here long enough to run on?" — a tiny isolated
 * stub returns a small number and is rejected.
 */
export function maxReachM(startIdx: number, capM: number): number {
  const adj = getAdjacency();
  const dist = new Map<number, number>();
  const heap = new Heap();
  dist.set(startIdx, 0);
  heap.push(0, startIdx);
  let max = 0;
  while (heap.size > 0) {
    const cur = heap.pop();
    const dCur = dist.get(cur) as number;
    if (dCur > capM) continue;
    if (dCur > max) max = dCur;
    for (const e of adj[cur]) {
      const nd = dCur + e.lenM;
      const known = dist.get(e.node);
      if ((known === undefined || nd < known) && nd <= capM) {
        dist.set(e.node, nd);
        heap.push(nd, e.node);
      }
    }
  }
  return max;
}

export type PcnRoute = {
  /** Total: walk to the network + path + walk off the network (m). */
  distM: number;
  /** Ordered, deduped park names along the way (road crossings omitted). */
  parks: string[];
};

/**
 * Shortest park-connector route between two points, or null when either end
 * is too far from the network or no path exists (the network has islands).
 */
export function pcnRoute(from: LatLon, to: LatLon): PcnRoute | null {
  const g = routesData.pcnGraph;
  if (!g || g.nodes.length === 0) return null;
  const s = nearestNode(from);
  const t = nearestNode(to);
  if (!s || !t) return null;
  if (s.idx === t.idx) {
    return { distM: Math.round(s.distM + t.distM), parks: [] };
  }

  const adj = getAdjacency();
  const nodes = g.nodes;
  const goal = nodes[t.idx];
  const dist = new Map<number, number>();
  const prevNode = new Map<number, number>();
  const prevPark = new Map<number, number>();
  const heap = new Heap();
  dist.set(s.idx, 0);
  heap.push(haversineM(nodes[s.idx], goal), s.idx);

  while (heap.size > 0) {
    const cur = heap.pop();
    if (cur === t.idx) break;
    const dCur = dist.get(cur) as number;
    for (const e of adj[cur]) {
      const nd = dCur + e.lenM;
      const known = dist.get(e.node);
      if (known === undefined || nd < known) {
        dist.set(e.node, nd);
        prevNode.set(e.node, cur);
        prevPark.set(e.node, e.park);
        heap.push(nd + haversineM(nodes[e.node], goal), e.node);
      }
    }
  }

  const pathM = dist.get(t.idx);
  if (pathM === undefined) return null;

  // Walk the predecessors, crediting each park with the distance travelled on
  // it. The copy then names the DOMINANT connectors (in travel order) — a
  // journey is "via the Punggol Waterway", not via the 40 m interim stub it
  // happened to clip first.
  const travelled: { park: number; lenM: number }[] = [];
  let cur = t.idx;
  while (cur !== s.idx) {
    const park = prevPark.get(cur);
    const prev = prevNode.get(cur) as number;
    const lenM = (dist.get(cur) as number) - (dist.get(prev) as number);
    if (park !== undefined && park >= 0) travelled.push({ park, lenM });
    cur = prev;
  }
  travelled.reverse();
  const perPark = new Map<number, { order: number; lenM: number }>();
  travelled.forEach((tr, i) => {
    const e = perPark.get(tr.park);
    if (e) e.lenM += tr.lenM;
    else perPark.set(tr.park, { order: i, lenM: tr.lenM });
  });
  const parks = [...perPark.entries()]
    .sort((a, b) => b[1].lenM - a[1].lenM)
    .slice(0, 2)
    .sort((a, b) => a[1].order - b[1].order)
    .map(([pi]) => g.parks[pi]);

  return { distM: Math.round(s.distM + pathM + t.distM), parks };
}

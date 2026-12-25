// src/game/roadNet.js — real street networks for King Taxi (OpenStreetMap cities and the grid training city).
// Pure data + functions (no three.js / DOM). A "city" is built once from decoded map data and answers every
// question the session, traffic and renderer ask: where are the roads, which way is the route, what did the
// taxi hit, what is the speed limit, which traffic light applies, where may passengers wait.
//
// Coordinates: x = metres east, z = metres south (three.js ground plane, north is -z).

import { signalState } from './taxiCity.js';

export const CAR_RADIUS = 1.1;
export const HASH_CELL = 24;
export const SPOT_SPACING = 32;       // metres between candidate kerb spots along a street
export const SPOT_JUNCTION_GAP = 14;  // keep kerb spots away from junction mouths
export const SIGNAL_RADIUS_PAD = 2.5; // the stop line sits this far before the junction disc
export const PICKUP_MIN = 120;        // metres of road between taxi and a new passenger
export const DEST_MIN = 220;          // metres of road between pickup and destination
export const DEST_MAX = 1400;

// Default carriageway widths (metres) per OSM highway class.
export const ROAD_WIDTH = {
  motorway: 11, trunk: 10, primary: 9, secondary: 8.5, tertiary: 7.5,
  unclassified: 6.5, residential: 6.5, living_street: 5.5, service: 5,
};
export const ROAD_RANK = {
  motorway: 9, trunk: 8, primary: 7, secondary: 6, tertiary: 5,
  unclassified: 4, residential: 3, living_street: 2, service: 1,
};
// German urban defaults when OSM has no maxspeed (km/h).
export const DEFAULT_SPEED = {
  motorway: 100, trunk: 70, primary: 50, secondary: 50, tertiary: 50,
  unclassified: 50, residential: 30, living_street: 7, service: 20,
};

// ---------------------------------------------------------------------------
// Small geometry helpers
// ---------------------------------------------------------------------------
export function closestOnSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-12 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + dx * t, z = az + dz * t;
  return { x, z, t, d2: (px - x) * (px - x) + (pz - z) * (pz - z) };
}

export function pointInPolygon(px, pz, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.z > pz) !== (b.z > pz) && px < ((b.x - a.x) * (pz - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export function polygonArea(pts) {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j].x * pts[i].z) - (pts[i].x * pts[j].z);
  return s / 2;
}

// Segment A->B vs segment C->D: parameter t on A->B of the crossing, or null.
export function segmentIntersectT(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return null;
  const qx = cx - ax, qz = cz - az;
  const t = (qx * sz - qz * sx) / den;
  const u = (qx * rz - qz * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return t;
}

function bboxOf(pts) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, minZ, maxX, maxZ };
}

function wrapAngle(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

// Uniform grid of buckets; items are inserted by bounding box and returned once per query.
export class SpatialHash {
  constructor(cell = HASH_CELL) {
    this.cell = cell;
    this.map = new Map();
    this.stamp = 0;
  }

  key(ix, iz) {
    return ix * 73856093 ^ iz * 19349663;
  }

  insert(item, minX, minZ, maxX, maxZ) {
    const c = this.cell;
    for (let ix = Math.floor(minX / c); ix <= Math.floor(maxX / c); ix++) {
      for (let iz = Math.floor(minZ / c); iz <= Math.floor(maxZ / c); iz++) {
        const k = this.key(ix, iz);
        let list = this.map.get(k);
        if (!list) { list = []; this.map.set(k, list); }
        list.push(item);
      }
    }
  }

  query(minX, minZ, maxX, maxZ, out = []) {
    const c = this.cell;
    this.stamp += 1;
    const stamp = this.stamp;
    out.length = 0;
    for (let ix = Math.floor(minX / c); ix <= Math.floor(maxX / c); ix++) {
      for (let iz = Math.floor(minZ / c); iz <= Math.floor(maxZ / c); iz++) {
        const list = this.map.get(this.key(ix, iz));
        if (!list) continue;
        for (const it of list) {
          if (it._q === stamp) continue;
          it._q = stamp;
          out.push(it);
        }
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Compact JSON (written by tools/osm/bake-city.mjs) -> plain objects
// ---------------------------------------------------------------------------
// Coordinates are stored as integer decimetres in flat arrays.
function unflat(arr, from = 0) {
  const pts = [];
  for (let i = from; i + 1 < arr.length; i += 2) pts.push({ x: arr[i] / 10, z: arr[i + 1] / 10 });
  return pts;
}

export function decodeCityData(json) {
  if (!json || json.format !== 'kingtaxi-city-1') throw new Error('unknown city format');
  const names = json.names || [];
  const nm = (i) => (i >= 0 && i < names.length ? names[i] : '');
  return {
    id: json.id,
    name: json.name,
    half: json.half,
    attribution: json.attribution || '',
    nodes: json.nodes.map(([x, z, sig]) => ({ x: x / 10, z: z / 10, signal: !!sig })),
    edges: json.edges.map(([a, b, cls, oneway, speed, nameIdx, flat]) => ({
      a, b, cls, oneway: !!oneway, speed, name: nm(nameIdx), mid: unflat(flat || []),
    })),
    buildings: json.buildings.map(([h, kind, ...flat]) => ({ h: h / 10, kind, pts: unflat(flat) })),
    parks: (json.parks || []).map((flat) => ({ pts: unflat(flat) })),
    water: (json.water || []).map((flat) => ({ pts: unflat(flat) })),
    fuel: (json.fuel || []).map(([x, z, n]) => ({ x: x / 10, z: z / 10, name: nm(n) })),
    places: (json.places || []).map(([x, z, n, kind]) => ({ x: x / 10, z: z / 10, name: nm(n), kind })),
    start: json.start ? { x: json.start[0] / 10, z: json.start[1] / 10 } : null,
    portal: json.portal ? {
      x: json.portal[0] / 10, z: json.portal[1] / 10, hx: json.portal[2] / 1000, hz: json.portal[3] / 1000, name: nm(json.portal[4]),
    } : null,
  };
}

// ---------------------------------------------------------------------------
// Building the runtime city
// ---------------------------------------------------------------------------
// data: { id, name, half, nodes:[{x,z,signal,signalMain?}], edges:[{a,b,cls,oneway,speed,name,mid:[{x,z}],width?}],
//         buildings:[{pts,h,kind}], parks, water, fuel:[{x,z,name}], places:[{x,z,name,kind,key?}], start? }
export function buildCity(data, opts = {}) {
  const half = data.half;
  const nodes = data.nodes.map((n, i) => ({
    i, x: n.x, z: n.z, signal: !!n.signal, signalMain: n.signalMain || null, out: [], edges: [],
  }));
  const edges = [];
  for (const e of data.edges) {
    const A = nodes[e.a], B = nodes[e.b];
    if (!A || !B || e.a === e.b) continue;
    const pts = [{ x: A.x, z: A.z }, ...(e.mid || []), { x: B.x, z: B.z }];
    const cum = [0];
    for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z));
    const len = cum[cum.length - 1];
    if (len < 0.5) continue;
    const cls = e.cls || 'residential';
    const edge = {
      i: edges.length, a: e.a, b: e.b, cls, pts, cum, len,
      oneway: !!e.oneway,
      width: e.width || ROAD_WIDTH[cls] || 6.5,
      speed: e.speed || DEFAULT_SPEED[cls] || 50,
      rank: ROAD_RANK[cls] || 3,
      name: e.name || '',
      nameKey: e.nameKey || null,
      ...bboxOf(pts),
    };
    if (edge.oneway) edge.width = Math.max(4.5, edge.width * 0.8);
    edges.push(edge);
    A.edges.push(edge.i);
    B.edges.push(edge.i);
    A.out.push({ edge: edge.i, dir: 1, to: e.b });
    if (!edge.oneway) B.out.push({ edge: edge.i, dir: -1, to: e.a });
  }
  for (const n of nodes) {
    n.radius = 0;
    for (const ei of n.edges) n.radius = Math.max(n.radius, edges[ei].width / 2);
    n.degree = n.edges.length;
  }

  const edgeHash = new SpatialHash();
  for (const e of edges) {
    for (let k = 0; k < e.pts.length - 1; k++) {
      const a = e.pts[k], b = e.pts[k + 1];
      const seg = { e: e.i, k, ax: a.x, az: a.z, bx: b.x, bz: b.z };
      const pad = e.width / 2;
      edgeHash.insert(seg, Math.min(a.x, b.x) - pad, Math.min(a.z, b.z) - pad, Math.max(a.x, b.x) + pad, Math.max(a.z, b.z) + pad);
    }
  }
  const nodeHash = new SpatialHash();
  for (const n of nodes) nodeHash.insert(n, n.x, n.z, n.x, n.z);

  const buildings = [];
  const wallHash = new SpatialHash();
  const buildingHash = new SpatialHash();
  for (const b of data.buildings || []) {
    if (!b.pts || b.pts.length < 3) continue;
    const pts = polygonArea(b.pts) < 0 ? [...b.pts].reverse() : b.pts; // keep a consistent winding
    const bb = { i: buildings.length, pts, h: b.h || 9, kind: b.kind || 'building', ...bboxOf(pts) };
    buildings.push(bb);
    buildingHash.insert(bb, bb.minX, bb.minZ, bb.maxX, bb.maxZ);
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], c = pts[(k + 1) % pts.length];
      const wall = { b: bb.i, ax: a.x, az: a.z, bx: c.x, bz: c.z };
      wallHash.insert(wall, Math.min(a.x, c.x), Math.min(a.z, c.z), Math.max(a.x, c.x), Math.max(a.z, c.z));
    }
  }

  const city = {
    id: data.id,
    name: data.name,
    kind: opts.kind || data.kind || 'osm',
    half,
    attribution: data.attribution || '',
    nodes, edges, buildings,
    parks: data.parks || [],
    water: data.water || [],
    places: data.places || [],
    edgeHash, nodeHash, wallHash, buildingHash,
    signalNodes: [],
    spots: [],
    fuel: [],
    meta: opts.meta || data.meta || {},
    portal: data.portal || null,
  };

  // Traffic-light groups: approaches roughly parallel to the junction's main road share phase 'NS'.
  for (const n of nodes) {
    if (!n.signal || n.degree < 2) { n.signal = false; continue; }
    let main = n.signalMain;
    if (!main) {
      let best = null;
      for (const ei of n.edges) {
        const e = edges[ei];
        const d = edgeDirAt(e, n.i);
        if (!best || e.rank > best.rank) best = { rank: e.rank, x: d.x, z: d.z };
      }
      main = { x: best.x, z: best.z };
    }
    const ml = Math.hypot(main.x, main.z) || 1;
    n.signalMain = { x: main.x / ml, z: main.z / ml };
    n.signalOffset = opts.signalOffsets === false ? 0 : (((n.i * 7919) % 97) / 97) * 15;
    city.signalNodes.push(n.i);
  }

  city.fuel = (data.fuel || []).map((f, i) => {
    const near = nearestEdge(city, f.x, f.z, 80);
    const p = near ? { x: near.x, z: near.z } : { x: f.x, z: f.z };
    return { i, name: f.name || '', x: p.x, z: p.z, sx: f.x, sz: f.z };
  });
  city.spots = buildSpots(city, opts);
  city.start = chooseStart(city, data.start);
  city.cameras = placeCameras(city, opts.cameras ?? Math.max(2, Math.min(8, Math.round(city.edges.length / 120))));
  return city;
}

// Fixed speed cameras ("Blitzer") on long, busy streets, spread out deterministically.
function placeCameras(city, count) {
  const cand = city.edges
    .filter((e) => e.len >= 40 && e.rank >= 3 && e.rank < 8)
    .sort((a, b) => (b.rank - a.rank) || (b.len - a.len) || (a.i - b.i));
  const out = [];
  for (const e of cand) {
    if (out.length >= count) break;
    const p = edgePoint(e, e.len / 2);
    if (out.some((c) => Math.hypot(c.x - p.x, c.z - p.z) < city.half * 0.35)) continue;
    out.push({ i: out.length, edge: e.i, x: p.x, z: p.z, limit: e.speed, rx: p.rx, rz: p.rz, width: e.width });
  }
  return out;
}

// The taxi passes a speed camera between two positions: returns the camera or null.
export const CAMERA_RADIUS = 7;
export function cameraPassed(city, prev, cur) {
  for (const c of city.cameras || []) {
    const d0 = Math.hypot(prev.x - c.x, prev.z - c.z);
    const d1 = Math.hypot(cur.x - c.x, cur.z - c.z);
    if (d0 > CAMERA_RADIUS && d1 <= CAMERA_RADIUS) return c;
  }
  return null;
}

// Unit vector pointing away from node `ni` along edge `e`.
export function edgeDirAt(e, ni) {
  const p = e.pts;
  if (e.a === ni) return unit(p[1].x - p[0].x, p[1].z - p[0].z);
  const n = p.length;
  return unit(p[n - 2].x - p[n - 1].x, p[n - 2].z - p[n - 1].z);
}

function unit(x, z) {
  const l = Math.hypot(x, z) || 1;
  return { x: x / l, z: z / l };
}

// Point, tangent and right-hand normal at distance s along an edge (s clamped to [0, len]).
export function edgePoint(e, s) {
  const d = s < 0 ? 0 : s > e.len ? e.len : s;
  let k = 0;
  // binary search the cumulative length table
  let lo = 0, hi = e.cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (e.cum[mid] <= d) lo = mid; else hi = mid;
  }
  k = lo;
  const a = e.pts[k], b = e.pts[k + 1];
  const segLen = e.cum[k + 1] - e.cum[k] || 1;
  const t = (d - e.cum[k]) / segLen;
  const tx = (b.x - a.x) / segLen, tz = (b.z - a.z) / segLen;
  // right of travel direction (a->b) with x east / z south: rotate tangent by +90° clockwise seen from above
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, tx, tz, rx: -tz, rz: tx, k };
}

// Points of edge `e` between distances s0 and s1 (reversed when s1 < s0), inclusive of both ends.
export function edgeSlice(e, s0, s1) {
  const out = [];
  const p0 = edgePoint(e, s0);
  out.push({ x: p0.x, z: p0.z });
  if (s1 >= s0) {
    for (let k = 1; k < e.pts.length - 1; k++) if (e.cum[k] > s0 && e.cum[k] < s1) out.push({ x: e.pts[k].x, z: e.pts[k].z });
  } else {
    for (let k = e.pts.length - 2; k >= 1; k--) if (e.cum[k] < s0 && e.cum[k] > s1) out.push({ x: e.pts[k].x, z: e.pts[k].z });
  }
  const p1 = edgePoint(e, s1);
  out.push({ x: p1.x, z: p1.z });
  return out;
}

// Closest road centreline point within maxD metres: { edge, s, x, z, d, tx, tz }
export function nearestEdge(city, x, z, maxD = 30) {
  const segs = city.edgeHash.query(x - maxD, z - maxD, x + maxD, z + maxD, []);
  let best = null;
  for (const sg of segs) {
    const c = closestOnSegment(x, z, sg.ax, sg.az, sg.bx, sg.bz);
    if (c.d2 > maxD * maxD) continue;
    if (!best || c.d2 < best.d2) best = { sg, c, d2: c.d2 };
  }
  if (!best) return null;
  const e = city.edges[best.sg.e];
  const k = best.sg.k;
  const segLen = e.cum[k + 1] - e.cum[k];
  const s = e.cum[k] + segLen * best.c.t;
  const tx = (best.sg.bx - best.sg.ax) / (segLen || 1), tz = (best.sg.bz - best.sg.az) / (segLen || 1);
  return { edge: e.i, s, x: best.c.x, z: best.c.z, d: Math.sqrt(best.d2), tx, tz };
}

// ---------------------------------------------------------------------------
// Routing (A* over nodes, honours one-way streets)
// ---------------------------------------------------------------------------
class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(item, key) {
    const a = this.a;
    a.push({ item, key });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].key <= a[i].key) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].key < a[m].key) m = l;
        if (r < a.length && a[r].key < a[m].key) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

// Ways to leave a point on edge e at distance s: [{ node, cost, dir }]
function exitsFrom(e, s) {
  const out = [{ node: e.b, cost: e.len - s, dir: 1 }];
  if (!e.oneway) out.push({ node: e.a, cost: s, dir: -1 });
  return out;
}

// Ways to reach a point on edge e at distance s: [{ node, cost, dir }]
function entriesTo(e, s) {
  const out = [{ node: e.a, cost: s, dir: 1 }];
  if (!e.oneway) out.push({ node: e.b, cost: e.len - s, dir: -1 });
  return out;
}

// Single-source shortest road distances from a point (Dijkstra). Returns Float64Array per node.
export function distancesFrom(city, x, z) {
  const dist = new Float64Array(city.nodes.length).fill(Infinity);
  const near = nearestEdge(city, x, z, 120);
  if (!near) return dist;
  const e = city.edges[near.edge];
  const heap = new MinHeap();
  for (const ex of exitsFrom(e, near.s)) {
    if (ex.cost < dist[ex.node]) { dist[ex.node] = ex.cost; heap.push(ex.node, ex.cost); }
  }
  while (heap.size) {
    const { item: ni, key } = heap.pop();
    if (key > dist[ni]) continue;
    for (const o of city.nodes[ni].out) {
      const nd = key + city.edges[o.edge].len;
      if (nd < dist[o.to]) { dist[o.to] = nd; heap.push(o.to, nd); }
    }
  }
  return dist;
}

// Road distance from a Dijkstra table to a point on edge e at s.
export function distanceToPoint(city, dist, e, s) {
  let best = Infinity;
  for (const en of entriesTo(e, s)) best = Math.min(best, dist[en.node] + en.cost);
  return best;
}

// Shortest drivable route between two world points. Returns { pts:[{x,z}], meters } or null.
export function findRoute(city, from, to) {
  const A = nearestEdge(city, from.x, from.z, 120);
  const B = nearestEdge(city, to.x, to.z, 120);
  if (!A || !B) return null;
  const ea = city.edges[A.edge], eb = city.edges[B.edge];
  let best = null;
  // same edge, driving straight along it
  if (A.edge === B.edge && (B.s >= A.s || !ea.oneway)) {
    best = { meters: Math.abs(B.s - A.s), pts: edgeSlice(ea, A.s, B.s) };
  }
  const n = city.nodes.length;
  const g = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const prevEdge = new Int32Array(n).fill(-1);
  const startDir = new Int8Array(n);
  const goalEntries = entriesTo(eb, B.s);
  const goalCost = new Map(goalEntries.map((x) => [x.node, x]));
  const heap = new MinHeap();
  const hx = to.x, hz = to.z;
  const h = (ni) => Math.hypot(city.nodes[ni].x - hx, city.nodes[ni].z - hz) * 0.999;
  for (const ex of exitsFrom(ea, A.s)) {
    if (ex.cost < g[ex.node]) {
      g[ex.node] = ex.cost;
      startDir[ex.node] = ex.dir;
      heap.push(ex.node, ex.cost + h(ex.node));
    }
  }
  let bestGoal = null;
  while (heap.size) {
    const { item: ni, key } = heap.pop();
    if (bestGoal && key >= bestGoal.total) break;
    const gn = g[ni];
    if (key - h(ni) > gn + 1e-6) continue;
    const ge = goalCost.get(ni);
    if (ge && (!bestGoal || gn + ge.cost < bestGoal.total)) bestGoal = { node: ni, total: gn + ge.cost, dir: ge.dir };
    for (const o of city.nodes[ni].out) {
      const nd = gn + city.edges[o.edge].len;
      if (nd < g[o.to]) {
        g[o.to] = nd;
        prev[o.to] = ni;
        prevEdge[o.to] = o.edge;
        startDir[o.to] = startDir[ni];
        heap.push(o.to, nd + h(o.to));
      }
    }
  }
  if (bestGoal && (!best || bestGoal.total < best.meters)) {
    // rebuild node chain
    const chain = [];
    for (let ni = bestGoal.node; ni !== -1; ni = prev[ni]) chain.push(ni);
    chain.reverse();
    const first = chain[0];
    const pts = edgeSlice(ea, A.s, startDir[first] === 1 ? ea.len : 0);
    for (let k = 1; k < chain.length; k++) {
      const e = city.edges[prevEdge[chain[k]]];
      const forward = e.a === chain[k - 1] && e.b === chain[k];
      const seg = forward ? edgeSlice(e, 0, e.len) : edgeSlice(e, e.len, 0);
      for (let q = 1; q < seg.length; q++) pts.push(seg[q]);
    }
    const tail = bestGoal.dir === 1 ? edgeSlice(eb, 0, B.s) : edgeSlice(eb, eb.len, B.s);
    for (let q = 1; q < tail.length; q++) pts.push(tail[q]);
    best = { meters: bestGoal.total, pts: dedupe(pts) };
  }
  return best;
}

// Seconds needed to drive along `pts` at the speed limits (no stops).
export function routeSeconds(city, pts) {
  let t = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const near = nearestEdge(city, (a.x + b.x) / 2, (a.z + b.z) / 2, 14);
    t += Math.hypot(b.x - a.x, b.z - a.z) / ((near ? city.edges[near.edge].speed : 30) / 3.6);
  }
  return t;
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.z - q.z) > 0.05) out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Collisions: the car circle against building walls and the city border
// ---------------------------------------------------------------------------
export function insideBuilding(city, x, z) {
  const list = city.buildingHash.query(x, z, x, z, []);
  for (const b of list) {
    if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
    if (pointInPolygon(x, z, b.pts)) return b;
  }
  return null;
}

// Push the car out of every wall it overlaps; reflect the normal velocity with `bounce`. Returns first hit.
export function collideCity(city, car, radius = CAR_RADIUS, bounce = 0.3) {
  let first = null;
  const lim = city.half - radius;
  if (car.x < -lim) { car.x = -lim; if (car.vx < 0) car.vx *= -bounce; first = first || { nx: 1, nz: 0, bound: true }; }
  if (car.x > lim) { car.x = lim; if (car.vx > 0) car.vx *= -bounce; first = first || { nx: -1, nz: 0, bound: true }; }
  if (car.z < -lim) { car.z = -lim; if (car.vz < 0) car.vz *= -bounce; first = first || { nx: 0, nz: 1, bound: true }; }
  if (car.z > lim) { car.z = lim; if (car.vz > 0) car.vz *= -bounce; first = first || { nx: 0, nz: -1, bound: true }; }

  let impact = 0; // strongest velocity into a wall, m/s
  const tmp = [];
  for (let pass = 0; pass < 4; pass++) {
    let any = false;
    // centre buried inside a footprint (tunnelling): leave through the nearest wall
    const inside = insideBuilding(city, car.x, car.z);
    if (inside) {
      let best = null;
      const p = inside.pts;
      for (let k = 0; k < p.length; k++) {
        const a = p[k], b = p[(k + 1) % p.length];
        const c = closestOnSegment(car.x, car.z, a.x, a.z, b.x, b.z);
        if (!best || c.d2 < best.d2) best = c;
      }
      const d = Math.sqrt(best.d2) || 1e-6;
      const nx = (best.x - car.x) / d, nz = (best.z - car.z) / d;
      car.x = best.x + nx * (radius + 1e-4);
      car.z = best.z + nz * (radius + 1e-4);
      impact = Math.max(impact, -(car.vx * nx + car.vz * nz));
      reflect(car, nx, nz, bounce);
      first = first || { nx, nz, x: best.x, z: best.z, building: inside.i };
      any = true;
    }
    const walls = city.wallHash.query(car.x - radius, car.z - radius, car.x + radius, car.z + radius, tmp);
    for (const w of walls) {
      const c = closestOnSegment(car.x, car.z, w.ax, w.az, w.bx, w.bz);
      if (c.d2 >= radius * radius) continue;
      const d = Math.sqrt(c.d2);
      let nx, nz;
      if (d > 1e-9) { nx = (car.x - c.x) / d; nz = (car.z - c.z) / d; } else {
        const l = Math.hypot(w.bx - w.ax, w.bz - w.az) || 1;
        nx = -(w.bz - w.az) / l; nz = (w.bx - w.ax) / l;
      }
      const push = radius - d + 1e-7;
      car.x += nx * push;
      car.z += nz * push;
      impact = Math.max(impact, -(car.vx * nx + car.vz * nz));
      reflect(car, nx, nz, bounce);
      first = first || { nx, nz, x: c.x, z: c.z, building: w.b };
      any = true;
    }
    if (!any) break;
  }
  car.x = Math.max(-lim, Math.min(lim, car.x));
  car.z = Math.max(-lim, Math.min(lim, car.z));
  if (first) first.impact = Math.max(first.impact || 0, impact);
  return first;
}

function reflect(car, nx, nz, bounce) {
  const vn = car.vx * nx + car.vz * nz;
  if (vn < 0) {
    car.vx -= (1 + bounce) * vn * nx;
    car.vz -= (1 + bounce) * vn * nz;
  }
}

export function circleHitsWalls(city, x, z, radius = CAR_RADIUS, eps = 1e-6) {
  if (insideBuilding(city, x, z)) return true;
  const walls = city.wallHash.query(x - radius, z - radius, x + radius, z + radius, []);
  for (const w of walls) {
    if (closestOnSegment(x, z, w.ax, w.az, w.bx, w.bz).d2 < (radius - eps) * (radius - eps)) return true;
  }
  return false;
}

// Fraction (0..1) of the car->camera segment that is free before it meets a wall (minus `pad` metres).
export function cityCameraClearance(city, ax, az, bx, bz, pad = 0) {
  const len = Math.hypot(bx - ax, bz - az);
  if (len < 1e-6) return 1;
  const walls = city.wallHash.query(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz), []);
  let best = 1;
  for (const w of walls) {
    if (city.buildings[w.b] && city.buildings[w.b].h < 2) continue; // crash barriers are below the camera
    const t = segmentIntersectT(ax, az, bx, bz, w.ax, w.az, w.bx, w.bz);
    if (t != null && t < best) best = t;
  }
  if (best < 1) best = Math.max(0, best - pad / len);
  return best;
}

// ---------------------------------------------------------------------------
// Speed limits and traffic lights
// ---------------------------------------------------------------------------
export function speedLimitAt(city, x, z) {
  const near = nearestEdge(city, x, z, 14);
  if (!near) return null;
  const e = city.edges[near.edge];
  if (near.d > e.width / 2 + 4) return null;
  return e.speed;
}

// Which phase ('NS' | 'EW') controls traffic moving in direction (dx,dz) through signal node n.
export function signalAxis(n, dx, dz) {
  const l = Math.hypot(dx, dz) || 1;
  const dot = Math.abs((dx / l) * n.signalMain.x + (dz / l) * n.signalMain.z);
  return dot >= Math.SQRT1_2 ? 'NS' : 'EW';
}

export function signalAt(n, time, dx, dz) {
  return signalState(time + (n.signalOffset || 0), signalAxis(n, dx, dz));
}

export function signalRadius(n) {
  return n.radius + SIGNAL_RADIUS_PAD;
}

// Red-light check for the player: crossing into a signal junction's stop circle while its approach is red.
export function signalViolation(city, prev, cur, time) {
  const r = 30;
  const list = city.nodeHash.query(cur.x - r, cur.z - r, cur.x + r, cur.z + r, []);
  for (const n of list) {
    if (!n.signal) continue;
    const R = signalRadius(n);
    const d0 = Math.hypot(prev.x - n.x, prev.z - n.z);
    const d1 = Math.hypot(cur.x - n.x, cur.z - n.z);
    if (!(d0 > R && d1 <= R)) continue;
    const dx = n.x - prev.x, dz = n.z - prev.z;
    if (signalAt(n, time, dx, dz) === 'red') return { node: n.i, x: n.x, z: n.z };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Kerb spots (where passengers wait / get out), fuel stations and the spawn point
// ---------------------------------------------------------------------------
function buildSpots(city, opts = {}) {
  const gap = opts.spotGap ?? SPOT_JUNCTION_GAP;
  const spacing = opts.spotSpacing ?? SPOT_SPACING;
  const placeDist = opts.placeDist ?? 70;
  const spots = [];
  const placeHash = new SpatialHash(40);
  city.places.forEach((p, i) => placeHash.insert({ p, i }, p.x, p.z, p.x, p.z));
  for (const e of city.edges) {
    if (e.rank >= 8 || e.cls === 'service') continue;
    const usable = e.len - 2 * gap;
    if (usable < 4) continue;
    const count = Math.max(1, Math.floor(usable / spacing));
    const sides = e.oneway ? [1] : [1, -1];
    for (let q = 0; q < count; q++) {
      const s = gap + (usable * (q + 0.5)) / count;
      const p = edgePoint(e, s);
      for (const side of sides) {
        // side +1: right of a->b travel; side -1: right of b->a travel (the other kerb)
        const nx = p.rx * side, nz = p.rz * side;
        const kerb = e.width / 2;
        const ring = { x: p.x + nx * (kerb - 1.3), z: p.z + nz * (kerb - 1.3) };
        const ped = { x: p.x + nx * (kerb + 0.9), z: p.z + nz * (kerb + 0.9) };
        if (insideBuilding(city, ped.x, ped.z) || circleHitsWalls(city, ped.x, ped.z, 0.6)) continue;
        if (circleHitsWalls(city, ring.x, ring.z, CAR_RADIUS + 0.2)) continue;
        if (Math.abs(ring.x) > city.half - 6 || Math.abs(ring.z) > city.half - 6) continue;
        spots.push({
          key: `${e.i}:${q}:${side}`,
          edge: e.i, s, side,
          x: ring.x, z: ring.z,
          px: ped.x, pz: ped.z,
          nx, nz,
          yaw: Math.atan2(-nx, -nz), // pedestrian faces the road
          street: e.name,
          streetKey: e.nameKey,
          place: null,
          placeKey: null,
        });
      }
    }
  }
  // Named places claim their closest kerb spot so destinations read "Goethehaus" instead of a street.
  for (const pl of city.places) {
    let best = null;
    for (const sp of spots) {
      const d = Math.hypot(sp.px - pl.x, sp.pz - pl.z);
      if (d < placeDist && (!best || d < best.d)) best = { sp, d };
    }
    if (best && !best.sp.place) {
      best.sp.place = pl.name;
      best.sp.placeKey = pl.key || null;
      best.sp.placeKind = pl.kind || '';
    }
  }
  return spots;
}

function chooseStart(city, hint) {
  // start on a two-way street near the hint (or the centre), driving along it
  const target = hint || { x: 0, z: 0 };
  let best = null;
  for (const e of city.edges) {
    if (e.oneway || e.len < 30 || e.rank >= 8 || e.speed < 30 || e.cls === 'living_street') continue;
    if (city.nodes[e.a].degree < 2 || city.nodes[e.b].degree < 2) continue; // not in a dead end
    const p = edgePoint(e, e.len / 2);
    const d = Math.hypot(p.x - target.x, p.z - target.z) - e.rank * 25; // a main street a bit further away beats a side street
    if (!best || d < best.d) best = { e, p, d };
  }
  if (!best) {
    const e = city.edges[0];
    const p = edgePoint(e, e.len / 2);
    best = { e, p };
  }
  const { p, e } = best;
  const lane = laneOffset(e);
  return {
    x: p.x + p.rx * lane, z: p.z + p.rz * lane,
    heading: Math.atan2(p.tx, p.tz), edge: e.i,
  };
}

// Distance from the centreline to the middle of the right-hand lane.
export function laneOffset(e) {
  // motorway carriageways: keep right ("Rechtsfahrgebot"), the inner lanes are for overtaking
  if (e.oneway && e.cls === 'motorway') return e.width / 2 - 1.9;
  return e.oneway ? 0 : Math.min(2.4, e.width / 4);
}

function pickFrom(list, rng) {
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
}

// Choose a waiting passenger and a destination. rng is consumed in a fixed order (deterministic).
export function choosePassengerOn(city, fromPos, rng, opts = {}) {
  const minPickup = opts.minPickup ?? Math.min(PICKUP_MIN, city.half * 0.9);
  const maxPickup = opts.maxPickup ?? Math.max(minPickup * 3, 450);
  const minDest = opts.minDest ?? Math.min(DEST_MIN, city.half * 0.9);
  const maxDest = opts.maxDest ?? DEST_MAX;
  const spots = city.spots;
  if (!spots.length) return null;
  const dPlayer = distancesFrom(city, fromPos.x, fromPos.z);
  const reach = (dist, sp) => distanceToPoint(city, dist, city.edges[sp.edge], sp.s);
  let pickups = spots.filter((sp) => {
    const d = reach(dPlayer, sp);
    return d >= minPickup && d <= maxPickup;
  });
  if (!pickups.length) pickups = spots.filter((sp) => Number.isFinite(reach(dPlayer, sp)));
  if (!pickups.length) pickups = spots;
  const pickup = pickFrom(pickups, rng);
  const dPick = distancesFrom(city, pickup.x, pickup.z);
  let far = spots.filter((sp) => {
    if (sp.key === pickup.key) return false;
    const d = reach(dPick, sp);
    return d >= minDest && d <= maxDest;
  });
  if (!far.length) far = spots.filter((sp) => sp.key !== pickup.key && Number.isFinite(reach(dPick, sp)));
  const named = far.filter((sp) => sp.place);
  const useNamed = named.length > 0 && rng() < 0.55;
  const dest = pickFrom(useNamed ? named : far, rng);
  const passengerIndex = Math.min(5, Math.floor(rng() * 6));
  const route = findRoute(city, pickup, dest) || {
    pts: [{ x: pickup.x, z: pickup.z }, { x: dest.x, z: dest.z }],
    meters: Math.hypot(dest.x - pickup.x, dest.z - pickup.z),
  };
  return {
    pickup, dest, passengerIndex,
    destName: dest.place || dest.street || '',
    destKey: dest.placeKey || null,
    destStreetKey: dest.place ? null : dest.streetKey || null,
    destKind: dest.place ? 'place' : 'street',
    pathPts: route.pts,
    pathMeters: route.meters,
  };
}

// Nearest fuel station by straight-line distance.
export function nearestFuel(city, x, z) {
  let best = null;
  for (const f of city.fuel) {
    const d = Math.hypot(f.x - x, f.z - z);
    if (!best || d < best.d) best = { f, d };
  }
  return best ? { ...best.f, d: best.d } : null;
}

// Heading difference helper for traffic and tests.
export function headingDelta(a, b) {
  return wrapAngle(b - a);
}

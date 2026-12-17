// Turn a raw Overpass download (tools/osm/raw/<id>.json) into the compact game map public/cities/<id>.json.
// Usage: node tools/osm/bake-city.mjs weimar
// Map data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

export const ROAD_CLASSES = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service',
  'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
]);
const SKIP_BUILDINGS = new Set(['roof', 'carport', 'construction', 'ruins', 'no', 'bridge', 'canopy']);
const DEFAULT_SPEED = {
  motorway: 100, trunk: 70, primary: 50, secondary: 50, tertiary: 50,
  unclassified: 50, residential: 30, living_street: 7, service: 20,
};

const MIN_FUEL = 3;

// Petrol/diesel stations only (not hydrogen depots for buses or private yards).
export function isCarFuel(t) {
  if (t.access === 'private' || t.access === 'no') return false;
  if (/wasserstoff|hydrogen/i.test(`${t.name || ''} ${t.brand || ''}`)) return false;
  if (t['fuel:hydrogen'] === 'yes' && t['fuel:diesel'] !== 'yes' && t['fuel:octane_95'] !== 'yes') return false;
  return true;
}

export function baseClass(hw) {
  return hw.replace(/_link$/, '');
}

export function parseSpeed(raw, cls) {
  if (!raw) return DEFAULT_SPEED[cls] || 50;
  const s = String(raw).toLowerCase();
  if (s === 'walk' || s.includes('living_street')) return 7;
  const zone = s.match(/zone:?(\d+)/);
  if (zone) return +zone[1];
  if (s.includes('urban')) return 50;
  if (s.includes('rural')) return 100;
  const n = parseInt(s, 10);
  if (Number.isFinite(n) && n > 0 && n <= 130) return s.includes('mph') ? Math.round(n * 1.609) : n;
  return DEFAULT_SPEED[cls] || 50;
}

export function onewayOf(tags) {
  const v = (tags.oneway || '').toLowerCase();
  if (v === 'yes' || v === '1' || v === 'true') return 1;
  if (v === '-1' || v === 'reverse') return -1;
  if (v === 'no') return 0;
  if (tags.junction === 'roundabout' || tags.junction === 'circular') return 1;
  if (tags.highway === 'motorway' || tags.highway === 'motorway_link') return 1;
  return 0;
}

export function buildingHeight(tags) {
  const h = parseFloat(tags.height);
  if (Number.isFinite(h) && h > 1 && h < 200) return h;
  const lv = parseFloat(tags['building:levels']);
  if (Number.isFinite(lv) && lv > 0 && lv < 60) return lv * 3.2 + 1.5;
  const b = tags.building;
  if (b === 'cathedral' || b === 'church') return 22;
  if (b === 'garage' || b === 'garages' || b === 'shed' || b === 'kiosk') return 3;
  if (b === 'house' || b === 'detached') return 8;
  return 11;
}

// Douglas–Peucker on an open polyline of {x,z}.
export function simplify(pts, tol) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = -1, idx = -1;
    const A = pts[a], B = pts[b];
    const dx = B.x - A.x, dz = B.z - A.z;
    const len = Math.hypot(dx, dz) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i].x - A.x) * dz - (pts[i].z - A.z) * dx) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function area(pts) {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += pts[j].x * pts[i].z - pts[i].x * pts[j].z;
  return s / 2;
}

function pointInPoly(px, pz, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.z > pz) !== (b.z > pz) && px < ((b.x - a.x) * (pz - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function segsCross(a, b, c, d) {
  const o = (p, q, r) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0)) && d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0;
}

function segDist2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 1e-12 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + dx * t, z = az + dz * t;
  return (px - x) ** 2 + (pz - z) ** 2;
}

// Liang–Barsky: clip segment to the square |x|,|z| <= h. Returns [t0, t1] or null.
function clipSeg(a, b, h) {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dz = b.z - a.z;
  const edges = [[-dx, a.x + h], [dx, h - a.x], [-dz, a.z + h], [dz, h - a.z]];
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [t0, t1];
}

export function bakeCity(raw, cfg, id) {
  const [lat0, lon0] = cfg.center;
  const half = cfg.half;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const kz = 110574;
  const proj = (lat, lon) => ({ x: (lon - lon0) * kx, z: -(lat - lat0) * kz });
  const inside = (p, m = 0) => Math.abs(p.x) <= half - m && Math.abs(p.z) <= half - m;

  const els = raw.elements || [];
  const names = [];
  const nameIdx = new Map();
  const nm = (s) => {
    if (!s) return -1;
    if (!nameIdx.has(s)) { nameIdx.set(s, names.length); names.push(s); }
    return nameIdx.get(s);
  };

  // ---------------------------------------------------------------- roads -> graph
  const roadWays = els.filter((e) => e.type === 'way' && e.tags && ROAD_CLASSES.has(e.tags.highway)
    && e.geometry && e.nodes && e.tags.area !== 'yes' && e.tags.access !== 'private' && e.tags.tunnel !== 'yes');
  const use = new Map(); // osm node id -> count
  for (const w of roadWays) {
    w.nodes.forEach((nid, k) => {
      const isEnd = k === 0 || k === w.nodes.length - 1;
      use.set(nid, (use.get(nid) || 0) + (isEnd ? 2 : 1));
    });
  }
  const vertex = new Map(); // key -> vertex index
  const verts = [];
  const vkey = (nid) => `n${nid}`;
  const addVertex = (key, p) => {
    if (!vertex.has(key)) { vertex.set(key, verts.length); verts.push({ x: p.x, z: p.z, key, signal: false }); }
    return vertex.get(key);
  };
  let rawEdges = [];
  let synth = 0;
  for (const w of roadWays) {
    const cls = baseClass(w.tags.highway);
    const ow = onewayOf(w.tags);
    const speed = parseSpeed(w.tags.maxspeed, cls);
    const name = w.tags.name || w.tags.ref || '';
    const pts = w.geometry.map((g) => proj(g.lat, g.lon));
    let ids = w.nodes.slice();
    if (ow === -1) { pts.reverse(); ids.reverse(); }
    // walk the way, cutting it at the map border and at shared vertices
    let cur = null; // { a, mid: [] }
    for (let k = 0; k < pts.length - 1; k++) {
      const A = pts[k], B = pts[k + 1];
      const clip = clipSeg(A, B, half);
      if (!clip) { cur = null; continue; }
      const [t0, t1] = clip;
      const P0 = { x: A.x + (B.x - A.x) * t0, z: A.z + (B.z - A.z) * t0 };
      const P1 = { x: A.x + (B.x - A.x) * t1, z: A.z + (B.z - A.z) * t1 };
      if (!cur) {
        const key = t0 > 1e-6 ? `b${synth++}` : vkey(ids[k]);
        cur = { a: addVertex(key, P0), mid: [] };
      }
      const endInside = t1 >= 1 - 1e-6;
      const endKey = endInside ? vkey(ids[k + 1]) : `b${synth++}`;
      const isVertex = !endInside || (use.get(ids[k + 1]) || 0) >= 2 || k + 1 === pts.length - 1;
      if (isVertex) {
        const b = addVertex(endKey, P1);
        if (b !== cur.a || cur.mid.length) rawEdges.push({ a: cur.a, b, mid: cur.mid, cls, oneway: ow !== 0, speed, name });
        cur = endInside ? { a: b, mid: [] } : null;
      } else {
        cur.mid.push(P1);
      }
    }
  }

  // signals
  const signalPts = els.filter((e) => e.type === 'node' && e.tags && e.tags.highway === 'traffic_signals')
    .map((e) => ({ id: e.id, ...proj(e.lat, e.lon) }));

  // ---------------------------------------------------------------- strongly connected core
  const sccKeep = largestScc(verts.length, rawEdges);
  rawEdges = rawEdges.filter((e) => sccKeep[e.a] && sccKeep[e.b]);

  // merge chains through degree-2 vertices with identical attributes
  rawEdges = mergeChains(verts, rawEdges);

  // re-index vertices
  const usedV = new Map();
  const nodes = [];
  for (const e of rawEdges) {
    for (const v of [e.a, e.b]) {
      if (!usedV.has(v)) { usedV.set(v, nodes.length); nodes.push(verts[v]); }
    }
  }
  const degree = new Array(nodes.length).fill(0);
  for (const e of rawEdges) { degree[usedV.get(e.a)]++; degree[usedV.get(e.b)]++; }
  for (const s of signalPts) {
    const exact = vertex.get(vkey(s.id));
    if (exact != null && usedV.has(exact) && degree[usedV.get(exact)] >= 3) { nodes[usedV.get(exact)].signal = true; continue; }
    let best = null;
    nodes.forEach((n, i) => {
      if (degree[i] < 3) return;
      const d = Math.hypot(n.x - s.x, n.z - s.z);
      if (d < 22 && (!best || d < best.d)) best = { i, d };
    });
    if (best) nodes[best.i].signal = true;
  }

  // road segments for building tests
  const roadSegs = [];
  for (const e of rawEdges) {
    const pts = [verts[e.a], ...e.mid, verts[e.b]];
    for (let k = 0; k < pts.length - 1; k++) roadSegs.push([pts[k], pts[k + 1], e.cls]);
  }
  const segGrid = new Map();
  const G = 30;
  const gk = (ix, iz) => `${ix},${iz}`;
  roadSegs.forEach((s, i) => {
    const [a, b] = s;
    for (let ix = Math.floor(Math.min(a.x, b.x) / G); ix <= Math.floor(Math.max(a.x, b.x) / G); ix++) {
      for (let iz = Math.floor(Math.min(a.z, b.z) / G); iz <= Math.floor(Math.max(a.z, b.z) / G); iz++) {
        const k = gk(ix, iz);
        if (!segGrid.has(k)) segGrid.set(k, []);
        segGrid.get(k).push(i);
      }
    }
  });
  const segsNear = (bb) => {
    const out = new Set();
    for (let ix = Math.floor(bb.minX / G); ix <= Math.floor(bb.maxX / G); ix++) {
      for (let iz = Math.floor(bb.minZ / G); iz <= Math.floor(bb.maxZ / G); iz++) {
        for (const i of segGrid.get(gk(ix, iz)) || []) out.add(i);
      }
    }
    return [...out].map((i) => roadSegs[i]);
  };
  const halfWidth = { motorway: 5.5, trunk: 5, primary: 4.5, secondary: 4.2, tertiary: 3.7, unclassified: 3.2, residential: 3.2, living_street: 2.7, service: 2.5 };

  // ---------------------------------------------------------------- buildings
  const buildings = [];
  const polygonsOf = (e) => {
    if (e.type === 'way' && e.geometry) return [e.geometry];
    if (e.type === 'relation' && e.members) return e.members.filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry);
    return [];
  };
  let dropped = 0;
  for (const e of els) {
    const t = e.tags || {};
    if (!t.building || SKIP_BUILDINGS.has(t.building)) continue;
    if (t.location === 'underground' || (+t.layer || 0) < 0 || t.tunnel === 'yes') continue;
    for (const geom of polygonsOf(e)) {
      let pts = geom.map((g) => proj(g.lat, g.lon));
      if (pts.length > 1 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].z - pts[pts.length - 1].z) < 0.01) pts.pop();
      if (pts.length < 3 || !pts.every((p) => inside(p, 1))) continue;
      pts = simplifyRing(pts, 0.35);
      if (pts.length < 3 || Math.abs(area(pts)) < 9) continue;
      const bb = bbox(pts);
      // a road running through the footprint means a passage/arcade: keep the street drivable
      let blocks = false;
      for (const [a, b, cls] of segsNear(bb)) {
        const hw = halfWidth[cls] || 3;
        for (const q of [a, b, { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }]) {
          if (pointInPoly(q.x, q.z, pts)) { blocks = true; break; }
        }
        if (!blocks) {
          for (const p of pts) if (segDist2(p.x, p.z, a.x, a.z, b.x, b.z) < (hw - 0.6) ** 2) { blocks = true; break; }
        }
        if (!blocks) {
          // the street cuts straight through the footprint without a vertex near it
          for (let k = 0; k < pts.length && !blocks; k++) {
            const c = pts[k], d = pts[(k + 1) % pts.length];
            if (segsCross(a, b, c, d)) blocks = true;
          }
        }
        if (blocks) break;
      }
      if (blocks) { dropped++; continue; }
      const kind = t.building === 'church' || t.building === 'cathedral' || t.amenity === 'place_of_worship' ? 1 : 0;
      buildings.push([Math.round(buildingHeight(t) * 10), kind, ...flat(pts)]);
    }
  }

  // ---------------------------------------------------------------- areas
  const areaOf = (pred) => {
    const out = [];
    for (const e of els) {
      if (!e.tags || !pred(e.tags)) continue;
      for (const geom of polygonsOf(e)) {
        let pts = geom.map((g) => proj(g.lat, g.lon)).map((p) => ({ x: Math.max(-half, Math.min(half, p.x)), z: Math.max(-half, Math.min(half, p.z)) }));
        pts = simplifyRing(pts, 1);
        if (pts.length >= 3 && Math.abs(area(pts)) > 50) out.push(flat(pts));
      }
    }
    return out;
  };
  const parks = areaOf((t) => t.leisure === 'park');
  const water = areaOf((t) => t.natural === 'water');

  // ---------------------------------------------------------------- points of interest
  const centroid = (e) => {
    if (e.type === 'node') return proj(e.lat, e.lon);
    const g = e.geometry || (e.members || []).flatMap((m) => m.geometry || []);
    if (!g.length) return null;
    let x = 0, z = 0;
    for (const p of g) { const q = proj(p.lat, p.lon); x += q.x; z += q.z; }
    return { x: x / g.length, z: z / g.length };
  };
  const fuel = [];
  const places = [];
  const seenPlace = new Set();
  for (const e of els) {
    const t = e.tags || {};
    const c = centroid(e);
    if (!c || !inside(c, 10)) continue;
    if (t.amenity === 'fuel') { if (isCarFuel(t)) fuel.push([Math.round(c.x * 10), Math.round(c.z * 10), nm(t.brand || t.name || '')]); continue; }
    if (!t.name || t.building && !t.tourism && !t.amenity && !t.historic && !t.railway && !t.shop) continue;
    const kind = t.tourism || t.amenity || t.historic || (t.railway ? 'station' : '') || t.shop || '';
    if (!kind || seenPlace.has(t.name)) continue;
    seenPlace.add(t.name);
    places.push([Math.round(c.x * 10), Math.round(c.z * 10), nm(t.name), kind]);
  }

  // Old towns often have no petrol station inside the map: bring the closest ones from just outside
  // onto the nearest drivable street inside, in their real direction (cfg.fuelReach metres past the edge).
  if (fuel.length < MIN_FUEL) {
    const reach = cfg.fuelReach ?? 1500;
    const roadPts = [];
    for (const e of rawEdges) {
      for (const p of [verts[e.a], ...e.mid, verts[e.b]]) if (inside(p, 30) && e.cls !== 'service') roadPts.push(p);
    }
    const outside = [];
    const seen = new Set();
    for (const e of els) {
      const t = e.tags || {};
      if (t.amenity !== 'fuel' || !isCarFuel(t) || seen.has(e.id)) continue;
      seen.add(e.id);
      const c = centroid(e) || (e.center ? proj(e.center.lat, e.center.lon) : null);
      if (!c || inside(c, 10)) continue;
      const gap = Math.hypot(Math.max(0, Math.abs(c.x) - half), Math.max(0, Math.abs(c.z) - half));
      if (gap > reach) continue;
      let best = null;
      for (const p of roadPts) {
        const d = Math.hypot(p.x - c.x, p.z - c.z);
        if (!best || d < best.d) best = { p, d };
      }
      if (best) outside.push({ gap, p: best.p, name: t.brand || t.name || '' });
    }
    outside.sort((a, b) => a.gap - b.gap);
    for (const o of outside) {
      if (fuel.length >= MIN_FUEL) break;
      if (fuel.some(([x, z]) => Math.hypot(x / 10 - o.p.x, z / 10 - o.p.z) < 250)) continue;
      fuel.push([Math.round(o.p.x * 10), Math.round(o.p.z * 10), nm(o.name)]);
    }
  }

  // Motorway portal: where a main road leaves the map towards the Autobahn (cfg.autobahn.dir).
  const portal = findPortal(nodes, rawEdges, verts, usedV, cfg, half);

  const out = {
    format: 'kingtaxi-city-1',
    id,
    name: cfg.name,
    half,
    center: cfg.center,
    attribution: '© OpenStreetMap contributors (ODbL)',
    start: [0, 0],
    names,
    nodes: nodes.map((n) => [Math.round(n.x * 10), Math.round(n.z * 10), n.signal ? 1 : 0]),
    edges: rawEdges.map((e) => [
      usedV.get(e.a), usedV.get(e.b), e.cls, e.oneway ? 1 : 0, e.speed, nm(e.name),
      flat(simplify([verts[e.a], ...e.mid, verts[e.b]], 0.4).slice(1, -1)),
    ]),
    buildings,
    parks,
    water,
    fuel,
    places,
    ...(portal ? { portal: [Math.round(portal.x * 10), Math.round(portal.z * 10), Math.round(portal.hx * 1000), Math.round(portal.hz * 1000), nm(portal.name)] } : {}),
  };
  const stats = {
    portal: portal ? `${portal.name || '?'} (${Math.round(portal.x)}, ${Math.round(portal.z)})` : null,
    nodes: out.nodes.length, edges: out.edges.length, buildings: buildings.length, droppedBuildings: dropped,
    signals: nodes.filter((n) => n.signal).length, fuel: fuel.length, places: places.length,
    parks: parks.length, water: water.length,
  };
  return { out, stats };
}

const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const PORTAL_RANK = { trunk: 5, primary: 4, secondary: 3, tertiary: 2 };

// A two-way main road that ends at the map border on the motorway side of town.
export function findPortal(nodes, rawEdges, verts, usedV, cfg, half) {
  const dir = cfg.autobahn && DIRS[cfg.autobahn.dir];
  if (!dir) return null;
  const degree = new Map();
  for (const e of rawEdges) for (const v of [e.a, e.b]) degree.set(v, (degree.get(v) || 0) + 1);
  let best = null;
  for (const e of rawEdges) {
    if (e.oneway || !PORTAL_RANK[e.cls]) continue;
    for (const [v, inner] of [[e.a, e.mid[0] || verts[e.b]], [e.b, e.mid[e.mid.length - 1] || verts[e.a]]]) {
      const p = verts[v];
      if (degree.get(v) !== 1 || !String(p.key).startsWith('b')) continue; // dead end created by the map border
      const facing = (p.x * dir[0] + p.z * dir[1]) / half;                    // 1 = right on the wanted side
      if (facing < 0.9) continue;
      const score = facing * 4 + PORTAL_RANK[e.cls] - Math.abs(p.x * dir[1] + p.z * dir[0]) / half;
      if (!best || score > best.score) {
        const hx = p.x - inner.x, hz = p.z - inner.z;
        const l = Math.hypot(hx, hz) || 1;
        best = { score, x: p.x, z: p.z, hx: hx / l, hz: hz / l, name: e.name };
      }
    }
  }
  return best;
}

function flat(pts) {
  const a = [];
  for (const p of pts) a.push(Math.round(p.x * 10), Math.round(p.z * 10));
  return a;
}

function bbox(pts) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  return { minX, minZ, maxX, maxZ };
}

function simplifyRing(pts, tol) {
  if (pts.length < 5) return pts;
  // split the ring at its farthest point pair so DP works on two open chains
  let far = 0, fd = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i].x - pts[0].x) ** 2 + (pts[i].z - pts[0].z) ** 2;
    if (d > fd) { fd = d; far = i; }
  }
  const a = simplify(pts.slice(0, far + 1), tol);
  const b = simplify([...pts.slice(far), pts[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

// Tarjan (iterative) — mark vertices of the largest strongly connected component of the directed road graph.
export function largestScc(n, edges) {
  const adj = Array.from({ length: n }, () => []);
  for (const e of edges) {
    adj[e.a].push(e.b);
    if (!e.oneway) adj[e.b].push(e.a);
  }
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const stack = [];
  let idx = 0;
  let best = [];
  for (let s = 0; s < n; s++) {
    if (index[s] !== -1 || !adj[s].length) continue;
    const work = [[s, 0]];
    index[s] = low[s] = idx++;
    stack.push(s); onStack[s] = 1;
    while (work.length) {
      const top = work[work.length - 1];
      const [v, i] = top;
      if (i < adj[v].length) {
        top[1]++;
        const w = adj[v][i];
        if (index[w] === -1) {
          index[w] = low[w] = idx++;
          stack.push(w); onStack[w] = 1;
          work.push([w, 0]);
        } else if (onStack[w]) low[v] = Math.min(low[v], index[w]);
      } else {
        work.pop();
        if (work.length) { const u = work[work.length - 1][0]; low[u] = Math.min(low[u], low[v]); }
        if (low[v] === index[v]) {
          const comp = [];
          let w;
          do { w = stack.pop(); onStack[w] = 0; comp.push(w); } while (w !== v);
          if (comp.length > best.length) best = comp;
        }
      }
    }
  }
  const keep = new Uint8Array(n);
  for (const v of best) keep[v] = 1;
  return keep;
}

function mergeChains(verts, edges) {
  const inc = new Map();
  edges.forEach((e, i) => {
    for (const v of [e.a, e.b]) { if (!inc.has(v)) inc.set(v, []); inc.get(v).push(i); }
  });
  const alive = edges.map(() => true);
  const same = (x, y) => x.cls === y.cls && x.oneway === y.oneway && x.speed === y.speed && x.name === y.name;
  let changed = true;
  while (changed) {
    changed = false;
    for (const [v, list] of inc) {
      const live = list.filter((i) => alive[i]);
      if (live.length !== 2 || verts[v].signal) continue;
      const [i, j] = live;
      const e1 = edges[i], e2 = edges[j];
      if (i === j || !same(e1, e2)) continue;
      // orient: e1 ends at v, e2 starts at v (respecting one-way direction)
      let A = e1, B = e2;
      if (A.b !== v) {
        if (A.oneway) { if (B.b === v) { A = e2; B = e1; } else continue; } else A = reverse(A);
      }
      if (B.a !== v) {
        if (B.oneway) continue;
        B = reverse(B);
      }
      if (A.b !== v || B.a !== v || A.a === B.b) continue;
      const merged = { ...A, b: B.b, mid: [...A.mid, verts[v], ...B.mid] };
      edges[i] = merged;
      alive[j] = false;
      inc.set(v, []);
      const lb = inc.get(B.b);
      if (lb) inc.set(B.b, lb.map((k) => (k === j ? i : k)));
      const la = inc.get(merged.a);
      if (la && !la.includes(i)) la.push(i);
      changed = true;
    }
  }
  return edges.filter((_, i) => alive[i]);
}

function reverse(e) {
  return { ...e, a: e.b, b: e.a, mid: [...e.mid].reverse() };
}

// ---------------------------------------------------------------- CLI
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const id = process.argv[2];
  const cities = JSON.parse(readFileSync(join(here, 'cities.json'), 'utf8'));
  const cfg = cities[id];
  if (!cfg) {
    console.error(`unknown city "${id}"`);
    process.exit(1);
  }
  const raw = JSON.parse(readFileSync(join(here, 'raw', `${id}.json`), 'utf8'));
  // optional wider fuel search (stations just outside the map), see README
  const extra = join(here, 'raw', `${id}-fuel.json`);
  if (existsSync(extra)) raw.elements.push(...JSON.parse(readFileSync(extra, 'utf8')).elements);
  const { out, stats } = bakeCity(raw, cfg, id);
  mkdirSync(join(root, 'public', 'cities'), { recursive: true });
  const text = JSON.stringify(out);
  writeFileSync(join(root, 'public', 'cities', `${id}.json`), text);
  console.log(`baked public/cities/${id}.json  ${(text.length / 1e6).toFixed(2)} MB`, stats);
}

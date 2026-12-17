// src/game/taxiCity.js — CITY_1 map, road bitmask, BFS path finding, collision boxes.
// Pure data + functions (no three.js / DOM), unit-tested in tests/taxi.test.js.

import { stepCar } from './taxiLogic.js';

export const GRID = 12;
export const TILE = 10;
export const WORLD_HALF = (GRID * TILE) / 2; // 60 m
export const CAR_RADIUS = 1.1;
export const BUILDING_HALF = 4.5;
export const CURB_OFFSET = 3.3;
export const PICKUP_MIN_DIST = 40; // metres of road path between the player and the pickup
export const DEST_MIN_DIST = 40;   // metres of road path between pickup and destination
export const LANE_OFFSET = 1.75;
export const TURN_COS = Math.cos(Math.PI / 6); // route bends sharper than 30° count as turns

// R = road, B = building block, P = park, L1..L6 = landmarks (two adjacent tiles: "L" + digit)
export const CITY_1 = [
  'BBRBBBBRBBBB',
  'BBRBL1BRBPBB',
  'RRRRRRRRRRRR',
  'BBRBBBBRBBRB',
  'PBRBL2BRBBRB',
  'RRRRRRRRRRRB',
  'BBRBBBBRBBRB',
  'BBRBL3BRL4RB',
  'RRRRRRRRRRRR',
  'BBRBBBBRBBBB',
  'BPRBL5BRBL6B',
  'BBRBBBBRBBBB',
];

export const LANDMARKS = { 1: 'hotel', 2: 'mall', 3: 'station', 4: 'stadium', 5: 'palace', 6: 'fountain' };
export const LANDMARK_MODELS = {
  1: 'lm_hotel', 2: 'lm_mall', 3: 'lm_station', 4: 'lm_stadium', 5: 'lm_palace', 6: 'lm_fountain',
};
export const STREET_KEYS = ['street1', 'street2', 'street3', 'street4', 'street5'];

// Compass order N, E, S, W -> bit 0..3.  N=1, E=2, S=4, W=8.
export const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];
export const DIR_VEC = [{ x: 0, z: -1 }, { x: 1, z: 0 }, { x: 0, z: 1 }, { x: -1, z: 0 }];

export const START = { r: 8, c: 2, heading: Math.PI }; // intersection row 8 / col 2, facing north

export const ROAD_CANON = [
  { type: 'road_straight', mask: 0b0101 }, // N | S
  { type: 'road_corner', mask: 0b0110 },   // E | S
  { type: 'road_t', mask: 0b1110 },        // E | S | W
  { type: 'road_cross', mask: 0b1111 },    // N | E | S | W
];

export function inBounds(r, c) {
  return r >= 0 && r < GRID && c >= 0 && c < GRID;
}

// Map string -> 2D cell grid. Each cell: { r, c, kind: 'road'|'building'|'park'|'landmark'|'landmarkPart', ... }
export function parseCity(map = CITY_1) {
  const rows = map.map((line) => line.split(''));
  const cells = [];
  for (let r = 0; r < GRID; r++) {
    cells[r] = [];
    for (let c = 0; c < GRID; c++) {
      const ch = rows[r] ? rows[r][c] : 'B';
      let cell;
      if (ch === 'R') cell = { r, c, ch, kind: 'road' };
      else if (ch === 'B') cell = { r, c, ch, kind: 'building' };
      else if (ch === 'P') cell = { r, c, ch, kind: 'park' };
      else if (ch === 'L') {
        const num = parseInt(rows[r][c + 1], 10) || 1;
        cell = {
          r, c, ch, kind: 'landmark', part: 0, num,
          model: LANDMARK_MODELS[num], destKey: LANDMARKS[num],
        };
      } else if (ch >= '1' && ch <= '9') {
        const num = parseInt(ch, 10);
        cell = {
          r, c, ch, kind: 'landmarkPart', part: 1, num,
          model: LANDMARK_MODELS[num], destKey: LANDMARKS[num], landR: r, landC: c - 1,
        };
      } else cell = { r, c, ch, kind: 'building' };
      cells[r][c] = cell;
    }
  }
  return cells;
}

export function isRoad(cells, r, c) {
  return inBounds(r, c) && cells[r][c].kind === 'road';
}

export function tileCenter(r, c) {
  return { x: (c - 5.5) * TILE, z: (r - 5.5) * TILE };
}

export function worldToTile(x, z) {
  return { r: Math.round(z / TILE + 5.5), c: Math.round(x / TILE + 5.5) };
}

export function roadMask(cells, r, c) {
  let mask = 0;
  for (let d = 0; d < 4; d++) {
    if (isRoad(cells, r + DIRS[d][0], c + DIRS[d][1])) mask |= 1 << d;
  }
  return mask;
}

export function popcount(v) {
  let n = 0;
  let m = v;
  while (m) { n += m & 1; m >>>= 1; }
  return n;
}

// Compass rotation: direction d -> (d + k) % 4.  In Three.js the matching mesh rotation is rotation.y = -k * PI / 2.
export function rotateMask(mask, k) {
  let out = 0;
  for (let d = 0; d < 4; d++) {
    if (mask & (1 << d)) out |= 1 << ((d + k) % 4);
  }
  return out;
}

// Mask -> { type, k } such that rotateMask(canonical, k) === mask.
export function tileForMask(mask) {
  for (const canon of ROAD_CANON) {
    for (let k = 0; k < 4; k++) {
      if (rotateMask(canon.mask, k) === mask) return { type: canon.type, k };
    }
  }
  // Dead ends (single opening, e.g. the two west stubs of CITY_1) look like a straight road opening to the wall.
  if (popcount(mask) <= 1) return { type: 'road_straight', k: (mask & 0b1010) ? 1 : 0 };
  return { type: 'road_cross', k: 0 };
}

export function roadTiles(cells) {
  const out = [];
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      if (cells[r][c].kind === 'road') out.push({ r, c, mask: roadMask(cells, r, c) });
    }
  }
  return out;
}

// Junction tiles (3 or 4 connected road neighbours) get a traffic light.
export function intersections(cells) {
  return roadTiles(cells)
    .filter((t) => popcount(t.mask) >= 3)
    .map((t) => ({ ...t, ...tileCenter(t.r, t.c) }));
}

export function junctionKey(r, c) {
  return `${r},${c}`;
}

// ---------------------------------------------------------------------------
// BFS on the road network
// ---------------------------------------------------------------------------
export function bfsTiles(cells, start) {
  const dist = Array.from({ length: GRID }, () => new Array(GRID).fill(Infinity));
  if (!start || !isRoad(cells, start.r, start.c)) return dist;
  dist[start.r][start.c] = 0;
  const queue = [start];
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    for (let d = 0; d < 4; d++) {
      const nr = cur.r + DIRS[d][0];
      const nc = cur.c + DIRS[d][1];
      if (isRoad(cells, nr, nc) && dist[nr][nc] === Infinity) {
        dist[nr][nc] = dist[cur.r][cur.c] + 1;
        queue.push({ r: nr, c: nc });
      }
    }
  }
  return dist;
}

// Shortest road-tile path (array of {r,c}) including start and goal, or null if unreachable.
export function findPath(cells, start, goal) {
  if (!isRoad(cells, start.r, start.c) || !isRoad(cells, goal.r, goal.c)) return null;
  const prev = new Map();
  const seen = new Set([`${start.r},${start.c}`]);
  const queue = [start];
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    if (cur.r === goal.r && cur.c === goal.c) {
      const path = [];
      let k = `${cur.r},${cur.c}`;
      let node = cur;
      while (node) {
        path.push({ r: node.r, c: node.c });
        const p = prev.get(k);
        node = p ? p.node : null;
        k = p ? p.key : '';
      }
      return path.reverse();
    }
    for (let d = 0; d < 4; d++) {
      const nr = cur.r + DIRS[d][0];
      const nc = cur.c + DIRS[d][1];
      const key = `${nr},${nc}`;
      if (isRoad(cells, nr, nc) && !seen.has(key)) {
        seen.add(key);
        prev.set(key, { node: cur, key: `${cur.r},${cur.c}` });
        queue.push({ r: nr, c: nc });
      }
    }
  }
  return null;
}

export function pathPoints(path) {
  return path.map((t) => tileCenter(t.r, t.c));
}

export function polylineLength(points) {
  let len = 0;
  for (let i = 0; i < points.length - 1; i++) {
    len += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].z - points[i].z);
  }
  return len;
}

export function pathLength(path) {
  return polylineLength(pathPoints(path));
}

// Where should the floating 3D arrow point?
// Projects the car onto the remaining polyline, finds the first turn vertex, else the destination.
// Returns { target: {x,z}, dist, index } — dist is the remaining road distance along the path in metres.
export function nextTurnInfo(carPos, points) {
  const n = points.length;
  if (!n) return null;
  if (n === 1) {
    return {
      target: { x: points[0].x, z: points[0].z },
      dist: Math.hypot(points[0].x - carPos.x, points[0].z - carPos.z),
      index: 0,
    };
  }
  let best = { d2: Infinity, seg: 0, t: 0 };
  for (let i = 0; i < n - 1; i++) {
    const a = points[i], b = points[i + 1];
    const abx = b.x - a.x, abz = b.z - a.z;
    const len2 = abx * abx + abz * abz || 1;
    let t = ((carPos.x - a.x) * abx + (carPos.z - a.z) * abz) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = a.x + abx * t, pz = a.z + abz * t;
    const d2 = (carPos.x - px) ** 2 + (carPos.z - pz) ** 2;
    if (d2 < best.d2 - 1e-9) best = { d2, seg: i, t };
  }
  if (best.seg === n - 2 && best.t >= 0.999) {
    return { target: { x: points[n - 1].x, z: points[n - 1].z }, dist: 0, index: n - 1, seg: n - 1 };
  }
  let turn = n - 1;
  // A turn is a vertex where the route bends by more than ~30° (real streets curve gently between junctions).
  for (let j = best.seg + 1; j <= n - 2; j++) {
    const inx = points[j].x - points[j - 1].x, inz = points[j].z - points[j - 1].z;
    const outx = points[j + 1].x - points[j].x, outz = points[j + 1].z - points[j].z;
    const li = Math.hypot(inx, inz), lo = Math.hypot(outx, outz);
    if (li < 1e-6 || lo < 1e-6) continue;
    if ((inx * outx + inz * outz) / (li * lo) < TURN_COS) { turn = j; break; }
  }
  const target = points[turn];
  let dist = 0;
  let cx = carPos.x, cz = carPos.z;
  for (let i = best.seg; i < turn; i++) {
    dist += Math.hypot(points[i + 1].x - cx, points[i + 1].z - cz);
    cx = points[i + 1].x;
    cz = points[i + 1].z;
  }
  return { target: { x: target.x, z: target.z }, dist, index: turn, seg: best.seg };
}

// Polyline from the car along the route, keeping every bend (curves of a motorway included) and dropping
// only waypoints that lie exactly on a straight line.
function routeAhead(carPos, points, fromIdx) {
  const out = [{ x: carPos.x, z: carPos.z }];
  for (let j = fromIdx; j < points.length; j++) {
    const p = points[j];
    const prev = out[out.length - 1];
    const next = points[j + 1];
    if (next && j < points.length - 1) {
      const ax = p.x - prev.x, az = p.z - prev.z, bx = next.x - p.x, bz = next.z - p.z;
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      if (la < 1e-9) continue;
      if (lb > 1e-9 && Math.abs(ax * bz - az * bx) / (la * lb) < 1e-6 && ax * bx + az * bz > 0) continue; // collinear
    }
    out.push({ x: p.x, z: p.z });
  }
  return out;
}

// Point `dist` metres along a polyline (or its end).
function pointAlong(line, dist) {
  let left = dist;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1], b = line[k];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l >= left && l > 0) return { x: a.x + ((b.x - a.x) * left) / l, z: a.z + ((b.z - a.z) * left) / l };
    left -= l;
  }
  const e = line[line.length - 1];
  return { x: e.x, z: e.z };
}

// Full navigation state for the 3D arrow, HUD distance and minimap route.
// target = next turn (or destination), dist = metres to the turn target, total = remaining metres to the end.
export function navigationInfo(carPos, points) {
  const info = nextTurnInfo(carPos, points);
  if (!info) return null;
  const rest = points.slice(info.index);
  const total = info.dist + (rest.length > 1 ? polylineLength(rest) : 0);
  const remaining = routeAhead(carPos, points, info.seg != null ? info.seg + 1 : info.index);
  return {
    ...info,
    total,
    remaining,
    // where the 3D arrow points: the next turn, or 50 m down the road while that turn is still far away
    ahead: info.dist > 120 ? pointAlong(remaining, 50) : { x: info.target.x, z: info.target.z },
  };
}

// ---------------------------------------------------------------------------
// Collision boxes (every B / P / L tile) + circle-vs-AABB resolution
// ---------------------------------------------------------------------------
export function buildBoxes(cells, half = BUILDING_HALF) {
  const boxes = [];
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const cell = cells[r][c];
      if (cell.kind === 'road') continue;
      const { x, z } = tileCenter(r, c);
      boxes.push({
        minX: x - half, maxX: x + half, minZ: z - half, maxZ: z + half,
        r, c, kind: cell.kind,
      });
    }
  }
  return boxes;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Push the car circle (radius) out of every building AABB, reflecting the normal velocity with `bounce`.
// The city boundary is an invisible wall at +-WORLD_HALF; it is applied first so a clamped car can never be
// left inside an edge building box, and inside-box exits are restricted to faces that stay inside the city.
// Returns the first hit or null.
export function resolveBuildings(car, boxes, radius = CAR_RADIUS, bounce = 0.3) {
  let first = null;
  const lim = WORLD_HALF - radius;
  if (car.x < -lim) {
    car.x = -lim;
    if (car.vx < 0) car.vx *= -bounce;
    if (!first) first = { nx: 1, nz: 0, bound: true };
  } else if (car.x > lim) {
    car.x = lim;
    if (car.vx > 0) car.vx *= -bounce;
    if (!first) first = { nx: -1, nz: 0, bound: true };
  }
  if (car.z < -lim) {
    car.z = -lim;
    if (car.vz < 0) car.vz *= -bounce;
    if (!first) first = { nx: 0, nz: 1, bound: true };
  } else if (car.z > lim) {
    car.z = lim;
    if (car.vz > 0) car.vz *= -bounce;
    if (!first) first = { nx: 0, nz: -1, bound: true };
  }
  // Worst penetration of a circle placed at (x, z) into any box other than `skip`.
  // Used when the centre is buried inside a box: prefer exits that do not land inside a neighbouring box
  // (touching buildings are only 1 m apart, less than the car diameter).
  const overlapDepth = (x, z, skip) => {
    let worst = 0;
    for (let j = 0; j < boxes.length; j++) {
      if (j === skip) continue;
      const o = boxes[j];
      if (x < o.minX - radius || x > o.maxX + radius || z < o.minZ - radius || z > o.maxZ + radius) continue;
      const ox = clamp(x, o.minX, o.maxX);
      const oz = clamp(z, o.minZ, o.maxZ);
      const d = Math.hypot(x - ox, z - oz);
      if (d < radius) worst = Math.max(worst, radius - d);
    }
    return worst;
  };
  for (let pass = 0; pass < 4; pass++) {
    let any = false;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const cx = clamp(car.x, b.minX, b.maxX);
      const cz = clamp(car.z, b.minZ, b.maxZ);
      const dx = car.x - cx;
      const dz = car.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= radius * radius) continue;
      let nx = 0, nz = 0;
      if (d2 > 1e-12) {
        const d = Math.sqrt(d2);
        nx = dx / d;
        nz = dz / d;
        const push = radius - d + 1e-7; // tiny epsilon so float noise cannot leave the circle a hair inside
        car.x += nx * push;
        car.z += nz * push;
      } else {
        // centre is inside the box: leave through a face that stays inside the city and lands in free space
        const exits = [
          { nx: -1, nz: 0, x: b.minX - radius, z: car.z, move: car.x - (b.minX - radius) },
          { nx: 1, nz: 0, x: b.maxX + radius, z: car.z, move: (b.maxX + radius) - car.x },
          { nx: 0, nz: -1, x: car.x, z: b.minZ - radius, move: car.z - (b.minZ - radius) },
          { nx: 0, nz: 1, x: car.x, z: b.maxZ + radius, move: (b.maxZ + radius) - car.z },
        ].filter((c) => Math.abs(c.x) <= lim + 1e-9 && Math.abs(c.z) <= lim + 1e-9);
        for (const c of exits) c.score = c.move + overlapDepth(c.x, c.z, i) * 1000;
        exits.sort((a, c) => a.score - c.score);
        const c = exits[0] || { nx: 1, nz: 0, x: b.maxX + radius, z: car.z };
        nx = c.nx;
        nz = c.nz;
        car.x = c.x;
        car.z = c.z;
      }
      const vn = car.vx * nx + car.vz * nz;
      if (vn < 0) {
        car.vx -= (1 + bounce) * vn * nx;
        car.vz -= (1 + bounce) * vn * nz;
      }
      if (!first) first = { nx, nz, x: cx, z: cz, r: b.r, c: b.c, kind: b.kind };
      any = true;
    }
    if (!any) break;
  }
  // A box exit can land exactly on the boundary; never let the car leave the city.
  const over = (v) => v < -lim - 1e-9 || v > lim + 1e-9;
  if (over(car.x) || over(car.z)) {
    car.x = clamp(car.x, -lim, lim);
    car.z = clamp(car.z, -lim, lim);
    if (!first) first = { nx: 0, nz: 0, bound: true };
  }
  return first;
}

// True when the car circle (nearly) touches any building box — used by tests to prove no penetration.
export function circleHitsBoxes(car, boxes, radius = CAR_RADIUS, eps = 1e-6) {
  for (const b of boxes) {
    const cx = clamp(car.x, b.minX, b.maxX);
    const cz = clamp(car.z, b.minZ, b.maxZ);
    const dx = car.x - cx;
    const dz = car.z - cz;
    if (dx * dx + dz * dz < (radius - eps) * (radius - eps)) return true;
  }
  return false;
}

// Fixed 60 Hz sub-stepping: a large dt is split into steps <= 1/60 s, physics + collisions in every step.
export function advanceCar(car, input, dt, P, boxes, opts = {}) {
  const { radius = CAR_RADIUS, bounce = 0.3, maxStep = 1 / 60 } = opts;
  const hits = [];
  if (!(dt > 0)) return hits;
  const n = Math.max(1, Math.min(360, Math.ceil(dt / maxStep - 1e-9)));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    stepCar(car, input, h, P);
    const hit = resolveBuildings(car, boxes, radius, bounce);
    if (hit) hits.push(hit);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Curb spots, passengers & destinations
// ---------------------------------------------------------------------------
export function curbSpots(cells) {
  const spots = [];
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      if (cells[r][c].kind !== 'road') continue;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][0];
        const nc = c + DIRS[d][1];
        if (!inBounds(nr, nc) || cells[nr][nc].kind === 'road') continue;
        const center = tileCenter(r, c);
        const out = DIR_VEC[d];
        // Kerb side sits along the road that runs perpendicular to the sidewalk normal.
        const along = (d === 0 || d === 2) ? Math.PI / 2 : 0;
        const yaw = along + ((r + c + d) % 2 ? Math.PI : 0);
        const side = cells[nr][nc];
        const landmarkNum = side.kind === 'landmark' ? side.num : (side.kind === 'landmarkPart' ? side.num : null);
        spots.push({
          key: `${r},${c},${d}`,
          r, c, side: d,
          sideR: nr, sideC: nc,
          x: center.x + out.x * CURB_OFFSET,
          z: center.z + out.z * CURB_OFFSET,
          yaw,
          landmarkNum,
          landmark: landmarkNum ? LANDMARKS[landmarkNum] : null,
        });
      }
    }
  }
  return spots;
}

function pickFrom(list, rng) {
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
}

// Pick a waiting passenger (pickup >= 40 m of road from the player) and a destination
// (>= 40 m of road from the pickup, landmark or random street). rng is consumed in a fixed order.
export function choosePassenger(cells, spots, fromTile, rng, opts = {}) {
  const minPickup = opts.minPickup ?? PICKUP_MIN_DIST;
  const minDest = opts.minDest ?? DEST_MIN_DIST;
  const distFromPlayer = bfsTiles(cells, fromTile);
  const pickups = spots.filter((s) => Number.isFinite(distFromPlayer[s.r][s.c])
    && distFromPlayer[s.r][s.c] * TILE >= minPickup);
  const pickup = pickFrom(pickups.length ? pickups : spots, rng);
  const distFromPickup = bfsTiles(cells, { r: pickup.r, c: pickup.c });
  const far = spots.filter((s) => s.key !== pickup.key
    && distFromPickup[s.r][s.c] * TILE >= minDest);
  const farSafe = far.length ? far : spots.filter((s) => s.key !== pickup.key);
  const farLandmarks = farSafe.filter((s) => s.landmark);
  const useLandmark = farLandmarks.length > 0 && rng() < 0.6;
  const dest = pickFrom(useLandmark ? farLandmarks : farSafe, rng);
  const passengerIndex = Math.min(5, Math.floor(rng() * 6));
  const streetKey = STREET_KEYS[Math.min(STREET_KEYS.length - 1, Math.floor(rng() * STREET_KEYS.length))];
  const path = findPath(cells, { r: pickup.r, c: pickup.c }, { r: dest.r, c: dest.c })
    || [{ r: pickup.r, c: pickup.c }, { r: dest.r, c: dest.c }];
  return {
    pickup, dest,
    destKey: dest.landmark || streetKey,
    destKind: dest.landmark ? 'landmark' : 'street',
    passengerIndex,
    path,
    pathPts: pathPoints(path),
    pathMeters: pathLength(path),
    streetKey,
  };
}

// Ring colour before pickup: how far is the passenger's destination?  green close / yellow medium / red far.
export function ringCategory(pathMeters) {
  if (pathMeters < 50) return 'green';
  if (pathMeters < 90) return 'yellow';
  return 'red';
}

export function ringColor(category) {
  if (category === 'green') return '#22c55e';
  if (category === 'yellow') return '#facc15';
  if (category === 'red') return '#ef4444';
  return '#ffb300';
}

// ---------------------------------------------------------------------------
// Traffic lights: 6 s green / 1.5 s yellow / 7.5 s red per axis, opposite axes mirrored
// ---------------------------------------------------------------------------
export const SIGNAL_CYCLE = 15;
export const SIGNAL_GREEN = 6;
export const SIGNAL_YELLOW = 1.5;

export function signalState(time, axis = 'NS') {
  const phase = ((time % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  const t = phase;
  if (axis === 'NS') {
    if (t < SIGNAL_GREEN) return 'green';
    if (t < SIGNAL_GREEN + SIGNAL_YELLOW) return 'yellow';
    return 'red';
  }
  if (t < SIGNAL_GREEN + SIGNAL_YELLOW) return 'red';
  if (t < SIGNAL_CYCLE - SIGNAL_YELLOW) return 'green';
  return 'yellow';
}

export function axisForDir(dir) {
  return dir === 0 || dir === 2 ? 'NS' : 'EW';
}

export function axisForVelocity(vx, vz) {
  return Math.abs(vx) > Math.abs(vz) ? 'EW' : 'NS';
}

// ---------------------------------------------------------------------------
// Camera occlusion (pure 2D helpers on the ground plane, used by the chase camera)
// ---------------------------------------------------------------------------
// Where does the segment A->B first enter the axis-aligned box (grown by `pad`)?
// Returns t in [0, 1] (0 when A is already inside), or null when the segment misses the box.
export function segmentBoxEntry(ax, az, bx, bz, box, pad = 0) {
  const minX = box.minX - pad, maxX = box.maxX + pad, minZ = box.minZ - pad, maxZ = box.maxZ + pad;
  const dx = bx - ax, dz = bz - az;
  let t0 = 0, t1 = 1;
  const slab = (p, d, lo, hi) => {
    if (Math.abs(d) < 1e-12) return p >= lo && p <= hi;
    let a = (lo - p) / d, b = (hi - p) / d;
    if (a > b) { const tmp = a; a = b; b = tmp; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    return t0 <= t1;
  };
  if (!slab(ax, dx, minX, maxX) || !slab(az, dz, minZ, maxZ)) return null;
  return t0;
}

// Fraction (0..1) of the car->camera segment that is free before it enters the first box.
export function cameraClearance(ax, az, bx, bz, boxes, pad = 0) {
  let best = 1;
  for (const b of boxes) {
    const t = segmentBoxEntry(ax, az, bx, bz, b, pad);
    if (t != null && t < best) best = t;
  }
  return best;
}

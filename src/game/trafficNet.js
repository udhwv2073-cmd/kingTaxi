// src/game/trafficNet.js — traffic AI on a street network (pure logic, no three.js).
// Cars drive in the right-hand lane along graph edges, pick a random way at every junction (no U-turns except at
// dead ends), round corners on a smooth curve, follow the car ahead, stop at red lights and brake for the taxi.
import { edgePoint, laneOffset, signalAt, signalRadius } from './roadNet.js';

export const TRAFFIC_ACCEL = 3.2;
export const TRAFFIC_BRAKE = 7;
export const TRAFFIC_FAR = 150;          // cars further than this from the taxi are recycled
export const TRAFFIC_NEAR_MIN = 45;      // ... and respawn in this distance band (out of sight, ahead of the action)
export const TRAFFIC_NEAR_MAX = 120;
export const TRAFFIC_MAX_SPEED = 13;     // m/s cap (~47 km/h)
export const TURN_SPEED = 5.5;
export const FOLLOW_GAP = 6.2;
export const PLAYER_GAP = 5.2;
export const PLAYER_RADIUS = 1.25;

function lanePoint(city, edgeIdx, dir, s) {
  const e = city.edges[edgeIdx];
  const along = dir === 1 ? s : e.len - s;
  const p = edgePoint(e, along);
  const tx = p.tx * dir, tz = p.tz * dir;
  const off = laneOffset(e);
  // right of the travel direction
  return { x: p.x - tz * off, z: p.z + tx * off, tx, tz };
}

function endNode(city, edgeIdx, dir) {
  const e = city.edges[edgeIdx];
  return dir === 1 ? e.b : e.a;
}

function atPortal(city, ni) {
  const p = city.portal, n = city.nodes[ni];
  return !!p && Math.hypot(n.x - p.x, n.z - p.z) < 6;
}

// Choose the next edge out of the node at the end of (edge, dir).
export function chooseNext(city, edgeIdx, dir, rng) {
  const ni = endNode(city, edgeIdx, dir);
  const node = city.nodes[ni];
  const inDir = lanePoint(city, edgeIdx, dir, city.edges[edgeIdx].len);
  const options = [];
  for (const o of node.out) {
    if (o.edge === edgeIdx) continue;
    options.push(o);
  }
  if (!options.length) {
    // dead end: turn around if allowed
    const back = node.out.find((o) => o.edge === edgeIdx);
    return back ? { edge: back.edge, dir: back.dir } : null;
  }
  // mild preference for going straight on
  let best = null;
  for (const o of options) {
    const e = city.edges[o.edge];
    const q = lanePoint(city, o.edge, o.dir, Math.min(2, e.len));
    const straight = inDir.tx * q.tx + inDir.tz * q.tz;
    if (!best || straight > best.straight) best = { o, straight };
  }
  if (best && best.straight > 0.85 && rng() < 0.45) return { edge: best.o.edge, dir: best.o.dir };
  const o = options[Math.min(options.length - 1, Math.floor(rng() * options.length))];
  return { edge: o.edge, dir: o.dir };
}

// Smooth corner between the end of the current edge and the start of the next one.
function makeCurve(city, t) {
  const cur = city.edges[t.edge];
  if (!t.next) { t.curve = null; return; }
  const nxt = city.edges[t.next.edge];
  const blend = Math.max(0.5, Math.min(6, cur.len / 3, nxt.len / 3));
  const p0 = lanePoint(city, t.edge, t.dir, cur.len - blend);
  const p2 = lanePoint(city, t.next.edge, t.next.dir, blend);
  const a = lanePoint(city, t.edge, t.dir, cur.len);
  const b = lanePoint(city, t.next.edge, t.next.dir, 0);
  const c = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const turn = 1 - Math.max(-1, Math.min(1, p0.tx * p2.tx + p0.tz * p2.tz));
  t.curve = { blend, p0, c, p2, turn };
}

function bezier(cv, u) {
  const v = 1 - u;
  return {
    x: v * v * cv.p0.x + 2 * v * u * cv.c.x + u * u * cv.p2.x,
    z: v * v * cv.p0.z + 2 * v * u * cv.c.z + u * u * cv.p2.z,
  };
}

// World pose of a traffic car: { x, z, yaw }.
export function trafficPose(city, t, sOverride) {
  const s = sOverride != null ? sOverride : t.s;
  const len = city.edges[t.edge].len;
  if (t.curve && s > len - t.curve.blend) {
    const u = Math.min(1, (s - (len - t.curve.blend)) / (2 * t.curve.blend));
    return bezier(t.curve, u);
  }
  if (t.prevCurve && s < t.prevCurve.blend) {
    const u = Math.min(1, (t.prevCurve.blend + s) / (2 * t.prevCurve.blend));
    return bezier(t.prevCurve, u);
  }
  const p = lanePoint(city, t.edge, t.dir, s);
  return { x: p.x, z: p.z };
}

export function createTraffic(city, rng) {
  const m = city.meta || {};
  return {
    city, rng, cars: [], time: 0, nextId: 0,
    maxSpeed: m.trafficMax || TRAFFIC_MAX_SPEED,
    far: m.trafficFar || TRAFFIC_FAR,
    nearMin: m.trafficNearMin || TRAFFIC_NEAR_MIN,
    nearMax: m.trafficNearMax || TRAFFIC_NEAR_MAX,
  };
}

function freeAt(state, x, z, ignore) {
  for (const o of state.cars) {
    if (o === ignore) continue;
    if ((o.x - x) ** 2 + (o.z - z) ** 2 < 64) return false;
  }
  return true;
}

// Put car t on a random edge between minD and maxD metres (straight line) from the player.
export function relocate(state, t, player, minD = state.nearMin ?? TRAFFIC_NEAR_MIN, maxD = state.nearMax ?? TRAFFIC_NEAR_MAX) {
  const { city, rng } = state;
  const pool = [];
  for (const e of city.edges) {
    if (e.len < 8 || e.cls === 'service' || e.cls === 'living_street') continue;
    const mid = edgePoint(e, e.len / 2);
    const d = Math.hypot(mid.x - player.x, mid.z - player.z);
    if (d >= minD && d <= maxD) pool.push(e);
  }
  const fallback = city.edges.filter((e) => e.len >= 8);
  const list = pool.length ? pool : fallback;
  for (let tries = 0; tries < 14; tries++) {
    const e = list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
    const dir = e.oneway ? 1 : (rng() < 0.5 ? 1 : -1);
    const s = 2 + rng() * Math.max(0.1, e.len - 4);
    const p = lanePoint(city, e.i, dir, s);
    if (freeAt(state, p.x, p.z, t) || tries === 13) {
      t.edge = e.i;
      t.dir = dir;
      t.s = s;
      t.prevCurve = null;
      t.next = chooseNext(city, e.i, dir, rng);
      makeCurve(city, t);
      t.cur = t.speed * 0.5;
      t.stun = 0;
      t.blocked = 0;
      t.ghost = 0;
      t.x = p.x;
      t.z = p.z;
      t.yaw = Math.atan2(p.tx, p.tz);
      return t;
    }
  }
  return t;
}

// cars: [{ model, colliderR, wheelR }] — returns the created car states (the scene attaches meshes).
export function spawnTraffic(state, specs, player) {
  state.cars.length = 0;
  for (const sp of specs) {
    const t = {
      // motorway traffic cruises at its own pace (80-100% of the cap); in towns everyone follows the limit
      pace: (state.maxSpeed ?? TRAFFIC_MAX_SPEED) > 20 ? 0.8 + state.rng() * 0.2 : 1,
      id: ++state.nextId, model: sp.model, colliderR: sp.colliderR || 1.45, wheelR: sp.wheelR || 0.34,
      edge: 0, dir: 1, s: 0, next: null, curve: null, prevCurve: null,
      speed: 8, cur: 0, stun: 0, blocked: 0, ghost: 0, honkAt: -10, x: 0, z: 0, yaw: 0, moved: 0,
      mesh: sp.mesh || null,
    };
    state.cars.push(t);
    relocate(state, t, player);
  }
  return state.cars;
}

function targetSpeed(state, t) {
  const e = state.city.edges[t.edge];
  // buses and lorries are slower; on the motorway every car keeps its own cruising speed
  const own = (t.model === 'bus' ? 0.75 : 1) * (t.pace || 1);
  return Math.min((state.maxSpeed ?? TRAFFIC_MAX_SPEED) * own, (e.speed / 3.6) * 0.9);
}

// Distance along the current edge where this car must stop (red light / car ahead / taxi).
export function constraint(state, t, sigTime, player) {
  const { city } = state;
  const e = city.edges[t.edge];
  let stopS = Infinity;
  let byCar = false;
  const ni = endNode(city, t.edge, t.dir);
  const node = city.nodes[ni];
  if (node.signal) {
    const end = lanePoint(city, t.edge, t.dir, e.len);
    const st = signalAt(node, sigTime, end.tx, end.tz);
    const line = e.len - signalRadius(node);
    // cars already past the stop line clear the junction
    if (st !== 'green' && t.s <= line + 0.3) stopS = Math.max(0, line);
  }
  const here = trafficPose(city, t);
  const ahead = trafficPose(city, t, t.s + 0.8);
  let fx = ahead.x - here.x, fz = ahead.z - here.z;
  const fl = Math.hypot(fx, fz) || 1;
  fx /= fl; fz /= fl;
  const rx = -fz, rz = fx;
  // a car stuck for a long time (gridlock at a tight corner) ignores other cars for a moment
  const ghost = t.ghost > 0;
  for (const o of state.cars) {
    if (o === t || ghost) continue;
    const dx = o.x - here.x, dz = o.z - here.z;
    const a = dx * fx + dz * fz;
    if (a <= 0.5 || a > 14) continue;
    const lat = Math.abs(dx * rx + dz * rz);
    // oncoming traffic uses the other lane; only a car straight in front of us blocks
    const oncoming = Math.sin(o.yaw) * fx + Math.cos(o.yaw) * fz < -0.5;
    if (oncoming && lat > 1.2) continue;
    if (lat > 2.1) {
      // crossing traffic inside a junction: the car with the lower id has priority (no deadlocks)
      if (lat <= 4 && a <= 7 && o.id < t.id && Math.abs(Math.sin(o.yaw - t.yaw)) > 0.5) {
        const cand = t.s + Math.max(0, a - 4.2);
        if (cand < stopS) { stopS = cand; byCar = true; }
      }
      continue;
    }
    const gap = FOLLOW_GAP + (o.model === 'bus' ? 2.2 : 0);
    const cand = t.s + a - gap;
    if (cand < stopS) { stopS = cand; byCar = true; }
  }
  if (player && Number.isFinite(player.x)) {
    const dx = player.x - here.x, dz = player.z - here.z;
    const a = dx * fx + dz * fz;
    if (a > 0.5 && a <= 14 && Math.abs(dx * rx + dz * rz) <= 2.1) {
      const cand = t.s + a - PLAYER_GAP;
      if (cand < stopS) { stopS = cand; byCar = true; }
    }
  }
  return { stopS, byCar };
}

function advance(state, t, dist) {
  if (!(dist > 0)) return;
  const { city, rng } = state;
  t.s += dist;
  t.moved += dist;
  let guard = 0;
  while (t.s >= city.edges[t.edge].len && guard++ < 6) {
    const over = t.s - city.edges[t.edge].len;
    if (!t.next) { t.s = city.edges[t.edge].len - 0.01; t.cur = 0; break; }
    // at the map's motorway portal cars drive on out of town instead of turning round in the taxi's way
    if (t.next.edge === t.edge && atPortal(city, endNode(city, t.edge, t.dir))) {
      t.s = city.edges[t.edge].len - 0.01; t.leave = true; break;
    }
    t.prevCurve = t.curve;
    t.edge = t.next.edge;
    t.dir = t.next.dir;
    t.s = over;
    t.next = chooseNext(city, t.edge, t.dir, rng);
    makeCurve(city, t);
  }
}

export function stepTraffic(state, dt, sigTime, player, honkCb) {
  const { city } = state;
  if (!state.cars.length || !(dt > 0)) return;
  state.time += dt;
  for (const t of state.cars) {
    const fdx = t.x - player.x, fdz = t.z - player.z;
    const far = state.far ?? TRAFFIC_FAR;
    if (t.leave || fdx * fdx + fdz * fdz > far * far) {
      t.leave = false;
      relocate(state, t, player);
      continue;
    }
    if (t.stun > 0) {
      t.stun -= dt;
      t.cur = Math.max(0, t.cur - TRAFFIC_BRAKE * 2 * dt);
      if (t.cur > 0) advance(state, t, t.cur * dt);
      syncPose(city, t);
      continue;
    }
    const cons = constraint(state, t, sigTime, player);
    let target = targetSpeed(state, t);
    const e = city.edges[t.edge];
    if (t.curve && t.curve.turn > 0.15 && e.len - t.s < 14) target = Math.min(target, TURN_SPEED);
    let allow = Infinity;
    if (cons.stopS < Infinity) {
      const remain = cons.stopS - t.s;
      if (remain <= 0.02) { target = 0; allow = Math.max(0, remain); } else {
        target = Math.min(target, Math.sqrt(2 * 8.5 * remain));
        allow = remain;
      }
    }
    if (t.cur < target) t.cur = Math.min(target, t.cur + TRAFFIC_ACCEL * dt);
    else if (t.cur > target) t.cur = Math.max(target, t.cur - TRAFFIC_BRAKE * 1.6 * dt);
    if (t.cur < 0.02) t.cur = 0;
    advance(state, t, Math.min(t.cur * dt, allow));
    if (t.ghost > 0) t.ghost -= dt;
    if (cons.byCar && t.cur < 0.35) {
      t.blocked += dt;
      if (t.blocked > 8) { t.ghost = 2; t.blocked = 0; }
      if (t.blocked > 1.6 && state.time - t.honkAt > 3.2) {
        t.honkAt = state.time;
        if (honkCb) honkCb(t);
      }
    } else t.blocked = 0;
    syncPose(city, t);
  }
}

function syncPose(city, t) {
  const p = trafficPose(city, t);
  const q = trafficPose(city, t, t.s + 0.7);
  if (Math.abs(q.x - p.x) + Math.abs(q.z - p.z) > 1e-4) t.yaw = Math.atan2(q.x - p.x, q.z - p.z);
  t.x = p.x;
  t.z = p.z;
}

// Player (circle) vs traffic (circles). Pushes the taxi out and reports who drove into whom.
export function collidePlayer(state, car, pr = PLAYER_RADIUS) {
  let hit = null;
  for (const t of state.cars) {
    const dx = car.x - t.x, dz = car.z - t.z;
    const d = Math.hypot(dx, dz);
    const minD = pr + t.colliderR;
    if (d >= minD || d < 1e-6) continue;
    const nx = dx / d, nz = dz / d;
    const overlap = minD - d;
    car.x += nx * overlap;
    car.z += nz * overlap;
    const fx = Math.sin(t.yaw), fz = Math.cos(t.yaw);
    const playerInto = -(car.vx * nx + car.vz * nz);
    const trafficInto = (fx * nx + fz * nz) * t.cur;
    const atFault = !(trafficInto > 1 && trafficInto > playerInto);
    const rvx = car.vx - fx * t.cur, rvz = car.vz - fz * t.cur;
    const vn = rvx * nx + rvz * nz;
    if (vn < 0) {
      car.vx -= 1.3 * vn * nx;
      car.vz -= 1.3 * vn * nz;
    }
    t.stun = Math.max(t.stun, 1.1);
    t.blocked = 0;
    if (!hit || overlap > hit.overlap) {
      hit = { nx, nz, overlap, atFault, speed: Math.max(0, -vn), x: car.x - nx * overlap * 0.5, z: car.z - nz * overlap * 0.5, id: t.id };
    }
  }
  return hit;
}

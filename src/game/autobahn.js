// src/game/autobahn.js — the motorways between cities, generated as street networks for the same engine
// (roadNet.buildCity), so routing, traffic, collisions, fuel and speed cameras work on them unchanged.
//
// Real distances are long (Weimar -> Berlin is ~280 km), so a link is a compressed ~13 km drive (5-8 minutes)
// whose blue signs still count down the real kilometres. End 'a' connects to link.a's city portal, end 'b'
// to link.b's. Coordinates: x east, z south; the road runs from end a (south, +z) to end b (north, -z).
import { buildCity, edgePoint } from './roadNet.js';
import { mulberry32, hashString } from './taxiLogic.js';

export const AUTOBAHN_PREFIX = 'autobahn:';
export const AUTOBAHN_LENGTH = 13000;     // metres of centreline between the two ends
export const CARRIAGEWAY = 11;            // three lanes
export const MEDIAN = 4;                  // between the two carriageways
export const NO_LIMIT = 999;              // "freie Fahrt": no speed limit (km/h)
export const END_ZONE = 40;               // metres from an end where the taxi leaves the motorway
export const AUTOBAHN_CAR_MAX = 46;       // m/s (~165 km/h) top speed of the taxi on the motorway

// The motorway network. `via` are the exits signed on the way (not drivable yet), `at` = fraction of the link.
export const AUTOBAHN_LINKS = [
  {
    id: 'weimar-berlin', a: 'weimar', b: 'berlin', km: 280, road: 'A9',
    roads: { a: 'A4', b: 'A100' }, // the motorway signed at each city's entrance
    via: [{ name: 'Leipzig', at: 0.38 }, { name: 'Dessau', at: 0.55 }, { name: 'Potsdam', at: 0.86 }],
    // speed sections along the link: [from, to, km/h]; everything else has no limit
    limits: [[0, 0.12, 120], [0.47, 0.58, 120], [0.9, 1, 120]],
    rest: { ab: 0.33, ba: 0.64, name: 'Rastplatz Fläming' },
  },
];

export function autobahnId(link) {
  return `${AUTOBAHN_PREFIX}${link.id}`;
}

export function isAutobahnId(id) {
  return typeof id === 'string' && id.startsWith(AUTOBAHN_PREFIX);
}

export function linkById(id) {
  const key = isAutobahnId(id) ? id.slice(AUTOBAHN_PREFIX.length) : id;
  return AUTOBAHN_LINKS.find((l) => l.id === key) || null;
}

// Links that start or end in a city (each city has one motorway portal for now).
export function linksFrom(cityId) {
  return AUTOBAHN_LINKS.filter((l) => l.a === cityId || l.b === cityId);
}

export function otherEnd(link, cityId) {
  return link.a === cityId ? link.b : link.a;
}

export function endFor(link, cityId) {
  return link.a === cityId ? 'a' : 'b';
}

// Smooth, deterministic centreline: gentle long curves, like a real Autobahn.
function centreline(link, step = 40) {
  const r = mulberry32(hashString(link.id));
  const ph1 = r() * 6.28, ph2 = r() * 6.28, ph3 = r() * 6.28;
  const n = Math.round(AUTOBAHN_LENGTH / step);
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    // fade the sway in and out so both ends point straight north
    const env = Math.sin(Math.PI * u);
    const x = env * (520 * Math.sin(2 * Math.PI * 1.15 * u + ph1) + 180 * Math.sin(2 * Math.PI * 2.7 * u + ph2) + 60 * Math.sin(2 * Math.PI * 5.3 * u + ph3));
    pts.push({ x, z: AUTOBAHN_LENGTH / 2 - u * AUTOBAHN_LENGTH, u });
  }
  // tangent / right vector (right of travel a -> b)
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    pts[i].tx = (b.x - a.x) / l;
    pts[i].tz = (b.z - a.z) / l;
    pts[i].rx = -pts[i].tz;
    pts[i].rz = pts[i].tx;
  }
  return pts;
}

const off = (p, d) => ({ x: p.x + p.rx * d, z: p.z + p.rz * d });

export function limitAt(link, u) {
  for (const [a, b, v] of link.limits || []) if (u >= a && u < b) return v;
  return NO_LIMIT;
}

// Street-network data for buildCity (see roadNet.buildCity for the format).
export function autobahnData(link) {
  const C = centreline(link);
  const n = C.length - 1;
  const lane = MEDIAN / 2 + CARRIAGEWAY / 2;    // centreline -> carriageway centre
  const idx = (u) => Math.max(0, Math.min(n, Math.round(u * n)));
  const nodes = [];
  const edges = [];
  const node = (p) => { nodes.push({ x: p.x, z: p.z, signal: false }); return nodes.length - 1; };
  const width = CARRIAGEWAY / 0.8; // buildCity narrows one-way roads by 0.8

  // split points (speed sections, rest areas) for one carriageway direction
  const restRun = 420 / AUTOBAHN_LENGTH; // rest area length as a fraction
  function carriageway(dir) {
    // dir 'ab' travels a -> b on the right (+r) side; 'ba' travels b -> a on the -r side
    const side = dir === 'ab' ? 1 : -1;
    const restU = link.rest[dir];
    const cuts = new Set([0, 1, restU, restU + (dir === 'ab' ? restRun : -restRun)]);
    for (const [a, b] of link.limits || []) { cuts.add(a); cuts.add(b); }
    let us = [...cuts].filter((u) => u >= 0 && u <= 1).sort((p, q) => p - q);
    if (dir === 'ba') us = us.reverse();
    const ids = us.map((u) => node(off(C[idx(u)], side * lane)));
    const restFrom = dir === 'ab' ? restU : restU;
    const restTo = dir === 'ab' ? restU + restRun : restU - restRun;
    for (let k = 0; k + 1 < us.length; k++) {
      const u0 = us[k], u1 = us[k + 1];
      const i0 = idx(u0), i1 = idx(u1);
      const mid = [];
      const stepI = i1 > i0 ? 1 : -1;
      for (let i = i0 + stepI; i !== i1; i += stepI) mid.push(off(C[i], side * lane));
      const uMid = (u0 + u1) / 2;
      edges.push({
        a: ids[k], b: ids[k + 1], cls: 'motorway', oneway: true, width,
        speed: limitAt(link, uMid), name: link.road, mid,
      });
      // the rest area loop leaves at restFrom and rejoins at restTo
      if (Math.abs(u0 - restFrom) < 1e-9 && Math.abs(u1 - restTo) < 1e-9) {
        const loop = [];
        const steps = Math.abs(i1 - i0);
        for (let q = 1; q < steps; q++) {
          const i = i0 + stepI * q;
          const t = q / steps;
          // ease out to 34 m beside the carriageway, along it, and back in
          const outT = Math.min(1, Math.min(t, 1 - t) / 0.25);
          const ease = outT * outT * (3 - 2 * outT);
          loop.push(off(C[i], side * (lane + ease * 34)));
        }
        edges.push({ a: ids[k], b: ids[k + 1], cls: 'service', oneway: true, width: 9, speed: 30, name: link.rest.name, mid: loop, rest: dir });
      }
    }
    return { first: ids[0], last: ids[ids.length - 1], side, restFrom, restTo };
  }
  const ab = carriageway('ab');
  const ba = carriageway('ba');

  // turning loops beyond both ends (traffic turns around there, out of sight of the player who has left)
  function uturn(fromNode, toNode, endP, outward) {
    const mid = [];
    for (let k = 1; k < 12; k++) {
      const t = k / 12;
      const ang = Math.PI * t;
      const along = Math.sin(ang) * 60;
      const across = Math.cos(ang) * lane;
      mid.push({ x: endP.x + outward.x * along + endP.rx * across * (fromNode === ab.last ? 1 : -1), z: endP.z + outward.z * along + endP.rz * across * (fromNode === ab.last ? 1 : -1) });
    }
    edges.push({ a: fromNode, b: toNode, cls: 'motorway', oneway: true, width, speed: 60, name: link.road, mid, turn: true });
  }
  const A = C[0], B = C[n];
  uturn(ab.last, ba.first, B, { x: B.tx, z: B.tz });
  uturn(ba.last, ab.first, A, { x: -A.tx, z: -A.tz });

  // crash barriers: thin, low "buildings" along both outer edges and the median (gaps at the rest areas)
  const buildings = [];
  const barrierOff = CARRIAGEWAY / 2 + 1.3;
  function barrier(offset, uFrom, uTo, gaps = []) {
    const piece = 3; // centreline samples per barrier polygon (~120 m)
    let i = idx(uFrom);
    const end = idx(uTo);
    while (i < end) {
      const j = Math.min(end, i + piece);
      const uA = i / n, uB = j / n;
      if (!gaps.some(([g0, g1]) => uB > g0 && uA < g1)) {
        const left = [], right = [];
        for (let k = i; k <= j; k++) {
          left.push(off(C[k], offset - 0.15));
          right.push(off(C[k], offset + 0.15));
        }
        buildings.push({ h: 0.9, kind: 'barrier', pts: [...left, ...right.reverse()] });
      }
      i = j;
    }
  }
  const endGap = 150 / AUTOBAHN_LENGTH;
  const restGap = (r, dir) => [Math.min(r, dir === 'ab' ? r + restRun : r - restRun) - 0.002, Math.max(r, dir === 'ab' ? r + restRun : r - restRun) + 0.002];
  barrier(lane + barrierOff, endGap, 1 - endGap, [restGap(link.rest.ab, 'ab')]);
  barrier(-(lane + barrierOff), endGap, 1 - endGap, [restGap(link.rest.ba, 'ba')]);
  barrier(0, endGap, 1 - endGap);

  // fuel stations at both rest areas
  const fuel = ['ab', 'ba'].map((dir) => {
    const r = link.rest[dir];
    const p = C[idx(r + (dir === 'ab' ? restRun / 2 : -restRun / 2))];
    return { ...off(p, (dir === 'ab' ? 1 : -1) * (lane + 34 + 9)), name: link.rest.name };
  });

  // blue direction signs: real kilometres left, counted down along the compressed road
  const signs = [];
  for (const dir of ['ab', 'ba']) {
    const side = dir === 'ab' ? 1 : -1;
    const target = dir === 'ab' ? link.b : link.a;
    for (let q = 1; q <= 8; q++) {
      const uTravel = q / 9;                       // how far along this direction
      const u = dir === 'ab' ? uTravel : 1 - uTravel;
      const p = C[idx(u)];
      const left = Math.round(link.km * (1 - uTravel));
      const exits = link.via
        .map((v) => ({ name: v.name, km: Math.round(link.km * ((dir === 'ab' ? v.at : 1 - v.at) - uTravel)) }))
        .filter((v) => v.km > 0)
        .slice(0, 1);
      const pos = off(p, side * (lane + barrierOff + 2.5));
      signs.push({
        x: pos.x, z: pos.z,
        yaw: Math.atan2(p.tx * side, p.tz * side) + Math.PI, // facing the oncoming taxi
        target, km: left, exits, dir,
      });
    }
  }

  return {
    id: autobahnId(link),
    name: link.road,
    half: AUTOBAHN_LENGTH / 2 + 400,
    nodes,
    edges,
    buildings,
    parks: [],
    water: [],
    fuel,
    places: [],
    start: { x: off(A, lane).x, z: off(A, lane).z },
    ends: {
      a: { x: A.x, z: A.z, ox: -A.tx, oz: -A.tz, rx: A.rx, rz: A.rz },
      b: { x: B.x, z: B.z, ox: B.tx, oz: B.tz, rx: B.rx, rz: B.rz },
    },
    signs,
  };
}

const cache = new Map();

// Build (once) the runtime city of a motorway link.
export function buildAutobahn(link) {
  if (cache.has(link.id)) return cache.get(link.id);
  const data = autobahnData(link);
  const city = buildCity(data, {
    kind: 'autobahn',
    cameras: 0,
    meta: {
      link: link.id, realKm: link.km, carMaxSpeed: AUTOBAHN_CAR_MAX,
      trafficMax: 33, trafficFar: 700, trafficNearMin: 220, trafficNearMax: 600,
      fog: [150, 520],
    },
  });
  city.ends = data.ends;
  city.signs = data.signs;
  city.link = link;
  // speed cameras in the 120 sections, one per section and direction
  city.cameras = [];
  for (const e of city.edges) {
    if (e.cls !== 'motorway' || e.speed >= NO_LIMIT || e.len < 400 || e.speed < 100) continue;
    const p = edgePoint(e, e.len * 0.6);
    city.cameras.push({ i: city.cameras.length, edge: e.i, x: p.x, z: p.z, limit: e.speed, rx: p.rx, rz: p.rz, width: e.width });
  }
  cache.set(link.id, city);
  return city;
}

// Where the taxi joins the motorway from a city: the carriageway leaving that end, facing along it.
export function autobahnEntry(city, end) {
  const e = city.edges.find((x) => !x.turn && x.cls === 'motorway' && city.nodes[x.a] && sameEnd(city, x, end));
  const p = edgePoint(e, 30);
  return { x: p.x, z: p.z, heading: Math.atan2(p.tx, p.tz), edge: e.i };
}

function sameEnd(city, e, end) {
  const n = city.nodes[e.a];
  const E = city.ends[end];
  return Math.hypot(n.x - E.x, n.z - E.z) < MEDIAN + CARRIAGEWAY + 1;
}

// Which end (if any) the taxi is driving off: within END_ZONE of it and moving outwards.
export function leavingEnd(city, car) {
  if (!city.ends) return null;
  for (const end of ['a', 'b']) {
    const E = city.ends[end];
    const dx = car.x - E.x, dz = car.z - E.z;
    if (Math.hypot(dx, dz) > END_ZONE) continue;
    const out = dx * E.ox + dz * E.oz;
    const vOut = car.vx * E.ox + car.vz * E.oz;
    if (out > -END_ZONE * 0.6 && vOut > 1) return end;
  }
  return null;
}

// Real kilometres left to the city at the end of the current direction (for the HUD).
export function kmLeft(city, car, towards) {
  const link = city.link;
  if (!link) return null;
  const E = city.ends[towards];
  const along = Math.max(0, Math.min(1, Math.abs(car.z - E.z) / AUTOBAHN_LENGTH));
  return Math.round(link.km * along);
}

// City names as written on German motorway signs.
export const SIGN_NAMES = { weimar: 'Weimar', berlin: 'Berlin', hamburg: 'Hamburg', muenchen: 'München', koeln: 'Köln', frankfurt: 'Frankfurt' };

// What the blue entrance sign at a city's motorway portal says.
export function portalSign(cityId) {
  const links = linksFrom(cityId);
  if (!links.length) return null;
  return {
    road: (links[0].roads && links[0].roads[endFor(links[0], cityId)]) || links[0].road,
    lines: [...links.map((l) => SIGN_NAMES[otherEnd(l, cityId)] || otherEnd(l, cityId)), 'Autobahn'],
  };
}

// Autobahn tests: the generated motorway between cities, city portals, travelling between maps and
// long-distance passengers at a fixed price. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AUTOBAHN_LINKS, AUTOBAHN_LENGTH, NO_LIMIT, autobahnData, buildAutobahn, autobahnEntry, leavingEnd, kmLeft,
  linksFrom, portalSign, autobahnId,
} from '../src/game/autobahn.js';
import { findRoute, circleHitsWalls, edgePoint, laneOffset, nearestEdge, speedLimitAt, CAR_RADIUS } from '../src/game/roadNet.js';
import { createTraffic, spawnTraffic, stepTraffic } from '../src/game/trafficNet.js';
import { carParams, intercityFare, mulberry32, CAR, createCar, stepCar } from '../src/game/taxiLogic.js';
import { loadCity, clearCityCache, CITY_LANDMARKS } from '../src/game/cityCatalog.js';
import {
  createGame, startDay, stepPlaying, arriveCity, makeHud, detectTravel, landmarkSpot,
} from '../src/game/taxiSession.js';
import { buildCityMeshes } from '../src/game/cityMesh.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fetchImpl = async (url) => ({ ok: true, json: async () => JSON.parse(fs.readFileSync(path.join(ROOT, 'public', url))) });
const LINK = AUTOBAHN_LINKS[0];
const motorway = () => buildAutobahn(LINK);
const t = (key, vars) => (vars ? `${key}${JSON.stringify(vars)}` : key);

function endPoint(city, end, back = 30) {
  // on the carriageway that leads to `end`, `back` metres before it, driving towards it
  const E = city.ends[end];
  const side = end === 'b' ? 1 : -1;
  return { x: E.x - E.ox * back + E.rx * side * 7.5, z: E.z - E.oz * back + E.rz * side * 7.5, heading: Math.atan2(E.ox, E.oz) };
}

test('the motorway is deterministic, about 13 km each way and has both directions end to end', () => {
  assert.deepEqual(autobahnData(LINK), autobahnData(LINK));
  const c = motorway();
  assert.equal(c.kind, 'autobahn');
  assert.equal(c.id, autobahnId(LINK));
  for (const [from, to] of [['a', 'b'], ['b', 'a']]) {
    const start = autobahnEntry(c, from);
    const goal = endPoint(c, to);
    const r = findRoute(c, start, goal);
    assert.ok(r, `${from} -> ${to}`);
    assert.ok(r.meters > AUTOBAHN_LENGTH * 0.95 && r.meters < AUTOBAHN_LENGTH * 1.15, `length ${r.meters}`);
    // 5-8 minutes at a realistic mix of 120 sections and free driving (~38 m/s average)
    const minutes = r.meters / 38 / 60;
    assert.ok(minutes >= 5 && minutes <= 8, `${minutes.toFixed(1)} min`);
  }
});

test('the motorway: rest areas with fuel, cameras only in 120 sections, barriers clear of the lanes', () => {
  const c = motorway();
  assert.equal(c.fuel.length, 2);
  for (const end of ['a', 'b']) {
    const start = autobahnEntry(c, end);
    const reachable = c.fuel.filter((f) => findRoute(c, start, f));
    assert.ok(reachable.length >= 1, `fuel reachable from end ${end}`);
  }
  assert.ok(c.cameras.length >= 2);
  for (const cam of c.cameras) assert.ok(cam.limit < NO_LIMIT && cam.limit >= 100, `camera limit ${cam.limit}`);
  assert.ok(c.edges.some((e) => e.speed === NO_LIMIT), 'sections without a speed limit');
  // every lane of every carriageway is drivable (no barrier inside it)
  for (const e of c.edges) {
    if (e.cls !== 'motorway' || e.turn) continue;
    for (let s = 5; s < e.len - 5; s += 25) {
      const p = edgePoint(e, s);
      for (const lane of [-3.6, 0, 3.6]) {
        assert.ok(!circleHitsWalls(c, p.x + p.rx * lane, p.z + p.rz * lane, CAR_RADIUS), `edge ${e.i} s ${s} lane ${lane}`);
      }
    }
  }
  assert.equal(c.signs.length, 16);
  assert.ok(c.signs.every((s) => s.km > 0 && s.km < LINK.km));
});

test('the motorway meshes build (barriers, markings, signs) without a DOM', () => {
  const { group, props, dispose } = buildCityMeshes(motorway(), { lowPower: true, cityName: (id) => id });
  const names = new Set();
  group.traverse((m) => { if (m.isMesh) names.add(m.name); });
  for (const n of ['roads', 'markings', 'buildings']) assert.ok(names.has(n), n);
  assert.ok(!props.has('street_lamp'), 'no street lamps in open country');
  dispose();
});

test('leaving the motorway: only when driving out of an end', () => {
  const c = motorway();
  const p = endPoint(c, 'b', 10);
  const E = c.ends.b;
  assert.equal(leavingEnd(c, { x: p.x, z: p.z, vx: E.ox * 20, vz: E.oz * 20 }), 'b');
  assert.equal(leavingEnd(c, { x: p.x, z: p.z, vx: -E.ox * 20, vz: -E.oz * 20 }), null, 'driving back in');
  const mid = autobahnEntry(c, 'a');
  assert.equal(leavingEnd(c, { x: mid.x, z: mid.z - 3000, vx: 0, vz: -30 }), null);
  assert.equal(kmLeft(c, { x: 0, z: c.ends.b.z }, 'b'), 0);
  assert.equal(kmLeft(c, { x: 0, z: c.ends.a.z }, 'b'), LINK.km);
});

test('every city with a motorway link has a portal on a main road reachable from the whole town', async () => {
  for (const id of new Set(AUTOBAHN_LINKS.flatMap((l) => [l.a, l.b]))) {
    const c = await loadCity(id, { fetchImpl });
    assert.ok(c.portal, `${id} portal`);
    const near = nearestEdge(c, c.portal.x, c.portal.z, 3);
    assert.ok(near, `${id} portal on a road`);
    assert.ok(!c.edges[near.edge].oneway, 'two-way road');
    assert.ok(findRoute(c, c.start, { x: c.portal.x - c.portal.hx * 6, z: c.portal.z - c.portal.hz * 6 }), `${id}: route to the portal`);
    assert.ok(portalSign(id).lines.length >= 2);
    assert.ok(linksFrom(id).length >= 1);
    for (const name of CITY_LANDMARKS[id]) assert.ok(landmarkSpot(c, name), `${id}: ${name}`);
  }
  clearCityCache();
});

test('car physics: higher top speed on the motorway, upgrades still count', () => {
  assert.equal(carParams({}).maxSpeed, CAR.maxSpeed);
  assert.equal(carParams({}, { maxSpeed: 46 }).maxSpeed, 46);
  assert.ok(carParams({ engine: 2 }, { maxSpeed: 46 }).maxSpeed > 46);
  // the drag must not cap the motorway top speed below the limit (city cars keep their old feel)
  for (const [maxSpeed, want] of [[CAR.maxSpeed, CAR.maxSpeed], [46, 46]]) {
    const P = carParams({}, { maxSpeed });
    const car = createCar(0, 0, 0, 0);
    for (let i = 0; i < 60 * 40; i++) stepCar(car, { gas: 1, brake: 0, steer: 0 }, 1 / 60, P);
    assert.ok(Math.abs(car.speed - want) < 0.5, `top speed ${car.speed.toFixed(1)} of ${want}`);
  }
  assert.equal(carParams({}).drag, CAR.drag, 'unchanged in town');
  assert.equal(intercityFare(280), 120);
  assert.equal(intercityFare(0) % 5, 0);
});

test('motorway traffic keeps right, drives faster than in town and stays on the road', () => {
  const c = motorway();
  const st = createTraffic(c, mulberry32(4));
  const start = autobahnEntry(c, 'a');
  const player = { x: start.x, z: start.z - 300, vx: 0, vz: 0 };
  spawnTraffic(st, Array.from({ length: 6 }, (_, i) => ({ model: i % 3 === 0 ? 'bus' : 'car' })), player);
  for (let f = 0; f < 30 * 20; f++) stepTraffic(st, 1 / 30, f / 30, player);
  for (const car of st.cars) {
    assert.ok(Number.isFinite(car.x) && nearestEdge(c, car.x, car.z, 8), 'on the motorway');
    assert.ok(car.cur > 13 || car.stun > 0 || car.blocked > 0, `cruising ${car.cur.toFixed(1)} m/s`);
  }
  const e = c.edges.find((x) => x.cls === 'motorway' && !x.turn);
  assert.ok(laneOffset(e) > 3, 'right-hand lane');
});

test('an intercity ride: Weimar -> A9 -> Berlin at a fixed price', async () => {
  const weimar = await loadCity('weimar', { fetchImpl });
  const g = createGame({ city: weimar, rng: mulberry32(9) });
  g.intercityChance = 1;
  startDay(g, { city: weimar });
  const offer = g.offer;
  assert.equal(offer.destKind, 'intercity');
  assert.equal(offer.intercity.to, 'berlin');
  assert.equal(offer.fixed, intercityFare(LINK.km));
  assert.match(makeHud(g, t).offer.dest, /taxi\.cities\.berlin\.name/);

  // board
  Object.assign(g.car, { x: offer.pickup.x, z: offer.pickup.z, vx: 0, vz: 0, speed: 0 });
  for (let i = 0; i < 60; i++) stepPlaying(g, 1 / 60);
  const trip = g.day.trip;
  assert.ok(trip && trip.intercity && trip.stage === 'out');
  assert.equal(trip.meter, offer.fixed, 'no taximeter: fixed price');
  assert.ok(g.nav && g.nav.total > 0, 'navigating to the motorway');

  // drive out of town through the portal
  const p = weimar.portal;
  Object.assign(g.car, { x: p.x - p.hx * 8, z: p.z - p.hz * 8, heading: Math.atan2(p.hx, p.hz), vx: p.hx * 8, vz: p.hz * 8, speed: 8 });
  for (let i = 0; i < 30 && !g.travel; i++) stepPlaying(g, 1 / 60);
  assert.deepEqual({ to: g.travel.to, end: g.travel.end }, { to: autobahnId(LINK), end: 'a' });
  const frozen = { x: g.car.x, z: g.car.z };
  stepPlaying(g, 1 / 60);
  assert.deepEqual({ x: g.car.x, z: g.car.z }, frozen, 'paused while the next map loads');

  // on the motorway
  arriveCity(g, await loadCity(g.travel.to));
  assert.equal(g.city.kind, 'autobahn');
  assert.equal(g.params.maxSpeed, 46);
  assert.equal(trip.stage, 'autobahn');
  assert.ok(!circleHitsWalls(g.city, g.car.x, g.car.z, CAR_RADIUS));
  assert.equal(speedLimitAt(g.city, g.car.x, g.car.z), 120);
  const hud = makeHud(g, t);
  assert.deepEqual({ road: hud.autobahn.road, to: hud.autobahn.to }, { road: 'A9', to: 'berlin' });
  assert.ok(g.nav.total > AUTOBAHN_LENGTH * 0.9, 'navigating to the Berlin end');
  g.keys.add('KeyW');
  for (let i = 0; i < 600; i++) { steerAlongRoute(g); stepPlaying(g, 1 / 60); }
  g.keys.clear();
  assert.equal(g.day.collisions, 0);
  assert.ok(g.car.speed * 3.6 > 90, `accelerates past town speeds (${(g.car.speed * 3.6).toFixed(0)} km/h)`);
  assert.ok(g.day.autobahnMeters > 200);

  // off at the Berlin end
  const b = endPoint(g.city, 'b');
  const E = g.city.ends.b;
  Object.assign(g.car, { x: b.x, z: b.z, heading: b.heading, vx: E.ox * 30, vz: E.oz * 30, speed: 30 });
  for (let i = 0; i < 60 && !g.travel; i++) stepPlaying(g, 1 / 60);
  assert.equal(g.travel.to, 'berlin');
  const berlin = await loadCity('berlin', { fetchImpl });
  arriveCity(g, berlin);
  assert.equal(g.params.maxSpeed, CAR.maxSpeed, 'town speed again');
  assert.equal(trip.stage, 'final');
  assert.ok(Math.hypot(g.car.x - berlin.portal.x, g.car.z - berlin.portal.z) < 60, 'arrives at the motorway portal');
  assert.ok(trip.dest.place || trip.dest.street);

  // deliver at the landmark
  Object.assign(g.car, { x: trip.dest.x, z: trip.dest.z, vx: 0, vz: 0, speed: 0 });
  stepPlaying(g, 1 / 60);
  assert.equal(g.day.deliveries, 1);
  assert.equal(g.day.intercity, 1);
  assert.ok(g.day.fares === intercityFare(LINK.km));
  assert.equal(g.homeCity, 'berlin');
  clearCityCache();
});

test('a passenger for this town keeps the taxi off the motorway', async () => {
  const weimar = await loadCity('weimar', { fetchImpl });
  const g = createGame({ city: weimar, rng: mulberry32(2) });
  g.intercityChance = 0;
  startDay(g, { city: weimar });
  const offer = g.offer;
  assert.notEqual(offer.destKind, 'intercity');
  Object.assign(g.car, { x: offer.pickup.x, z: offer.pickup.z, vx: 0, vz: 0, speed: 0 });
  for (let i = 0; i < 60; i++) stepPlaying(g, 1 / 60);
  assert.ok(g.day.trip);
  const p = weimar.portal;
  Object.assign(g.car, { x: p.x - p.hx * 8, z: p.z - p.hz * 8, vx: p.hx * 8, vz: p.hz * 8 });
  assert.equal(detectTravel(g), null);
  assert.ok(g.toasts.some((x) => x.key === 'taxi.travel.stayInTown'));
  // without a passenger the driver may go
  g.day.trip = null;
  assert.equal(detectTravel(g).to, autobahnId(LINK));
  clearCityCache();
});

// a minimal driver: steer towards the navigation's look-ahead point (the motorway bends)
function steerAlongRoute(g) {
  const t = g.nav.ahead || g.nav.target;
  let d = Math.atan2(t.x - g.car.x, t.z - g.car.z) - g.car.heading;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  g.keys.delete('KeyA'); g.keys.delete('KeyD');
  if (d > 0.02) g.keys.add('KeyA'); else if (d < -0.02) g.keys.add('KeyD');
}

test('town traffic drives out through the portal instead of turning round in it', async () => {
  for (const id of ['weimar', 'berlin']) {
    const c = await loadCity(id, { fetchImpl });
    const p = c.portal;
    const ei = c.edges.findIndex((e) => [e.pts[0], e.pts[e.pts.length - 1]].some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 6));
    assert.ok(ei >= 0, `${id}: an edge ends at the portal`);
    const e = c.edges[ei];
    const dir = Math.hypot(e.pts[e.pts.length - 1].x - p.x, e.pts[e.pts.length - 1].z - p.z) < 6 ? 1 : -1;
    const player = { x: p.x - p.hx * 60, z: p.z - p.hz * 60, vx: 0, vz: 0 };
    const st = createTraffic(c, mulberry32(2));
    const [t] = spawnTraffic(st, [{ model: 'car' }], player);
    Object.assign(t, { edge: ei, dir, s: Math.max(0, e.len - 6), speed: 8, cur: 8, next: { edge: ei, dir: -dir }, curve: null });
    let uturned = false;
    for (let f = 0; f < 60 * 3; f++) {
      stepTraffic(st, 1 / 60, f / 60, player);
      if (t.edge === ei && t.dir === -dir) uturned = true;
    }
    const left = !uturned;
    assert.ok(left, `${id}: the car left the map instead of U-turning at the portal`);
  }
});

// Simulator tests: the street engine (roadNet), the training town, graph traffic, the euro economy,
// the city catalog and the OpenStreetMap bake tool. Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildCity, decodeCityData, findRoute, collideCity, insideBuilding, circleHitsWalls, edgePoint,
  nearestEdge, speedLimitAt, signalViolation, signalAt, signalRadius, cameraPassed, choosePassengerOn,
  nearestFuel, cityCameraClearance, pointInPolygon, routeSeconds, CAR_RADIUS,
} from '../src/game/roadNet.js';
import { trainingCity, gridToCityData, TRAINING_ID } from '../src/game/gridCity.js';
import { createTraffic, spawnTraffic, stepTraffic, collidePlayer } from '../src/game/trafficNet.js';
import {
  createCar, mulberry32, METER_BASE, METER_PER_KM, METER_WAIT_PER_MIN, FUEL_TANK, FUEL_PRICE, TOW_FEE,
  estimateFare, speedingFine, fuelUse, fuelPower, refuelAmount, createDay, registerPickup, tickDay,
  tripRating, tipPercent, completeTrip, registerCollision, registerSpeeding, registerFuel, registerTow,
  daySummary, addDayToCareer, defaultCareer, defaultSave, mergeSave, levelForSave, round2, EMPTY_TANK_POWER,
} from '../src/game/taxiLogic.js';
import { CITY_LIST, cityEntry, loadCity, clearCityCache } from '../src/game/cityCatalog.js';
import { addOffer, createGame, startDay, stepPlaying, SCRAPE_SPEED } from '../src/game/taxiSession.js';
import { buildCityMeshes, pickArchetype, BUILDING_ARCHETYPES } from '../src/game/cityMesh.js';
import { bakeCity, largestScc, parseSpeed, onewayOf, buildingHeight, simplify } from '../tools/osm/bake-city.mjs';
import { DICT, LANGS } from '../src/i18n/dict.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// A tiny hand-made city: a 3x3 junction grid (spacing 100 m), one one-way street, one building.
// ---------------------------------------------------------------------------
function tinyData() {
  const nodes = [];
  for (let iz = 0; iz < 3; iz++) for (let ix = 0; ix < 3; ix++) nodes.push({ x: (ix - 1) * 100, z: (iz - 1) * 100, signal: ix === 1 && iz === 1 });
  const id = (ix, iz) => iz * 3 + ix;
  const edges = [];
  for (let iz = 0; iz < 3; iz++) for (let ix = 0; ix < 2; ix++) edges.push({ a: id(ix, iz), b: id(ix + 1, iz), cls: 'residential', speed: 30, name: `H${iz}` });
  for (let ix = 0; ix < 3; ix++) for (let iz = 0; iz < 2; iz++) edges.push({ a: id(ix, iz), b: id(ix, iz + 1), cls: 'secondary', speed: 50, name: `V${ix}` });
  // top row, left half: one-way from west to east
  edges[0].oneway = true;
  return {
    id: 'tiny', name: 'Tiny', half: 160, nodes, edges,
    buildings: [{ h: 12, kind: 0, pts: [{ x: -80, z: -80 }, { x: -20, z: -80 }, { x: -20, z: -20 }, { x: -80, z: -20 }] }],
    fuel: [{ x: 55, z: 8, name: 'Tanke' }],
    places: [{ x: 50, z: 58, name: 'Museum', kind: 'museum' }],
  };
}
const tiny = () => buildCity(tinyData(), { cameras: 2, signalOffsets: false });

test('buildCity indexes the graph, buildings, spots, fuel and a start on the road', () => {
  const c = tiny();
  assert.equal(c.nodes.length, 9);
  assert.equal(c.edges.length, 12);
  assert.equal(c.buildings.length, 1);
  assert.deepEqual(c.signalNodes, [4]);
  assert.ok(c.spots.length > 20, 'kerb spots on every street');
  assert.equal(c.fuel.length, 1);
  assert.ok(Math.abs(c.fuel[0].z) < 1e-6, 'fuel snapped onto the nearest road centreline');
  const near = nearestEdge(c, c.start.x, c.start.z, 10);
  assert.ok(near, 'start lies on a road');
  assert.ok(c.spots.some((s) => s.place === 'Museum'), 'named place claims a kerb spot');
  // one-way: only a->b is in the out list
  const e0 = c.edges[0];
  assert.ok(c.nodes[e0.a].out.some((o) => o.edge === 0));
  assert.ok(!c.nodes[e0.b].out.some((o) => o.edge === 0));
});

test('every kerb spot sits on its street and outside buildings', () => {
  for (const c of [tiny(), trainingCity()]) {
    for (const sp of c.spots) {
      const e = c.edges[sp.edge];
      const p = edgePoint(e, sp.s);
      assert.ok(Math.hypot(sp.x - p.x, sp.z - p.z) <= e.width / 2 + 0.01, `spot ${sp.key} on road`);
      assert.ok(!insideBuilding(c, sp.px, sp.pz), `pedestrian of ${sp.key} not inside a building`);
    }
  }
});

test('findRoute respects one-way streets and returns a continuous path', () => {
  const c = tiny();
  // with the flow: (-100,-100) -> (0,-100) along the one-way
  const fwd = findRoute(c, { x: -90, z: -100 }, { x: -10, z: -100 });
  assert.ok(fwd);
  assert.ok(Math.abs(fwd.meters - 80) < 2, `direct along one-way (${fwd.meters})`);
  // against the flow: must detour around the block (at least 80 + 2*100)
  const back = findRoute(c, { x: -10, z: -100 }, { x: -90, z: -100 });
  assert.ok(back);
  assert.ok(back.meters > 250, `detour against one-way (${back.meters})`);
  for (let k = 1; k < back.pts.length; k++) {
    const d = Math.hypot(back.pts[k].x - back.pts[k - 1].x, back.pts[k].z - back.pts[k - 1].z);
    assert.ok(d <= 101, 'no jumps in the path');
  }
});

test('collideCity keeps a car out of building polygons', () => {
  const c = tiny();
  const car = createCar(-50, -10, Math.PI, 1);
  car.vz = -10;
  car.speed = 10;
  for (let i = 0; i < 60; i++) {
    car.x += car.vx * (1 / 60);
    car.z += car.vz * (1 / 60);
    collideCity(c, car, CAR_RADIUS);
  }
  assert.ok(!insideBuilding(c, car.x, car.z), 'car not inside');
  assert.ok(!circleHitsWalls(c, car.x, car.z, CAR_RADIUS - 0.05), 'car circle clear of walls');
  assert.ok(car.z >= -20 + CAR_RADIUS - 0.05, `pushed back to the wall (${car.z})`);
  assert.ok(pointInPolygon(-50, -50, c.buildings[0].pts));
  const probe = createCar(-50, -20 + CAR_RADIUS - 0.2, Math.PI, 1);
  probe.vz = -6;
  assert.ok(Math.abs(collideCity(c, probe).impact - 6) < 1e-6, 'hit reports the impact speed');
});

test('a slow scrape along a wall is not a crash; hitting it fast is', () => {
  const crashes = (v) => {
    const g = createGame({ city: tiny(), rng: mulberry32(2) });
    startDay(g);
    g.car = Object.assign(g.car, { x: -50, z: -20 + CAR_RADIUS + 0.05, heading: Math.PI, vx: 0, vz: -v, speed: v });
    for (let i = 0; i < 10; i++) stepPlaying(g, 1 / 60);
    return g.day.collisions;
  };
  assert.equal(crashes(SCRAPE_SPEED * 0.5), 0);
  assert.equal(crashes(10), 1);
});

test('speed limit, camera clearance and nearest fuel', () => {
  const c = tiny();
  assert.equal(speedLimitAt(c, -50, 100), 30);
  assert.equal(speedLimitAt(c, 100, 50), 50);
  // camera ray through the building is clipped
  const clear = cityCameraClearance(c, -50, 0, -50, -100);
  assert.ok(clear < 1, 'ray into the building is shortened');
  assert.equal(cityCameraClearance(c, 0, 0, 0, -90), 1, 'ray along a street is free');
  assert.equal(nearestFuel(c, 0, 0).name, 'Tanke');
});

test('signalViolation fires only when entering a red junction', () => {
  const c = tiny();
  const n = c.nodes[4];
  const R = signalRadius(n);
  // find a time where the west->east approach is red and one where it is green
  let red = null, green = null;
  for (let t = 0; t < 60 && (red == null || green == null); t += 0.5) {
    const s = signalAt(n, t, 1, 0);
    if (s === 'red' && red == null) red = t;
    if (s === 'green' && green == null) green = t;
  }
  assert.ok(red != null && green != null);
  const prev = { x: -R - 1, z: 0 }, cur = { x: -R + 1, z: 0 };
  assert.ok(signalViolation(c, prev, cur, red));
  assert.equal(signalViolation(c, prev, cur, green), null);
  // already inside (no crossing of the stop circle) is not a new violation
  assert.equal(signalViolation(c, { x: -1, z: 0 }, { x: 0, z: 0 }, red), null);
});

test('speed cameras sit on streets and trigger once when passed', () => {
  const c = tiny();
  assert.ok(c.cameras.length >= 1);
  const cam = c.cameras[0];
  const e = c.edges[cam.edge];
  const p = edgePoint(e, e.len / 2);
  assert.ok(Math.hypot(p.x - cam.x, p.z - cam.z) < 0.01);
  const before = { x: cam.x - p.tx * 10, z: cam.z - p.tz * 10 };
  const after = { x: cam.x + p.tx * 10, z: cam.z + p.tz * 10 };
  assert.ok(cameraPassed(c, before, { x: cam.x, z: cam.z }) || cameraPassed(c, { x: cam.x, z: cam.z }, after));
  assert.equal(cameraPassed(c, { x: 500, z: 500 }, { x: 510, z: 500 }), null);
});

test('choosePassengerOn is deterministic and gives a routable trip', () => {
  const c = trainingCity();
  const a = choosePassengerOn(c, c.start, mulberry32(7), c.meta);
  const b = choosePassengerOn(c, c.start, mulberry32(7), c.meta);
  assert.equal(a.pickup.key, b.pickup.key);
  assert.equal(a.dest.key, b.dest.key);
  assert.notEqual(a.pickup.key, a.dest.key);
  assert.ok(a.pathMeters > 0 && a.pathPts.length >= 2);
  assert.ok(['place', 'street'].includes(a.destKind));
});

test('decodeCityData + buildCity round-trip the baked format', () => {
  const json = {
    format: 'kingtaxi-city-1', id: 'rt', name: 'RT', half: 200, names: ['Main', 'Shell'],
    nodes: [[-1000, 0, 0], [0, 0, 1], [1000, 0, 0], [0, 1000, 0], [0, -1000, 0]],
    edges: [[0, 1, 'primary', 0, 50, 0, []], [1, 2, 'primary', 0, 50, 0, []], [1, 3, 'residential', 0, 30, -1, [100, 500]], [4, 1, 'residential', 1, 30, -1, []]],
    buildings: [[150, 1, 300, 300, 600, 300, 600, 600, 300, 600]],
    fuel: [[500, 50, 1]],
    places: [],
  };
  const data = decodeCityData(json);
  assert.equal(data.edges[2].mid[0].x, 10);
  assert.equal(data.buildings[0].h, 15);
  assert.equal(data.fuel[0].name, 'Shell');
  const c = buildCity(data);
  assert.equal(c.edges.length, 4);
  assert.equal(c.edges[0].name, 'Main');
  assert.ok(c.edges[3].oneway);
  assert.deepEqual(c.signalNodes, [1]);
  assert.throws(() => decodeCityData({ format: 'nope' }));
});

// ---------------------------------------------------------------------------
// Training town (the old grid converted to the street engine)
// ---------------------------------------------------------------------------
test('training town is fully connected and every landmark is a destination', () => {
  const c = trainingCity();
  assert.equal(c.id, TRAINING_ID);
  assert.equal(c.kind, 'grid');
  assert.ok(c.fuel.length >= 1);
  const data = gridToCityData();
  assert.equal(data.nodes.length, c.nodes.length);
  // every node reaches every other node
  const from = c.nodes[0];
  for (const n of c.nodes) {
    if (n === from) continue;
    assert.ok(findRoute(c, from, n), `route to node ${n.i}`);
  }
  const placed = new Set(c.spots.filter((s) => s.placeKey).map((s) => s.placeKey));
  assert.ok(placed.size >= 6, `landmarks with kerb spots: ${placed.size}`);
  assert.ok(!circleHitsWalls(c, c.start.x, c.start.z, CAR_RADIUS), 'start is clear');
});

// ---------------------------------------------------------------------------
// Traffic on the graph
// ---------------------------------------------------------------------------
function runTraffic(seed, seconds) {
  const c = trainingCity();
  const st = createTraffic(c, mulberry32(seed));
  const player = { x: c.start.x, z: c.start.z, vx: 0, vz: 0 };
  spawnTraffic(st, Array.from({ length: 6 }, (_, i) => ({ model: i })), player);
  const moved = st.cars.map(() => 0);
  for (let f = 0; f < seconds * 30; f++) {
    const before = st.cars.map((t) => ({ x: t.x, z: t.z }));
    stepTraffic(st, 1 / 30, f / 30, player);
    st.cars.forEach((t, i) => { moved[i] += Math.hypot(t.x - before[i].x, t.z - before[i].z); });
  }
  return { st, moved, c };
}

test('traffic drives along roads and nobody gets stuck forever', () => {
  const { st, moved, c } = runTraffic(3, 40);
  for (const [i, t] of st.cars.entries()) {
    assert.ok(Number.isFinite(t.x) && Number.isFinite(t.z));
    assert.ok(nearestEdge(c, t.x, t.z, 6), `car ${i} on a road`);
    assert.ok(moved[i] > 20, `car ${i} moved ${moved[i].toFixed(1)} m`);
  }
});

test('traffic is deterministic for a seed', () => {
  const a = runTraffic(11, 10).st.cars.map((t) => [t.x.toFixed(3), t.z.toFixed(3)]);
  const b = runTraffic(11, 10).st.cars.map((t) => [t.x.toFixed(3), t.z.toFixed(3)]);
  assert.deepEqual(a, b);
});

test('traffic stops for the taxi standing in its lane', () => {
  const c = trainingCity();
  const st = createTraffic(c, mulberry32(5));
  const player = { x: 0, z: 0, vx: 0, vz: 0 };
  spawnTraffic(st, [{ model: 0 }], player);
  const t = st.cars[0];
  for (let f = 0; f < 30; f++) stepTraffic(st, 1 / 30, 0, { x: 9999, z: 9999 });
  // park the taxi 4 m ahead of the car
  const ahead = { x: t.x + Math.sin(t.yaw) * 4, z: t.z + Math.cos(t.yaw) * 4, vx: 0, vz: 0 };
  for (let f = 0; f < 120; f++) stepTraffic(st, 1 / 30, 0, ahead);
  assert.ok(Math.hypot(t.x - ahead.x, t.z - ahead.z) > 2.4, 'did not drive through the taxi');
});

test('collidePlayer pushes the taxi out and blames the driver who rammed', () => {
  const c = trainingCity();
  const st = createTraffic(c, mulberry32(1));
  spawnTraffic(st, [{ model: 0 }], c.start);
  const t = st.cars[0];
  t.cur = 0;
  const car = createCar(t.x - Math.sin(t.yaw) * 2, t.z - Math.cos(t.yaw) * 2, t.yaw, 1);
  car.vx = Math.sin(t.yaw) * 8;
  car.vz = Math.cos(t.yaw) * 8;
  const hit = collidePlayer(st, car);
  assert.ok(hit);
  assert.equal(hit.atFault, true);
  assert.ok(Math.hypot(car.x - t.x, car.z - t.z) >= 2.6 - 1e-6);
});

// ---------------------------------------------------------------------------
// Economy: meter, fuel, fines, tips, the day and the save
// ---------------------------------------------------------------------------
test('taximeter: base price, per km and waiting time', () => {
  const s = createDay({ city: 'weimar' });
  registerPickup(s, { pathMeters: 2000 });
  assert.equal(s.trip.meter, METER_BASE);
  tickDay(s, 100, 1000, 10); // 1 km at 10 m/s
  assert.equal(s.trip.meter, round2(METER_BASE + METER_PER_KM));
  tickDay(s, 60, 0, 0); // one minute in a jam
  assert.equal(s.trip.meter, round2(METER_BASE + METER_PER_KM + METER_WAIT_PER_MIN));
  assert.ok(Math.abs(estimateFare(1000) - (METER_BASE + METER_PER_KM)) < 1);
});

test('a smooth trip earns five stars and a 15% tip; a rough one does not', () => {
  const s = createDay();
  registerPickup(s, { pathMeters: 1000 });
  tickDay(s, 60, 1000, 16);
  const r = completeTrip(s);
  assert.equal(r.stars, 5);
  assert.equal(r.tip, round2(Math.round(r.fare * 0.15 * 2) / 2));
  assert.equal(s.money, r.total);
  assert.equal(s.trip, null);

  registerPickup(s, { pathMeters: 1000 });
  registerCollision(s);
  registerCollision(s);
  tickDay(s, 400, 1000, 2.5);
  const rough = completeTrip(s);
  assert.ok(rough.stars <= 2);
  assert.equal(rough.tip, 0);
  assert.equal(tipPercent(3), 0.05);
  assert.equal(tripRating({ elapsed: 10, par: 60, collisions: 0, violations: 1, speeding: 0 }), 4);
});

test('German speeding fines grow with the excess speed', () => {
  assert.equal(speedingFine(0), 0);
  const steps = [5, 15, 18, 23, 28, 35, 45].map(speedingFine);
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i] >= steps[i - 1]);
  assert.ok(steps[0] > 0);
  const s = createDay();
  const fine = registerSpeeding(s, 25);
  assert.equal(s.fines, fine);
  assert.equal(s.money, -fine);
});

test('fuel: use grows with distance and throttle; pump stops at a full tank or empty wallet', () => {
  assert.ok(fuelUse(1000, 1, 60) > fuelUse(1000, 0, 60));
  assert.ok(fuelUse(0, 0, 60) > 0, 'idling uses a little');
  assert.equal(fuelPower(FUEL_TANK), 1);
  assert.equal(fuelPower(0), EMPTY_TANK_POWER);
  const full = refuelAmount(FUEL_TANK, 100, 1);
  assert.equal(full.litres, 0);
  const some = refuelAmount(10, 100, 1);
  assert.ok(some.litres > 0 && some.cost === round2(some.litres * FUEL_PRICE));
  const broke = refuelAmount(0, 1, 10);
  assert.ok(broke.cost <= 1.01);
  const s = createDay();
  registerFuel(s, 12.5);
  registerTow(s);
  assert.equal(s.money, round2(-12.5 - TOW_FEE));
});

test('end of day: summary and career statistics', () => {
  const s = createDay({ city: 'training' });
  registerPickup(s, { pathMeters: 500 });
  tickDay(s, 40, 500, 12);
  completeTrip(s);
  const sum = daySummary(s);
  assert.equal(sum.deliveries, 1);
  assert.equal(sum.km, 0.5);
  assert.equal(sum.total, s.money);
  const career = addDayToCareer(defaultCareer(), sum);
  assert.equal(career.days, 1);
  assert.equal(career.trips, 1);
  assert.equal(career.earned, round2(sum.fares + sum.tips));
});

test('save: old shift saves migrate to the euro wallet, fuel and career', () => {
  const old = mergeSave({ coins: 250, upgrades: { engine: 2 }, best: 900 });
  assert.equal(old.coins, 250);
  assert.equal(old.fuel, FUEL_TANK);
  assert.deepEqual(old.career, defaultCareer());
  const broken = mergeSave({ coins: 'x', fuel: 999, city: '../../etc', career: { trips: -4 } });
  assert.equal(broken.coins, defaultSave().coins);
  assert.ok(broken.fuel <= FUEL_TANK);
  assert.ok(/^[a-z]+$/.test(broken.city));
  assert.ok(broken.career.trips >= 0);
  assert.equal(levelForSave({ upgrades: {}, career: { trips: 26 } }), 2);
});

// ---------------------------------------------------------------------------
// City catalog
// ---------------------------------------------------------------------------
test('city catalog: names in every language; ready cities have a baked file', () => {
  for (const c of CITY_LIST) {
    for (const lang of LANGS) assert.ok(DICT[lang].taxi.cities[c.id]?.name, `${lang} name for ${c.id}`);
    if (c.status === 'ready' && c.file) assert.ok(fs.existsSync(path.join(ROOT, 'public', c.file)), `${c.file} exists`);
  }
  assert.equal(cityEntry('nowhere'), null);
});

test('loadCity builds the training town and fetches baked cities once', async () => {
  clearCityCache();
  assert.equal(await loadCity(TRAINING_ID), trainingCity());
  const { out } = bakeCity(syntheticOsm(), { name: 'Synth', center: [LAT0, LON0], half: 300 }, 'weimar');
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert.equal(url, '/cities/weimar.json');
    return { ok: true, json: async () => out };
  };
  const a = await loadCity('weimar', { fetchImpl });
  const b = await loadCity('weimar', { fetchImpl });
  assert.equal(a, b);
  assert.equal(calls, 1);
  assert.ok(a.edges.length > 0);
  clearCityCache();
  await assert.rejects(loadCity('weimar', { fetchImpl: async () => ({ ok: false, status: 404 }) }), /404/);
  await assert.rejects(loadCity('atlantis', { fetchImpl }));
  clearCityCache();
});

// ---------------------------------------------------------------------------
// OpenStreetMap bake tool on a synthetic Overpass response
// ---------------------------------------------------------------------------
const LAT0 = 50.98, LON0 = 11.33;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180), KZ = 110574;
const ll = (x, z) => ({ lat: LAT0 - z / KZ, lon: LON0 + x / KX });

function syntheticOsm() {
  const P = [-180, -60, 60, 180];
  const nid = (ix, iz) => 1 + ix * 4 + iz;
  const els = [];
  let wid = 1000;
  const way = (ids, tags) => els.push({
    type: 'way', id: wid++, tags, nodes: ids,
    geometry: ids.map((id) => { const ix = Math.floor((id - 1) / 4), iz = (id - 1) % 4; return ll(P[ix], P[iz]); }),
  });
  for (let iz = 0; iz < 4; iz++) way([0, 1, 2, 3].map((ix) => nid(ix, iz)), { highway: iz === 1 ? 'secondary' : 'residential', name: `Straße ${iz}`, ...(iz === 0 ? { maxspeed: '30' } : {}) });
  for (let ix = 0; ix < 4; ix++) way([0, 1, 2, 3].map((iz) => nid(ix, iz)), { highway: 'residential', name: `Weg ${ix}` });
  // a one-way exit to a dead node: cannot come back, so it is not part of the drivable core
  els.push({ type: 'way', id: wid++, tags: { highway: 'residential', oneway: 'yes' }, nodes: [nid(3, 3), 99], geometry: [ll(180, 180), ll(240, 240)] });
  // traffic light on a junction, a fuel station and a museum
  els.push({ type: 'node', id: nid(1, 1), ...ll(-60, -60), tags: { highway: 'traffic_signals' } });
  els.push({ type: 'node', id: 500, ...ll(10, 5), tags: { amenity: 'fuel', brand: 'Aral' } });
  els.push({ type: 'node', id: 501, ...ll(0, 30), tags: { tourism: 'museum', name: 'Bauhaus-Museum' } });
  const square = (x0, z0, x1, z1) => [ll(x0, z0), ll(x1, z0), ll(x1, z1), ll(x0, z1), ll(x0, z0)];
  // a house inside a block and one sitting across a street (dropped)
  els.push({ type: 'way', id: wid++, tags: { building: 'yes', 'building:levels': '4' }, geometry: square(-40, -40, -10, -10) });
  els.push({ type: 'way', id: wid++, tags: { building: 'yes' }, geometry: square(50, 80, 70, 110) });
  els.push({ type: 'way', id: wid++, tags: { building: 'church' }, geometry: square(80, 80, 120, 120) });
  return { elements: els };
}

test('bakeCity turns Overpass JSON into a compact, connected city', () => {
  const { out, stats } = bakeCity(syntheticOsm(), { name: 'Synth', center: [LAT0, LON0], half: 300 }, 'synth');
  assert.equal(out.format, 'kingtaxi-city-1');
  assert.match(out.attribution, /OpenStreetMap/);
  assert.equal(stats.signals, 1);
  assert.equal(stats.fuel, 1);
  assert.equal(stats.places, 1);
  assert.equal(stats.buildings, 2, 'house + church kept');
  assert.equal(stats.droppedBuildings, 1, 'house on the street dropped');
  const city = buildCity(decodeCityData(out));
  // the one-way spur to the dead end is gone; the 4x4 grid is merged to 16 junction nodes
  assert.ok(!city.nodes.some((n) => n.x > 200), 'dead-end spur removed');
  assert.equal(city.nodes.length, 16);
  assert.equal(city.edges.length, 24);
  assert.ok(city.edges.some((e) => e.speed === 30));
  assert.ok(city.buildings.some((b) => Math.abs(b.h - 14.3) < 0.11), 'levels x 3.2 m + roof');
  assert.ok(city.spots.some((s) => s.place === 'Bauhaus-Museum'));
  for (const n of city.nodes) assert.ok(findRoute(city, city.nodes[0], n), 'every node reachable');
});

test('bake helpers: speeds, one-way tags, heights, simplification, SCC', () => {
  assert.equal(parseSpeed('30', 'residential'), 30);
  assert.equal(parseSpeed('20 mph', 'residential'), 32);
  assert.ok(parseSpeed(undefined, 'residential') > 0);
  assert.equal(onewayOf({ oneway: 'yes' }), 1);
  assert.equal(onewayOf({ oneway: '-1' }), -1);
  assert.equal(onewayOf({ junction: 'roundabout' }), 1);
  assert.equal(onewayOf({}), 0);
  assert.equal(buildingHeight({ height: '20 m' }), 20);
  assert.ok(buildingHeight({}) > 0);
  const line = [{ x: 0, z: 0 }, { x: 5, z: 0.01 }, { x: 10, z: 0 }];
  assert.equal(simplify(line, 0.1).length, 2);
  const keep = largestScc(4, [{ a: 0, b: 1 }, { a: 1, b: 0 }, { a: 1, b: 2 }, { a: 2, b: 3 }, { a: 3, b: 2 }, { a: 2, b: 1 }]);
  assert.deepEqual(Array.from(keep, Boolean), [true, true, true, true]);
  const cut = largestScc(3, [{ a: 0, b: 1, oneway: true }, { a: 1, b: 0, oneway: true }, { a: 1, b: 2, oneway: true }]);
  assert.deepEqual(Array.from(cut, Boolean), [true, true, false]);
});

test('training destinations on plain streets carry a translated street name', () => {
  const c = trainingCity();
  assert.ok(c.spots.every((s) => s.streetKey), 'every kerb spot knows its street');
  for (const s of c.spots) for (const lang of LANGS) assert.ok(DICT[lang].taxi.dest.streets[s.streetKey], `${lang} ${s.streetKey}`);
  let street = null;
  for (let seed = 1; seed < 40 && !street; seed++) {
    const p = choosePassengerOn(c, c.start, mulberry32(seed), c.meta);
    if (p.destKind === 'street') street = p;
  }
  assert.ok(street && street.destStreetKey);
});

test('bakeCity brings petrol stations from just outside onto edge streets', () => {
  const osm = syntheticOsm();
  osm.elements = osm.elements.filter((e) => !(e.tags && e.tags.amenity === 'fuel'));
  osm.elements.push({ type: 'node', id: 600, ...ll(420, -60), tags: { amenity: 'fuel', brand: 'JET' } });
  osm.elements.push({ type: 'node', id: 601, ...ll(0, 5000), tags: { amenity: 'fuel', brand: 'Far' } });
  osm.elements.push({ type: 'node', id: 602, ...ll(-400, 0), tags: { amenity: 'fuel', name: 'Wasserstofftankstelle' } });
  const { out } = bakeCity(osm, { name: 'Synth', center: [LAT0, LON0], half: 300 }, 'synth');
  const city = buildCity(decodeCityData(out));
  assert.equal(city.fuel.length, 1, 'only the near petrol station, not the far one or the hydrogen depot');
  assert.equal(city.fuel[0].name, 'JET');
  assert.ok(city.fuel[0].x > 150, 'placed on the side the station really is');
});

const BAKED = {
  weimar: { streets: ['Goetheplatz', 'Marktstraße', 'Frauentorstraße'], places: ['Goethe-Wohnhaus', 'Goethe-Schiller-Denkmal'], oneway: [] },
  berlin: {
    streets: ['Unter den Linden', 'Friedrichstraße', 'Karl-Liebknecht-Straße', 'Leipziger Straße'],
    places: ['Brandenburger Tor', 'Berliner Fernsehturm', 'Alexanderplatz', 'Berliner Dom', 'Rotes Rathaus'],
    oneway: ['Karl-Liebknecht-Straße'], // dual carriageway: separate one-way roads each way
  },
};
for (const [id, want] of Object.entries(BAKED)) {
  test(`baked ${id}: connected real streets, landmarks and fuel`, () => {
    const entry = cityEntry(id);
    assert.equal(entry.status, 'ready');
    const raw = fs.readFileSync(path.join(ROOT, 'public', entry.file), 'utf8');
    assert.ok(raw.length < 2e6, `file size ${raw.length}`);
    const json = JSON.parse(raw);
    assert.match(json.attribution, /OpenStreetMap/);
    const c = buildCity(decodeCityData(json), { kind: 'osm' });
    assert.ok(c.edges.length > 200 && c.buildings.length > 1000);
    assert.ok(c.fuel.length >= 1, 'somewhere to refuel');
    assert.ok(c.signalNodes.length >= 5);
    assert.ok(c.spots.length > 300);
    assert.ok(c.spots.filter((s) => s.place).length > 20, 'named destinations');
    assert.ok(!circleHitsWalls(c, c.start.x, c.start.z, CAR_RADIUS), 'start is clear');
    assert.ok(c.edges[c.start.edge].speed >= 30, 'the day starts on a normal street');
    const names = new Set(c.edges.map((e) => e.name));
    for (const street of want.streets) assert.ok(names.has(street), street);
    for (const street of want.oneway) assert.ok(c.edges.filter((e) => e.name === street).every((e) => e.oneway), `${street} one-way carriageways`);
    const places = new Set(c.places.map((p) => p.name));
    for (const place of want.places) assert.ok(places.has(place), place);
    for (let i = 0; i < 40; i++) {
      const a = c.nodes[(i * 37) % c.nodes.length], b = c.nodes[(i * 91 + 5) % c.nodes.length];
      assert.ok(findRoute(c, a, b), `route ${a.i} -> ${b.i}`);
    }
    for (const f of c.fuel) assert.ok(findRoute(c, c.start, f), 'fuel reachable');
  });
}

test('bakeCity reads water multipolygon relations (rivers like the Spree)', () => {
  const osm = syntheticOsm();
  const strip = (z0, z1) => [ll(-250, z0), ll(250, z0), ll(250, z1), ll(-250, z1), ll(-250, z0)];
  osm.elements.push({
    type: 'relation', id: 900, tags: { type: 'multipolygon', natural: 'water', water: 'river', name: 'Spree' },
    members: [{ type: 'way', role: 'outer', geometry: strip(100, 140) }, { type: 'way', role: 'inner', geometry: strip(110, 120) }],
  });
  const { stats } = bakeCity(osm, { name: 'Synth', center: [LAT0, LON0], half: 300 }, 'synth');
  assert.equal(stats.water, 1);
});

test('city meshes: every flat surface (roads, sidewalks, markings, roofs) faces up so it is not culled', () => {
  const { group, dispose } = buildCityMeshes(tiny(), { lowPower: true });
  const names = new Set();
  group.traverse((m) => {
    if (!m.isMesh || !['areas', 'sidewalks', 'roads', 'markings', 'buildings'].includes(m.name)) return;
    names.add(m.name);
    const p = m.geometry.attributes.position.array;
    for (let i = 0; i < p.length; i += 9) {
      const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
      const ny = uz * vx - ux * vz;
      const nx = uy * vz - uz * vy, nz = ux * vy - uy * vx;
      const flat = Math.abs(ny) > 1e-6 && Math.abs(ny) >= Math.hypot(nx, nz);
      if (flat) assert.ok(ny > 0, `${m.name} triangle ${i / 9} faces down`);
    }
  });
  for (const n of ['sidewalks', 'roads', 'markings', 'buildings']) assert.ok(names.has(n), `mesh ${n}`);
  dispose();
});

test('city meshes: walls face outwards, so houses are not seen inside out', () => {
  const { group, dispose } = buildCityMeshes(tiny(), { lowPower: true });
  const m = group.getObjectByName('facades');
  const p = m.geometry.attributes.position.array;
  assert.equal(p.length / 9, 8, 'four walls, two triangles each');
  assert.equal(m.geometry.attributes.uv.count, p.length / 3, 'every vertex has a window coordinate');
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const nx = uy * vz - uz * vy, nz = ux * vy - uy * vx;
    // the only house is centred on (-50, -50)
    const cx = (p[i] + p[i + 3] + p[i + 6]) / 3 + 50, cz = (p[i + 2] + p[i + 5] + p[i + 8]) / 3 + 50;
    assert.ok(nx * cx + nz * cz > 0, `wall triangle ${i / 9} faces inwards`);
  }
  dispose();
});

const realCity = (id) => loadCity(id, { fetchImpl: async (url) => ({ ok: true, json: async () => JSON.parse(fs.readFileSync(path.join(ROOT, 'public', url))) }) });

test('building models are used in real cities, cover their footprint and face the street', async () => {
  const city = await realCity('weimar');
  let used = 0;
  for (const b of city.buildings) {
    const a = pickArchetype(b, city);
    if (!a) continue;
    used += 1;
    const m = BUILDING_ARCHETYPES[a.name];
    const c = Math.cos(a.ry), s = Math.sin(a.ry);
    const xs = [], zs = [];
    for (const lx of [-0.5, 0.5]) for (const lz of [-0.5, 0.5]) {
      const x = lx * m.w * a.sx, z = lz * m.d * a.sz;
      xs.push(a.x + x * c + z * s); zs.push(a.z - x * s + z * c);
    }
    const near = (u, v) => assert.ok(Math.abs(u - v) < 1.6, `building ${b.i} (${a.name}): ${u} vs ${v}`);
    near(Math.min(...xs), b.minX); near(Math.max(...xs), b.maxX);
    near(Math.min(...zs), b.minZ); near(Math.max(...zs), b.maxZ);
    const road = nearestEdge(city, a.x, a.z, 45);
    assert.ok(s * (road.x - a.x) + c * (road.z - a.z) >= -1e-6, `building ${b.i} turns its back to the street`);
  }
  assert.ok(used > 200, `only ${used} buildings use a model`);
});

test('a waiting passenger can always be reached, and driven, at the speed limit', async () => {
  const g = createGame({ city: await realCity('weimar'), rng: mulberry32(5) });
  startDay(g);
  for (let i = 0; i < 40; i++) {
    const o = addOffer(g);
    assert.ok(o.patience > routeSeconds(g.city, g.route), `offer ${i}: ${o.patience}s is too short`);
    assert.ok(o.par > routeSeconds(g.city, o.pathPts), `offer ${i}: par ${o.par}s is too short`);
  }
});

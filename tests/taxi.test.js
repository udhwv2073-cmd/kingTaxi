// tests/taxi.test.js — acceptance tests for King Taxi (build manual pp.35-38).
// Pure Node tests: no browser, no three.js. The 3D scene and audio are tiny fakes,
// so every rule of the shift loop is exercised exactly as it runs in the game.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CAR, WHEEL_RADIUS, NITRO_SECONDS,
  NITRO_BOOST_SPEED, NITRO_BOOST_ACCEL,
  createCar, stepCar, updateWheels,
  UPGRADES, UPGRADE_KEYS, PAINTS, PAINT_PRICE, DEFAULT_PAINT, DEFAULT_SETTINGS,
  defaultSave, mergeSave, levelForSave, upgradeCost, buyUpgrade, buyPaint, selectPaint,
  carParams, nitroCapacity, refillNitro,
  dailyKey, dailySeed, dailyChallenge, mulberry32, hashString,
} from '../src/game/taxiLogic.js';
import {
  GRID, TILE, WORLD_HALF, CAR_RADIUS, CURB_OFFSET, CITY_1, START, DIRS, DIR_VEC,
  ROAD_CANON, LANDMARKS, STREET_KEYS, PICKUP_MIN_DIST, DEST_MIN_DIST,
  parseCity, isRoad, inBounds, tileCenter, worldToTile, roadMask, popcount, rotateMask, tileForMask,
  roadTiles, intersections, bfsTiles, findPath, pathPoints, pathLength, polylineLength,
  nextTurnInfo, navigationInfo, buildBoxes, resolveBuildings, circleHitsBoxes, advanceCar,
  curbSpots, choosePassenger, ringCategory, ringColor, signalState, axisForDir, axisForVelocity,
  SIGNAL_CYCLE, SIGNAL_GREEN, SIGNAL_YELLOW, segmentBoxEntry, cameraClearance,
} from '../src/game/taxiCity.js';
import {
  TOAST_TTL, DEST_RING_COLOR, createGame, startDay, stepPlaying, buildInput, resetInput, pushToast, pruneToasts,
  vibrate, makeMapState,
} from '../src/game/taxiSession.js';
import {
  clamp, steerFromGamma, smoothSteer, readKeyboardKeys, gamepadInput, nextCamera,
} from '../src/game/taxiControls.js';
import {
  BADGE_CLEAR, TOUCH_MIN, TOUCH_GAP, MAP_PHONE, MAP_DESKTOP, TILT_RANGE, PHONE_TRAFFIC, DESKTOP_TRAFFIC,
  trafficCount, mapSize, screenQuality, isTouchDevice,
} from '../src/game/taxiUi.js';
import {
  DICT, LANGS, LANG_NAMES, translate, makeT, isRtl, formatNum, formatTime, formatDec, formatDate,
} from '../src/i18n/dict.js';
import {
  SAVE_KEY, BOARD_KEY, BOARD_LIMIT, readStore, writeStore, resetMemoryStore, loadSave, persistSave,
  addCoins, recordBest, submitScore, loadBoard, clearBoard,
} from '../src/lib/save.js';

// The classic grid map stays the training ground; its pure helpers are still tested directly.
const CELLS = parseCity(CITY_1);
const BOXES = buildBoxes(CELLS);
const SPOTS = curbSpots(CELLS);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DT = 1 / 60;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function run(car, seconds, input, params = CAR, dt = DT) {
  const n = Math.max(1, Math.round(seconds / dt));
  for (let i = 0; i < n; i++) stepCar(car, input, dt, params);
  return car;
}

function wheelSet() {
  const w = () => ({ rotation: { order: 'XYZ', x: 0, y: 0, z: 0 } });
  return { fl: w(), fr: w(), rl: w(), rr: w() };
}

function makeScene() {
  const scene = {
    mode: 'showroom',
    waits: [], rings: [], arrows: [], cheers: [],
    enters: 0, hides: 0, shakes: 0,
    violation: null, traffic: null,
    passengerWait(index, pos) { scene.waits.push({ index, pos }); },
    passengerHide() { scene.hides += 1; },
    passengerEnter() { scene.enters += 1; },
    passengerCheer(index, pos) { scene.cheers.push({ index, pos }); },
    setRing(ring) { scene.rings.push(ring); },
    setArrow(arrow) { scene.arrows.push(arrow); },
    setMode(mode) { scene.mode = mode; },
    shake(power) { scene.shakes += 1; scene.lastShake = power; },
    collideTraffic() { return scene.traffic; },
    signalViolationAt() { return scene.violation; },
  };
  return scene;
}

function makeAudio() {
  const a = {
    doors: 0, cashes: 0, combos: 0, angries: 0, crashes: 0,
    beeps: [], countdowns: [], engines: [], skids: [],
  };
  a.door = () => { a.doors += 1; };
  a.cash = () => { a.cashes += 1; };
  a.combo = () => { a.combos += 1; };
  a.angry = () => { a.angries += 1; };
  a.crash = (power) => { a.crashes += 1; a.lastCrash = power; };
  a.beep = (...args) => { a.beeps.push(args); };
  a.countdown = (final) => { a.countdowns.push(final); };
  a.setEngine = (state) => { a.engines.push(state); };
  a.setSkid = (v) => { a.skids.push(v); };
  return a;
}

function newSession(seed = 101, { save = null } = {}) {
  const g = createGame({ seed, rng: mulberry32(seed) });
  g.scene = makeScene();
  g.audio = makeAudio();
  if (save) g.save = save;
  startDay(g);
  return g;
}

function placeCar(g, x, z, heading = 0) {
  Object.assign(g.car, { x, z, heading, vx: 0, vz: 0, speed: 0, steer: 0 });
  resetInput(g);
  return g;
}

function stepSeconds(g, seconds, dt = DT) {
  const n = Math.max(1, Math.round(seconds / dt));
  for (let i = 0; i < n; i++) stepPlaying(g, dt);
}

// Board the waiting passenger by teleporting onto the pickup ring and waiting out the hold.
function boardNow(g, seconds = 0.7) {
  assert.ok(g.offer, 'expected an active offer');
  placeCar(g, g.offer.pickup.x, g.offer.pickup.z);
  stepSeconds(g, seconds);
  assert.ok(g.day.trip, 'passenger should have boarded');
  return g.day.trip;
}

function last(arr) {
  return arr[arr.length - 1];
}

// ---------------------------------------------------------------------------
// 1. Driving physics (manual p.7 + acceptance p.38 #2, #3)
// ---------------------------------------------------------------------------
test('car accelerates straight for 3 s approaching 22 m/s without exceeding it', () => {
  const car = createCar(0, 0, 0, 1);
  const speeds = [];
  for (let i = 0; i < 180; i++) {
    stepCar(car, { gas: 1, steer: 0 }, DT, CAR);
    speeds.push(car.speed);
  }
  assert.ok(car.speed > 18 && car.speed < CAR.maxSpeed, `3 s speed ${car.speed}`);
  assert.ok(speeds.every((v, i) => i === 0 || v >= speeds[i - 1] - 1e-9), 'speed rises monotonically');
  assert.ok(Math.abs(car.x) < 1e-9, 'car drives perfectly straight');
  assert.ok(car.z > 25, 'car moved forward along +Z');
  for (let i = 0; i < 3600; i++) {
    stepCar(car, { gas: 1, steer: 0 }, DT, CAR);
    assert.ok(car.speed <= CAR.maxSpeed + 1e-9, `speed ${car.speed} exceeded maxSpeed`);
  }
  assert.ok(car.speed > 21.8, 'reaches top speed');
});

test('braking stops the car and reverse is capped at 6 m/s', () => {
  const car = createCar(0, 0, 0, 1);
  run(car, 3, { gas: 1 }, CAR);
  const peakZ = car.z;
  run(car, 1.2, { brake: 1 }, CAR);
  assert.ok(car.speed <= 0.5, `braking slowed to ${car.speed}`);
  run(car, 3, { brake: 1 }, CAR);
  assert.ok(car.speed < 0, 'continues into reverse');
  assert.ok(car.speed >= -CAR.maxReverse - 1e-9, `reverse speed ${car.speed} capped`);
  assert.ok(car.z < peakZ, 'car reversed backwards');
});

test('steering right turns the car right, front wheels turn right and all wheels roll', () => {
  const car = createCar(0, 0, 0, 1);
  run(car, 1.2, { gas: 1 }, CAR);
  const heading0 = car.heading;
  run(car, 1.6, { gas: 1, steer: 1 }, CAR);
  assert.ok(car.steer > 0, 'steer angle is positive (right)');
  assert.ok(car.heading < heading0, 'heading decreases when turning right');
  assert.ok(car.x < -1, 'car moved towards -X (right of +Z)');
  assert.ok(car.z > 0);

  const wheels = wheelSet();
  updateWheels(wheels, car, DT);
  assert.equal(wheels.fl.rotation.order, 'YXZ');
  assert.equal(wheels.fr.rotation.order, 'YXZ');
  assert.ok(wheels.fl.rotation.y < 0, 'front-left wheel turns right (negative Y)');
  assert.equal(wheels.fr.rotation.y, wheels.fl.rotation.y);
  assert.equal(wheels.rl.rotation.y, 0, 'rear wheels do not steer');
  for (const k of ['fl', 'fr', 'rl', 'rr']) {
    assert.ok(Math.abs(wheels[k].rotation.x - (car.speed / WHEEL_RADIUS) * DT) < 1e-9, `${k} rolls`);
    assert.equal(wheels[k].rotation.z, 0);
  }
  const before = wheels.rl.rotation.x;
  car.speed = -3;
  updateWheels(wheels, car, DT);
  assert.ok(wheels.rl.rotation.x < before, 'wheels roll backwards in reverse');
});

test('left steering mirrors right and updateWheels tolerates missing wheels', () => {
  const right = createCar(0, 0, 0, 1);
  const left = createCar(0, 0, 0, 1);
  run(right, 1.2, { gas: 1 }, CAR);
  run(left, 1.2, { gas: 1 }, CAR);
  run(right, 1.2, { gas: 1, steer: 1 }, CAR);
  run(left, 1.2, { gas: 1, steer: -1 }, CAR);
  assert.ok(left.heading > right.heading);
  assert.ok(left.x > 0 && right.x < 0);
  assert.equal(updateWheels({ fl: { rotation: { order: 'XYZ', x: 0, y: 0, z: 0 } } }, right, DT), undefined);
  assert.doesNotThrow(() => updateWheels(null, right, DT));
});

test('grip removes sideways speed, handbrake keeps it for drifting', () => {
  const grip = createCar(0, 0, 0, 1);
  const drift = createCar(0, 0, 0, 1);
  for (const car of [grip, drift]) {
    car.vx = 5;
    car.vz = 10;
  }
  for (let i = 0; i < 30; i++) {
    stepCar(grip, { steer: 0 }, DT, CAR);
    stepCar(drift, { steer: 0, handbrake: true }, DT, CAR);
  }
  assert.ok(Math.abs(grip.vx) < 0.15, `grip should kill sideways speed, got ${grip.vx}`);
  assert.ok(Math.abs(drift.vx) > Math.abs(grip.vx) * 5, `handbrake drift keeps sideways speed (${drift.vx})`);
});

test('nitro raises top speed, burns nitroLeft and stops boosting at zero', () => {
  const boosted = createCar(0, 0, 0, 20);
  const plain = createCar(0, 0, 0, 20);
  run(boosted, 1, { gas: 1, nitro: true }, CAR);
  run(plain, 1, { gas: 1 }, CAR);
  assert.ok(boosted.speed > plain.speed, 'nitro accelerates faster');
  assert.ok(Math.abs(boosted.nitroLeft - 19) < 1e-9, 'one second of nitro consumed');
  run(boosted, 5, { gas: 1, nitro: true }, CAR);
  assert.ok(boosted.nitroLeft > 13.9 && boosted.nitroLeft < 14.1, 'six seconds of nitro consumed');
  assert.ok(boosted.speed > CAR.maxSpeed, 'nitro exceeded the normal top speed');
  assert.ok(boosted.speed <= CAR.maxSpeed * NITRO_BOOST_SPEED + 1e-9, 'boost cap respected');
  assert.ok(boosted.speed > CAR.maxSpeed * NITRO_BOOST_SPEED * 0.98, 'reaches the raised cap');
  // A 1 s tank runs dry after one second; the car then settles back to the normal speed cap.
  const drained = createCar(0, 0, 0, 1);
  run(drained, 1.2, { gas: 1, nitro: true }, CAR);
  assert.equal(drained.nitroLeft, 0, 'nitro is fully drained');
  run(drained, 4, { gas: 1, nitro: true }, CAR);
  assert.ok(drained.speed > 20 && drained.speed <= CAR.maxSpeed + 1e-9, 'no boost once empty');
  assert.equal(drained.nitroLeft, 0);
  const empty = createCar(0, 0, 0, 0);
  run(empty, 10, { gas: 1, nitro: true }, CAR);
  assert.ok(empty.speed <= CAR.maxSpeed + 1e-9, 'no boost with an empty tank');
  assert.equal(empty.nitroLeft, 0);
  assert.ok(NITRO_BOOST_SPEED === 1.35 && NITRO_BOOST_ACCEL === 1.6);
});

test('nitro is faster over the same distance and free of charge when not pressed', () => {
  const a = createCar(0, 0, 0, 2);
  const b = createCar(0, 0, 0, 2);
  run(a, 3, { gas: 1, nitro: true }, CAR);
  run(b, 3, { gas: 1 }, CAR);
  assert.ok(a.z > b.z + 5, `nitro run ${a.z} should beat ${b.z}`);
  assert.ok(a.nitroLeft < 2 && b.nitroLeft === 2);
});

// ---------------------------------------------------------------------------
// 2. Upgrades, paints, derived parameters, save merging
// ---------------------------------------------------------------------------
test('carParams applies every garage upgrade and clamps levels', () => {
  assert.deepEqual(carParams(), { ...CAR });
  const max = carParams({ engine: 5, brakes: 5, handling: 5, nitro: 3 });
  assert.ok(Math.abs(max.maxSpeed - CAR.maxSpeed * 1.3) < 1e-9);
  assert.ok(Math.abs(max.accel - CAR.accel * 1.4) < 1e-9);
  assert.ok(Math.abs(max.brake - CAR.brake * 1.5) < 1e-9);
  assert.ok(Math.abs(max.grip - CAR.grip * 1.4) < 1e-9);
  assert.ok(Math.abs(max.steerMax - CAR.steerMax * 1.15) < 1e-9);
  const clamped = carParams({ engine: 99, brakes: -3, handling: '2' });
  assert.ok(Math.abs(clamped.maxSpeed - CAR.maxSpeed * 1.3) < 1e-9);
  assert.equal(clamped.brake, CAR.brake);
  assert.ok(Math.abs(clamped.grip - CAR.grip * 1.16) < 1e-9);
  const upgraded = createCar(0, 0, 0, 1);
  run(upgraded, 12, { gas: 1 }, carParams({ engine: 5 }));
  assert.ok(upgraded.speed > CAR.maxSpeed, 'engine upgrades really raise the top speed');
});

test('nitro capacity is 1..4 charges of 2 s and refill fills it', () => {
  assert.equal(nitroCapacity({}), 1);
  assert.equal(nitroCapacity({ nitro: 0 }), 1);
  assert.equal(nitroCapacity({ nitro: 1 }), 2);
  assert.equal(nitroCapacity({ nitro: 3 }), 4);
  assert.equal(nitroCapacity({ nitro: 9 }), 4);
  assert.equal(nitroCapacity({ nitro: -2 }), 1);
  const car = createCar(0, 0, 0, 0);
  refillNitro(car, { nitro: 2 });
  assert.equal(car.nitroLeft, 3 * NITRO_SECONDS);
  refillNitro(car, {});
  assert.equal(car.nitroLeft, NITRO_SECONDS);
});

test('buyUpgrade charges the exact costs, respects max level and never mutates input', () => {
  const save = { ...defaultSave(), coins: 10000 };
  const frozen = JSON.parse(JSON.stringify(save));
  const seen = [];
  let cur = save;
  for (let i = 0; i < UPGRADES.engine.levels; i++) {
    const res = buyUpgrade(cur, 'engine');
    assert.ok(res.ok);
    assert.equal(res.cost, UPGRADES.engine.costs[i]);
    seen.push(res.cost);
    cur = res.save;
  }
  assert.deepEqual(seen, UPGRADES.engine.costs);
  assert.equal(cur.upgrades.engine, 5);
  assert.equal(cur.coins, 10000 - UPGRADES.engine.costs.reduce((a, b) => a + b, 0));
  const maxed = buyUpgrade(cur, 'engine');
  assert.equal(maxed.ok, false);
  assert.equal(maxed.reason, 'max');
  assert.equal(maxed.save, cur);
  assert.deepEqual(save, frozen, 'original save object untouched');
  const poor = buyUpgrade({ ...defaultSave(), coins: 10 }, 'brakes');
  assert.equal(poor.ok, false);
  assert.equal(poor.reason, 'coins');
  assert.equal(poor.cost, 150);
  assert.equal(buyUpgrade(save, 'wings').reason, 'unknown');
  assert.equal(upgradeCost('engine', 5), null);
  assert.equal(upgradeCost('engine', -1), null);
  assert.equal(upgradeCost('engine', 0), 200);
  assert.equal(upgradeCost('nitro', 2), 1300);
  assert.equal(upgradeCost('nope', 0), null);
});

test('buyPaint buys once for 100 coins, owned paints switch for free', () => {
  const red = PAINTS.find((p) => p.key === 'crimson').id;
  const poor = buyPaint({ ...defaultSave(), coins: 50 }, red);
  assert.equal(poor.ok, false);
  assert.equal(poor.reason, 'coins');
  assert.equal(poor.cost, PAINT_PRICE);
  const rich = { ...defaultSave(), coins: 150 };
  const bought = buyPaint(rich, red);
  assert.ok(bought.ok);
  assert.equal(bought.cost, 100);
  assert.equal(bought.save.coins, 50);
  assert.equal(bought.save.paint, red);
  assert.ok(bought.save.owned.includes(red));
  assert.equal(rich.coins, 150, 'input save untouched');
  const again = buyPaint(bought.save, red);
  assert.ok(again.ok);
  assert.equal(again.cost, 0);
  assert.equal(again.save.coins, 50);
  assert.equal(again.save.owned.filter((c) => c === red).length, 1);
  assert.equal(buyPaint(bought.save, '#000000').reason, 'unknown');
  assert.equal(selectPaint(bought.save, DEFAULT_PAINT).paint, DEFAULT_PAINT);
  const locked = selectPaint(bought.save, PAINTS[2].id);
  assert.equal(locked, bought.save, 'selectPaint ignores unowned colours');
  assert.equal(PAINTS.length, 6);
  assert.equal(new Set(PAINTS.map((p) => p.id)).size, 6);
  assert.equal(PAINTS[0].id, DEFAULT_PAINT);
});

test('mergeSave repairs partial, corrupt and out-of-range saves', () => {
  assert.deepEqual(mergeSave(null), defaultSave());
  assert.deepEqual(mergeSave('junk'), defaultSave());
  const s = mergeSave({
    coins: '120.9', best: -50,
    upgrades: { engine: 99, brakes: -3, handling: '2', nitro: 1, wings: 4 },
    owned: [PAINTS[1].id, PAINTS[1].id, '#bad', DEFAULT_PAINT],
    paint: PAINTS[1].id,
    settings: {
      control: 'tilt', autoGas: true, camera: 'hood', quality: 'low',
      sound: false, music: false, vibrate: false, controlLang: 'de', tiltSens: 9,
    },
  });
  assert.equal(s.coins, 120.9, 'the wallet keeps euro cents');
  assert.equal(s.best, 0);
  assert.deepEqual(s.upgrades, { engine: 5, brakes: 0, handling: 2, nitro: 1 });
  assert.deepEqual([...s.owned].sort(), [DEFAULT_PAINT, PAINTS[1].id].sort());
  assert.equal(s.paint, PAINTS[1].id);
  assert.equal(s.settings.control, 'tilt');
  assert.equal(s.settings.autoGas, true);
  assert.equal(s.settings.camera, 'hood');
  assert.equal(s.settings.quality, 'low');
  assert.equal(s.settings.sound, false);
  assert.equal(s.settings.music, false);
  assert.equal(s.settings.vibrate, false);
  assert.equal(s.settings.controlLang, 'de');
  assert.equal(s.settings.tiltSens, 2);
  const unowned = mergeSave({ paint: PAINTS[2].id, owned: [] });
  assert.equal(unowned.paint, DEFAULT_PAINT);
  assert.deepEqual(unowned.owned, [DEFAULT_PAINT]);
  const badSettings = mergeSave({ settings: { control: 'wheel', camera: 'orbit', quality: 'ultra', tiltSens: 'x', controlLang: 'fr' } });
  assert.equal(badSettings.settings.control, DEFAULT_SETTINGS.control);
  assert.equal(badSettings.settings.camera, DEFAULT_SETTINGS.camera);
  assert.equal(badSettings.settings.quality, DEFAULT_SETTINGS.quality);
  assert.equal(badSettings.settings.controlLang, 'ar');
  const a = defaultSave();
  const b = defaultSave();
  a.coins = 999;
  a.upgrades.engine = 4;
  a.owned.push(PAINTS[3].id);
  assert.equal(b.coins, 0);
  assert.equal(b.upgrades.engine, 0);
  assert.equal(b.owned.length, 1);
  assert.equal(levelForSave(defaultSave()), 1);
  assert.equal(levelForSave({ upgrades: { engine: 1, brakes: 1 }, career: { trips: 50 } }), 5, 'one level per 25 trips');
});

// ---------------------------------------------------------------------------
// 3. Economy, tips, combo, shift state machine (manual pp.8-10)
// ---------------------------------------------------------------------------
test('daily challenge keys and seeds are stable and date-driven', () => {
  assert.equal(dailyKey(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(dailyKey(new Date(2026, 11, 31)), '2026-12-31');
  assert.equal(dailySeed(new Date(2026, 0, 5)), dailySeed(new Date(2026, 0, 5, 23, 59)));
  assert.notEqual(dailySeed(new Date(2026, 0, 5)), dailySeed(new Date(2026, 0, 6)));
  assert.equal(hashString('abc'), hashString('abc'));
  const ch = dailyChallenge(new Date(2026, 0, 5));
  assert.deepEqual(ch, { key: '2026-01-05', seed: dailySeed(new Date(2026, 0, 5)), id: 'taxi-daily' });
  const rng1 = mulberry32(42);
  const rng2 = mulberry32(42);
  for (let i = 0; i < 20; i++) assert.equal(rng1(), rng2());
  const r = mulberry32(7);
  const values = Array.from({ length: 50 }, r);
  assert.ok(values.every((v) => v >= 0 && v < 1));
});

// ---------------------------------------------------------------------------
// 4. City, road masks, BFS, passengers, navigation, collisions, signals
// ---------------------------------------------------------------------------
test('CITY_1 parses to a 12x12 grid with connected roads and landmarks', () => {
  assert.equal(CITY_1.length, GRID);
  assert.ok(CITY_1.every((row) => row.length === GRID));
  assert.equal(CELLS.length, GRID);
  assert.ok(CELLS.every((row) => row.length === GRID));
  const roads = roadTiles(CELLS);
  assert.ok(roads.length > 30);
  assert.equal(isRoad(CELLS, START.r, START.c), true);
  assert.equal(isRoad(CELLS, 0, 0), false);
  assert.equal(isRoad(CELLS, -1, 0), false);
  const landmarks = [];
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      if (CELLS[r][c].kind === 'landmark') landmarks.push(CELLS[r][c]);
    }
  }
  assert.equal(landmarks.length, 6);
  assert.deepEqual(landmarks.map((l) => l.destKey).sort(), Object.values(LANDMARKS).sort());
  assert.ok(landmarks.every((l) => l.model && l.model.startsWith('lm_')));
  assert.ok(SPOTS.length >= 40);
  assert.ok(BOXES.length > 60);
  assert.equal(BOXES.length + roads.length, GRID * GRID);
  assert.ok(SPOTS.every((s) => Number.isFinite(s.x) && Number.isFinite(s.z)));
});

test('every road tile maps to a canonical mask rotation, and Three rotation matches compass', () => {
  for (const tile of roadTiles(CELLS)) {
    const fit = tileForMask(tile.mask);
    const canon = ROAD_CANON.find((c) => c.type === fit.type);
    assert.ok(canon, `unknown type ${fit.type}`);
    assert.ok(fit.k >= 0 && fit.k < 4);
    const rotated = rotateMask(canon.mask, fit.k);
    if (popcount(tile.mask) >= 2) {
      assert.equal(rotated, tile.mask, `mask ${tile.mask} fits ${fit.type}/${fit.k}`);
    } else {
      // Dead-end stubs (single opening at the city edge) are drawn as straight roads along the opening axis.
      assert.equal(fit.type, 'road_straight');
      assert.equal(rotated & tile.mask, tile.mask, 'straight road covers the dead-end opening');
      assert.equal(fit.k === 1, (tile.mask & 0b1010) !== 0, 'axis matches E/W vs N/S');
    }
  }
  for (let d = 0; d < 4; d++) {
    for (let k = 0; k < 4; k++) {
      const a = -k * Math.PI / 2;
      const v = DIR_VEC[d];
      const x = v.x * Math.cos(a) + v.z * Math.sin(a);
      const z = -v.x * Math.sin(a) + v.z * Math.cos(a);
      const want = DIR_VEC[(d + k) % 4];
      assert.ok(Math.abs(x - want.x) < 1e-9 && Math.abs(z - want.z) < 1e-9, `dir ${d} + ${k} quarter turns`);
    }
  }
  assert.equal(rotateMask(0b0101, 1), 0b1010);
  assert.equal(rotateMask(0b0110, 1), 0b1100);
  assert.equal(tileForMask(0b0001).type, 'road_straight');
  assert.equal(tileForMask(0b1000).type, 'road_straight');
  assert.equal(tileForMask(0b1111).type, 'road_cross');
});

test('junctions have three or four arms and receive traffic lights', () => {
  const junctions = intersections(CELLS);
  assert.ok(junctions.length >= 4);
  for (const j of junctions) {
    assert.ok(popcount(j.mask) >= 3);
    assert.ok(Number.isFinite(j.x) && Number.isFinite(j.z));
    const center = tileCenter(j.r, j.c);
    assert.equal(j.x, center.x);
    assert.equal(j.z, center.z);
  }
  assert.ok(junctions.some((j) => popcount(j.mask) === 4), 'at least one crossroads');
});

test('BFS finds shortest contiguous road paths and returns null when unreachable', () => {
  const start = { r: START.r, c: START.c };
  const dist = bfsTiles(CELLS, start);
  assert.equal(dist[start.r][start.c], 0);
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      if (!isRoad(CELLS, r, c)) {
        assert.equal(dist[r][c], Infinity, `building ${r},${c} unreachable`);
        continue;
      }
      const p = findPath(CELLS, start, { r, c });
      assert.ok(p, `path to ${r},${c}`);
      assert.deepEqual(p[0], start);
      assert.deepEqual(last(p), { r, c });
      assert.equal(p.length, dist[r][c] + 1, 'path length equals BFS distance');
      for (let i = 1; i < p.length; i++) {
        assert.ok(isRoad(CELLS, p[i].r, p[i].c));
        assert.equal(Math.abs(p[i].r - p[i - 1].r) + Math.abs(p[i].c - p[i - 1].c), 1, 'path is contiguous');
      }
      assert.equal(pathLength(p), (p.length - 1) * TILE);
    }
  }
  assert.equal(findPath(CELLS, start, { r: 0, c: 0 }), null);
  assert.equal(findPath(CELLS, { r: 0, c: 0 }, start), null);
  assert.deepEqual(findPath(CELLS, start, start), [start]);
  assert.deepEqual(pathPoints([{ r: 8, c: 2 }]), [{ x: -35, z: 25 }]);
  assert.equal(tileCenter(0, 0).x, -55);
  assert.equal(tileCenter(0, 0).z, -55);
  assert.deepEqual(worldToTile(-35, 25), { r: 8, c: 2 });
  assert.deepEqual(worldToTile(-38, 28), { r: 8, c: 2 });
  assert.deepEqual(worldToTile(-40, 30), { r: 9, c: 2 }, 'exact tile corners round to the south-east tile');
  assert.equal(inBounds(0, 0), true);
  assert.equal(inBounds(12, 0), false);
  assert.equal(polylineLength([{ x: 0, z: 0 }, { x: 3, z: 4 }, { x: 3, z: 14 }]), 15);
});

test('choosePassenger keeps pickups and destinations at least 40 m apart by road', () => {
  const from = { r: START.r, c: START.c };
  const fromDist = bfsTiles(CELLS, from);
  for (let seed = 1; seed <= 40; seed++) {
    const pick = choosePassenger(CELLS, SPOTS, from, mulberry32(seed));
    assert.ok(fromDist[pick.pickup.r][pick.pickup.c] * TILE >= PICKUP_MIN_DIST, `seed ${seed} pickup too close`);
    const pickupDist = bfsTiles(CELLS, { r: pick.pickup.r, c: pick.pickup.c });
    assert.ok(pickupDist[pick.dest.r][pick.dest.c] * TILE >= DEST_MIN_DIST, `seed ${seed} destination too close`);
    assert.ok(pick.path.length >= 2);
    assert.equal(pick.path[0].r, pick.pickup.r);
    assert.equal(pick.path[0].c, pick.pickup.c);
    assert.equal(last(pick.path).r, pick.dest.r);
    assert.equal(last(pick.path).c, pick.dest.c);
    assert.equal(pick.pathMeters, pathLength(pick.path));
    assert.ok(pick.pathMeters >= PICKUP_MIN_DIST);
    assert.ok(STREET_KEYS.includes(pick.streetKey));
    assert.ok(pick.passengerIndex >= 0 && pick.passengerIndex <= 5);
    assert.ok(pick.destKey);
    assert.ok(['landmark', 'street'].includes(pick.destKind));
    const again = choosePassenger(CELLS, SPOTS, from, mulberry32(seed));
    assert.deepEqual(again, pick, 'same seed, same passenger');
  }
  const curbs = curbSpots(CELLS);
  assert.ok(curbs.every((s) => Math.abs(Math.hypot(s.x - tileCenter(s.r, s.c).x, s.z - tileCenter(s.r, s.c).z) - CURB_OFFSET) < 1e-9));
  assert.ok(curbs.every((s) => s.landmarkNum == null || LANDMARKS[s.landmarkNum]));
});

test('navigationInfo points at the next turn, reports remaining distance and route', () => {
  const straight = [{ x: 0, z: 0 }, { x: 0, z: 10 }, { x: 0, z: 20 }];
  const nav = navigationInfo({ x: 0, z: 2 }, straight);
  assert.deepEqual(nav.target, { x: 0, z: 20 });
  assert.ok(Math.abs(nav.total - 18) < 1e-9);
  assert.equal(nav.index, 2);
  assert.equal(nav.remaining.length, 2, 'collinear waypoints between the car and the target are skipped');
  assert.deepEqual(nav.remaining[0], { x: 0, z: 2 });
  assert.deepEqual(nav.remaining[1], { x: 0, z: 20 });
  const corner = [{ x: 0, z: 0 }, { x: 0, z: 10 }, { x: 10, z: 10 }, { x: 10, z: 20 }];
  const turn = navigationInfo({ x: 0, z: 0 }, corner);
  assert.deepEqual(turn.target, { x: 0, z: 10 });
  assert.ok(Math.abs(turn.total - 30) < 1e-9);
  assert.equal(turn.index, 1);
  const atEnd = navigationInfo({ x: 10, z: 20 }, corner);
  assert.deepEqual(atEnd.target, { x: 10, z: 20 });
  assert.ok(atEnd.total < 1e-9);
  assert.equal(navigationInfo({ x: 0, z: 0 }, []), null);
  const one = navigationInfo({ x: 3, z: 4 }, [{ x: 0, z: 0 }]);
  assert.equal(one.target.x, 0);
  assert.equal(one.dist, 5);
  const single = nextTurnInfo({ x: 0, z: 0 }, [{ x: 0, z: 10 }]);
  assert.equal(single.index, 0);
});

test('buildings resolve collisions for a stationary, moving and tunnelling car', () => {
  const boxes = BOXES;
  const inside = createCar(-25, -45, 0, 1); // centre of a building tile
  const hit = resolveBuildings(inside, boxes);
  assert.ok(hit, 'centre-inside-box is resolved');
  assert.equal(circleHitsBoxes(inside, boxes), false);

  const moving = createCar(-35, -45, Math.PI / 2, 1);
  const hits = advanceCar(moving, { gas: 1 }, 3, CAR, boxes);
  assert.ok(hits.length > 0);
  assert.equal(circleHitsBoxes(moving, boxes), false);
  assert.ok(moving.x <= -25 - 4.5 + 1e-6, 'car stops at the wall face');

  const teleport = createCar(-35, -45, Math.PI / 2, 1);
  const big = advanceCar(teleport, { gas: 1 }, 5, CAR, boxes);
  assert.ok(big.length > 5, 'large dt is sub-stepped');
  assert.equal(circleHitsBoxes(teleport, boxes), false);
  assert.ok(Math.abs(teleport.x) <= WORLD_HALF && Math.abs(teleport.z) <= WORLD_HALF);

  const corner = createCar(-29.9, -49.9, 0, 1);
  resolveBuildings(corner, boxes);
  assert.equal(circleHitsBoxes(corner, boxes), false);

  const boundary = createCar(WORLD_HALF + 5, 0, 0, 1);
  const edge = resolveBuildings(boundary, boxes);
  assert.ok(edge && edge.bound);
  assert.ok(boundary.x <= WORLD_HALF - CAR_RADIUS + 1e-9);
  assert.equal(circleHitsBoxes(boundary, boxes), false);
  assert.equal(advanceCar(createCar(0, 0, 0, 1), {}, 0, CAR, boxes).length, 0);
  assert.equal(advanceCar(createCar(0, 0, 0, 1), {}, -1, CAR, boxes).length, 0);
});

test('fuzz: 200 random drives never end inside a building or outside the city', () => {
  let seed = 20260115;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const roads = roadTiles(CELLS);
  for (let i = 0; i < 200; i++) {
    const tile = roads[Math.floor(rng() * roads.length)];
    const center = tileCenter(tile.r, tile.c);
    const car = createCar(center.x + (rng() - 0.5) * 4, center.z + (rng() - 0.5) * 4, rng() * Math.PI * 2, 2);
    const input = { gas: rng() > 0.2 ? 1 : 0, brake: rng() > 0.85 ? 1 : 0, steer: rng() * 2 - 1, handbrake: rng() > 0.9, nitro: rng() > 0.8 };
    const dt = 0.016 + rng() * 1.9;
    advanceCar(car, input, dt, CAR, BOXES);
    assert.equal(circleHitsBoxes(car, BOXES), false, `iteration ${i} penetrated a building`);
    assert.ok(Math.abs(car.x) <= WORLD_HALF + 1e-9, `iteration ${i} x out of bounds`);
    assert.ok(Math.abs(car.z) <= WORLD_HALF + 1e-9, `iteration ${i} z out of bounds`);
    assert.ok(Number.isFinite(car.x) && Number.isFinite(car.z) && Number.isFinite(car.speed));
  }
});

test('traffic lights alternate 6 s green / 1.5 s yellow / 7.5 s red', () => {
  assert.equal(SIGNAL_CYCLE, 15);
  assert.equal(SIGNAL_GREEN, 6);
  assert.equal(SIGNAL_YELLOW, 1.5);
  assert.equal(signalState(0, 'NS'), 'green');
  assert.equal(signalState(5.99, 'NS'), 'green');
  assert.equal(signalState(6, 'NS'), 'yellow');
  assert.equal(signalState(7.49, 'NS'), 'yellow');
  assert.equal(signalState(7.5, 'NS'), 'red');
  assert.equal(signalState(14.99, 'NS'), 'red');
  assert.equal(signalState(15, 'NS'), 'green');
  assert.equal(signalState(0, 'EW'), 'red');
  assert.equal(signalState(7.5, 'EW'), 'green');
  assert.equal(signalState(13.49, 'EW'), 'green');
  assert.equal(signalState(13.5, 'EW'), 'yellow');
  assert.equal(signalState(15, 'EW'), 'red');
  assert.equal(signalState(-1, 'NS'), 'red');
  assert.equal(signalState(30.5, 'EW'), 'red');
  assert.equal(signalState(37.5, 'EW'), 'green', '30 + 7.5 wraps into the EW green window');
  assert.equal(signalState(37.5, 'NS'), 'red');
  assert.equal(axisForDir(0), 'NS');
  assert.equal(axisForDir(2), 'NS');
  assert.equal(axisForDir(1), 'EW');
  assert.equal(axisForDir(3), 'EW');
  assert.equal(axisForVelocity(0.1, 9), 'NS');
  assert.equal(axisForVelocity(-9, 0.1), 'EW');
});

test('ring categories split at 50 m and 90 m with the manual colours', () => {
  assert.equal(ringCategory(0), 'green');
  assert.equal(ringCategory(49.999), 'green');
  assert.equal(ringCategory(50), 'yellow');
  assert.equal(ringCategory(89.999), 'yellow');
  assert.equal(ringCategory(90), 'red');
  assert.equal(ringColor('green'), '#22c55e');
  assert.equal(ringColor('yellow'), '#facc15');
  assert.equal(ringColor('red'), '#ef4444');
  assert.equal(ringColor('other'), '#ffb300');
  assert.equal(DEST_RING_COLOR, '#ffb300');
});

// ---------------------------------------------------------------------------
// 5. Session flow with fake scene + audio (manual pp.8-12, acceptance #4, #9)
// ---------------------------------------------------------------------------
test('keyboard mapping reads WASD/arrows, Space handbrake and Shift nitro', () => {
  assert.deepEqual(readKeyboardKeys(() => false), { gas: 0, brake: 0, steer: 0, handbrake: false, nitro: false });
  const set = new Set(['KeyW', 'KeyD', 'Space', 'ShiftLeft']);
  assert.deepEqual(readKeyboardKeys((c) => set.has(c)), { gas: 1, brake: 0, steer: 1, handbrake: true, nitro: true });
  const arrows = new Set(['ArrowUp', 'ArrowLeft', 'ShiftRight']);
  assert.deepEqual(readKeyboardKeys((c) => arrows.has(c)), { gas: 1, brake: 0, steer: -1, handbrake: false, nitro: true });
  const down = new Set(['KeyS', 'KeyA', 'ArrowDown']);
  const d = readKeyboardKeys((c) => down.has(c));
  assert.equal(d.brake, 1);
  assert.equal(d.steer, -1);
  assert.equal(d.gas, 0);
});

test('gamepad mapping uses RT/LT, left stick, A handbrake and B nitro', () => {
  assert.deepEqual(gamepadInput(null), { gas: 0, brake: 0, steer: 0, handbrake: false, nitro: false, connected: false });
  const pad = {
    connected: true,
    axes: [-0.6, 0.2],
    buttons: [
      { pressed: true, value: 1 }, { pressed: false, value: 0 }, { pressed: false }, { pressed: false },
      { pressed: false }, { pressed: false }, { pressed: false, value: 0.4 }, { pressed: false, value: 0.8 },
    ],
  };
  const gp = gamepadInput(pad);
  assert.equal(gp.connected, true);
  assert.equal(gp.gas, 0.8);
  assert.equal(gp.brake, 0.4);
  assert.equal(gp.steer, -0.6);
  assert.equal(gp.handbrake, true);
  assert.equal(gp.nitro, false);
  const p2 = gamepadInput({ buttons: [{ pressed: true }, { pressed: true }], axes: [5] });
  assert.equal(p2.handbrake, true);
  assert.equal(p2.nitro, true);
  assert.equal(p2.steer, 1, 'stick clamped to 1');
  const empty = gamepadInput({});
  assert.equal(empty.connected, true);
  assert.equal(empty.gas, 0);
  assert.equal(gamepadInput({ buttons: [null, null, null, null, null, null, { value: 2 }, { value: -1 }], axes: [NaN] }).gas, 0);
  assert.equal(gamepadInput({ buttons: [null, null, null, null, null, null, { value: 2 }, { value: -1 }], axes: [NaN] }).brake, 1);
  assert.equal(gamepadInput({ buttons: [null, null, null, null, null, null, { value: 2 }, { value: -1 }], axes: [NaN] }).steer, 0);
});

test('buildInput merges keyboard and gamepad and smooths digital steering', () => {
  const g = createGame({ seed: 5 });
  g.keys.add('KeyW');
  g.keys.add('KeyD');
  let inp = buildInput(g, DT);
  assert.equal(inp.gas, 1);
  assert.equal(inp.steer, 0.25, 'first digital frame moves a quarter of the way');
  for (let i = 0; i < 30; i++) inp = buildInput(g, DT);
  assert.ok(inp.steer > 0.99, `steer approaches 1, got ${inp.steer}`);
  g.keys.delete('KeyD');
  g.keys.add('KeyA');
  for (let i = 0; i < 60; i++) inp = buildInput(g, DT);
  assert.ok(inp.steer < -0.99);
  g.keys.clear();
  for (let i = 0; i < 60; i++) inp = buildInput(g, DT);
  assert.ok(Math.abs(inp.steer) < 1e-6);
  g.keys.add('Space');
  g.keys.add('ShiftRight');
  inp = buildInput(g, DT);
  assert.equal(inp.handbrake, true);
  assert.equal(inp.nitro, true);

  // gamepad inputs OR / max with the keyboard
  g.keys.clear();
  g.keys.add('KeyW');
  g.gamepad = { axes: [0.5], buttons: [{ pressed: true }, { pressed: false }, {}, {}, {}, {}, { value: 0.2 }, { value: 0.5 }] };
  inp = buildInput(g, DT);
  assert.equal(inp.gas, 1, 'max of keyboard and trigger');
  assert.equal(inp.brake, 0.2);
  assert.equal(inp.handbrake, true);
  assert.equal(inp.nitro, false);
  assert.ok(inp.steer > 0 && inp.steer < 0.5, 'gamepad stick feeds the smoothed steer');
  g.keys.clear();
  g.gamepad = null;
  for (let i = 0; i < 60; i++) inp = buildInput(g, DT);
  assert.ok(Math.abs(inp.steer) < 1e-6);
  // invalid dt falls back to 60 fps
  g.keys.add('KeyD');
  inp = buildInput(g, 0);
  assert.ok(Math.abs(inp.steer - 0.25) < 1e-6, `dt=0 behaves like one 60 fps frame, got ${inp.steer}`);
  inp = buildInput(g, NaN);
  assert.ok(Math.abs(inp.steer - (0.25 + 0.75 * 0.25)) < 1e-6);
});

test('touch pad overrides steering only while deflected, keeps keyboard fallback and honours autoGas', () => {
  const g = createGame({ seed: 6 });
  g.touchActive = true;
  g.pad = { left: false, right: false, gas: false, brake: false, drift: false, nitro: false, axisX: 0 };
  let inp = buildInput(g, DT);
  assert.equal(inp.steer, 0);
  assert.equal(inp.gas, 0);
  g.pad.right = true;
  inp = buildInput(g, DT);
  assert.ok(Math.abs(inp.steer - 0.25) < 1e-9);
  assert.equal(inp.gas, 0);
  g.keys.add('KeyA');
  g.keys.add('KeyW');
  inp = buildInput(g, DT);
  assert.ok(inp.steer > 0.4, 'touch buttons override the keyboard steering');
  assert.equal(inp.gas, 1, 'keyboard gas still works alongside touch');
  g.pad.right = false;
  g.pad.left = false;
  inp = buildInput(g, DT);
  inp = buildInput(g, DT);
  assert.ok(inp.steer < 0, 'centered touch falls back to keyboard steering');
  g.pad.gas = true;
  g.pad.brake = true;
  g.pad.drift = true;
  g.pad.nitro = true;
  inp = buildInput(g, DT);
  assert.equal(inp.gas, 1);
  assert.equal(inp.brake, 1);
  assert.equal(inp.handbrake, true);
  assert.equal(inp.nitro, true);
  g.pad.gas = false;
  g.pad.brake = false;
  g.pad.drift = false;
  g.pad.nitro = false;
  g.pad.left = true;
  g.pad.right = true;
  g.keys.clear();
  for (let i = 0; i < 80; i++) inp = buildInput(g, DT);
  assert.ok(Math.abs(inp.steer) < 1e-6, 'left + right cancel out');

  // autoGas only applies to touch pads and yields to the brake pedal.
  g.autoGas = false;
  inp = buildInput(g, DT);
  assert.equal(inp.gas, 0);
  g.autoGas = true;
  inp = buildInput(g, DT);
  assert.equal(inp.gas, 1);
  g.pad.brake = true;
  inp = buildInput(g, DT);
  assert.equal(inp.gas, 0);
  g.keys.add('KeyW');
  inp = buildInput(g, DT);
  assert.equal(inp.gas, 1, 'keyboard gas is independent of autoGas');
  g.keys.clear();
  g.autoGas = false;

  // Without touchActive the pad is ignored completely.
  g.autoGas = true;
  g.pad.brake = false;
  g.pad.gas = true;
  g.pad.right = false;
  g.pad.left = false;
  g.pad.right = true;
  g.touchActive = false;
  for (let i = 0; i < 40; i++) inp = buildInput(g, DT);
  assert.equal(inp.gas, 0);
  assert.ok(Math.abs(inp.steer) < 1e-6);
});

test('tilt and joystick steering are analog, calibrated and clamped', () => {
  const g = createGame({ seed: 7 });
  g.touchActive = true;
  g.pad = { left: false, right: false, gas: false, brake: false, drift: false, nitro: false, axisX: 0 };
  g.touchControl = 'tilt';
  g.tiltZero = 4;
  g.tiltSens = 1;
  g.tiltGamma = 4;
  assert.equal(buildInput(g, DT).steer, 0, 'calibrated neutral tilt steers straight');
  g.tiltGamma = 16.5; // 12.5 deg from calibration -> 0.5
  let inp = buildInput(g, DT);
  assert.ok(Math.abs(inp.steer - 0.25) < 1e-9, 'analog smoothing starts at half the target');
  for (let i = 0; i < 7; i++) inp = buildInput(g, DT);
  assert.ok(inp.steer > 0.49 && inp.steer <= 0.5, `approaches 0.5, got ${inp.steer}`);
  g.tiltGamma = 29; // +25 deg -> full right
  for (let i = 0; i < 20; i++) inp = buildInput(g, DT);
  assert.ok(inp.steer > 0.99);
  g.tiltGamma = -30; // clamped to -1
  for (let i = 0; i < 30; i++) inp = buildInput(g, DT);
  assert.ok(inp.steer < -0.99);
  g.tiltGamma = 4; // back to the calibrated neutral
  for (let i = 0; i < 30; i++) inp = buildInput(g, DT);
  assert.ok(Math.abs(inp.steer) < 0.001);
  g.tiltSens = 2;
  g.tiltGamma = 16.5;
  for (let i = 0; i < 20; i++) inp = buildInput(g, DT);
  assert.ok(inp.steer > 0.99, 'sensitivity doubles the tilt response');
  g.tiltGamma = NaN;
  inp = buildInput(g, DT);
  assert.ok(inp.steer > 0, 'invalid tilt reading is ignored (previous steer decays)');
  g.tiltGamma = 4;

  g.touchControl = 'joystick';
  g.pad.axisX = -0.4;
  for (let i = 0; i < 60; i++) inp = buildInput(g, DT);
  assert.ok(Math.abs(inp.steer + 0.4) < 0.001);
  g.pad.axisX = 0;
  g.pad.left = true; // button flags do not steer in joystick mode
  for (let i = 0; i < 60; i++) inp = buildInput(g, DT);
  assert.ok(Math.abs(inp.steer) < 0.001);
  g.pad.left = false;
  g.pad.axisX = 3;
  for (let i = 0; i < 60; i++) inp = buildInput(g, DT);
  assert.ok(inp.steer > 0.999);
});

test('clamp, steerFromGamma, smoothSteer and nextCamera behave as documented', () => {
  assert.equal(clamp(5, 0, 1), 1);
  assert.equal(clamp(-5, 0, 1), 0);
  assert.equal(clamp(0.3, 0, 1), 0.3);
  assert.equal(steerFromGamma(NaN), 0);
  assert.equal(steerFromGamma(undefined), 0);
  assert.equal(steerFromGamma(0), 0);
  assert.equal(steerFromGamma(12.5), 0.5);
  assert.equal(steerFromGamma(-25), -1);
  assert.equal(steerFromGamma(50), 1);
  assert.equal(steerFromGamma(10, 10), 0, 'zero calibration');
  assert.equal(steerFromGamma(17.5, 5, 1, 25), 0.5);
  assert.equal(steerFromGamma(12.5, 0, 2), 1, 'sensitivity clamps');
  assert.equal(steerFromGamma(12.5, 0, NaN), 0.5, 'bad sensitivity falls back to 1');
  assert.ok(Math.abs(smoothSteer(0, 1, 0.25) - 0.25) < 1e-9);
  assert.equal(smoothSteer(NaN, 1, 0.25), 0.25);
  assert.equal(smoothSteer(0.5, NaN, 0.25), 0.375);
  assert.equal(nextCamera('chase'), 'top');
  assert.equal(nextCamera('top'), 'hood');
  assert.equal(nextCamera('hood'), 'chase');
  assert.equal(nextCamera('other'), 'chase');
  assert.equal(TILT_RANGE, 25);
  assert.equal(steerFromGamma(25, 0, 1, TILT_RANGE), 1);
});

test('layout constants match the manual: badge clearance, 70 px targets, 10 px gaps, minimap <= 90 px', () => {
  assert.equal(BADGE_CLEAR, 62);
  assert.equal(TOUCH_MIN, 70);
  assert.equal(TOUCH_GAP, 10);
  assert.ok(MAP_PHONE <= 90);
  assert.equal(MAP_DESKTOP, 150);
  assert.equal(PHONE_TRAFFIC, 12);
  assert.equal(DESKTOP_TRAFFIC, 25);
  assert.equal(trafficCount('auto', true), 12);
  assert.equal(trafficCount('auto', false), 25);
  assert.equal(trafficCount('low', false), 12);
  assert.equal(trafficCount('high', true), 25);
  assert.equal(mapSize(true), MAP_PHONE);
  assert.equal(mapSize(false), MAP_DESKTOP);
  assert.equal(screenQuality('auto', true), 'low');
  assert.equal(screenQuality('auto', false), 'high');
  assert.equal(screenQuality('high', true), 'high');
  assert.equal(screenQuality('low', false), 'low');
  assert.equal(isTouchDevice(true), true);
  assert.equal(isTouchDevice(false), false);
});

// ---------------------------------------------------------------------------
// 7. Localization: ar / en / de dictionary parity (manual p.14, acceptance #10)
// ---------------------------------------------------------------------------
function leafKeys(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') leafKeys(v, key, out);
    else out[key] = v;
  }
  return out;
}
const AR_LEAVES = leafKeys(DICT.ar);
const EN_LEAVES = leafKeys(DICT.en);
const DE_LEAVES = leafKeys(DICT.de);

test('ar, en and de dictionaries have identical keys and non-empty string values', () => {
  assert.deepEqual(LANGS, ['ar', 'en', 'de']);
  assert.deepEqual(Object.keys(LANG_NAMES).sort(), ['ar', 'de', 'en']);
  const arKeys = Object.keys(AR_LEAVES).sort();
  assert.ok(arKeys.length >= 200, `expected a rich dictionary, got ${arKeys.length} keys`);
  assert.deepEqual(Object.keys(EN_LEAVES).sort(), arKeys, 'en keys match ar');
  assert.deepEqual(Object.keys(DE_LEAVES).sort(), arKeys, 'de keys match ar');
  for (const [name, flat] of [['ar', AR_LEAVES], ['en', EN_LEAVES], ['de', DE_LEAVES]]) {
    for (const [k, v] of Object.entries(flat)) {
      assert.equal(typeof v, 'string', `${name}.${k} is a string`);
      assert.ok(v.trim().length > 0, `${name}.${k} is not empty`);
    }
  }
  // Every passenger, landmark and street the game can select has a name in all three locales.
  for (let i = 0; i < 6; i++) {
    for (const lang of LANGS) assert.ok(DICT[lang].taxi.passengers.names[i], `${lang} passenger ${i}`);
  }
  for (const key of Object.values(LANDMARKS)) {
    for (const lang of LANGS) assert.ok(DICT[lang].taxi.dest.landmarks[key], `${lang} landmark ${key}`);
  }
  for (const key of STREET_KEYS) {
    for (const lang of LANGS) assert.ok(DICT[lang].taxi.dest.streets[key], `${lang} street ${key}`);
  }
});

test('placeholders match across locales and translation falls back safely', () => {
  const varsOf = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  let withVars = 0;
  for (const k of Object.keys(AR_LEAVES)) {
    const a = varsOf(AR_LEAVES[k]);
    if (a.length) withVars++;
    assert.deepEqual(varsOf(EN_LEAVES[k]), a, `en placeholders for ${k}`);
    assert.deepEqual(varsOf(DE_LEAVES[k]), a, `de placeholders for ${k}`);
  }
  assert.ok(withVars >= 20, `expected many parameterised strings, got ${withVars}`);
  assert.equal(translate('en', 'taxi.toast.delivered', { n: 42 }), 'Delivered! +42');
  assert.equal(translate('de', 'taxi.toast.timeBonus', { n: 8 }), '+8s');
  assert.equal(translate('en', 'taxi.toast.delivered', { x: 1 }), 'Delivered! +{n}', 'missing vars stay visible');
  const loading = translate('en', 'common.loadingModels', { done: 3, total: 45 });
  assert.ok(loading.includes('3') && loading.includes('45') && !loading.includes('{'));
  assert.equal(translate('en', 'no.such.key'), 'no.such.key');
  assert.equal(translate('en', 'taxi.toast.delivered.extra'), 'taxi.toast.delivered.extra');
  assert.equal(translate('fr', 'taxi.toast.fast'), translate('ar', 'taxi.toast.fast'), 'unknown locale falls back to Arabic');
  assert.equal(translate('fr', 'taxi.toast.delivered', { n: 1 }), translate('ar', 'taxi.toast.delivered', { n: 1 }));
  assert.equal(makeT('en')('taxi.toast.timeBonus', { n: 8 }), '+8s');
  assert.equal(makeT('ar')('taxi.toast.timeBonus', { n: 8 }), translate('ar', 'taxi.toast.timeBonus', { n: 8 }));
  assert.equal(isRtl('ar'), true);
  assert.equal(isRtl('en'), false);
  assert.equal(isRtl('de'), false);
});

test('number, time and date formatters handle all locales and bad input', () => {
  assert.equal(formatNum(1200, 'en'), '1,200');
  assert.equal(formatNum(1200, 'de'), '1.200');
  assert.equal(formatNum('42.4', 'en'), '42');
  assert.equal(formatNum(NaN, 'en'), '0');
  assert.notEqual(formatNum(1234, 'ar'), formatNum(1234, 'en'));
  assert.equal(formatTime(65, 'en'), '01:05');
  assert.equal(formatTime(0, 'de'), '00:00');
  assert.equal(formatTime(-5, 'ar'), '00:00');
  assert.equal(formatTime(9.2, 'en'), '00:10');
  assert.equal(formatTime(180, 'en'), '03:00');
  assert.equal(formatDec(1.24, 'en', 1), '1.2');
  assert.equal(formatDec(1.26, 'en', 1), '1.3');
  assert.equal(formatDec(2, 'en', 2), '2.00');
  assert.equal(formatDec(1.2, 'de', 1), '1,2');
  assert.equal(formatDec(NaN, 'en', 1), '');
  assert.equal(formatDec('abc', 'en', 1), '');
  const d1 = formatDate('2026-01-05', 'en');
  assert.ok(d1.includes('January') && d1.includes('2026') && d1.includes('5'));
  assert.ok(formatDate(new Date(2026, 0, 5), 'de').includes('2026'));
  assert.ok(formatDate('not a date', 'en').length > 4);
});

test('every literal dictionary key used in the source resolves in all three locales', () => {
  const files = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(js|jsx)$/.test(ent.name)) files.push(full);
    }
  })(path.join(ROOT, 'src'));
  const keys = new Set();
  const patterns = [
    /\bt\(\s*'((?:site|game|common|taxi)\.[A-Za-z0-9_.]+)'/g,
    /pushToast\(\s*g\s*,\s*'([A-Za-z0-9_.]+)'/g,
    /\btranslate\(\s*'[a-z]+'\s*,\s*'([A-Za-z0-9_.]+)'/g,
    /\b(?:key|nameKey|destI18nKey):\s*'((?:site|game|common|taxi)\.[A-Za-z0-9_.]+)'/g,
  ];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const re of patterns) {
      for (const m of src.matchAll(re)) keys.add(m[1]);
    }
  }
  assert.ok(keys.size >= 40, `expected many literal keys, found ${keys.size}`);
  for (const key of keys) {
    for (const lang of LANGS) {
      assert.ok(Object.prototype.hasOwnProperty.call(leafKeys(DICT[lang]), key), `${lang} missing key ${key} used in src`);
    }
  }
  // All toast keys pushed by the session exist too.
  const session = fs.readFileSync(path.join(ROOT, 'src/game/taxiSession.js'), 'utf8');
  const toastKeys = [...session.matchAll(/pushToast\([^,]+,\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(toastKeys.length >= 6);
  for (const key of toastKeys) {
    for (const lang of LANGS) assert.ok(Object.prototype.hasOwnProperty.call(leafKeys(DICT[lang]), key), `${lang} missing toast ${key}`);
  }
});

// ---------------------------------------------------------------------------
// 8. Persistence + leaderboard (acceptance #9)
// ---------------------------------------------------------------------------
test('save helpers use the documented keys, repair corrupt data and never mutate inputs', () => {
  resetMemoryStore();
  assert.equal(SAVE_KEY, 'king:taxi:save');
  assert.equal(BOARD_KEY, 'king:leaderboard');
  assert.equal(BOARD_LIMIT, 50);
  assert.deepEqual(loadSave(), defaultSave());
  const saved = persistSave({
    ...defaultSave(), coins: 420, best: 900,
    upgrades: { engine: 2, brakes: 1, handling: 0, nitro: 1 },
  });
  assert.equal(saved.coins, 420);
  assert.equal(saved.upgrades.engine, 2);
  assert.equal(readStore(SAVE_KEY), JSON.stringify(saved));
  assert.deepEqual(loadSave(), saved);
  writeStore(SAVE_KEY, '{not json');
  assert.deepEqual(loadSave(), defaultSave(), 'corrupt JSON falls back to defaults');
  writeStore(SAVE_KEY, JSON.stringify({ coins: 12, upgrades: { engine: 99 } }));
  const repaired = loadSave();
  assert.equal(repaired.coins, 12);
  assert.equal(repaired.upgrades.engine, 5);
  assert.equal(repaired.upgrades.brakes, 0);
  assert.equal(addCoins(saved, 30).coins, 450);
  assert.equal(addCoins(saved, -30).coins, 420);
  assert.equal(addCoins(saved, 'nope').coins, 420);
  assert.equal(recordBest(saved, 1000).best, 1000);
  assert.equal(recordBest(saved, 100).best, 900);
  assert.equal(recordBest(saved, -5).best, 900);
  assert.equal(saved.best, 900, 'pure helpers never mutate the input');
  resetMemoryStore();
  assert.equal(readStore(SAVE_KEY), null, 'memory store is cleared');
});

test('submitScore ranks shifts, tracks records and daily results, and separates games', () => {
  resetMemoryStore();
  clearBoard();
  const r1 = submitScore('taxi', 100, { date: new Date(2026, 0, 15, 10, 0) });
  assert.equal(r1.rank, 1);
  assert.equal(r1.isRecord, true);
  assert.equal(r1.prevBest, 0);
  assert.equal(r1.best, 100);
  const r2 = submitScore('taxi', 300, { date: new Date(2026, 0, 15, 11, 0) });
  assert.equal(r2.rank, 1);
  assert.equal(r2.isRecord, true);
  assert.equal(r2.prevBest, 100);
  assert.equal(r2.best, 300);
  const r3 = submitScore('taxi', 200, { date: new Date(2026, 0, 15, 12, 0) });
  assert.equal(r3.rank, 2);
  assert.equal(r3.isRecord, false);
  assert.equal(r3.best, 300);
  assert.deepEqual(loadBoard('taxi').map((e) => e.total), [300, 200, 100]);
  // ties keep the earlier shift first
  const tie = submitScore('taxi', 200, { date: new Date(2026, 0, 15, 13, 0) });
  assert.equal(tie.rank, 3);
  assert.deepEqual(loadBoard('taxi').map((e) => e.total), [300, 200, 200, 100]);
  // zero scores are stored but never a record
  const zero = submitScore('taxi', 0);
  assert.equal(zero.isRecord, false);
  assert.equal(zero.best, 300);

  // daily boards are filtered by day + flag
  const day = new Date(2026, 0, 15, 12, 0);
  const d1 = submitScore('taxi', 150, { daily: true, day: '2026-01-15', date: day });
  assert.equal(d1.dailyRank, 1);
  assert.equal(d1.dailyBest, 150);
  assert.equal(d1.dailyRecord, true);
  const d2 = submitScore('taxi', 90, { daily: true, day: '2026-01-15', date: day });
  assert.equal(d2.dailyRank, 2);
  assert.equal(d2.dailyBest, 150);
  assert.equal(d2.dailyRecord, false);
  const d3 = submitScore('taxi', 500, { daily: true, day: '2026-01-16', date: day });
  assert.equal(d3.dailyRank, 1);
  assert.equal(d3.dailyBest, 500);
  assert.equal(d3.rank, 1);
  const nonDaily = submitScore('taxi', 400, { daily: false, day: '2026-01-15', date: day });
  assert.equal(nonDaily.dailyRank, 0);
  assert.equal(loadBoard('taxi').filter((e) => e.daily && e.day === '2026-01-15').length, 2);
  assert.equal(loadBoard('taxi').filter((e) => !e.daily).length, 6, '100, 300, 200, 200, the zero shift and 400');
  // other games keep their own board
  submitScore('other', 999, { date: day });
  clearBoard('taxi');
  assert.equal(loadBoard('taxi').length, 0);
  assert.deepEqual(loadBoard('other').map((e) => e.total), [999]);
  resetMemoryStore();
  clearBoard();
});

test('leaderboard keeps only the best 50 shifts and ignores malformed rows', () => {
  resetMemoryStore();
  clearBoard();
  for (let i = 1; i <= 60; i++) submitScore('taxi', i * 10, { date: new Date(2026, 0, 1, 0, i) });
  const board = loadBoard('taxi');
  assert.equal(board.length, 50);
  assert.equal(board[0].total, 600);
  assert.equal(last(board).total, 110);
  assert.ok(board.every((e, i) => i === 0 || board[i - 1].total >= e.total));
  assert.equal(new Set(board.map((e) => e.id)).size, 50, 'ids are unique');
  writeStore(BOARD_KEY, JSON.stringify({
    taxi: [
      null, { total: 'abc' }, { total: -5 },
      { id: 'x', total: 77, day: 5, daily: 1, ts: 'no', name: 3 },
      { id: 'y', total: 12.9 },
    ],
  }));
  const cleaned = loadBoard('taxi');
  assert.equal(cleaned.length, 2);
  assert.deepEqual(cleaned[0], { id: 'x', total: 77, day: '', daily: true, ts: 0, name: '' });
  assert.deepEqual(cleaned[1], { id: 'y', total: 12, day: '', daily: false, ts: 0, name: '' });
  writeStore(BOARD_KEY, 'garbage');
  assert.deepEqual(loadBoard('taxi'), []);
  resetMemoryStore();
  clearBoard();
});

// ---------------------------------------------------------------------------
// 9. Acceptance contracts: helpers, source-level UI guarantees and shipped assets
//    (build manual pp.19, 35-38)
// ---------------------------------------------------------------------------
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function cssRule(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(esc + '\\s*\\{[^}]*\\}'));
  assert.ok(m, `missing CSS rule ${selector}`);
  return m[0];
}

function glbData(rel) {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  assert.ok(buf.length > 20, `${rel} is not empty`);
  assert.equal(buf.toString('ascii', 0, 4), 'glTF', `${rel} has the glTF magic`);
  assert.equal(buf.readUInt32LE(4), 2, `${rel} is glTF 2.0`);
  assert.equal(buf.readUInt32LE(8), buf.length, `${rel} header length matches the file size`);
  const jsonLen = buf.readUInt32LE(12);
  assert.equal(buf.toString('ascii', 16, 20), 'JSON', `${rel} starts with a JSON chunk`);
  return { buf, json: JSON.parse(buf.toString('utf8', 20, 20 + jsonLen)) };
}

test('roadMask, DIRS and parseCity agree on a hand-made grid', () => {
  const tiny = [
    'BBBBBBBBBBBB',
    'BBBBBBBBBBBB',
    'BBBRRRRBBBBB',
    'BBBRBBRBBBBB',
    'BBBRBBRBBBBB',
    'BBBBRBBBBBBB',
    'BBBBBBBBBBBB',
    'BBBBBBBBBBBB',
    'BBBBBBBBBBBB',
    'BBBBBBBBBBBB',
    'BBBBBBBBBBBB',
    'BBBBBBBBBBBB',
  ];
  assert.deepEqual(DIRS, [[-1, 0], [0, 1], [1, 0], [0, -1]], 'N, E, S, W order');
  assert.deepEqual([1, 2, 4, 8], DIRS.map((_, d) => 1 << d), 'bits N=1, E=2, S=4, W=8');
  const cells = parseCity(tiny);
  assert.equal(cells[2][3].kind, 'road');
  assert.equal(cells[0][0].kind, 'building');
  assert.equal(roadMask(cells, 2, 3), 2 | 4, 'west end: east + south');
  assert.equal(roadMask(cells, 2, 4), 2 | 8, 'top edge: east + west');
  assert.equal(roadMask(cells, 2, 6), 4 | 8, 'corner: south + west');
  assert.equal(roadMask(cells, 3, 3), 1 | 4, 'vertical straight: north + south');
  assert.equal(roadMask(cells, 3, 6), 1 | 4);
  assert.equal(roadMask(cells, 4, 3), 1, 'dead end opens north only');
  assert.equal(roadMask(cells, 4, 6), 1);
  assert.equal(roadMask(cells, 5, 4), 0, 'isolated road tile has no opening');
  assert.equal(roadMask(cells, 0, 0), 0);
  // short rows default to buildings, landmarks parse as a pair of cells
  const short = parseCity(['BBR']);
  assert.equal(short[0][2].kind, 'road');
  assert.equal(short[0][3].kind, 'building');
  assert.equal(short[11][11].kind, 'building');
  const full = parseCity(CITY_1);
  assert.equal(full[1][4].kind, 'landmark');
  assert.equal(full[1][4].model, 'lm_hotel');
  assert.equal(full[1][4].destKey, 'hotel');
  assert.equal(full[1][5].kind, 'landmarkPart');
  assert.equal(full[1][5].part, 1);
  assert.equal(full[1][5].landR, 1);
  assert.equal(full[1][5].landC, 4);
  assert.equal(full[1][9].kind, 'park');
});

test('buildBoxes wraps every solid tile as an AABB centred on the tile and skips roads', () => {
  const boxes = buildBoxes(CELLS);
  const roadCount = roadTiles(CELLS).length;
  assert.equal(boxes.length, GRID * GRID - roadCount);
  assert.ok(boxes.every((b) => b.kind !== 'road'));
  for (const b of boxes) {
    const c = tileCenter(b.r, b.c);
    assert.equal(b.minX, c.x - 4.5);
    assert.equal(b.maxX, c.x + 4.5);
    assert.equal(b.minZ, c.z - 4.5);
    assert.equal(b.maxZ, c.z + 4.5);
  }
  const parks = boxes.filter((b) => b.kind === 'park');
  assert.ok(parks.length >= 2, 'parks are solid too');
  const small = buildBoxes(CELLS, 2);
  assert.ok(small.every((b) => b.maxX - b.minX === 4 && b.maxZ - b.minZ === 4));
  assert.ok(boxes.every((b) => b.minX >= -WORLD_HALF && b.maxX <= WORLD_HALF && b.minZ >= -WORLD_HALF && b.maxZ <= WORLD_HALF));
});

test('manual constants and upgrade tables match the build manual', () => {
  assert.deepEqual(UPGRADE_KEYS, ['engine', 'brakes', 'handling', 'nitro']);
  assert.deepEqual(UPGRADES.engine.costs, [200, 350, 500, 700, 950]);
  assert.deepEqual(UPGRADES.brakes.costs, [150, 250, 350, 450, 600]);
  assert.deepEqual(UPGRADES.handling.costs, [200, 300, 400, 500, 800]);
  assert.deepEqual(UPGRADES.nitro.costs, [600, 900, 1300]);
  assert.equal(UPGRADES.engine.levels, 5);
  assert.equal(UPGRADES.brakes.levels, 5);
  assert.equal(UPGRADES.handling.levels, 5);
  assert.equal(UPGRADES.nitro.levels, 3);
  for (const k of UPGRADE_KEYS) {
    assert.equal(UPGRADES[k].costs.length, UPGRADES[k].levels, `${k} has one price per level`);
    assert.ok(UPGRADES[k].effect.length > 0);
  }
});

test('pushToast defaults to TOAST_TTL, keeps custom TTLs and pruneToasts drops expired ones', () => {
  const g = newSession(105);
  g.toasts = [];
  g.clock = 10;
  const id = pushToast(g, 'taxi.toast.combo', { n: 1.5 }, 'good');
  assert.ok(id > 0);
  assert.equal(g.toasts.length, 1);
  assert.equal(g.toasts[0].ttl, TOAST_TTL);
  assert.equal(g.toasts[0].at, 10);
  assert.equal(g.toasts[0].key, 'taxi.toast.combo');
  assert.equal(TOAST_TTL, 2.4);
  g.clock = 10 + TOAST_TTL - 0.01;
  pruneToasts(g);
  assert.equal(g.toasts.length, 1, 'a toast survives until its TTL elapses');
  g.clock = 10 + TOAST_TTL;
  pruneToasts(g);
  assert.equal(g.toasts.length, 0, 'a toast is removed once its TTL elapsed');
  pushToast(g, 'taxi.toast.fast', null, 'good', 0.5);
  g.clock += 0.4;
  pruneToasts(g);
  assert.equal(g.toasts.length, 1, 'custom TTL kept');
  g.clock += 0.1;
  pruneToasts(g);
  assert.equal(g.toasts.length, 0);
});

test('vibrate respects the player setting and survives missing or throwing navigator.vibrate', () => {
  const g = createGame({ seed: 106 });
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
    g.vibrateOn = false;
    assert.equal(vibrate(g, 20), false, 'disabled in settings');
    g.vibrateOn = true;
    assert.equal(vibrate(g, 20), false, 'unsupported browser');
    const buzz = [];
    Object.defineProperty(globalThis, 'navigator', {
      value: { vibrate: (ms) => { buzz.push(ms); return true; } }, configurable: true, writable: true,
    });
    assert.equal(vibrate(g, 25), true);
    assert.deepEqual(buzz, [25]);
    Object.defineProperty(globalThis, 'navigator', {
      value: { vibrate: () => { throw new Error('blocked'); } }, configurable: true, writable: true,
    });
    assert.equal(vibrate(g, 25), false, 'a throwing vibrate() never breaks the game loop');
  } finally {
    if (orig) Object.defineProperty(globalThis, 'navigator', orig);
  }
});

test('game shell is fixed, unscrollable and honours notches and safe areas', () => {
  const html = readText('index.html');
  assert.match(html, /<meta name="viewport" content="[^"]*width=device-width[^"]*user-scalable=no[^"]*viewport-fit=cover[^"]*"/);
  const css = readText('src/taxi.css');
  const game = cssRule(css, '.game');
  assert.match(game, /position:\s*fixed/);
  assert.match(game, /inset:\s*0/);
  assert.match(game, /overflow:\s*hidden/);
  assert.match(game, /touch-action:\s*none/);
  assert.match(game, /overscroll-behavior:\s*none/);
  for (const side of ['top', 'right', 'bottom', 'left']) {
    assert.ok(css.includes(`env(safe-area-inset-${side})`), `CSS honours env(safe-area-inset-${side})`);
  }
  for (const sel of ['.hud.is-touch .hud-left', '.hud.is-touch .hud-top', '.hud.is-touch .hud-passenger']) {
    const rule = cssRule(css, sel);
    assert.match(
      rule,
      /top:\s*calc\(var\(--badge-clear,\s*62px\)\s*\+\s*env\(safe-area-inset-top\)\)/,
      `${sel} starts below the notch (BADGE_CLEAR = 62px)`,
    );
  }
  assert.ok(BADGE_CLEAR >= 62, 'BADGE_CLEAR clears the notch');
  // the touch pads sit inside the safe-area insets too
  assert.match(cssRule(css, '.tp-left'), /left:\s*calc\(10px \+ env\(safe-area-inset-left\)\)/);
  assert.match(cssRule(css, '.tp-left'), /bottom:\s*calc\(10px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(cssRule(css, '.tp-right'), /right:\s*calc\(10px \+ env\(safe-area-inset-right\)\)/);
  assert.match(cssRule(css, '.tp-right'), /bottom:\s*calc\(10px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(game, /user-select:\s*none/);
});

test('touch controls keep 70 px targets and 10 px gaps and capture pointers', () => {
  assert.equal(TOUCH_MIN, 70);
  assert.equal(TOUCH_GAP, 10);
  const css = readText('src/taxi.css');
  const minus = Math.min(MAP_PHONE, MAP_DESKTOP);
  assert.ok(minus > 0);
  const steer = cssRule(css, '.tp-steer');
  assert.match(steer, /gap:\s*var\(--tp-gap,\s*10px\)/);
  const pedals = cssRule(css, '.tp-pedals');
  assert.match(pedals, /grid-template-columns:\s*repeat\(2,\s*88px\)/);
  assert.match(pedals, /gap:\s*var\(--tp-gap,\s*10px\)/);
  const btn = cssRule(css, '.tp-btn');
  assert.match(btn, /min-width:\s*var\(--tp-min,\s*70px\)/);
  assert.match(btn, /min-height:\s*var\(--tp-min,\s*70px\)/);
  assert.match(btn, /touch-action:\s*none/);
  assert.match(cssRule(css, '.tp-btn--steer'), /width:\s*86px;[\s\S]*height:\s*86px/);
  assert.ok(css.includes('@media (max-height: 480px)'), 'phone landscape breakpoint');
  assert.ok(css.includes('@media (max-height: 380px)'), 'tiny landscape breakpoint');
  assert.ok(css.includes('@media (max-width: 520px)'), 'narrow portrait breakpoint');
  assert.ok(css.includes('prefers-reduced-motion: reduce'));

  const pad = readText('src/components/GameTouchPad.jsx');
  for (const field of ['left', 'right', 'gas', 'brake', 'drift', 'nitro', 'joystick', 'tilt']) {
    assert.ok(pad.includes(`data-tp="${field}"`) || pad.includes('data-tp={field}'), `touch control ${field} is testable`);
  }
  assert.match(pad, /'--badge-clear': `\$\{BADGE_CLEAR\}px`/);
  assert.match(pad, /'--tp-gap': `\$\{TOUCH_GAP\}px`/);
  assert.match(pad, /'--tp-min': `\$\{TOUCH_MIN\}px`/);
  assert.match(pad, /setPointerCapture\(e\.pointerId\)/);
  assert.match(pad, /releasePointerCapture\(e\.pointerId\)/);
  for (const h of ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel']) {
    assert.ok(pad.includes(h), `touch pad handles ${h} for multi-touch`);
  }
  assert.match(pad, /onPointerDown=\{press\}/);
  assert.match(pad, /onPointerUp=\{release\}/);
  assert.match(pad, /onPointerCancel=\{release\}/);
});

test('HUD and screens expose the hooks the UI tests rely on', () => {
  const hud = readText('src/components/TaxiHud.jsx');
  for (const hook of ['pause', 'camera', 'horn', 'map', 'today', 'wallet', 'speed', 'limit', 'fuel', 'meter', 'tow']) {
    assert.ok(hud.includes(`data-hud="${hook}"`), `HUD hook ${hook}`);
  }
  assert.match(hud, /hud-map-canvas \$\{hidden \? 'is-hidden' : ''\}/);
  const screens = readText('src/components/TaxiScreens.jsx');
  for (const m of ['start', 'garage', 'settings']) {
    assert.ok(screens.includes(`data-menu="${m}"`), `menu button ${m}`);
  }
  for (const marker of ['data-upgrade={kind}', 'data-paint={p.key}', 'data-control={mode}', 'data-pause="resume"', 'data-result="total"', 'data-results="again"', 'data-city={c.id}']) {
    assert.ok(screens.includes(marker), `screen hook ${marker}`);
  }
  assert.match(screens, /data-pause="resume"[^>]*autoFocus/, 'pause dialog focuses Resume');
  const css = readText('src/taxi.css');
  const hidden = cssRule(css, '.hud-map-canvas.is-hidden');
  assert.match(hidden, /(display:\s*none|opacity:\s*0[\s\S]*visibility:\s*hidden)/, 'hidden minimap is visually gone');
});

test('tilt steering asks for iOS permission, calibrates at shift start and listens for orientation', () => {
  const src = readText('src/pages/GameTaxi.jsx');
  assert.match(src, /window\.DeviceOrientationEvent/);
  assert.match(src, /typeof D\.requestPermission === 'function'/);
  assert.match(src, /await D\.requestPermission\(\)/);
  assert.match(src, /if \(outcome === 'granted'\)/);
  assert.match(src, /setTiltStatus\('granted'\);\s*g\.calibrateTilt = true;/);
  assert.match(src, /g\.tiltGamma = gamma;\s*g\.tiltSeen = true;\s*if \(g\.calibrateTilt\) \{\s*g\.tiltZero = gamma;\s*g\.calibrateTilt = false;/);
  assert.match(src, /window\.addEventListener\('deviceorientation', onOrient\)/);
  assert.match(src, /window\.removeEventListener\('deviceorientation', onOrient\)/);
  assert.match(src, /const calibrateTilt = useCallback\(\(\) => \{\s*getGame\(\)\.calibrateTilt = true;/, 'recalibrate action');
  assert.match(src, /g\.tiltZero = g\.tiltGamma;\s*g\.calibrateTilt = false;\s*\} else \{\s*g\.tiltZero = 0;\s*g\.calibrateTilt = true;\s*\}/,
    'startShift re-uses the current angle as zero or schedules a fresh calibration');
  assert.match(src, /onCalibrate=\{calibrateTilt\}/);
  assert.match(src, /setTiltStatus\('denied'\)/, 'declined permission falls back to buttons');
  // the pure input layer maps gamma through the shared helper
  const session = readText('src/game/taxiSession.js');
  assert.match(session, /steerFromGamma\(g\.tiltGamma, g\.tiltZero, g\.tiltSens, TILT_RANGE\)/);
  const pad = readText('src/components/GameTouchPad.jsx');
  assert.match(pad, /onCalibrate/);
});

test('minimap is visible when a shift starts and is toggled from the HUD and the keyboard', () => {
  const g = newSession(107);
  assert.equal(g.mapVisible, true, 'session starts with the minimap visible');
  assert.equal(createGame({ seed: 108 }).mapVisible, true);
  const map = makeMapState(g);
  assert.ok(map.car && Number.isFinite(map.car.x) && Number.isFinite(map.car.z));
  assert.ok(map.pickup && map.dest, 'idle map shows the pickup ring and the destination');
  assert.deepEqual(map.pickup, { x: g.offer.pickup.x, z: g.offer.pickup.z, color: ringColor(g.offer.category) });
  assert.ok(Array.isArray(map.route) && map.route.length >= 2, 'map draws the route to the pickup');
  boardNow(g);
  const tripMap = makeMapState(g);
  assert.equal(tripMap.pickup, null, 'pickup disappears once the passenger is aboard');
  assert.ok(tripMap.dest && Array.isArray(tripMap.route) && tripMap.route.length >= 2, 'map shows the drop-off route');
  const src = readText('src/pages/GameTaxi.jsx');
  assert.match(src, /const \[mapVisible, setMapVisible\] = useState\(true\)/, 'page defaults the minimap to visible');
  assert.match(src, /mapRef\.current = makeMapState\(g\);\s*setMapVisible\(true\);/, 'startShift shows the minimap');
  assert.match(src, /g\.mapVisible = false;\s*setMapVisible\(false\);/, 'leaving the shift hides the minimap');
  assert.match(src, /const next = !g\.mapVisible;\s*g\.mapVisible = next;\s*setMapVisible\(next\);/, 'toggleMap flips the minimap');
  assert.match(src, /new URLSearchParams\(window\.location\.search\)\.get\('touch'\)/, '?touch=1 forces the touch UI');
  assert.match(src, /window\.addEventListener\('blur', dropControls\)/, 'blur clears held keys');
  assert.match(src, /document\.addEventListener\('visibilitychange', onVisibility\)/, 'hidden tab pauses the shift');
  assert.match(src, /window\.addEventListener\('keydown'/, 'keyboard controls');
});

const TAXI_MODELS = [
  'arrow_3d',
  'barrier',
  'bench',
  'block_sidewalk',
  'building_a',
  'building_b',
  'building_c',
  'building_d',
  'building_e',
  'building_f',
  'building_g',
  'building_h',
  'building_i',
  'building_j',
  'building_k',
  'building_l',
  'building_m',
  'building_n',
  'building_o',
  'building_p',
  'building_q',
  'building_r',
  'building_s',
  'building_t',
  'bus',
  'bus_stop',
  'car_hatch',
  'car_pickup',
  'car_sedan',
  'car_van',
  'cone',
  'garage',
  'hydrant',
  'lm_fountain',
  'lm_hotel',
  'lm_mall',
  'lm_palace',
  'lm_stadium',
  'lm_station',
  'mailbox',
  'passenger_a',
  'passenger_b',
  'passenger_c',
  'passenger_d',
  'passenger_e',
  'passenger_f',
  'pickup_ring',
  'road_corner',
  'road_cross',
  'road_straight',
  'road_t',
  'street_lamp',
  'taxi',
  'taxi_lod1',
  'taxi_stand',
  'traffic_light',
  'trash_bin',
  'tree',
  'tree_round',
];
const TAXI_PASSENGERS = ['passenger_a', 'passenger_b', 'passenger_c', 'passenger_d', 'passenger_e', 'passenger_f'];
const PASSENGER_CLIPS = ['Cheer', 'Enter', 'Idle', 'Walk', 'Wave'];

test('all 59 Blender models exist as glTF binaries under the 3 MB budget', () => {
  assert.equal(TAXI_MODELS.length, 59);
  const dir = path.join(ROOT, 'public/models/taxi');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.glb')).sort();
  assert.deepEqual(files, TAXI_MODELS.map((n) => `${n}.glb`).sort(), 'exactly the 59 expected GLBs are shipped');
  let total = 0;
  for (const name of TAXI_MODELS) {
    const { buf, json } = glbData(`public/models/taxi/${name}.glb`);
    total += buf.length;
    assert.ok(buf.length > 500 && buf.length < 400 * 1024, `${name}.glb size is sensible (${buf.length} bytes)`);
    assert.ok(Array.isArray(json.meshes) && json.meshes.length > 0, `${name}.glb has meshes`);
    assert.ok(json.asset && String(json.asset.version).startsWith('2.'), `${name}.glb is glTF 2`);
    assert.ok(!/blender/i.test(JSON.stringify(json.extras || {})), `${name}.glb carries no Blender extras`);
  }
  assert.ok(total < 3 * 1024 * 1024, `total model weight ${(total / 1048576).toFixed(2)} MiB must stay under 3 MiB`);
  assert.ok(total > 1.5 * 1024 * 1024, 'models were really built, not stubs');
});

test('taxi faces +Z with wheel pivots at the hub; passengers carry the five clips', () => {
  const { json: taxi } = glbData('public/models/taxi/taxi.glb');
  const byName = Object.fromEntries(taxi.nodes.map((n) => [n.name, n]));
  for (const n of ['body', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR', 'roof_sign', 'brake_lights']) {
    assert.ok(byName[n], `taxi.glb has node ${n}`);
  }
  const t = (n) => byName[n].translation || [0, 0, 0];
  const [flx, fly, flz] = t('wheel_FL');
  const [frx, , frz] = t('wheel_FR');
  const [rlx, , rlz] = t('wheel_RL');
  const [rrx, , rrz] = t('wheel_RR');
  assert.ok(flz > 0 && frz > 0, 'front wheels sit at +Z (glTF / Three.js forward)');
  assert.ok(rlz < 0 && rrz < 0, 'rear wheels sit at -Z');
  assert.ok(flx < 0 && frx > 0 && Math.abs(flx + frx) < 0.01, 'front wheels sit symmetrically either side of the body');
  assert.ok(rlx < 0 && rrx > 0 && Math.abs(rlx + rrx) < 0.01, 'rear wheels sit symmetrically either side of the body');
  assert.ok(Math.abs(flx - rlx) < 0.05 && Math.abs(frx - rrx) < 0.05, 'left/right wheels share the same track');
  assert.ok(Math.abs(flz - frz) < 1e-6 && Math.abs(rlz - rrz) < 1e-6, 'each axle is straight');
  assert.ok(Math.abs(fly - t('wheel_RL')[1]) < 1e-6 && Math.abs(fly - WHEEL_RADIUS) < 0.01, 'hubs sit one wheel radius above the ground');

  // primitives of a node with their POSITION bounds and material name
  const prims = (name) => {
    const node = byName[name];
    assert.ok(node && node.mesh != null, `${name} carries its own mesh`);
    return taxi.meshes[node.mesh].primitives.map((p) => {
      const acc = taxi.accessors[p.attributes.POSITION];
      const mat = taxi.materials[p.material] && taxi.materials[p.material].name;
      return { min: acc.min, max: acc.max, mat };
    });
  };
  // Wheel geometry is modelled around its own hub, so rotating the node spins true (no wobble).
  for (const w of ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']) {
    const parts = prims(w);
    for (const p of parts) {
      if (p.mat === 'hub_dark') continue; // small asymmetric detail (valve/bolt), not part of the rolling radius
      assert.ok(Math.abs(p.min[1] + p.max[1]) < 0.01, `${w} ${p.mat} is centred on the hub in Y`);
      assert.ok(Math.abs(p.min[2] + p.max[2]) < 0.01, `${w} ${p.mat} is centred on the hub in Z`);
    }
    const tire = parts.find((p) => p.mat === 'tire');
    assert.ok(tire, `${w} has a tire`);
    assert.ok(Math.abs((tire.max[1] - tire.min[1]) / 2 - WHEEL_RADIUS) < 0.005, `${w} radius matches WHEEL_RADIUS`);
    assert.ok(Math.abs((tire.max[2] - tire.min[2]) / 2 - WHEEL_RADIUS) < 0.02, `${w} is round in Z too`);
  }
  // The body is authored around the origin, headlights lead at +Z and taillights trail at -Z.
  assert.equal(byName.body.translation, undefined, 'body pivot sits at the origin');
  const body = prims('body');
  const head = body.filter((p) => p.mat === 'headlight');
  assert.ok(head.length, 'body has a headlight material');
  assert.ok(head.every((p) => p.min[2] > 2), 'headlights sit at +Z (front)');
  const brake = prims('brake_lights');
  assert.ok(brake.length && brake.every((p) => p.mat === 'taillight' && p.max[2] < -2), 'brake/tail lights sit at -Z (rear)');
  assert.ok(body.some((p) => p.mat === 'paint_taxi'), 'body carries a paint material the garage can recolour');
  const sign = prims('roof_sign');
  const bodyTop = Math.max(...body.map((p) => p.max[1]));
  assert.ok(sign.length && sign.every((p) => p.min[1] >= 1.4 && p.min[1] <= bodyTop + 0.05), 'roof sign sits on the roof');
  assert.equal((taxi.animations || []).length, 0, 'the taxi has no baked clips; wheels spin in code');

  for (const name of TAXI_PASSENGERS) {
    const { json } = glbData(`public/models/taxi/${name}.glb`);
    const clips = (json.animations || []).map((a) => a.name).sort();
    assert.deepEqual(clips, PASSENGER_CLIPS, `${name}.glb plays Idle/Wave/Walk/Enter/Cheer`);
    const names = new Set(json.nodes.map((n) => n.name));
    assert.ok(json.skins && json.skins.length >= 1, `${name}.glb is skinned`);
    for (const bone of ['root', 'hips', 'spine', 'neck', 'head', 'upper_arm.L', 'upper_arm.R', 'thigh.L', 'thigh.R']) {
      assert.ok(names.has(bone), `${name}.glb has bone node ${bone}`);
    }
  }
});

test('every model has a PNG preview and the cover is a rendered WebP', () => {
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const name of TAXI_MODELS) {
    const rel = `report-img/taxi/${name}.png`;
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `preview missing: ${rel}`);
    const buf = fs.readFileSync(path.join(ROOT, rel));
    assert.ok(buf.length > 1500, `${rel} is a real render (${buf.length} bytes)`);
    assert.deepEqual(buf.subarray(0, 8), pngSig, `${rel} has a PNG signature`);
    assert.ok(buf.readUInt32BE(16) >= 160 && buf.readUInt32BE(20) >= 120, `${rel} has a sensible resolution`);
  }
  for (const extra of ['city.png', 'garage_scene.png', 'garage_backdrop.png', 'taxi_front.png', 'taxi_side.png', 'taxi_top.png', 'cover.webp']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'report-img/taxi', extra)), `extra render missing: ${extra}`);
  }
  const webp = fs.readFileSync(path.join(ROOT, 'public/games/taxi.webp'));
  assert.equal(webp.toString('ascii', 0, 4), 'RIFF');
  assert.equal(webp.toString('ascii', 8, 12), 'WEBP');
  assert.equal(webp.readUInt32LE(4) + 8, webp.length, 'RIFF size matches the file');
  assert.ok(webp.length > 20 * 1024, 'cover is a real render, not a placeholder');
  assert.deepEqual(fs.readFileSync(path.join(ROOT, 'report-img/taxi/cover.webp')), webp, 'the shipped cover is the Blender render');
});

test('Blender CLI scripts follow the manual contract and print RESULT PASS', () => {
  const build = readText('tools/blender/taxi.py');
  const check = readText('tools/blender/check_taxi.py');
  const render = readText('tools/blender/render_taxi.py');
  assert.match(build, /--factory-startup|bpy\.ops\.wm\.read_factory_settings/, 'build is deterministic from factory settings');
  assert.match(build, /public[\\/]+models[\\/]+taxi|models[\\/]+taxi|MODELS_DIR/, 'build writes into public/models/taxi');
  assert.match(check, /print\("RESULT PASS"\)/);
  assert.match(check, /print\("RESULT FAIL/);
  assert.match(check, /wheel_FL/);
  assert.match(check, /animations/);
  assert.match(render, /report-img/);
  assert.match(render, /render\.render/);
  assert.ok(fs.existsSync(path.join(ROOT, 'tools/blender/taxi.py')));
  assert.ok(fs.existsSync(path.join(ROOT, 'tools/blender/check_taxi.py')));
  assert.ok(fs.existsSync(path.join(ROOT, 'tools/blender/render_taxi.py')));
});

// ---------------------------------------------------------------------------
// Review fixes: fair traffic collisions, slow drop-off, waiting-passenger patience
// ---------------------------------------------------------------------------
test('new toast keys exist in every language', () => {
  for (const lang of LANGS) {
    for (const key of ['slowDown', 'gaveUp', 'notYourFault']) {
      assert.equal(typeof DICT[lang].taxi.toast[key], 'string', `${lang}: taxi.toast.${key}`);
    }
  }
});

test('camera occlusion: segment/box entry and clearance along the car->camera line', () => {
  const box = { minX: 2, maxX: 4, minZ: -1, maxZ: 1 };
  assert.ok(Math.abs(segmentBoxEntry(0, 0, 10, 0, box) - 0.2) < 1e-9, 'enters at x=2 of 10');
  assert.equal(segmentBoxEntry(0, 0, 10, 0, box, 1), 0.1, 'padding grows the box');
  assert.equal(segmentBoxEntry(0, 5, 10, 5, box), null, 'passes beside the box');
  assert.equal(segmentBoxEntry(0, 0, 1, 0, box), null, 'stops before the box');
  assert.equal(segmentBoxEntry(3, 0, 10, 0, box), 0, 'starts inside');
  assert.equal(segmentBoxEntry(3, 3, 3, 3, box), null, 'degenerate segment outside');
  assert.equal(cameraClearance(0, 0, 10, 0, []), 1);
  const near = { minX: 1, maxX: 1.5, minZ: -1, maxZ: 1 };
  assert.ok(Math.abs(cameraClearance(0, 0, 10, 0, [box, near]) - 0.1) < 1e-9, 'nearest box wins');
  // A real chase-camera case: the taxi faces a city building; the camera behind it must not end inside a box.
  const b = BOXES.find((x) => x.kind === 'building');
  const cx = (b.minX + b.maxX) / 2;
  const car = { x: cx, z: b.maxZ + 3 };
  const cam = { x: cx, z: b.maxZ - 4 };
  const t = cameraClearance(car.x, car.z, cam.x, cam.z, BOXES, 0.3);
  const camZ = car.z + (cam.z - car.z) * t;
  assert.ok(camZ >= b.maxZ + 0.3 - 1e-9, 'pulled camera stays outside the building');
});

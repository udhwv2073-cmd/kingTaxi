// src/game/taxiSession.js — pure gameplay session loop for King Taxi.
// No DOM, React or Three.js imports: the 3D scene and audio engine are injected as `g.scene` / `g.audio`
// (see GameTaxi.jsx), so the whole shift loop can be unit-tested in Node with tiny fakes.
import {
  PICKUP_RADIUS, PICKUP_MAX_SPEED, PICKUP_HOLD, NITRO_SECONDS, COLLISION_PENALTY,
  DROPOFF_MAX_SPEED, WAIT_PATIENCE,
  createCar, createShift, carParams, nitroCapacity, refillNitro, computeFare, computePar,
  registerPickup, registerCollision, registerViolation, tickShift, completeTrip, expectedFare,
  tripPatience, shiftSummary, dailyKey, dailySeed, mulberry32, defaultSave,
} from './taxiLogic.js';
import {
  TILE, LANE_OFFSET, CITY_1, START, parseCity, buildBoxes, curbSpots, worldToTile, findPath,
  pathPoints, choosePassenger, ringCategory, ringColor, navigationInfo, advanceCar, resolveBuildings,
  tileCenter,
} from './taxiCity.js';
import { readKeyboardKeys, gamepadInput, steerFromGamma, smoothSteer, clamp } from './taxiControls.js';
import { TILT_RANGE } from './taxiUi.js';
import { persistSave, addCoins, recordBest, submitScore } from '../lib/save.js';
import { formatNum, formatDec } from '../i18n/dict.js';

export const CELLS = parseCity(CITY_1);
export const BOXES = buildBoxes(CELLS);
export const SPOTS = curbSpots(CELLS);
export const TOAST_TTL = 2.4;
export const SPAWN_DELAY = 1.6;
export const COLLISION_COOLDOWN = 1.5;
export const DEST_RING_COLOR = '#ffb300';

const SPAWN_START = tileCenter(START.r, START.c);

function emptyInput() {
  return { gas: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
}

export function resetInput(g) {
  g.input = emptyInput();
  return g.input;
}

// ---------------------------------------------------------------------------
// Game object
// ---------------------------------------------------------------------------
export function createGame(overrides = {}) {
  const g = {
    seed: overrides.seed != null ? overrides.seed : (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0,
    rng: overrides.rng || null,
    rngOverride: overrides.rng || null,
    daily: false,
    dateKey: dailyKey(),
    car: createCar(SPAWN_START.x + LANE_OFFSET, SPAWN_START.z, START.heading, NITRO_SECONDS),
    shift: createShift(),
    params: carParams(),
    nitroCap: NITRO_SECONDS,
    save: defaultSave(),
    input: emptyInput(),
    keys: new Set(),
    pad: null,
    gamepad: null,
    touchActive: false,
    touchControl: 'buttons',
    autoGas: false,
    tiltGamma: 0,
    tiltZero: 0,
    tiltSens: 1,
    tiltSeen: false,
    calibrateTilt: false,
    toasts: [],
    toastId: 0,
    offer: null,
    route: null,
    routeTile: null,
    tripRoute: null,
    nav: null,
    hold: 0,
    holdActive: false,
    slowWarned: false,
    spawnTimer: 0,
    collisionCd: 0,
    signalTime: 0,
    clock: 0,
    lastBeepSec: -1,
    mapVisible: true,
    vibrateOn: true,
    summary: null,
    result: null,
    resultDate: null,
    scene: null,
    audio: null,
  };
  return Object.assign(g, overrides, { keys: overrides.keys || new Set(), input: emptyInput(), toasts: [] });
}

// ---------------------------------------------------------------------------
// Input (keyboard + gamepad + phone touch, merged every frame)
// ---------------------------------------------------------------------------
export function buildInput(g, dt) {
  const kb = readKeyboardKeys((code) => g.keys.has(code));
  const gp = gamepadInput(g.gamepad);
  let gas = Math.max(kb.gas, gp.gas);
  let brake = Math.max(kb.brake, gp.brake);
  let steer = clamp(kb.steer + gp.steer, -1, 1);
  let handbrake = kb.handbrake || gp.handbrake;
  let nitro = kb.nitro || gp.nitro;
  let analog = false;

  const pad = g.pad;
  if (g.touchActive && pad) {
    let touchSteer = 0;
    if (g.touchControl === 'tilt') touchSteer = steerFromGamma(g.tiltGamma, g.tiltZero, g.tiltSens, TILT_RANGE);
    else if (g.touchControl === 'joystick') touchSteer = pad.axisX || 0;
    else touchSteer = (pad.right ? 1 : 0) - (pad.left ? 1 : 0);
    if (Math.abs(touchSteer) > 0.001) {
      steer = clamp(touchSteer, -1, 1);
      analog = g.touchControl !== 'buttons';
    }
    if (pad.gas || (g.autoGas && !pad.brake)) gas = 1;
    if (pad.brake) brake = 1;
    if (pad.drift) handbrake = true;
    if (pad.nitro) nitro = true;
  }

  const d = Number.isFinite(dt) && dt > 0 ? dt : 1 / 60;
  const k = analog ? 0.5 : 0.25;
  const rate = 1 - Math.pow(1 - k, d * 60);
  const inp = g.input;
  inp.gas = clamp(gas, 0, 1);
  inp.brake = clamp(brake, 0, 1);
  inp.steer = smoothSteer(inp.steer, steer, rate);
  inp.handbrake = !!handbrake;
  inp.nitro = !!nitro;
  return inp;
}

// ---------------------------------------------------------------------------
// Toasts (stored as dictionary keys; localized when the HUD snapshot is built)
// ---------------------------------------------------------------------------
export function pushToast(g, key, vars = null, kind = 'info', ttl = TOAST_TTL) {
  g.toastId += 1;
  g.toasts.push({ id: g.toastId, key, vars, kind, ttl, at: g.clock });
  return g.toastId;
}

export function pruneToasts(g) {
  if (!g.toasts.length) return;
  g.toasts = g.toasts.filter((t) => g.clock - t.at < t.ttl);
}

export function fmtVars(vars, lang = 'ar') {
  if (!vars) return vars;
  const out = {};
  for (const key of Object.keys(vars)) {
    const v = vars[key];
    if (typeof v === 'number') out[key] = Number.isInteger(v) ? formatNum(v, lang) : formatDec(v, lang, 1);
    else out[key] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Passengers, routes and destinations
// ---------------------------------------------------------------------------
function updateOfferRoute(g, tile) {
  const offer = g.offer;
  if (!offer) return;
  const key = `${tile.r},${tile.c}`;
  if (g.routeTile === key && g.route) return;
  g.routeTile = key;
  const goal = { r: offer.pickup.r, c: offer.pickup.c };
  const path = findPath(CELLS, tile, goal);
  let pts = pathPoints(path || [tile, goal]);
  const last = pts[pts.length - 1];
  if (Math.hypot(last.x - offer.pickup.x, last.z - offer.pickup.z) > 0.5) {
    pts = [...pts, { x: offer.pickup.x, z: offer.pickup.z }];
  }
  g.route = pts;
  g.nav = navigationInfo(g.car, g.route);
}
export { updateOfferRoute };

export function refreshNav(g) {
  if (g.shift.trip && g.tripRoute) g.nav = navigationInfo(g.car, g.tripRoute);
  else if (g.offer && g.route) g.nav = navigationInfo(g.car, g.route);
  else g.nav = null;
  return g.nav;
}

export function addOffer(g, { defer = false } = {}) {
  g.offer = null;
  g.route = null;
  g.routeTile = null;
  g.nav = null;
  g.hold = 0;
  g.holdActive = false;
  if (defer) {
    g.spawnTimer = SPAWN_DELAY;
    return null;
  }
  g.spawnTimer = 0;
  const fromTile = worldToTile(g.car.x, g.car.z);
  if (!g.rng) g.rng = mulberry32((g.seed >>> 0) || 1);
  const pick = choosePassenger(CELLS, SPOTS, fromTile, g.rng);
  const category = ringCategory(pick.pathMeters);
  g.offer = {
    pickup: pick.pickup,
    dest: pick.dest,
    destKey: pick.destKey,
    destKind: pick.destKind,
    streetKey: pick.streetKey,
    passengerIndex: pick.passengerIndex,
    path: pick.path,
    pathPts: pick.pathPts,
    pathMeters: pick.pathMeters,
    fare: computeFare(pick.pathMeters),
    par: computePar(pick.pathMeters),
    category,
    nameKey: `taxi.passengers.names.${pick.passengerIndex}`,
    destI18nKey: `${pick.destKind === 'landmark' ? 'taxi.dest.landmarks' : 'taxi.dest.streets'}.${pick.destKey}`,
    holding: 0,
    waited: 0,
  };
  updateOfferRoute(g, fromTile);
  if (g.scene) {
    g.scene.passengerWait(pick.passengerIndex, pick.pickup);
    g.scene.setRing({ x: pick.pickup.x, z: pick.pickup.z, color: ringColor(category), category });
  }
  return g.offer;
}

// ---------------------------------------------------------------------------
// Shift lifecycle
// ---------------------------------------------------------------------------
export function startShift(g, { daily = false, now = new Date() } = {}) {
  g.daily = !!daily;
  g.dateKey = dailyKey(now);
  if (!g.rngOverride) {
    g.rng = daily
      ? mulberry32(dailySeed(now))
      : mulberry32(((Date.now() & 0xffffffff) ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  } else {
    g.rng = g.rngOverride;
  }
  const upgrades = (g.save && g.save.upgrades) || {};
  g.params = carParams(upgrades);
  g.nitroCap = nitroCapacity(upgrades) * NITRO_SECONDS;
  g.car = createCar(SPAWN_START.x + LANE_OFFSET, SPAWN_START.z, START.heading, g.nitroCap);
  g.shift = createShift({ daily: g.daily });
  g.offer = null;
  g.route = null;
  g.routeTile = null;
  g.tripRoute = null;
  g.nav = null;
  g.hold = 0;
  g.holdActive = false;
  g.spawnTimer = 0;
  g.collisionCd = 0;
  g.signalTime = 0;
  g.clock = 0;
  g.lastBeepSec = -1;
  g.mapVisible = true;
  g.toasts = [];
  g.toastId = 0;
  g.summary = null;
  g.result = null;
  g.resultDate = null;
  g.keys.clear();
  resetInput(g);
  if (g.pad) {
    g.pad.left = false; g.pad.right = false; g.pad.gas = false;
    g.pad.brake = false; g.pad.drift = false; g.pad.nitro = false; g.pad.axisX = 0;
  }
  addOffer(g);
  refreshNav(g);
  if (g.scene && g.scene.setArrow) g.scene.setArrow(g.nav && g.nav.target ? g.nav.target : null);
  return g;
}

function deliverTrip(g) {
  const trip = g.shift.trip;
  if (!trip) return null;
  const pay = completeTrip(g.shift);
  g.tripRoute = null;
  pushToast(g, 'taxi.toast.delivered', { n: pay.total }, 'good');
  if (pay.veryFast) pushToast(g, 'taxi.toast.fast', null, 'good');
  else if (g.shift.combo > 1.05) pushToast(g, 'taxi.toast.combo', { n: g.shift.combo }, 'good');
  pushToast(g, 'taxi.toast.timeBonus', { n: pay.timeBonus }, 'good');
  if (g.audio) {
    g.audio.cash();
    if (pay.veryFast) g.audio.combo(g.shift.combo);
  }
  if (g.scene) {
    g.scene.passengerCheer(trip.passengerIndex, trip.dest);
    g.scene.setRing(null);
    g.scene.setArrow(null);
  }
  refillNitro(g.car, g.save.upgrades);
  addOffer(g, { defer: true });
  return pay;
}

// Test / debug helper: finish the current trip right now, wherever the taxi is.
export function completeTripNow(g) {
  if (!g.shift.trip) return null;
  const pay = deliverTrip(g);
  refreshNav(g);
  if (g.scene && g.scene.setArrow) g.scene.setArrow(g.nav && g.nav.target ? g.nav.target : null);
  return pay;
}

export function finishShift(g) {
  const summary = shiftSummary(g.shift);
  const date = new Date();
  const result = submitScore('taxi', summary.total, { daily: g.shift.daily, day: g.dateKey, date });
  let save = addCoins(g.save, summary.coins);
  save = recordBest(save, summary.total);
  g.save = persistSave(save);
  g.summary = summary;
  g.result = result;
  g.resultDate = g.dateKey;
  g.offer = null;
  g.route = null;
  g.routeTile = null;
  g.tripRoute = null;
  g.nav = null;
  g.hold = 0;
  g.holdActive = false;
  g.spawnTimer = 0;
  g.toasts = [];
  g.mapVisible = false;
  g.keys.clear();
  resetInput(g);
  g.clock = 0;
  if (g.scene) {
    g.scene.setRing(null);
    g.scene.setArrow(null);
    g.scene.passengerHide();
    g.scene.setMode('showroom');
  }
  if (g.audio) {
    g.audio.setEngine({ speed: 0, throttle: 0, boost: false, active: false });
    g.audio.setSkid(0);
    g.audio.countdown(true);
  }
  return summary;
}

export function vibrate(g, ms) {
  if (!g.vibrateOn) return false;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
      return true;
    }
  } catch { /* not supported */ }
  return false;
}

// ---------------------------------------------------------------------------
// One simulation step while the shift is running. Returns true when the shift ended.
// ---------------------------------------------------------------------------
export function stepPlaying(g, dt) {
  if (!(dt > 0)) return false;
  if (g.shift.ended) return true;
  g.clock += dt;
  pruneToasts(g);
  if (g.collisionCd > 0) g.collisionCd = Math.max(0, g.collisionCd - dt);
  g.signalTime += dt;

  if (g.spawnTimer > 0) {
    g.spawnTimer -= dt;
    if (g.spawnTimer <= 0) addOffer(g);
  }

  const events = tickShift(g.shift, dt);
  for (const ev of events) {
    if (ev.type === 'angry') {
      if (g.scene) g.scene.passengerHide();
      pushToast(g, 'taxi.toast.angry', null, 'bad');
      if (g.audio) g.audio.angry();
      g.tripRoute = null;
      addOffer(g, { defer: true });
    }
  }
  for (const ev of events) {
    if (ev.type === 'shiftOver') {
      finishShift(g);
      return true;
    }
  }

  // countdown beeps for the last 10 seconds
  if (g.shift.timeLeft <= 10 && g.shift.timeLeft > 0) {
    const sec = Math.ceil(g.shift.timeLeft);
    if (sec !== g.lastBeepSec) {
      g.lastBeepSec = sec;
      if (g.audio) g.audio.countdown(false);
    }
  }

  const car = g.car;
  const inp = buildInput(g, dt);
  const prevTile = worldToTile(car.x, car.z);

  const wallHits = advanceCar(car, inp, dt, g.params, BOXES);
  const trafficHit = g.scene && g.scene.collideTraffic ? g.scene.collideTraffic(car) : null;
  // Traffic nudges can shove the taxi towards a kerb building: resolve again so it never penetrates.
  const postHit = resolveBuildings(car, BOXES);
  if (postHit) wallHits.push(postHit);
  const tile = worldToTile(car.x, car.z);

  // collisions (buildings / traffic) with a 1.5 s cooldown so scraping a wall counts once.
  // Traffic that rams the taxi (atFault === false) still shakes and crashes, but is not penalised.
  if ((wallHits.length > 0 || trafficHit) && g.collisionCd <= 0) {
    g.collisionCd = COLLISION_COOLDOWN;
    const atFault = wallHits.length > 0 || !trafficHit || trafficHit.atFault !== false;
    if (atFault) {
      registerCollision(g.shift);
      pushToast(g, 'taxi.toast.collision', { n: COLLISION_PENALTY }, 'bad');
    } else {
      pushToast(g, 'taxi.toast.notYourFault', null, 'info');
    }
    const power = clamp(Math.abs(car.speed) / 18 + 0.45, 0.45, 1.4);
    if (g.scene && g.scene.shake) g.scene.shake(0.55);
    if (g.audio) g.audio.crash(power);
    vibrate(g, 30);
  }

  // red-light running: entering a signalised junction while its axis is red
  if (g.scene && g.scene.signalViolationAt) {
    const violation = g.scene.signalViolationAt(prevTile, tile, g.signalTime);
    if (violation) {
      registerViolation(g.shift);
      pushToast(g, 'taxi.toast.redLight', null, 'bad');
      if (g.audio) g.audio.beep(300, 0.2, 0.14);
    }
  }

  if (g.shift.trip) {
    const trip = g.shift.trip;
    const d = Math.hypot(car.x - trip.dest.x, car.z - trip.dest.z);
    if (d <= PICKUP_RADIUS) {
      if (Math.hypot(car.vx, car.vz) < DROPOFF_MAX_SPEED) deliverTrip(g);
      else if (!g.slowWarned) {
        g.slowWarned = true;
        pushToast(g, 'taxi.toast.slowDown', null, 'info');
      }
    }
  } else if (g.offer && !g.holdActive && (g.offer.waited += dt) >= WAIT_PATIENCE) {
    // the waiting passenger gave up: they walk away and someone else calls a taxi
    g.shift.missed += 1;
    if (g.scene) {
      g.scene.passengerHide();
      g.scene.setRing(null);
    }
    pushToast(g, 'taxi.toast.gaveUp', null, 'bad');
    if (g.audio) g.audio.angry();
    addOffer(g, { defer: true });
  } else if (g.offer) {
    const offer = g.offer;
    const tileKey = `${tile.r},${tile.c}`;
    if (tileKey !== g.routeTile || !g.route) updateOfferRoute(g, tile);
    const d = Math.hypot(car.x - offer.pickup.x, car.z - offer.pickup.z);
    const speed = Math.hypot(car.vx, car.vz);
    if (d <= PICKUP_RADIUS && speed < PICKUP_MAX_SPEED) {
      if (!g.holdActive) {
        g.holdActive = true;
        g.hold = 0;
        if (g.scene) g.scene.passengerEnter();
        if (g.audio) g.audio.door();
      }
      g.hold += dt;
      offer.holding = g.hold;
      if (g.hold >= PICKUP_HOLD) {
        registerPickup(g.shift, {
          pickup: offer.pickup, dest: offer.dest, destKey: offer.destKey, destKind: offer.destKind,
          streetKey: offer.streetKey, passengerIndex: offer.passengerIndex, path: offer.path,
          pathPts: offer.pathPts, pathMeters: offer.pathMeters, fare: offer.fare, par: offer.par,
          category: offer.category, nameKey: offer.nameKey, destI18nKey: offer.destI18nKey,
        });
        g.tripRoute = [...offer.pathPts, { x: offer.dest.x, z: offer.dest.z }];
        g.offer = null;
        g.route = null;
        g.routeTile = null;
        g.hold = 0;
        g.holdActive = false;
        g.slowWarned = false;
        pushToast(g, 'taxi.pickup.boarded', null, 'good');
        if (g.scene) g.scene.setRing({ x: offer.dest.x, z: offer.dest.z, color: DEST_RING_COLOR });
      }
    } else if (g.holdActive) {
      g.holdActive = false;
      g.hold = 0;
      offer.holding = 0;
      if (g.scene) g.scene.passengerWait(offer.passengerIndex, offer.pickup);
    } else {
      g.hold = 0;
      offer.holding = 0;
    }
  }

  refreshNav(g);
  if (g.scene && g.scene.setArrow) g.scene.setArrow(g.nav && g.nav.target ? g.nav.target : null);
  return false;
}

// ---------------------------------------------------------------------------
// HUD + minimap snapshots
// ---------------------------------------------------------------------------
function tripDestKey(tr) {
  if (tr.destI18nKey) return tr.destI18nKey;
  return `${tr.destKind === 'landmark' ? 'taxi.dest.landmarks' : 'taxi.dest.streets'}.${tr.destKey}`;
}

export function makeHud(g, t, lang = 'ar') {
  const s = g.shift;
  const tr = s.trip;
  const o = g.offer;
  const dist = g.nav ? Math.round(g.nav.total) : 0;
  let offer = null;
  let trip = null;
  if (tr) {
    trip = {
      name: t(tr.nameKey || `taxi.passengers.names.${tr.passengerIndex}`),
      dest: t(tripDestKey(tr)),
      paid: expectedFare(s),
      combo: s.combo,
      patience: tripPatience(tr),
      dist,
    };
  } else if (o) {
    offer = {
      name: t(o.nameKey),
      dest: t(o.destI18nKey),
      fare: Math.round(o.fare),
      holding: g.holdActive ? g.hold : 0,
      holdTime: PICKUP_HOLD,
      patience: Math.max(0, Math.min(1, 1 - (o.waited || 0) / WAIT_PATIENCE)),
      category: o.category,
      dist,
    };
  }
  return {
    daily: s.daily,
    dateKey: g.dateKey,
    timeLeft: s.timeLeft,
    money: s.money,
    speedKmh: Math.abs(g.car.speed) * 3.6,
    nitroLeft: g.car.nitroLeft,
    nitroCap: g.nitroCap,
    offer,
    trip,
    toasts: g.toasts.map((x) => ({ id: x.id, text: t(x.key, fmtVars(x.vars, lang)), kind: x.kind })),
  };
}

export function makeMapState(g) {
  const o = g.offer;
  const tr = g.shift.trip;
  let pickup = null;
  let dest = null;
  if (tr) {
    dest = { x: tr.dest.x, z: tr.dest.z };
  } else if (o) {
    pickup = { x: o.pickup.x, z: o.pickup.z, color: ringColor(o.category) };
    dest = { x: o.dest.x, z: o.dest.z };
  }
  let route = null;
  if (g.nav && Array.isArray(g.nav.remaining) && g.nav.remaining.length > 1) route = g.nav.remaining;
  else if (tr && g.tripRoute) route = g.tripRoute;
  else if (g.route) route = g.route;
  return {
    car: { x: g.car.x, z: g.car.z, heading: g.car.heading },
    pickup,
    dest,
    route,
  };
}

// Tile size is re-exported for tests that reason about world coordinates.
export { TILE };

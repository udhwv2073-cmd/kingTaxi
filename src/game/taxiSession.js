// src/game/taxiSession.js — pure gameplay session loop for the King Taxi simulator.
// No DOM, React or Three.js imports: the 3D scene and audio engine are injected as `g.scene` / `g.audio`
// (see GameTaxi.jsx), so the whole working day can be unit-tested in Node with tiny fakes.
//
// There is no timer: the driver works a day in a city for as long as they like, earns real taximeter fares,
// pays for fuel and fines, and ends the day ("Feierabend") whenever they want. Money goes straight into the
// persistent wallet (save.coins, in euro) after every ride.
import {
  PICKUP_RADIUS, PICKUP_MAX_SPEED, PICKUP_HOLD, NITRO_SECONDS, DROPOFF_MAX_SPEED, WAIT_PATIENCE,
  FUEL_TANK, TOW_FEE, SPEED_TOLERANCE,
  createCar, createDay, carParams, nitroCapacity, refillNitro, estimateFare, computePar, stepCar,
  registerPickup, registerCollision, registerViolation, registerSpeeding, registerFuel, registerTow, tickDay,
  completeTrip, tripMood, daySummary, addDayToCareer, fuelUse, fuelPower, refuelAmount, round2,
  mulberry32, defaultSave,
} from './taxiLogic.js';
import { ringCategory, ringColor, navigationInfo } from './taxiCity.js';
import {
  CAR_RADIUS, collideCity, findRoute, choosePassengerOn, speedLimitAt, signalViolation, cameraPassed,
  nearestFuel, nearestEdge,
} from './roadNet.js';
import { trainingCity } from './gridCity.js';
import { readKeyboardKeys, gamepadInput, steerFromGamma, smoothSteer, clamp } from './taxiControls.js';
import { TILT_RANGE } from './taxiUi.js';
import { persistSave } from '../lib/save.js';
import { formatNum, formatDec } from '../i18n/dict.js';

export const TOAST_TTL = 2.4;
export const SPAWN_DELAY = 1.6;
export const COLLISION_COOLDOWN = 1.5;
export const SCRAPE_SPEED = 2.5; // m/s into a wall below which a touch is only a scrape (no crash, no lost stars)
export const DEST_RING_COLOR = '#ffb300';
export const ROUTE_REFRESH = 1;        // s between re-routing checks
export const OFF_ROUTE = 12;           // metres away from the route before the navigation recalculates
export const FUEL_STOP_RADIUS = 7;     // metres from a pump to start filling up
export const FUEL_STOP_SPEED = 1;      // m/s — the taxi must stand still to refuel
export const LOW_FUEL = 5;             // litres: warning
export const TOO_FAST_MARGIN = 10;     // km/h over the limit before a passenger complains
export const TOO_FAST_AFTER = 2;       // seconds of speeding before the complaint
export const TOO_FAST_COOLDOWN = 8;

function emptyInput() {
  return { gas: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
}

export function resetInput(g) {
  g.input = emptyInput();
  return g.input;
}

function spawnCar(city, nitro) {
  const s = city.start;
  return createCar(s.x, s.z, s.heading, nitro);
}

// ---------------------------------------------------------------------------
// Game object
// ---------------------------------------------------------------------------
export function createGame(overrides = {}) {
  const city = overrides.city || trainingCity();
  const g = {
    seed: overrides.seed != null ? overrides.seed : (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0,
    rng: overrides.rng || null,
    rngOverride: overrides.rng || null,
    city,
    car: spawnCar(city, NITRO_SECONDS),
    day: createDay({ city: city.id }),
    params: carParams(),
    nitroCap: NITRO_SECONDS,
    save: defaultSave(),
    fuel: FUEL_TANK,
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
    routeTarget: null,
    routeTimer: 0,
    nav: null,
    hold: 0,
    holdActive: false,
    slowWarned: false,
    spawnTimer: 0,
    collisionCd: 0,
    signalTime: 0,
    clock: 0,
    refueling: false,
    fuelWarned: false,
    emptyWarned: false,
    tooFastFor: 0,
    tooFastCd: 0,
    limit: null,
    mapVisible: true,
    vibrateOn: true,
    summary: null,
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
    if (typeof v === 'number') out[key] = Number.isInteger(v) ? formatNum(v, lang) : formatDec(v, lang, 2);
    else out[key] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Physics with the city's walls (fixed 60 Hz sub-steps)
// ---------------------------------------------------------------------------
export function advanceInCity(car, input, dt, P, city, opts = {}) {
  const { radius = CAR_RADIUS, bounce = 0.3, maxStep = 1 / 60 } = opts;
  const hits = [];
  if (!(dt > 0)) return hits;
  const n = Math.max(1, Math.min(360, Math.ceil(dt / maxStep - 1e-9)));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    stepCar(car, input, h, P);
    const hit = collideCity(city, car, radius, bounce);
    if (hit && !hit.bound) hits.push(hit);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
function routeTarget(g) {
  if (g.day.trip) return g.day.trip.dest;
  if (g.offer) return g.offer.pickup;
  return null;
}

function distanceToPolyline(p, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2));
    best = Math.min(best, Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t)));
  }
  return best;
}

// Recalculate the route when the target changes or the taxi left the suggested route.
export function updateRoute(g, force = false) {
  const target = routeTarget(g);
  if (!target) {
    g.route = null;
    g.routeTarget = null;
    g.nav = null;
    return null;
  }
  const changed = g.routeTarget !== target;
  const off = g.route && g.route.length > 1 ? distanceToPolyline(g.car, g.route) > OFF_ROUTE : true;
  if (force || changed || (g.routeTimer <= 0 && off)) {
    const r = findRoute(g.city, g.car, target);
    let pts = r ? r.pts : [{ x: g.car.x, z: g.car.z }];
    const last = pts[pts.length - 1];
    if (Math.hypot(last.x - target.x, last.z - target.z) > 0.5) pts = [...pts, { x: target.x, z: target.z }];
    g.route = pts;
    g.routeTarget = target;
    g.routeTimer = ROUTE_REFRESH;
  }
  g.nav = navigationInfo(g.car, g.route);
  return g.nav;
}

export function refreshNav(g) {
  if (!routeTarget(g)) {
    g.nav = null;
    return null;
  }
  if (!g.route) return updateRoute(g, true);
  g.nav = navigationInfo(g.car, g.route);
  return g.nav;
}

function syncArrow(g) {
  if (g.scene && g.scene.setArrow) g.scene.setArrow(g.nav && g.nav.target ? g.nav.target : null);
}

// ---------------------------------------------------------------------------
// Passengers and destinations
// ---------------------------------------------------------------------------
// How a destination is shown: grid landmarks are translated, real places and streets keep their own names.
export function destLabel(kind, key, name, streetKey = null) {
  if (key) return { key: `taxi.dest.landmarks.${key}`, text: null };
  if (name) return { key: null, text: name };
  if (streetKey) return { key: `taxi.dest.streets.${streetKey}`, text: null };
  return { key: kind === 'place' ? 'taxi.dest.place' : 'taxi.dest.unnamed', text: null };
}

export function addOffer(g, { defer = false } = {}) {
  g.offer = null;
  g.route = null;
  g.routeTarget = null;
  g.nav = null;
  g.hold = 0;
  g.holdActive = false;
  if (defer) {
    g.spawnTimer = SPAWN_DELAY;
    return null;
  }
  g.spawnTimer = 0;
  if (!g.rng) g.rng = mulberry32((g.seed >>> 0) || 1);
  const pick = choosePassengerOn(g.city, g.car, g.rng, g.city.meta || {});
  if (!pick) return null;
  const category = ringCategory(pick.pathMeters / (g.city.kind === 'grid' ? 1 : 10));
  g.offer = {
    pickup: pick.pickup,
    dest: pick.dest,
    destKind: pick.destKind,
    destKey: pick.destKey,
    destName: pick.destName,
    label: destLabel(pick.destKind, pick.destKey, pick.destName, pick.destStreetKey),
    passengerIndex: pick.passengerIndex,
    pathPts: pick.pathPts,
    pathMeters: pick.pathMeters,
    estimate: estimateFare(pick.pathMeters),
    par: computePar(pick.pathMeters),
    category,
    nameKey: `taxi.passengers.names.${pick.passengerIndex}`,
    holding: 0,
    waited: 0,
  };
  updateRoute(g, true);
  if (g.scene) {
    g.scene.passengerWait(pick.passengerIndex, pick.pickup);
    g.scene.setRing({ x: pick.pickup.x, z: pick.pickup.z, color: ringColor(category), category });
  }
  return g.offer;
}

// ---------------------------------------------------------------------------
// Working day lifecycle
// ---------------------------------------------------------------------------
export function setCity(g, city) {
  g.city = city;
  if (g.scene && g.scene.setCity) g.scene.setCity(city);
  return city;
}

export function startDay(g, { city = null } = {}) {
  if (city) setCity(g, city);
  g.rng = g.rngOverride || mulberry32(((Date.now() & 0xffffffff) ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  const upgrades = (g.save && g.save.upgrades) || {};
  g.params = carParams(upgrades);
  g.nitroCap = nitroCapacity(upgrades) * NITRO_SECONDS;
  g.car = spawnCar(g.city, g.nitroCap);
  g.day = createDay({ city: g.city.id });
  g.fuel = g.save && Number.isFinite(g.save.fuel) ? g.save.fuel : FUEL_TANK;
  g.offer = null;
  g.route = null;
  g.routeTarget = null;
  g.routeTimer = 0;
  g.nav = null;
  g.hold = 0;
  g.holdActive = false;
  g.spawnTimer = 0;
  g.collisionCd = 0;
  g.signalTime = 0;
  g.clock = 0;
  g.refueling = false;
  g.fuelWarned = g.fuel <= LOW_FUEL;
  g.emptyWarned = false;
  g.tooFastFor = 0;
  g.tooFastCd = 0;
  g.limit = speedLimitAt(g.city, g.car.x, g.car.z);
  g.mapVisible = true;
  g.toasts = [];
  g.toastId = 0;
  g.summary = null;
  g.keys.clear();
  resetInput(g);
  if (g.pad) {
    g.pad.left = false; g.pad.right = false; g.pad.gas = false;
    g.pad.brake = false; g.pad.drift = false; g.pad.nitro = false; g.pad.axisX = 0;
  }
  if (g.save) g.save = { ...g.save, city: g.city.id };
  addOffer(g);
  refreshNav(g);
  syncArrow(g);
  if (g.fuel <= LOW_FUEL) pushToast(g, 'taxi.toast.lowFuel', null, 'bad', 4);
  return g;
}

function earn(g, amount) {
  g.save = persistSave({ ...g.save, coins: round2(Math.max(0, g.save.coins + amount)), fuel: g.fuel });
}

function deliverTrip(g) {
  const trip = g.day.trip;
  if (!trip) return null;
  const pay = completeTrip(g.day);
  earn(g, pay.total);
  pushToast(g, 'taxi.toast.paid', { fare: pay.fare, tip: pay.tip }, 'good', 3.2);
  pushToast(g, 'taxi.toast.rating', { n: pay.stars }, pay.stars >= 4 ? 'good' : 'info', 3.2);
  if (g.audio) g.audio.cash();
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
  if (!g.day.trip) return null;
  const pay = deliverTrip(g);
  refreshNav(g);
  syncArrow(g);
  return pay;
}

// The driver calls it a day: summary, career statistics, save.
export function endDay(g) {
  g.day.ended = true;
  const summary = daySummary(g.day);
  const save = {
    ...g.save,
    fuel: Math.round(g.fuel * 100) / 100,
    city: g.city.id,
    career: addDayToCareer(g.save.career, summary),
    best: Math.max(g.save.best || 0, Math.round(summary.total)),
  };
  g.save = persistSave(save);
  g.summary = summary;
  g.offer = null;
  g.route = null;
  g.routeTarget = null;
  g.nav = null;
  g.hold = 0;
  g.holdActive = false;
  g.spawnTimer = 0;
  g.toasts = [];
  g.mapVisible = false;
  g.refueling = false;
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
    if (g.audio.fuel) g.audio.fuel(false);
  }
  return summary;
}

// Out of fuel (or simply stuck): a tow truck brings the taxi to the nearest fuel station with 5 litres.
export function requestTow(g) {
  const st = nearestFuel(g.city, g.car.x, g.car.z);
  if (!st) return false;
  const fee = registerTow(g.day, TOW_FEE);
  g.fuel = Math.max(g.fuel, 5);
  earn(g, -fee);
  const near = nearestEdge(g.city, st.x, st.z, 40);
  const heading = near ? Math.atan2(near.tx, near.tz) : g.car.heading;
  g.car = createCar(st.x, st.z, heading, g.car.nitroLeft);
  g.emptyWarned = false;
  g.routeTimer = 0;
  updateRoute(g, true);
  pushToast(g, 'taxi.toast.towed', { n: fee }, 'bad', 3.5);
  return true;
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
// One simulation step while the day is running.
// ---------------------------------------------------------------------------
export function stepPlaying(g, dt) {
  if (!(dt > 0)) return false;
  if (g.day.ended) return true;
  g.clock += dt;
  pruneToasts(g);
  if (g.collisionCd > 0) g.collisionCd = Math.max(0, g.collisionCd - dt);
  if (g.tooFastCd > 0) g.tooFastCd = Math.max(0, g.tooFastCd - dt);
  g.routeTimer -= dt;
  g.signalTime += dt;
  const city = g.city;

  if (g.spawnTimer > 0) {
    g.spawnTimer -= dt;
    if (g.spawnTimer <= 0) addOffer(g);
  }

  const car = g.car;
  const inp = buildInput(g, dt);
  const power = fuelPower(g.fuel);
  const driveInput = power < 1 ? { ...inp, gas: inp.gas * power, nitro: false } : inp;
  const prev = { x: car.x, z: car.z };

  const wallHits = advanceInCity(car, driveInput, dt, g.params, city);
  const trafficHit = g.scene && g.scene.collideTraffic ? g.scene.collideTraffic(car) : null;
  // Traffic nudges can shove the taxi towards a wall: resolve again so it never penetrates.
  const postHit = collideCity(city, car);
  if (postHit && !postHit.bound) wallHits.push(postHit);

  const moved = Math.hypot(car.x - prev.x, car.z - prev.z);
  const speed = Math.hypot(car.vx, car.vz);
  const kmh = speed * 3.6;
  tickDay(g.day, dt, moved, speed);

  // fuel
  if (g.fuel > 0) {
    g.fuel = Math.max(0, g.fuel - fuelUse(moved, driveInput.gas, dt));
    if (g.fuel <= LOW_FUEL && !g.fuelWarned) {
      g.fuelWarned = true;
      pushToast(g, 'taxi.toast.lowFuel', null, 'bad', 4);
    }
    if (g.fuel <= 0 && !g.emptyWarned) {
      g.emptyWarned = true;
      pushToast(g, 'taxi.toast.outOfFuel', null, 'bad', 5);
    }
  }
  const station = nearestFuel(city, car.x, car.z);
  const atPump = station && station.d <= FUEL_STOP_RADIUS && speed < FUEL_STOP_SPEED;
  if (atPump && g.fuel < FUEL_TANK - 0.01) {
    const { litres, cost } = refuelAmount(g.fuel, g.save.coins, dt);
    if (!g.refueling) {
      g.refueling = true;
      if (g.audio && g.audio.fuel) g.audio.fuel(true);
      if (litres <= 0) pushToast(g, 'taxi.toast.noMoney', null, 'bad');
    }
    if (litres > 0) {
      g.fuel = Math.min(FUEL_TANK, g.fuel + litres);
      registerFuel(g.day, cost);
      g.save = { ...g.save, coins: round2(Math.max(0, g.save.coins - cost)) };
      if (g.fuel > LOW_FUEL) g.fuelWarned = false;
      if (g.fuel > 0) g.emptyWarned = false;
      if (g.fuel >= FUEL_TANK - 0.01) {
        pushToast(g, 'taxi.toast.tankFull', { n: g.day.fuelCost }, 'good');
        earn(g, 0);
      }
    }
  } else if (g.refueling) {
    g.refueling = false;
    if (g.audio && g.audio.fuel) g.audio.fuel(false);
    earn(g, 0); // persist wallet + fuel after a stop at the pump
  }

  // collisions (buildings / traffic) with a 1.5 s cooldown so scraping a wall counts once.
  // Traffic that rams the taxi (atFault === false) still shakes and crashes, but is not counted.
  const wallImpact = wallHits.reduce((m, h) => Math.max(m, h.impact || 0), 0);
  const wallCrash = wallHits.length > 0 && wallImpact >= SCRAPE_SPEED;
  if ((wallCrash || trafficHit) && g.collisionCd <= 0) {
    g.collisionCd = COLLISION_COOLDOWN;
    const atFault = wallCrash || !trafficHit || trafficHit.atFault !== false;
    if (atFault) {
      registerCollision(g.day);
      pushToast(g, g.day.trip ? 'taxi.toast.collisionTrip' : 'taxi.toast.collision', null, 'bad');
    } else {
      pushToast(g, 'taxi.toast.notYourFault', null, 'info');
    }
    const p = clamp(Math.abs(car.speed) / 18 + 0.45, 0.45, 1.4);
    if (g.scene && g.scene.shake) g.scene.shake(0.55);
    if (g.audio) g.audio.crash(p);
    vibrate(g, 30);
  }

  // red-light running
  const violation = signalViolation(city, prev, car, g.signalTime);
  if (violation && speed > 2) {
    registerViolation(g.day);
    pushToast(g, 'taxi.toast.redLight', null, 'bad');
    if (g.audio) g.audio.beep(300, 0.2, 0.14);
  }

  // speed limits: speed cameras fine you, passengers complain
  g.limit = speedLimitAt(city, car.x, car.z) ?? g.limit;
  const cam = cameraPassed(city, prev, car);
  if (cam && kmh > cam.limit + SPEED_TOLERANCE) {
    const over = Math.round(kmh - cam.limit - SPEED_TOLERANCE);
    const fine = registerSpeeding(g.day, over);
    earn(g, -fine);
    pushToast(g, 'taxi.toast.flashed', { n: fine, over }, 'bad', 3.5);
    if (g.scene && g.scene.flash) g.scene.flash();
    if (g.audio) g.audio.beep(1400, 0.08, 0.2);
  }
  if (g.day.trip && g.limit && kmh > g.limit + TOO_FAST_MARGIN) {
    g.tooFastFor += dt;
    if (g.tooFastFor >= TOO_FAST_AFTER && g.tooFastCd <= 0) {
      g.day.trip.speeding += 1;
      g.tooFastCd = TOO_FAST_COOLDOWN;
      pushToast(g, 'taxi.toast.tooFast', null, 'bad');
    }
  } else g.tooFastFor = 0;

  if (g.day.trip) {
    const trip = g.day.trip;
    const d = Math.hypot(car.x - trip.dest.x, car.z - trip.dest.z);
    if (d <= PICKUP_RADIUS) {
      if (speed < DROPOFF_MAX_SPEED) deliverTrip(g);
      else if (!g.slowWarned) {
        g.slowWarned = true;
        pushToast(g, 'taxi.toast.slowDown', null, 'info');
      }
    }
  } else if (g.offer && !g.holdActive && (g.offer.waited += dt) >= WAIT_PATIENCE) {
    // the waiting passenger gave up: they walk away and someone else calls a taxi
    g.day.missed += 1;
    if (g.scene) {
      g.scene.passengerHide();
      g.scene.setRing(null);
    }
    pushToast(g, 'taxi.toast.gaveUp', null, 'bad');
    if (g.audio) g.audio.angry();
    addOffer(g, { defer: true });
  } else if (g.offer) {
    const offer = g.offer;
    const d = Math.hypot(car.x - offer.pickup.x, car.z - offer.pickup.z);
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
        registerPickup(g.day, {
          pickup: offer.pickup, dest: offer.dest, destKind: offer.destKind, destKey: offer.destKey,
          destName: offer.destName, label: offer.label, passengerIndex: offer.passengerIndex,
          pathPts: offer.pathPts, pathMeters: offer.pathMeters, estimate: offer.estimate, par: offer.par,
          category: offer.category, nameKey: offer.nameKey,
        });
        g.offer = null;
        g.hold = 0;
        g.holdActive = false;
        g.slowWarned = false;
        g.tooFastFor = 0;
        pushToast(g, 'taxi.pickup.boarded', null, 'good');
        if (g.scene) g.scene.setRing({ x: offer.dest.x, z: offer.dest.z, color: DEST_RING_COLOR });
        updateRoute(g, true);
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

  updateRoute(g);
  syncArrow(g);
  return false;
}

// ---------------------------------------------------------------------------
// HUD + minimap snapshots
// ---------------------------------------------------------------------------
function labelText(t, label) {
  if (!label) return '';
  return label.key ? t(label.key) : label.text;
}

export function makeHud(g, t, lang = 'ar') {
  const s = g.day;
  const tr = s.trip;
  const o = g.offer;
  const dist = g.nav ? Math.round(g.nav.total) : 0;
  let offer = null;
  let trip = null;
  if (tr) {
    trip = {
      name: t(tr.nameKey || `taxi.passengers.names.${tr.passengerIndex}`),
      dest: labelText(t, tr.label),
      meter: tr.meter,
      mood: tripMood(tr),
      dist,
    };
  } else if (o) {
    offer = {
      name: t(o.nameKey),
      dest: labelText(t, o.label),
      fare: o.estimate,
      holding: g.holdActive ? g.hold : 0,
      holdTime: PICKUP_HOLD,
      patience: Math.max(0, Math.min(1, 1 - (o.waited || 0) / WAIT_PATIENCE)),
      category: o.category,
      dist,
    };
  }
  const station = nearestFuel(g.city, g.car.x, g.car.z);
  return {
    city: g.city.id,
    money: s.money,
    wallet: g.save ? g.save.coins : 0,
    speedKmh: Math.abs(g.car.speed) * 3.6,
    limit: g.limit,
    fuel: g.fuel,
    fuelCap: FUEL_TANK,
    refueling: g.refueling,
    outOfFuel: g.fuel <= 0,
    fuelDist: station ? Math.round(station.d) : null,
    nitroLeft: g.car.nitroLeft,
    nitroCap: g.nitroCap,
    offer,
    trip,
    toasts: g.toasts.map((x) => ({ id: x.id, text: t(x.key, fmtVars(x.vars, lang)), kind: x.kind })),
  };
}

export function makeMapState(g) {
  const o = g.offer;
  const tr = g.day.trip;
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
  else if (g.route) route = g.route;
  return {
    city: g.city,
    car: { x: g.car.x, z: g.car.z, heading: g.car.heading },
    pickup,
    dest,
    route,
  };
}

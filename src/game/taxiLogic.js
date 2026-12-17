// src/game/taxiLogic.js — pure rules for King Taxi (no three.js / DOM imports)
// Everything in this file is deterministic and unit-tested in tests/taxi.test.js.

export const CAR = Object.freeze({
  maxSpeed: 22, accel: 9, brake: 18, reverseAccel: 6, maxReverse: 6,
  drag: 0.25, grip: 8, driftGrip: 1.5, steerMax: 0.6, steerSpeed: 6, wheelBase: 2.7,
});

export const WHEEL_RADIUS = 0.34;
export const PICKUP_RADIUS = 4;
export const PICKUP_MAX_SPEED = 2;
export const PICKUP_HOLD = 0.6;
export const DROPOFF_MAX_SPEED = 4;   // m/s — the taxi must slow down to let the passenger out
export const WAIT_PATIENCE = 45;      // s — a waiting passenger gives up and walks away after this
export const NITRO_SECONDS = 2;
export const NITRO_BOOST_SPEED = 1.35;
export const NITRO_BOOST_ACCEL = 1.6;

// ---------------------------------------------------------------------------
// Driving physics (verbatim model from the build manual, page 7)
// ---------------------------------------------------------------------------
export function createCar(x = 0, z = 0, heading = 0, nitroLeft = 1) {
  return { x, z, heading, vx: 0, vz: 0, speed: 0, steer: 0, nitroLeft };
}

// input: { gas:0..1, brake:0..1, steer:-1..1 (+1 = right), handbrake:bool, nitro:bool }
export function stepCar(car, input, dt, P = CAR) {
  const gas = input.gas || 0;
  const brake = input.brake || 0;
  const steerIn = input.steer || 0;
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading); // forward (+Z when heading=0)
  const rx = -fz, rz = fx;                                        // right vector
  let vf = car.vx * fx + car.vz * fz;                             // forward speed
  let vr = car.vx * rx + car.vz * rz;                             // sideways speed
  const boost = !!input.nitro && car.nitroLeft > 0;
  const max = P.maxSpeed * (boost ? NITRO_BOOST_SPEED : 1);
  vf += gas * P.accel * (boost ? NITRO_BOOST_ACCEL : 1) * dt;
  if (brake) vf -= (vf > 0.5 ? P.brake : P.reverseAccel) * brake * dt;
  vf = Math.max(-P.maxReverse, Math.min(max, vf)) * (1 - P.drag * dt);
  vr *= Math.max(0, 1 - (input.handbrake ? P.driftGrip : P.grip) * dt);
  const steerLimit = P.steerMax * (1 - 0.55 * Math.min(1, Math.abs(vf) / P.maxSpeed));
  car.steer += (steerIn * steerLimit - car.steer) * Math.min(1, P.steerSpeed * dt);
  car.heading -= (vf / P.wheelBase) * Math.tan(car.steer) * dt;   // steer +1 = right
  car.vx = fx * vf + rx * vr;
  car.vz = fz * vf + rz * vr;
  car.x += car.vx * dt;
  car.z += car.vz * dt;
  car.speed = vf;
  if (boost) car.nitroLeft = Math.max(0, car.nitroLeft - dt);
  return car;
}

// Visual wheel pose: front wheels steer, all wheels roll. wheels = { fl, fr, rl, rr }
// Works with THREE.Object3D rotations and with plain { rotation: {order,x,y,z} } test doubles.
export function updateWheels(wheels, car, dt, radius = WHEEL_RADIUS) {
  const roll = (car.speed / radius) * dt;
  for (const key of ['fl', 'fr', 'rl', 'rr']) {
    const w = wheels && wheels[key];
    if (!w || !w.rotation) continue;
    w.rotation.order = 'YXZ';
    if (key === 'fl' || key === 'fr') w.rotation.y = -car.steer;
    w.rotation.x += roll;
  }
}

// ---------------------------------------------------------------------------
// Upgrades, paints, save data
// ---------------------------------------------------------------------------
export const UPGRADE_KEYS = ['engine', 'brakes', 'handling', 'nitro'];
export const UPGRADES = Object.freeze({
  engine: { levels: 5, costs: [200, 350, 500, 700, 950], effect: 'maxSpeed +6% · accel +8% / level' },
  brakes: { levels: 5, costs: [150, 250, 350, 450, 600], effect: 'brake +10% / level' },
  handling: { levels: 5, costs: [200, 300, 400, 500, 800], effect: 'grip +8% · steerMax +3% / level' },
  nitro: { levels: 3, costs: [600, 900, 1300], effect: 'nitro charges 1 → 4' },
});

export const DEFAULT_PAINT = '#F6C21B';
export const PAINT_PRICE = 100;
export const PAINTS = Object.freeze([
  { id: '#F6C21B', key: 'amber' },
  { id: '#EF4444', key: 'crimson' },
  { id: '#3B82F6', key: 'sky' },
  { id: '#22C55E', key: 'mint' },
  { id: '#8B5CF6', key: 'violet' },
  { id: '#F1F5F9', key: 'pearl' },
]);

export const DEFAULT_SETTINGS = Object.freeze({
  control: 'buttons', autoGas: false, camera: 'chase', quality: 'auto', sound: true, music: true, vibrate: true,
});

export function defaultSave() {
  return {
    coins: 0, best: 0, fuel: FUEL_TANK, city: 'training', career: defaultCareer(),
    upgrades: { engine: 0, brakes: 0, handling: 0, nitro: 0 },
    paint: DEFAULT_PAINT, owned: [DEFAULT_PAINT],
    settings: { ...DEFAULT_SETTINGS, controlLang: 'ar' },
  };
}

// Merge anything read from disk over the defaults so old / partial saves never crash.
export function mergeSave(raw) {
  const base = defaultSave();
  if (!raw || typeof raw !== 'object') return base;
  const save = {
    ...base,
    coins: Number.isFinite(+raw.coins) ? Math.max(0, round2(+raw.coins)) : 0,
    best: Number.isFinite(+raw.best) ? Math.max(0, Math.floor(+raw.best)) : 0,
    fuel: Number.isFinite(+raw.fuel) ? Math.max(0, Math.min(FUEL_TANK, +raw.fuel)) : FUEL_TANK,
    city: typeof raw.city === 'string' && /^[a-z0-9-]{1,24}$/.test(raw.city) ? raw.city : 'training',
    career: mergeCareer(raw.career),
    upgrades: { ...base.upgrades },
    owned: [DEFAULT_PAINT],
    paint: DEFAULT_PAINT,
    settings: { ...base.settings },
  };
  if (raw.upgrades) {
    for (const k of UPGRADE_KEYS) {
      const v = Math.floor(+raw.upgrades[k] || 0);
      save.upgrades[k] = Math.max(0, Math.min(UPGRADES[k].levels, v));
    }
  }
  if (Array.isArray(raw.owned)) {
    for (const c of raw.owned) {
      if (PAINTS.some((p) => p.id === c) && !save.owned.includes(c)) save.owned.push(c);
    }
    if (raw.owned.includes(DEFAULT_PAINT) === false && !save.owned.includes(DEFAULT_PAINT)) save.owned.unshift(DEFAULT_PAINT);
  }
  if (PAINTS.some((p) => p.id === raw.paint) && save.owned.includes(raw.paint)) save.paint = raw.paint;
  if (raw.settings && typeof raw.settings === 'object') {
    const s = raw.settings;
    if (['buttons', 'joystick', 'tilt'].includes(s.control)) save.settings.control = s.control;
    if (typeof s.autoGas === 'boolean') save.settings.autoGas = s.autoGas;
    if (['chase', 'top', 'hood'].includes(s.camera)) save.settings.camera = s.camera;
    if (['auto', 'low', 'high'].includes(s.quality)) save.settings.quality = s.quality;
    if (typeof s.sound === 'boolean') save.settings.sound = s.sound;
    if (typeof s.music === 'boolean') save.settings.music = s.music;
    if (typeof s.vibrate === 'boolean') save.settings.vibrate = s.vibrate;
    if (['ar', 'en', 'de'].includes(s.controlLang)) save.settings.controlLang = s.controlLang;
    if (Number.isFinite(+s.tiltSens)) save.settings.tiltSens = Math.max(0.5, Math.min(2, +s.tiltSens));
  }
  return save;
}

function mergeCareer(raw) {
  const base = defaultCareer();
  if (!raw || typeof raw !== 'object') return base;
  const out = { ...base };
  for (const k of Object.keys(base)) {
    const v = +raw[k];
    if (Number.isFinite(v) && v >= 0) out[k] = k === 'earned' || k === 'fines' || k === 'km' ? Math.round(v * 100) / 100 : Math.floor(v);
  }
  return out;
}

export function levelForSave(save) {
  const u = save.upgrades || {};
  const upgrades = UPGRADE_KEYS.reduce((n, k) => n + (u[k] || 0), 0);
  const trips = (save.career && save.career.trips) || 0;
  return 1 + upgrades + Math.floor(trips / 25);
}

export function upgradeCost(kind, level) {
  const def = UPGRADES[kind];
  if (!def || level < 0 || level >= def.levels) return null;
  return def.costs[level];
}

// Returns { ok, save, cost, reason }. Never mutates the input save.
export function buyUpgrade(save, kind) {
  const def = UPGRADES[kind];
  if (!def) return { ok: false, save, reason: 'unknown' };
  const level = save.upgrades[kind] || 0;
  if (level >= def.levels) return { ok: false, save, reason: 'max' };
  const cost = def.costs[level];
  if (save.coins < cost) return { ok: false, save, cost, reason: 'coins' };
  const next = {
    ...save,
    coins: round2(save.coins - cost),
    upgrades: { ...save.upgrades, [kind]: level + 1 },
  };
  return { ok: true, save: next, cost };
}

export function buyPaint(save, colorId) {
  if (!PAINTS.some((p) => p.id === colorId)) return { ok: false, save, reason: 'unknown' };
  if (save.owned.includes(colorId)) return { ok: true, save: { ...save, paint: colorId }, cost: 0, owned: true };
  if (save.coins < PAINT_PRICE) return { ok: false, save, cost: PAINT_PRICE, reason: 'coins' };
  return {
    ok: true, cost: PAINT_PRICE,
    save: { ...save, coins: round2(save.coins - PAINT_PRICE), paint: colorId, owned: [...save.owned, colorId] },
  };
}

export function selectPaint(save, colorId) {
  if (!save.owned.includes(colorId)) return save;
  return { ...save, paint: colorId };
}

// Derived driving parameters from the garage upgrades (upgrades really change the car).
export function carParams(upgrades = {}, { maxSpeed = CAR.maxSpeed } = {}) {
  const lvl = (k) => {
    const def = UPGRADES[k];
    return Math.max(0, Math.min(def.levels, Math.floor(+(upgrades[k] || 0))));
  };
  const e = lvl('engine'), b = lvl('brakes'), h = lvl('handling');
  const top = maxSpeed * (1 + 0.06 * e);
  const accel = CAR.accel * (1 + 0.08 * e);
  return {
    ...CAR,
    maxSpeed: top,
    accel,
    // linear drag caps the speed at accel / drag: on the motorway it must not stop the taxi below its top speed
    drag: Math.min(CAR.drag, accel / (top * 1.15)),
    brake: CAR.brake * (1 + 0.10 * b),
    grip: CAR.grip * (1 + 0.08 * h),
    steerMax: CAR.steerMax * (1 + 0.03 * h),
  };
}

export function nitroCapacity(upgrades = {}) {
  return 1 + Math.max(0, Math.min(3, Math.floor(+(upgrades.nitro || 0))));
}

// Nitro stores SECONDS of boost left; every charge is NITRO_SECONDS (2 s) of boost (manual p.6: "2 s").
export function refillNitro(car, upgrades) {
  car.nitroLeft = nitroCapacity(upgrades) * NITRO_SECONDS;
  return car;
}

// ---------------------------------------------------------------------------
// Simulator economy: German taximeter, tips, fines, fuel (all amounts in euro)
// ---------------------------------------------------------------------------
export const METER_BASE = 4.3;          // Grundpreis
export const METER_PER_KM = 2.5;        // per kilometre driven with the passenger
export const METER_WAIT_PER_MIN = 0.6;  // standing / crawling in traffic
export const METER_WAIT_SPEED = 1.5;    // m/s — below this the meter counts waiting time
export const FUEL_TANK = 30;            // litres
export const FUEL_PER_KM = 0.45;        // litres per km cruising (game-scaled city consumption)
export const FUEL_PER_KM_GAS = 0.35;    // extra litres per km at full throttle
export const FUEL_IDLE_PER_MIN = 0.02;  // litres per minute with the engine idling
export const FUEL_PRICE = 1.79;         // euro per litre
export const FUEL_RATE = 6;             // litres per second at the pump
export const EMPTY_TANK_POWER = 0.15;   // fraction of engine power left with an empty tank
export const TOW_FEE = 35;
export const SPEED_TOLERANCE = 3;       // km/h a speed camera tolerates
export const PAR_SPEED = 8;             // m/s average city speed a passenger expects
export const PAR_EXTRA = 20;            // seconds of slack per trip
export const INTERCITY_BASE = 45;       // Festpreis for a ride to another city: base ...
export const INTERCITY_PER_KM = 0.27;   // ... plus euro per real motorway kilometre (rounded to 5 €)

// Fixed price agreed before a long-distance ride (the taximeter does not run).
export function intercityFare(km) {
  return Math.round((INTERCITY_BASE + INTERCITY_PER_KM * Math.max(0, km)) / 5) * 5;
}

export function round2(v) {
  return Math.round(v * 100) / 100;
}

export function round5(v) {
  return Math.round(v / 5) * 5;
}

// Expected meter price for a route (shown before pickup).
export function estimateFare(pathMeters) {
  return round2(METER_BASE + (Math.max(0, pathMeters) / 1000) * METER_PER_KM);
}

// Seconds a passenger finds acceptable for a route.
export function computePar(pathMeters) {
  return Math.max(0, pathMeters) / PAR_SPEED + PAR_EXTRA;
}

// German Bußgeldkatalog (inside towns, simplified): fine in euro for km/h over the limit.
export function speedingFine(overKmh) {
  if (!(overKmh > 0)) return 0;
  if (overKmh <= 10) return 30;
  if (overKmh <= 15) return 50;
  if (overKmh <= 20) return 70;
  if (overKmh <= 25) return 115;
  if (overKmh <= 30) return 180;
  return 260;
}

// Litres burnt for `meters` driven with throttle `gas` (0..1) over `dt` seconds.
export function fuelUse(meters, gas, dt) {
  const km = Math.max(0, meters) / 1000;
  return km * (FUEL_PER_KM + FUEL_PER_KM_GAS * Math.max(0, Math.min(1, gas || 0))) + (Math.max(0, dt) / 60) * FUEL_IDLE_PER_MIN;
}

// Engine power multiplier for the fuel level (a dry tank leaves the taxi crawling).
export function fuelPower(fuel) {
  return fuel > 0 ? 1 : EMPTY_TANK_POWER;
}

// Fill up: never beyond the tank, never beyond what the wallet pays. Returns { litres, cost }.
export function refuelAmount(fuel, wallet, dt, rate = FUEL_RATE) {
  const room = Math.max(0, FUEL_TANK - fuel);
  const affordable = Math.max(0, wallet) / FUEL_PRICE;
  const litres = Math.max(0, Math.min(room, affordable, rate * Math.max(0, dt)));
  return { litres, cost: round2(litres * FUEL_PRICE) };
}

// ---------------------------------------------------------------------------
// The working day (no timer: the driver ends the day whenever they like)
// ---------------------------------------------------------------------------
export function createDay({ city = 'training' } = {}) {
  return {
    city,
    elapsed: 0,
    money: 0,        // net earnings today (fares + tips - fines - fuel - tow)
    fares: 0,
    tips: 0,
    fines: 0,
    fuelCost: 0,
    towCost: 0,
    deliveries: 0,
    missed: 0,
    collisions: 0,
    violations: 0,
    speeding: 0,
    meters: 0,
    autobahnMeters: 0,
    intercity: 0,
    ratings: [],
    trip: null,
    ended: false,
  };
}

// Called when a waiting passenger has finished boarding the taxi: the meter starts.
export function registerPickup(state, info) {
  state.trip = {
    ...info,
    estimate: info.estimate != null ? info.estimate : estimateFare(info.pathMeters || 0),
    par: info.par != null ? info.par : computePar(info.pathMeters || 0),
    fixed: info.fixed != null ? round2(info.fixed) : null,
    meter: info.fixed != null ? round2(info.fixed) : METER_BASE,
    meters: 0,
    waitSeconds: 0,
    elapsed: 0,
    collisions: 0,
    violations: 0,
    speeding: 0,
    boardedAt: state.elapsed,
  };
  return state.trip;
}

// Advance the day clock and the running taximeter. moved = metres driven this step, speed in m/s.
export function tickDay(state, dt, moved = 0, speed = 0) {
  if (state.ended || !(dt > 0)) return state;
  state.elapsed += dt;
  state.meters += Math.max(0, moved);
  const t = state.trip;
  if (t) {
    t.elapsed += dt;
    t.meters += Math.max(0, moved);
    if (Math.abs(speed) < METER_WAIT_SPEED) t.waitSeconds += dt;
    t.meter = t.fixed != null ? t.fixed
      : round2(METER_BASE + (t.meters / 1000) * METER_PER_KM + (t.waitSeconds / 60) * METER_WAIT_PER_MIN);
  }
  return state;
}

// 0..1 passenger mood during the ride (1 = happy, 0 = furious; drops after par time and with incidents).
export function tripMood(trip) {
  if (!trip) return 0;
  const late = Math.max(0, trip.elapsed - trip.par) / Math.max(10, trip.par * 0.6);
  const incidents = trip.collisions * 0.25 + trip.violations * 0.3 + trip.speeding * 0.15;
  return Math.max(0, Math.min(1, 1 - late - incidents));
}

// Stars 1..5 for a finished trip.
export function tripRating(trip) {
  let stars = 5;
  if (trip.elapsed > trip.par) stars -= 1;
  if (trip.elapsed > trip.par * 1.5) stars -= 1;
  stars -= trip.collisions;
  stars -= trip.violations;
  stars -= Math.min(2, trip.speeding * 0.5);
  return Math.max(1, Math.min(5, Math.round(stars)));
}

// Tip percentage from the rating: 5★ 15%, 4★ 10%, 3★ 5%, else nothing.
export function tipPercent(stars) {
  if (stars >= 5) return 0.15;
  if (stars === 4) return 0.1;
  if (stars === 3) return 0.05;
  return 0;
}

export function registerCollision(state) {
  state.collisions += 1;
  if (state.trip) state.trip.collisions += 1;
}

export function registerViolation(state) {
  state.violations += 1;
  if (state.trip) state.trip.violations += 1;
}

// A speed camera flashed the taxi: fine in euro (also annoys a passenger).
export function registerSpeeding(state, overKmh) {
  const fine = speedingFine(overKmh);
  state.speeding += 1;
  state.fines = round2(state.fines + fine);
  state.money = round2(state.money - fine);
  if (state.trip) state.trip.speeding += 1;
  return fine;
}

export function registerFuel(state, cost) {
  state.fuelCost = round2(state.fuelCost + cost);
  state.money = round2(state.money - cost);
}

export function registerTow(state, fee = TOW_FEE) {
  state.towCost = round2(state.towCost + fee);
  state.money = round2(state.money - fee);
  return fee;
}

// Passenger gets out: pay the meter plus a tip that depends on the ride.
export function completeTrip(state) {
  const t = state.trip;
  if (!t) return null;
  const stars = tripRating(t);
  const fare = round2(t.meter);
  const tip = round2(Math.round(fare * tipPercent(stars) * 2) / 2); // tips are rounded to 50 cents
  state.fares = round2(state.fares + fare);
  state.tips = round2(state.tips + tip);
  state.money = round2(state.money + fare + tip);
  state.deliveries += 1;
  if (t.intercity) state.intercity += 1;
  state.ratings.push(stars);
  state.trip = null;
  return { fare, tip, total: round2(fare + tip), stars, meters: t.meters, elapsed: t.elapsed };
}

export function averageRating(ratings) {
  if (!ratings || !ratings.length) return 0;
  return Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10;
}

export function daySummary(state) {
  return {
    city: state.city,
    deliveries: state.deliveries,
    fares: state.fares,
    tips: state.tips,
    fines: state.fines,
    fuelCost: state.fuelCost,
    towCost: state.towCost,
    missed: state.missed,
    collisions: state.collisions,
    violations: state.violations,
    speeding: state.speeding,
    km: Math.round(state.meters / 100) / 10,
    autobahnKm: Math.round((state.autobahnMeters || 0) / 100) / 10,
    intercity: state.intercity || 0,
    minutes: Math.round(state.elapsed / 60),
    rating: averageRating(state.ratings),
    total: round2(state.money),
  };
}

// Career statistics kept in the save.
export function addDayToCareer(career, summary) {
  const c = { ...defaultCareer(), ...(career || {}) };
  return {
    days: c.days + 1,
    trips: c.trips + summary.deliveries,
    km: Math.round((c.km + summary.km) * 10) / 10,
    earned: round2(c.earned + summary.fares + summary.tips),
    fines: round2(c.fines + summary.fines),
    ratingSum: c.ratingSum + Math.round(summary.rating * summary.deliveries),
    ratingCount: c.ratingCount + summary.deliveries,
  };
}

export function defaultCareer() {
  return { days: 0, trips: 0, km: 0, earned: 0, fines: 0, ratingSum: 0, ratingCount: 0 };
}

// ---------------------------------------------------------------------------
// Daily challenge determinism (same passengers for everyone, every day)
// ---------------------------------------------------------------------------
export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dailyKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function dailySeed(date = new Date()) {
  return hashString(`taxi-daily-${dailyKey(date)}`);
}

export function dailyChallenge(date = new Date()) {
  return { key: dailyKey(date), seed: dailySeed(date), id: 'taxi-daily' };
}

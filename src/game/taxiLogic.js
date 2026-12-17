// src/game/taxiLogic.js — pure rules for King Taxi (no three.js / DOM imports)
// Everything in this file is deterministic and unit-tested in tests/taxi.test.js.

export const CAR = Object.freeze({
  maxSpeed: 22, accel: 9, brake: 18, reverseAccel: 6, maxReverse: 6,
  drag: 0.25, grip: 8, driftGrip: 1.5, steerMax: 0.6, steerSpeed: 6, wheelBase: 2.7,
});

export const WHEEL_RADIUS = 0.34;
export const SHIFT_SECONDS = 180;
export const PICKUP_RADIUS = 4;
export const PICKUP_MAX_SPEED = 2;
export const PICKUP_HOLD = 0.6;
export const DROPOFF_MAX_SPEED = 4;   // m/s — the taxi must slow down to let the passenger out
export const WAIT_PATIENCE = 45;      // s — a waiting passenger gives up and walks away after this
export const NITRO_SECONDS = 2;
export const NITRO_BOOST_SPEED = 1.35;
export const NITRO_BOOST_ACCEL = 1.6;
export const COMBO_WINDOW = 15;
export const COMBO_STEP = 0.1;
export const COMBO_MAX = 2.0;
export const ANGRY_FACTOR = 1.8;
export const FAST_FACTOR = 0.6;
export const TIP_PAR = 0.25;
export const TIP_FAST = 0.5;
export const COLLISION_PENALTY = 5;
export const SIGNAL_PENALTY = 10;
export const DELIVERY_TIME = 8;
export const FAST_DELIVERY_TIME = 4;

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
    coins: 0, best: 0,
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
    coins: Number.isFinite(+raw.coins) ? Math.max(0, Math.floor(+raw.coins)) : 0,
    best: Number.isFinite(+raw.best) ? Math.max(0, Math.floor(+raw.best)) : 0,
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

export function levelForSave(save) {
  const u = save.upgrades || {};
  const upgrades = UPGRADE_KEYS.reduce((n, k) => n + (u[k] || 0), 0);
  return 1 + upgrades + Math.floor((save.best || 0) / 2500);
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
    coins: save.coins - cost,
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
    save: { ...save, coins: save.coins - PAINT_PRICE, paint: colorId, owned: [...save.owned, colorId] },
  };
}

export function selectPaint(save, colorId) {
  if (!save.owned.includes(colorId)) return save;
  return { ...save, paint: colorId };
}

// Derived driving parameters from the garage upgrades (upgrades really change the car).
export function carParams(upgrades = {}) {
  const lvl = (k) => {
    const def = UPGRADES[k];
    return Math.max(0, Math.min(def.levels, Math.floor(+(upgrades[k] || 0))));
  };
  const e = lvl('engine'), b = lvl('brakes'), h = lvl('handling');
  return {
    ...CAR,
    maxSpeed: CAR.maxSpeed * (1 + 0.06 * e),
    accel: CAR.accel * (1 + 0.08 * e),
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
// Economy: fare, par time, tips, combo, timer
// ---------------------------------------------------------------------------
export function round5(v) {
  return Math.round(v / 5) * 5;
}

export function computeFare(pathMeters) {
  return Math.max(20, round5(20 + (4 * Math.max(0, pathMeters)) / 100));
}

export function computePar(pathMeters) {
  return Math.max(0, pathMeters) / 12 + 6;
}

export function tipPercent(elapsed, par) {
  if (elapsed <= par * FAST_FACTOR) return TIP_FAST;
  if (elapsed <= par) return TIP_PAR;
  return 0;
}

// Full payout breakdown for one delivery.
//  - tip percentage is chosen from the elapsed time vs par (50% / 25% / 0%)
//  - every collision during the trip removes 5, every red-light run removes 10 (never below 0)
export function computePayout({ fare, elapsed, par, collisions = 0, violations = 0, combo = 1 }) {
  const pct = tipPercent(elapsed, par);
  const grossTip = Math.round(fare * pct);
  const penalty = Math.min(grossTip, COLLISION_PENALTY * collisions + SIGNAL_PENALTY * violations);
  const tip = Math.max(0, grossTip - penalty);
  const farePaid = Math.round(fare * combo);
  const veryFast = elapsed <= par * FAST_FACTOR;
  const timeBonus = DELIVERY_TIME + (veryFast ? FAST_DELIVERY_TIME : 0);
  return {
    fare, farePaid, pct, grossTip, penalty, tip, combo,
    total: farePaid + tip, veryFast, timeBonus,
  };
}

export function computeTip({ fare, elapsed, par, collisions = 0, violations = 0 }) {
  return computePayout({ fare, elapsed, par, collisions, violations }).tip;
}

// ---------------------------------------------------------------------------
// Shift state machine (plain data, mutated by the functions below)
// ---------------------------------------------------------------------------
export function createShift({ daily = false } = {}) {
  return {
    daily,
    timeLeft: SHIFT_SECONDS,
    elapsed: 0,
    money: 0,
    fares: 0,
    tips: 0,
    damages: 0,
    deliveries: 0,
    angry: 0,
    missed: 0,
    combo: 1,
    maxCombo: 1,
    lastDropoffAt: -Infinity,
    collisions: 0,
    violations: 0,
    trip: null,
    ended: false,
  };
}

// Called when a waiting passenger has finished boarding the taxi.
export function registerPickup(state, info) {
  const within = state.elapsed - state.lastDropoffAt <= COMBO_WINDOW;
  state.combo = within ? Math.min(COMBO_MAX, Math.round((state.combo + COMBO_STEP) * 10) / 10) : 1;
  state.maxCombo = Math.max(state.maxCombo, state.combo);
  state.trip = {
    ...info,
    fare: info.fare != null ? info.fare : computeFare(info.pathMeters || 0),
    par: info.par != null ? info.par : computePar(info.pathMeters || 0),
    elapsed: 0,
    collisions: 0,
    violations: 0,
    boardedAt: state.elapsed,
  };
  return state.combo;
}

export function tripPatience(trip) {
  if (!trip) return 0;
  return Math.max(0, Math.min(1, 1 - trip.elapsed / trip.par));
}

export function expectedFare(state) {
  if (!state.trip) return 0;
  return Math.round(state.trip.fare * state.combo);
}

export function registerCollision(state) {
  state.collisions += 1;
  if (state.trip) state.trip.collisions += 1;
}

export function registerViolation(state) {
  state.violations += 1;
  if (state.trip) state.trip.violations += 1;
}

// Advances the trip clock. Returns an event list: [{ type: 'angry' }] when the passenger gives up.
export function tickShift(state, dt) {
  if (state.ended) return [];
  const events = [];
  state.elapsed += dt;
  state.timeLeft -= dt;
  if (state.timeLeft <= 0) {
    state.timeLeft = 0;
    state.ended = true;
    events.push({ type: 'shiftOver' });
  }
  if (state.trip) {
    state.trip.elapsed += dt;
    if (state.trip.elapsed > state.trip.par * ANGRY_FACTOR) {
      state.angry += 1;
      state.trip = null;
      state.combo = 1;
      events.push({ type: 'angry' });
    }
  }
  return events;
}

export function completeTrip(state) {
  const t = state.trip;
  if (!t) return null;
  const pay = computePayout({
    fare: t.fare, elapsed: t.elapsed, par: t.par,
    collisions: t.collisions, violations: t.violations, combo: state.combo,
  });
  state.fares += pay.farePaid;
  state.tips += pay.grossTip;
  state.damages += pay.penalty;
  state.money += pay.total;
  state.deliveries += 1;
  state.lastDropoffAt = state.elapsed;
  state.timeLeft += pay.timeBonus;
  state.trip = null;
  return pay;
}

export function shiftSummary(state) {
  return {
    daily: state.daily,
    deliveries: state.deliveries,
    fares: state.fares,
    tips: state.tips,
    maxCombo: state.maxCombo,
    damages: state.damages,
    angry: state.angry,
    missed: state.missed,
    collisions: state.collisions,
    violations: state.violations,
    total: state.money,
    coins: Math.floor(state.money / 10),
  };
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

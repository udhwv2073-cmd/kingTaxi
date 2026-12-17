// src/game/taxi3d.js — Three.js scene for King Taxi: instanced city, showroom/garage,
// player taxi, traffic AI, passengers, signals, pickup ring, 3D arrow and cameras.
// Pure simulation rules stay in taxiLogic.js / taxiCity.js; this file only renders and animates.
import * as THREE from 'three';
import {
  TILE, LANE_OFFSET, DIRS, DIR_VEC, CITY_1, LANDMARK_MODELS, parseCity, isRoad, inBounds,
  tileCenter, roadMask, tileForMask, intersections, curbSpots, signalState, axisForDir, ringColor,
} from './taxiCity.js';
import { updateWheels, WHEEL_RADIUS, DEFAULT_PAINT, mulberry32 } from './taxiLogic.js';
import {
  instantiateModel, findNode, applyPaint, createTaxiInstance,
  TRAFFIC_MODELS, PASSENGER_MODELS,
} from './taxiModels.js';

export const ROAD_Y = 0.10;
export const WALK_Y = 0.26;
export const PICKUP_RING_SCALE = 2; // ring radius 4 m = pickup radius
const BUILDINGS = ['building_a', 'building_b', 'building_c', 'building_d', 'building_e', 'building_f'];
const TRAFFIC_COLORS = ['#f8fafc', '#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6', '#ec4899', '#14b8a6'];
const WHEEL_R = { car_sedan: 0.34, car_hatch: 0.32, car_van: 0.36, car_pickup: 0.38, bus: 0.46 };
const COLLIDER_R = { car_sedan: 1.45, car_hatch: 1.3, car_van: 1.5, car_pickup: 1.6, bus: 2.4 };
const HALF_PI = Math.PI / 2;
// Right-hand lane vector for each travel direction (N,E,S,W): right = (-dz, dx).
const RIGHT = DIR_VEC.map((v) => ({ x: -v.z, z: v.x }));
const TRAFFIC_ACCEL = 7.5;
const TRAFFIC_BRAKE = 14;
const TRAFFIC_STOP_BEFORE_CENTER = 6; // traffic waits 6 m before a red signal
const TRAFFIC_FAR = 120;
const TRAFFIC_NEAR_MIN = 45;
const TRAFFIC_NEAR_MAX = 105;

function smooth01(t) {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return k * k * (3 - 2 * k);
}

function yawOfDir(dir) {
  return Math.atan2(DIR_VEC[dir].x, DIR_VEC[dir].z);
}

export function createTaxiScene({ canvas, models, lowPower, onHonk = null }) {
  const isPhoneUA = typeof navigator !== 'undefined'
    && (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')
      || ((navigator.maxTouchPoints || 0) > 1 && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches));
  const phoneDefault = lowPower != null ? !!lowPower : isPhoneUA;
  let shadowsOn = !phoneDefault;

  // ------------------------------------------------------------------ renderer
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: !phoneDefault, powerPreference: 'high-performance', alpha: false, stencil: false,
  });
  renderer.setPixelRatio(Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 1.5));
  renderer.shadowMap.enabled = shadowsOn;
  renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap was removed in three r18x (falls back with a warning)
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8ec9f0);
  scene.fog = new THREE.Fog(0x8ec9f0, 70, 155);

  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.08, 260);
  camera.position.set(4, 3, 10);

  // ------------------------------------------------------------------ lights
  const hemi = new THREE.HemisphereLight(0xeaf4ff, 0x9a8a6c, 1.45);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1d2, 2.45);
  sun.castShadow = shadowsOn;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -40;
  sun.shadow.camera.right = 40;
  sun.shadow.camera.top = 40;
  sun.shadow.camera.bottom = -40;
  sun.shadow.camera.near = 5;
  sun.shadow.camera.far = 180;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.05;
  scene.add(sun);
  scene.add(sun.target);
  const SUN_OFF = { x: 34, y: 62, z: 24 };

  // ------------------------------------------------------------------ helpers
  const _p = new THREE.Vector3();
  const _q = new THREE.Quaternion();
  const _s = new THREE.Vector3();
  const _m = new THREE.Matrix4();
  const _yAxis = new THREE.Vector3(0, 1, 0);

  // ================================================================== CITY
  const cells = parseCity();
  const roadCells = [];
  for (let r = 0; r < CITY_1.length; r++) {
    for (let c = 0; c < CITY_1[r].length; c++) if (cells[r][c].kind === 'road') roadCells.push({ r, c });
  }
  const spots = curbSpots(cells);

  const cityGroup = new THREE.Group();
  cityGroup.name = 'city';
  scene.add(cityGroup);

  const placements = new Map();
  function put(name, x, y, z, ry = 0, s = 1) {
    if (!placements.has(name)) placements.set(name, []);
    placements.get(name).push({ x, y, z, ry, s });
  }

  for (let r = 0; r < 12; r++) {
    for (let c = 0; c < 12; c++) {
      const ch = CITY_1[r][c];
      if (ch === 'R') {
        const v = tileForMask(roadMask(cells, r, c));
        const ctr = tileCenter(r, c);
        put(v.type, ctr.x, ROAD_Y, ctr.z, v.k * HALF_PI);
        continue;
      }
      if (!inBounds(r, c)) continue;
      const ctr = tileCenter(r, c);
      const x = ctr.x;
      const z = ctr.z;
      put('block_sidewalk', x, ROAD_Y, z, 0);
      // Blender layout (x+ox, y+oy) -> Three (x+ox, z-oy); Blender Z rotation -> Three rotation.y.
      const prop = (name, ox, oy, rotZ = 0, scale = 1) => put(name, x + ox, WALK_Y, z - oy, rotZ, scale);

      if (ch >= '1' && ch <= '9') {
        // second half of a 2-tile landmark footprint: little plaza
        prop(parseInt(ch, 10) % 2 ? 'tree_round' : 'tree', 1.4, 1.2, 0.75);
        prop('street_lamp', -4.25, 4.25, 0);
        prop('bench', 2.4, -2.2, HALF_PI);
      } else if (ch === 'B') {
        const bname = BUILDINGS[(r * 5 + c * 3 + (r * c) % 4) % BUILDINGS.length];
        const rot = ((r * 3 + c * 7) % 4) * HALF_PI;
        put(bname, x, WALK_Y, z, rot);
        const h = (r * 131 + c * 57) % 100;
        if ((r + c) % 2 === 0) prop('street_lamp', -4.25, -4.25, 0);
        else prop('street_lamp', 4.25, 4.25, Math.PI);
        if (h < 22) prop('hydrant', 4.35, -2.2, 0.3);
        else if (h < 44) prop('trash_bin', -4.4, 1.6, 0.5);
        else if (h < 62) prop('mailbox', 2.4, 4.35, 0);
        else if (h < 82) prop('bench', -4.25, 0.4, -HALF_PI);
        else if (h < 92) prop('tree', 4.3, 3.2, 0.8);
        else prop('cone', -4.2, -2.6, 0.4);
      } else if (ch === 'P') {
        prop('tree', -2.4, -2.2, 0.3);
        prop('tree', 2.3, -1.6, 1.9);
        prop('tree_round', -1.9, 2.4, 0.7);
        prop('tree_round', 2.6, 2.6, 2.3);
        prop('tree', 0.2, 0.4, 3.1, 0.85);
        prop('bench', -0.4, 3.9, Math.PI);
        prop('bench', 0.4, -3.85, 0);
        prop('street_lamp', -4.25, -4.25, 0);
        prop('street_lamp', 4.25, 4.25, Math.PI);
        prop('trash_bin', 3.9, 0.9, 0);
      } else if (ch === 'L') {
        const nxt = CITY_1[r][c + 1];
        const num = parseInt(nxt, 10);
        const lm = LANDMARK_MODELS[num];
        if (!lm) continue;
        let rot = 0;
        for (let d = 0; d < 4; d++) {
          if (isRoad(cells, r + DIRS[d][0], c + DIRS[d][1])) {
            rot = [Math.PI, HALF_PI, 0, -HALF_PI][d];
            break;
          }
        }
        put(lm, x, WALK_Y, z, rot);
        prop('street_lamp', -4.3, -4.3, 0);
        prop('street_lamp', 4.3, 4.3, Math.PI);
        if (lm === 'lm_hotel' || lm === 'lm_palace' || lm === 'lm_mall') {
          prop('taxi_stand', 4.1, -2.6, HALF_PI);
          prop('hydrant', -4.3, 2.4, 0);
        } else if (lm === 'lm_station') {
          prop('bus_stop', 2.0, -4.15, 0);
          prop('trash_bin', -3.6, -4.2, 0);
        } else if (lm === 'lm_stadium') {
          prop('bench', -4.3, -0.6, -HALF_PI);
          prop('barrier', 4.25, -2.2, HALF_PI);
        } else if (lm === 'lm_fountain') {
          prop('tree_round', -3.6, -3.5, 0.4);
          prop('tree_round', 3.6, 3.4, 1.4);
          prop('bench', -3.9, 2.0, -HALF_PI);
          prop('bench', 3.9, -2.0, HALF_PI);
        }
      }
    }
  }

  const SMALL_PROPS = new Set(['hydrant', 'trash_bin', 'mailbox', 'cone', 'bench']);
  function addInstanced(name, list) {
    const tpl = models[name];
    if (!tpl || !list.length) return;
    tpl.scene.updateMatrixWorld(true);
    const meshList = [];
    tpl.scene.traverse((o) => { if (o.isMesh) meshList.push(o); });
    const isRoadTile = name.startsWith('road_') || name === 'block_sidewalk';
    const noShadow = isRoadTile || SMALL_PROPS.has(name);
    for (const mesh of meshList) {
      const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, list.length);
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        _p.set(it.x, it.y, it.z);
        _q.setFromAxisAngle(_yAxis, it.ry || 0);
        _s.setScalar(it.s || 1);
        _m.compose(_p, _q, _s).multiply(mesh.matrixWorld);
        inst.setMatrixAt(i, _m);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = !noShadow;
      inst.receiveShadow = !SMALL_PROPS.has(name);
      inst.frustumCulled = false;
      inst.name = `inst:${name}`;
      cityGroup.add(inst);
    }
  }
  for (const [name, list] of placements) addInstanced(name, list);

  // ground plane outside the built-up 120 m square (visible as horizon in top view)
  const playFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(700, 700),
    new THREE.MeshStandardMaterial({ color: 0x78889a, roughness: 1 }),
  );
  playFloor.rotation.x = -Math.PI / 2;
  playFloor.position.y = -0.06;
  playFloor.receiveShadow = false;
  cityGroup.add(playFloor);

  // ================================================================== TRAFFIC LIGHTS
  const junctions = intersections(cells);
  const signalSet = new Set(junctions.map((j) => `${j.r},${j.c}`));
  const signalLights = []; // { axis, mats: {red,yellow,green}, last }

  function spawnSignalLight(x, z, ry, axis) {
    const root = instantiateModel(models, 'traffic_light');
    const mats = { red: null, yellow: null, green: null };
    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const n = o.material.name || '';
      if (n.startsWith('lamp_')) {
        const c = o.material.clone();
        o.material = c;
        if (n === 'lamp_red') mats.red = c;
        else if (n === 'lamp_yellow') mats.yellow = c;
        else if (n === 'lamp_green') mats.green = c;
        c.emissive.set(n === 'lamp_red' ? '#ff3b30' : n === 'lamp_yellow' ? '#ffcc00' : '#34c759');
        c.toneMapped = false;
      } else {
        o.castShadow = false;
      }
    });
    root.position.set(x, WALK_Y, z);
    root.rotation.y = ry;
    cityGroup.add(root);
    signalLights.push({ axis, mats, last: '' });
  }

  // 2 lights per junction: one faces northbound traffic (NS), the other faces westbound traffic (EW).
  for (const j of junctions) {
    spawnSignalLight(j.x + 3.6, j.z + 4.2, 0, 'NS');
    spawnSignalLight(j.x + 4.2, j.z - 3.6, HALF_PI, 'EW');
  }

  function paintLamp(m, on, hex) {
    if (!m) return;
    m.emissive.set(hex);
    m.emissiveIntensity = on ? 2.6 : 0.04;
    if (m.color) m.color.set(on ? hex : '#2a2a2a');
  }
  function updateSignalMeshes(time) {
    for (const l of signalLights) {
      const st = signalState(time, l.axis);
      if (st === l.last) continue;
      l.last = st;
      paintLamp(l.mats.red, st === 'red', '#ff3b30');
      paintLamp(l.mats.yellow, st === 'yellow', '#ffcc00');
      paintLamp(l.mats.green, st === 'green', '#34c759');
    }
  }

  // ================================================================== SHOWROOM
  const showroom = new THREE.Group();
  showroom.name = 'showroom';
  scene.add(showroom);

  {
    const garage = instantiateModel(models, 'garage');
    garage.position.set(0, 0, -2.6);
    garage.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    showroom.add(garage);

    const stage = new THREE.Mesh(
      new THREE.CylinderGeometry(6.6, 6.9, 0.24, 56),
      new THREE.MeshStandardMaterial({ color: 0x2c3644, roughness: 0.82, metalness: 0.15 }),
    );
    stage.position.set(0, -0.12, 1.4);
    stage.receiveShadow = true;
    showroom.add(stage);

    const rim = new THREE.Mesh(
      new THREE.RingGeometry(5.7, 6.05, 64),
      new THREE.MeshStandardMaterial({ color: 0xf6c21b, emissive: 0xf6c21b, emissiveIntensity: 0.55, roughness: 0.5 }),
    );
    rim.rotation.x = -Math.PI / 2;
    rim.position.set(0, 0.012, 1.4);
    showroom.add(rim);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(700, 700),
      new THREE.MeshStandardMaterial({ color: 0x6f8296, roughness: 1 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -0.25, 0);
    floor.receiveShadow = true;
    showroom.add(floor);

    const backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 26),
      new THREE.MeshStandardMaterial({ color: 0x7fb8e6, roughness: 1 }),
    );
    backdrop.position.set(0, 10, -16);
    showroom.add(backdrop);

    const furniture = [
      ['street_lamp', -6.9, -3.4, 0, 1],
      ['street_lamp', 6.9, -3.4, Math.PI, 1],
      ['tree_round', -8.6, -5.6, 0.4, 1.15],
      ['tree', 8.8, -5.8, 1.1, 1.1],
      ['tree_round', 10.4, -2.2, 2.2, 0.95],
      ['bench', -7.6, 2.6, -HALF_PI, 1],
      ['bench', 7.9, 2.9, HALF_PI, 1],
      ['cone', 4.5, 4.6, 0.4, 1],
      ['cone', 5.15, 4.15, 1.2, 1],
      ['barrier', -5.0, 4.4, 0.15, 1],
      ['taxi_stand', 8.0, -0.9, HALF_PI, 1],
      ['hydrant', -5.2, 0.9, 0.2, 1],
    ];
    for (const [name, x, y, ry, s] of furniture) {
      const o = instantiateModel(models, name);
      o.position.set(x, 0, y);
      o.rotation.y = ry;
      o.scale.setScalar(s);
      o.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
      showroom.add(o);
    }
  }

  const showTaxi = createTaxiInstance(models, 'taxi', DEFAULT_PAINT);
  showTaxi.root.position.set(0, 0.02, 2.1);
  showTaxi.root.rotation.y = 0.5;
  showroom.add(showTaxi.root);

  // ================================================================== PLAY GROUP
  const playGroup = new THREE.Group();
  playGroup.name = 'play';
  scene.add(playGroup);

  const playerTaxi = createTaxiInstance(models, 'taxi', DEFAULT_PAINT);
  const playerWheels = {
    fl: playerTaxi.wheels.fl, fr: playerTaxi.wheels.fr, rl: playerTaxi.wheels.rl, rr: playerTaxi.wheels.rr,
  };
  playerTaxi.root.position.set(0, ROAD_Y, 30);
  playGroup.add(playerTaxi.root);

  // Pickup ring
  const ringRoot = instantiateModel(models, 'pickup_ring');
  let ringMat = null;
  ringRoot.traverse((o) => {
    if (!o.isMesh) return;
    ringMat = o.material.clone();
    ringMat.transparent = true;
    ringMat.opacity = 0.95;
    ringMat.depthWrite = false;
    ringMat.toneMapped = false;
    o.material = ringMat;
    o.renderOrder = 3;
  });
  ringRoot.scale.setScalar(PICKUP_RING_SCALE);
  ringRoot.visible = false;
  ringRoot.name = 'pickupRing';
  playGroup.add(ringRoot);

  // 3D green arrow above the taxi
  const arrowRoot = instantiateModel(models, 'arrow_3d');
  let arrowMat = null;
  arrowRoot.traverse((o) => {
    if (!o.isMesh) return;
    arrowMat = o.material.clone();
    arrowMat.color.set('#4ade80');
    arrowMat.emissive.set('#22c55e');
    arrowMat.emissiveIntensity = 2.2;
    arrowMat.toneMapped = false;
    o.material = arrowMat;
  });
  arrowRoot.scale.setScalar(1.25);
  arrowRoot.visible = false;
  arrowRoot.name = 'destArrow';
  playGroup.add(arrowRoot);

  // Passenger container
  const passengerRoot = new THREE.Group();
  playGroup.add(passengerRoot);
  let passengerObj = null;
  let passengerMixer = null;
  let passengerActions = null;
  let passengerState = 'none';
  let passengerTimer = 0;
  let passengerIndex = -1;

  function discardPassenger() {
    if (passengerMixer) passengerMixer.stopAllAction();
    if (passengerObj && passengerObj.parent) passengerObj.parent.remove(passengerObj);
    passengerObj = null;
    passengerMixer = null;
    passengerActions = null;
    passengerState = 'none';
    passengerIndex = -1;
  }

  function spotPos(spot, inset) {
    const ctr = tileCenter(spot.r, spot.c);
    const out = DIR_VEC[spot.side];
    return { x: ctr.x + out.x * inset, z: ctr.z + out.z * inset, yaw: Math.atan2(-out.x, -out.z) };
  }

  function spawnPassenger(index, spot, anim, loop) {
    discardPassenger();
    passengerIndex = index;
    passengerObj = instantiateModel(models, PASSENGER_MODELS[index] || PASSENGER_MODELS[0]);
    const p = spotPos(spot, 4.25);
    passengerObj.position.set(p.x, WALK_Y, p.z);
    passengerObj.rotation.y = p.yaw;
    passengerObj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
    passengerRoot.add(passengerObj);
    passengerMixer = new THREE.AnimationMixer(passengerObj);
    passengerActions = {};
    const tpl = models[PASSENGER_MODELS[index] || PASSENGER_MODELS[0]];
    for (const clip of tpl.animations || []) {
      passengerActions[clip.name] = passengerMixer.clipAction(clip, passengerObj);
    }
    passengerState = 'wait';
    const act = passengerActions[anim];
    if (act && loop === 'once') {
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
    }
    return act;
  }

  function passengerWait(index, spot) {
    if (passengerState === 'wait' && passengerIndex === index && passengerObj) {
      // same passenger: just make sure they stand on the spot
      const p = spotPos(spot, 4.25);
      passengerObj.position.set(p.x, WALK_Y, p.z);
      return;
    }
    const act = spawnPassenger(index, spot, 'Wave', 'loop');
    if (act) act.reset().play();
    passengerState = 'wait';
  }

  // Passenger starts walking to the taxi (called when the 0.6 s boarding hold starts).
  function passengerEnter() {
    if (!passengerObj || !passengerActions) return;
    const act = passengerActions.Enter;
    if (act) {
      act.reset();
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
      act.play();
      if (passengerActions.Wave) passengerActions.Wave.fadeOut(0.12);
    }
    passengerState = 'enter';
    passengerTimer = 0.6;
  }

  function passengerCheer(index, spot) {
    const act = spawnPassenger(index, spot, 'Cheer', 'loop');
    if (act) act.reset().play();
    passengerState = 'cheer';
    passengerTimer = 2.8;
  }

  function passengerHide() {
    discardPassenger();
  }

  function updatePassenger(dt) {
    if (!passengerObj) return;
    if (passengerMixer) passengerMixer.update(dt);
    if (passengerState === 'enter' || passengerState === 'cheer') {
      passengerTimer -= dt;
      if (passengerTimer <= 0) discardPassenger();
    }
  }

  // ================================================================== TRAFFIC
  const trafficGroup = new THREE.Group();
  trafficGroup.name = 'traffic';
  playGroup.add(trafficGroup);
  const traffic = [];
  let trafficInited = false;
  let trafficTime = 0;
  let trafficRng = mulberry32(((Date.now() & 0xffffffff) ^ 0x9e3779b9) >>> 0);
  const trafficPaint = {};
  let trafficId = 0;

  function buildTrafficPaint() {
    for (const name of new Set(TRAFFIC_MODELS)) {
      const map = new Map();
      models[name].scene.traverse((o) => {
        if (o.isMesh && o.material && (o.material.name || '').startsWith('paint') && !map.has(o.material)) {
          map.set(o.material, TRAFFIC_COLORS.map((hex) => {
            const m = o.material.clone();
            m.color.set(hex);
            if (m.emissive) { m.emissive.set(hex); m.emissiveIntensity = 0.03; }
            return m;
          }));
        }
      });
      trafficPaint[name] = map;
    }
  }

  function makeTrafficMesh(modelName, colorIdx) {
    const root = instantiateModel(models, modelName);
    const paintMap = trafficPaint[modelName];
    root.traverse((o) => {
      if (!o.isMesh) return;
      const pal = paintMap && paintMap.get(o.material);
      if (pal) o.material = pal[colorIdx % pal.length];
      o.receiveShadow = false;
    });
    const wheels = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'].map((n) => findNode(root, n)).filter(Boolean);
    return { root, wheels };
  }

  function trafficPose(t, sOverride) {
    const ctr = tileCenter(t.r, t.c);
    const dv = DIR_VEC[t.dir];
    const rv = RIGHT[t.dir];
    const ov = RIGHT[t.outDir];
    const s = sOverride != null ? sOverride : t.s;
    const k = smooth01(s / 5);
    const offx = rv.x + (ov.x - rv.x) * k;
    const offz = rv.z + (ov.z - rv.z) * k;
    return { x: ctr.x + dv.x * s + offx * LANE_OFFSET, z: ctr.z + dv.z * s + offz * LANE_OFFSET };
  }

  function chooseOutDir(r, c, dir, rng) {
    const options = [];
    const rev = (dir + 2) % 4;
    for (let d = 0; d < 4; d++) {
      if (d === rev) continue;
      if (isRoad(cells, r + DIRS[d][0], c + DIRS[d][1])) options.push(d);
    }
    if (!options.length) {
      // dead-end stub: U-turn
      if (isRoad(cells, r + DIRS[rev][0], c + DIRS[rev][1])) return rev;
      return dir;
    }
    if (options.includes(dir) && rng() < 0.55) return dir;
    return options[Math.min(options.length - 1, Math.floor(rng() * options.length))];
  }

  function trafficFreeAt(x, z, ignore) {
    for (const t of traffic) {
      if (t === ignore) continue;
      const dx = t.x - x;
      const dz = t.z - z;
      if (dx * dx + dz * dz < 64) return false;
    }
    return true;
  }

  function relocateTraffic(t, player, minD, maxD) {
    const pool = [];
    for (const rc of roadCells) {
      const ctr = tileCenter(rc.r, rc.c);
      const dx = ctr.x - player.x;
      const dz = ctr.z - player.z;
      const d = Math.hypot(dx, dz);
      if (d >= minD && d <= maxD) pool.push(rc);
    }
    let tile = null;
    for (let tries = 0; tries < 12 && pool.length; tries++) {
      const cand = pool[Math.floor(trafficRng() * pool.length)];
      const ctr = tileCenter(cand.r, cand.c);
      if (trafficFreeAt(ctr.x, ctr.z, t)) { tile = cand; break; }
    }
    if (!tile) tile = pool.length ? pool[Math.floor(trafficRng() * pool.length)] : roadCells[Math.floor(trafficRng() * roadCells.length)];
    const opts = [];
    for (let d = 0; d < 4; d++) if (isRoad(cells, tile.r + DIRS[d][0], tile.c + DIRS[d][1])) opts.push(d);
    t.r = tile.r;
    t.c = tile.c;
    t.dir = opts.length ? opts[Math.floor(trafficRng() * opts.length)] : 0;
    t.outDir = chooseOutDir(t.r, t.c, t.dir, trafficRng);
    t.s = trafficRng() * 3;
    t.cur = t.speed * 0.5;
    t.stun = 0;
    t.blocked = 0;
    t.reasonCar = 0;
    const p = trafficPose(t);
    t.x = p.x;
    t.z = p.z;
  }

  function initTraffic(count, player = { x: 0, z: 30 }) {
    if (!Object.keys(trafficPaint).length) buildTrafficPaint();
    for (const t of traffic) {
      trafficGroup.remove(t.root);
      t.wheels.length = 0;
    }
    traffic.length = 0;
    trafficRng = mulberry32(((Date.now() & 0xffffffff) ^ (count * 2654435761)) >>> 0);
    const n = Math.max(0, count | 0);
    for (let i = 0; i < n; i++) {
      const modelName = TRAFFIC_MODELS[i % TRAFFIC_MODELS.length];
      const colorIdx = Math.floor(trafficRng() * TRAFFIC_COLORS.length);
      const mesh = makeTrafficMesh(modelName, colorIdx);
      trafficGroup.add(mesh.root);
      const t = {
        id: ++trafficId, model: modelName, root: mesh.root, wheels: mesh.wheels,
        r: 0, c: 0, dir: 0, outDir: 0, s: 0, speed: 8, cur: 0, stun: 0,
        blocked: 0, reasonCar: 0, honkAt: -10, x: 0, z: 0, lastYaw: 0,
        colliderR: COLLIDER_R[modelName] || 1.45, wheelR: WHEEL_R[modelName] || 0.34,
      };
      traffic.push(t);
      relocateTraffic(t, player, TRAFFIC_NEAR_MIN, 112);
    }
    trafficInited = true;
  }

  // Per-car stop constraints (red light / car ahead). Returns { stopS, byCar }.
  function trafficConstraint(t, sigTime, player) {
    let stopS = Infinity;
    let byCar = false;
    const nr = t.r + DIRS[t.dir][0];
    const nc = t.c + DIRS[t.dir][1];
    if (isRoad(cells, nr, nc) && signalSet.has(`${nr},${nc}`)) {
      const st = signalState(sigTime, axisForDir(t.dir));
      if (st !== 'green') stopS = Math.min(stopS, 10 - TRAFFIC_STOP_BEFORE_CENTER);
    }
    // car-following: keep ~6 m behind any car that is ahead in our lane/heading
    const fwd = DIR_VEC[t.dir];
    const right = RIGHT[t.dir];
    for (const o of traffic) {
      if (o === t) continue;
      const dx = o.x - t.x;
      const dz = o.z - t.z;
      const ahead = dx * fwd.x + dz * fwd.z;
      if (ahead <= 0.5 || ahead > 13) continue;
      const lateral = Math.abs(dx * right.x + dz * right.z);
      if (lateral > 2.1) continue;
      // ignore cars that are leaving in a different direction at an intersection far ahead
      const gap = 6.2 + (o.model === 'bus' ? 2.2 : 0);
      const cand = t.s + ahead - gap;
      if (cand < stopS) { stopS = cand; byCar = true; }
    }
    // the player's taxi is an obstacle too: traffic brakes behind it instead of ramming it
    if (player && Number.isFinite(player.x)) {
      const dx = player.x - t.x;
      const dz = player.z - t.z;
      const ahead = dx * fwd.x + dz * fwd.z;
      const lateral = Math.abs(dx * right.x + dz * right.z);
      if (ahead > 0.5 && ahead <= 13 && lateral <= 2.1) {
        const cand = t.s + ahead - 5.2;
        if (cand < stopS) { stopS = cand; byCar = true; }
      }
    }
    return { stopS, byCar };
  }

  function stepTraffic(dt, sigTime, player, honkCb) {
    if (!traffic.length) return;
    trafficTime += dt;
    for (const t of traffic) {
      const p = trafficPose(t);
      t.x = p.x;
      t.z = p.z;
    }
    for (const t of traffic) {
      // 1) far-away cars are moved near the player
      const fdx = t.x - player.x;
      const fdz = t.z - player.z;
      if (fdx * fdx + fdz * fdz > TRAFFIC_FAR * TRAFFIC_FAR) {
        relocateTraffic(t, player, TRAFFIC_NEAR_MIN, TRAFFIC_NEAR_MAX);
        continue;
      }
      if (t.stun > 0) {
        t.stun -= dt;
        t.cur = Math.max(0, t.cur - TRAFFIC_BRAKE * 2 * dt);
        // still glide forward while stunned (no new acceleration)
        if (t.cur > 0) advanceTrafficDistance(t, t.cur * dt);
        continue;
      }
      const cons = trafficConstraint(t, sigTime, player);
      let target = t.speed;
      let needStop = false;
      let allowMove = 0;
      if (cons.stopS < Infinity) {
        const remain = cons.stopS - t.s;
        if (remain <= 0.02) { target = 0; needStop = true; allowMove = Math.max(0, remain); }
        else {
          const vmax = Math.sqrt(2 * 8.5 * remain);
          if (vmax < target) { target = vmax; needStop = true; }
          allowMove = remain;
        }
      }
      // speed control
      if (t.cur < target) t.cur = Math.min(target, t.cur + TRAFFIC_ACCEL * dt);
      else if (t.cur > target) t.cur = Math.max(target, t.cur - TRAFFIC_BRAKE * 1.6 * dt);
      if (t.cur < 0.02) t.cur = 0;
      let move = t.cur * dt;
      if (needStop) move = Math.min(move, Math.max(0, allowMove));
      advanceTrafficDistance(t, move);

      // blocked / honking
      if (cons.byCar && t.cur < 0.35) {
        t.blocked += dt;
        t.reasonCar += dt;
        if (t.blocked > 1.6 && trafficTime - t.honkAt > 3.2) {
          t.honkAt = trafficTime;
          if (honkCb) honkCb(t);
        }
      } else {
        t.blocked = 0;
      }
    }
    // sync meshes
    for (const t of traffic) {
      const p = trafficPose(t);
      t.x = p.x;
      t.z = p.z;
      const nxt = trafficPose(t, t.s + 0.7);
      let yaw = t.lastYaw;
      if (Math.abs(nxt.x - p.x) + Math.abs(nxt.z - p.z) > 1e-4) yaw = Math.atan2(nxt.x - p.x, nxt.z - p.z);
      t.lastYaw = yaw;
      t.root.position.set(p.x, ROAD_Y, p.z);
      t.root.rotation.y = yaw;
      const roll = (t.cur * dt) / t.wheelR;
      for (const w of t.wheels) w.rotation.x += roll;
    }
  }

  function advanceTrafficDistance(t, dist) {
    if (!(dist > 0)) return;
    t.s += dist;
    let guard = 0;
    while (t.s >= 10 && guard++ < 4) {
      const nr = t.r + DIRS[t.dir][0];
      const nc = t.c + DIRS[t.dir][1];
      if (!isRoad(cells, nr, nc)) { t.s = 9.99; t.cur = 0; break; }
      t.r = nr;
      t.c = nc;
      t.s -= 10;
      t.dir = t.outDir;
      t.outDir = chooseOutDir(t.r, t.c, t.dir, trafficRng);
    }
  }

  // Player (circle) vs traffic (circles). Pushes the player out, reflects velocity (restitution 0.3).
  function collideTraffic(car) {
    let hit = null;
    const pr = 1.25;
    if (!traffic.length) return null;
    for (const t of traffic) {
      const p = trafficPose(t);
      t.x = p.x;
      t.z = p.z;
      const dx = car.x - t.x;
      const dz = car.z - t.z;
      const d = Math.hypot(dx, dz);
      const minD = pr + t.colliderR;
      if (d >= minD || d < 1e-6) continue;
      const nx = dx / d;
      const nz = dz / d;
      const overlap = minD - d;
      car.x += nx * overlap;
      car.z += nz * overlap;
      const dv = DIR_VEC[t.dir];
      // Who drove into whom? n points from the traffic car to the taxi.
      const playerInto = -(car.vx * nx + car.vz * nz);
      const trafficInto = (dv.x * nx + dv.z * nz) * t.cur;
      const atFault = !(trafficInto > 1 && trafficInto > playerInto);
      const rvx = car.vx - dv.x * t.cur;
      const rvz = car.vz - dv.z * t.cur;
      const vn = rvx * nx + rvz * nz;
      if (vn < 0) {
        const j = 1.3 * vn;
        car.vx -= j * nx;
        car.vz -= j * nz;
      }
      t.stun = Math.max(t.stun, 1.1);
      t.blocked = 0;
      if (!hit || overlap > hit.overlap) {
        hit = {
          nx, nz, overlap, atFault, speed: Math.max(0, -vn),
          x: car.x - nx * overlap * 0.5, z: car.z - nz * overlap * 0.5, id: t.id,
        };
      }
    }
    return hit;
  }

  // Red-light running: the player enters a signalised junction tile while its axis is red.
  const DIR_FROM_STEP = (dr, dc) => (dr === -1 ? 0 : dc === 1 ? 1 : dr === 1 ? 2 : dc === -1 ? 3 : -1);
  function signalViolationAt(prev, cur, sigTime) {
    if (!cur) return null;
    if (!signalSet.has(`${cur.r},${cur.c}`)) return null;
    if (!prev || (prev.r === cur.r && prev.c === cur.c)) return null;
    const d = DIR_FROM_STEP(cur.r - prev.r, cur.c - prev.c);
    if (d < 0) return null;
    if (Math.abs(cur.r - prev.r) + Math.abs(cur.c - prev.c) !== 1) return null;
    const axis = axisForDir(d);
    if (signalState(sigTime, axis) === 'red') return { axis, dir: d, tile: cur };
    return null;
  }

  // ================================================================== STATE + MODES
  let mode = 'showroom';
  let camMode = 'chase';
  let camSnapped = false;
  let showTime = 0;
  let playTime = 0;
  let shakeAmp = 0;
  let shakeT = 0;
  let ringCtx = null;
  let arrowCtx = null;

  function applyModeVisibility() {
    showroom.visible = mode === 'showroom';
    playGroup.visible = mode === 'play';
    // The showroom sits at the world origin, inside the city's centre blocks: hide the city in menus,
    // otherwise the orbiting camera ends up inside a building and the city is rendered for nothing.
    cityGroup.visible = mode === 'play';
  }

  function setMode(next) {
    mode = next === 'play' ? 'play' : 'showroom';
    camSnapped = false;
    applyModeVisibility();
  }

  function setCameraMode(next) {
    if (!['chase', 'top', 'hood'].includes(next)) return;
    camMode = next;
    camSnapped = false;
  }

  function setRing(ring) {
    ringCtx = ring || null;
    if (!ringCtx) { ringRoot.visible = false; return; }
    ringRoot.visible = true;
    ringRoot.position.set(ringCtx.x, ROAD_Y + 0.03, ringCtx.z);
    if (ringMat) {
      const hex = ringCtx.color || ringColor(ringCtx.category);
      ringMat.color.set(hex);
      ringMat.emissive.set(hex);
      ringMat.emissiveIntensity = 1.7;
    }
  }

  function setArrow(arrow) {
    arrowCtx = arrow || null;
    if (!arrowCtx) arrowRoot.visible = false;
  }

  function setPaint(hex) {
    applyPaint(playerTaxi.root, hex);
    applyPaint(showTaxi.root, hex);
  }

  // low-quality mode: no shadows, pixelRatio 1, fewer traffic cars (handled by the caller)
  function setQuality(q) {
    const low = q === 'low' || ((q === 'auto' || !q) && phoneDefault);
    const on = !low;
    if (shadowsOn === on) return;
    shadowsOn = on;
    renderer.shadowMap.enabled = on;
    sun.castShadow = on;
    renderer.setPixelRatio(Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, on ? 1.5 : 1));
    scene.traverse((o) => {
      if (o.isMesh && o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m.needsUpdate = true;
      }
    });
  }

  function shake(amp = 0.35) {
    shakeAmp = Math.min(1.1, Math.max(shakeAmp, amp));
  }

  // ------------------------------------------------------------------ showroom camera
  function frameShowroom(dt) {
    showTime += dt;
    showTaxi.root.rotation.y = 0.55 + showTime * 0.38;
    const a = 0.3 + Math.sin(showTime * 0.24) * 0.52;
    // pull the orbit back on narrow (portrait) screens so the whole taxi stays in frame
    const far = camera.aspect < 1.2 ? Math.min(2.1, 1.35 / Math.max(0.3, camera.aspect)) : 1;
    const px = Math.sin(a) * 7.7 * far;
    const pz = 2.2 + Math.cos(a) * 7.5 * far;
    camera.up.set(0, 1, 0);
    camera.position.set(px, 2.85 + Math.sin(showTime * 0.19) * 0.22, pz);
    camera.fov = 42;
    camera.lookAt(0, 1.2, 1.05);
    camera.updateProjectionMatrix();
    sun.position.set(30, 54, 36);
    sun.target.position.set(0, 0.8, 0.5);
    sun.target.updateMatrixWorld();
  }

  // ------------------------------------------------------------------ play camera
  const _look = new THREE.Vector3();
  function framePlayCamera(dt, car) {
    const h = car.heading;
    const sp = Math.abs(car.speed);
    if (camMode === 'top') {
      camera.up.set(0, 0, -1);
      _p.set(car.x, 25, car.z + 0.01);
      if (!camSnapped) camera.position.copy(_p); else camera.position.lerp(_p, 1 - Math.pow(0.0008, dt));
      _look.set(car.x, 0, car.z);
      camera.lookAt(_look);
      camera.fov = 50;
    } else if (camMode === 'hood') {
      camera.up.set(0, 1, 0);
      const fx = Math.sin(h);
      const fz = Math.cos(h);
      camera.position.set(car.x + fx * 0.95, 1.32, car.z + fz * 0.95);
      _look.set(car.x + fx * 14, 1.0, car.z + fz * 14);
      camera.lookAt(_look);
      camera.fov = 68 + Math.min(18, sp * 0.45);
    } else {
      camera.up.set(0, 1, 0);
      const back = 7 + sp * 0.12;
      const up = 3 + sp * 0.04;
      _p.set(car.x - Math.sin(h) * back, up, car.z - Math.cos(h) * back);
      if (!camSnapped) camera.position.copy(_p); else camera.position.lerp(_p, 1 - Math.pow(0.001, dt));
      _look.set(car.x + Math.sin(h) * 6, 1.2, car.z + Math.cos(h) * 6);
      camera.lookAt(_look);
      camera.fov = 60 + sp * 0.6;
    }
    camSnapped = true;
    camera.updateProjectionMatrix();
    if (shakeAmp > 0.0008) {
      shakeT += dt * 46;
      camera.position.x += Math.sin(shakeT * 1.7) * shakeAmp * 0.55;
      camera.position.y += Math.cos(shakeT * 2.3) * shakeAmp * 0.4;
      camera.position.z += Math.sin(shakeT * 1.3 + 1.1) * shakeAmp * 0.55;
      shakeAmp *= Math.exp(-dt * 5.2);
    } else shakeAmp = 0;
  }

  // ------------------------------------------------------------------ frame
  function frame(dt, ctx = {}) {
    const step = Math.min(0.05, Math.max(0, dt || 0));
    if (mode === 'showroom') {
      frameShowroom(step);
      renderer.render(scene, camera);
      return;
    }
    const car = ctx.car;
    if (!car) return;
    playTime += step;

    // player taxi
    playerTaxi.root.position.set(car.x, ROAD_Y, car.z);
    playerTaxi.root.rotation.y = car.heading;
    updateWheels(playerWheels, car, step, WHEEL_RADIUS);
    const braking = !!ctx.braking;
    for (const m of playerTaxi.brakeMats) {
      const target = braking ? 2.4 : 0.25;
      if (Math.abs((m.emissiveIntensity || 0) - target) > 0.02) m.emissiveIntensity = target;
    }
    playerTaxi.root.visible = camMode !== 'hood';

    // sun follows the player
    sun.position.set(car.x + SUN_OFF.x, SUN_OFF.y, car.z + SUN_OFF.z);
    sun.target.position.set(car.x, 0.8, car.z);
    sun.target.updateMatrixWorld();

    // pickup ring
    if (ringCtx) {
      const pulse = PICKUP_RING_SCALE * (1 + 0.045 * Math.sin(playTime * 4.2));
      ringRoot.scale.setScalar(pulse);
      ringRoot.rotation.y += step * 0.6;
      if (ringMat) ringMat.emissiveIntensity = 1.45 + 0.5 * Math.sin(playTime * 4.2);
    }

    // 3D destination arrow floating above the taxi
    if (arrowCtx) {
      arrowRoot.visible = true;
      const bob = Math.sin(playTime * 3.4) * 0.13;
      arrowRoot.position.set(car.x, 3.15 + bob, car.z);
      const dx = arrowCtx.x - car.x;
      const dz = arrowCtx.z - car.z;
      if (dx * dx + dz * dz > 0.0001) arrowRoot.rotation.y = Math.atan2(dx, dz);
    } else {
      arrowRoot.visible = false;
    }

    updateSignalMeshes(ctx.signalTime || 0);

    if (trafficInited) stepTraffic(step, ctx.signalTime || 0, car, ctx.onHonk || onHonk);
    updatePassenger(step);
    framePlayCamera(step, car);
    renderer.render(scene, camera);
  }

  function resize(w, h) {
    const width = Math.max(1, w || canvas.clientWidth || 1);
    const height = Math.max(1, h || canvas.clientHeight || 1);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  // Free every GPU resource the scene owns (geometries, materials, textures) and the WebGL context,
  // so leaving the game page and coming back does not leak video memory.
  function dispose() {
    discardPassenger();
    for (const t of traffic) trafficGroup.remove(t.root);
    traffic.length = 0;
    const seen = new Set();
    const free = (x) => {
      if (!x || seen.has(x) || typeof x.dispose !== 'function') return;
      seen.add(x);
      x.dispose();
    };
    const roots = [scene, ...Object.values(models || {}).map((m) => m && m.scene).filter(Boolean)];
    for (const root of roots) {
      root.traverse((o) => {
        if (o.isInstancedMesh) free(o);
        if (o.geometry) free(o.geometry);
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of mats) {
          for (const key of Object.keys(m)) if (m[key] && m[key].isTexture) free(m[key]);
          free(m);
        }
      });
    }
    for (const map of Object.values(trafficPaint)) {
      for (const list of map.values()) for (const m of list) free(m);
    }
    renderer.dispose();
    try { renderer.forceContextLoss(); } catch { /* context already gone */ }
  }

  applyModeVisibility();
  resize();

  return {
    // modes + lifecycle
    setMode, setCameraMode, setPaint, setQuality, setRing, setArrow, frame, resize, dispose, shake,
    // signals + traffic
    initTraffic, collideTraffic, signalViolationAt, getTraffic: () => traffic,
    isSignalTile: (r, c) => signalSet.has(`${r},${c}`),
    signalStateAt: (time, axis) => signalState(time, axis),
    // passengers
    passengerWait, passengerEnter, passengerCheer, passengerHide,
    // debug / introspection
    get mode() { return mode; },
    get cameraMode() { return camMode; },
    get trafficTime() { return trafficTime; },
    get signalLightCount() { return signalLights.length; },
    get spotCount() { return spots.length; },
    three: { scene, camera, renderer, sun, playerTaxi, showTaxi },
  };
}

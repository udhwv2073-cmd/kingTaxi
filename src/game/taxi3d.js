// src/game/taxi3d.js — Three.js scene for King Taxi: instanced city, showroom/garage,
// player taxi, traffic AI, passengers, signals, pickup ring, 3D arrow and cameras.
// Pure simulation rules stay in taxiLogic.js / taxiCity.js; this file only renders and animates.
import * as THREE from 'three';
import {
  DIRS, CITY_1, LANDMARK_MODELS, parseCity, isRoad, inBounds,
  tileCenter, roadMask, tileForMask, intersections, signalState, ringColor,
  buildBoxes, segmentBoxEntry, cameraClearance,
} from './taxiCity.js';
import { updateWheels, WHEEL_RADIUS, DEFAULT_PAINT, mulberry32 } from './taxiLogic.js';
import { cityCameraClearance } from './roadNet.js';
import { createTraffic, spawnTraffic, stepTraffic as stepTrafficNet, collidePlayer } from './trafficNet.js';
import { buildCityMeshes } from './cityMesh.js';
import { SIGN_NAMES, portalSign } from './autobahn.js';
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
  // The grid training city keeps its hand-made tile models; real cities are built by cityMesh.js.
  const cells = parseCity();

  const cityGroup = new THREE.Group();
  cityGroup.name = 'city';
  scene.add(cityGroup);
  const gridGroup = new THREE.Group();
  gridGroup.name = 'city:training';
  cityGroup.add(gridGroup);
  let osmCity = null; // { city, meshes, group, occluders, lights }
  let activeCity = null;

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
  // Tall, thin props the chase camera can end up behind: hidden while they block the view of the taxi.
  const OCCLUDER_PROPS = new Set(['street_lamp', 'tree', 'tree_round', 'bus_stop', 'taxi_stand']);
  const gridOccluders = []; // { minX, maxX, minZ, maxZ, hide(), show(), hidden }
  let occluders = gridOccluders;
  const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const _box = new THREE.Box3();
  const _corner = new THREE.Vector3();

  // Ground-plane AABB of a model's local bounds after a y-rotation, scale and translation.
  function footprint(localBox, x, z, ry, sc) {
    const c = Math.cos(ry), sn = Math.sin(ry);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const lx of [localBox.min.x, localBox.max.x]) {
      for (const lz of [localBox.min.z, localBox.max.z]) {
        const wx = x + (lx * c + lz * sn) * sc;
        const wz = z + (-lx * sn + lz * c) * sc;
        if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
        if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
      }
    }
    return { minX, maxX, minZ, maxZ };
  }

  function addInstanced(name, list, parent = gridGroup, occList = gridOccluders, cull = false) {
    const tpl = models[name];
    if (!tpl || !list.length) return;
    tpl.scene.updateMatrixWorld(true);
    const meshList = [];
    tpl.scene.traverse((o) => { if (o.isMesh) meshList.push(o); });
    const isRoadTile = name.startsWith('road_') || name === 'block_sidewalk';
    const noShadow = isRoadTile || SMALL_PROPS.has(name);
    const instances = [];
    for (const mesh of meshList) {
      const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, list.length);
      instances.push(inst);
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        _p.set(it.x, it.y, it.z);
        _q.setFromAxisAngle(_yAxis, it.ry || 0);
        if (it.sx != null || it.sy != null || it.sz != null) _s.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
        else _s.setScalar(it.s || 1);
        _m.compose(_p, _q, _s).multiply(mesh.matrixWorld);
        inst.setMatrixAt(i, _m);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = !noShadow;
      inst.receiveShadow = !SMALL_PROPS.has(name);
      inst.frustumCulled = cull;
      inst.name = `inst:${name}`;
      parent.add(inst);
    }
    if (OCCLUDER_PROPS.has(name)) {
      _box.setFromObject(tpl.scene);
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        const saved = instances.map((inst) => { const m = new THREE.Matrix4(); inst.getMatrixAt(i, m); return m; });
        occList.push({
          ...footprint(_box, it.x, it.z, it.ry || 0, it.s || 1),
          hidden: false,
          hide() { for (const inst of instances) { inst.setMatrixAt(i, _zero); inst.instanceMatrix.needsUpdate = true; } },
          show() { instances.forEach((inst, k) => { inst.setMatrixAt(i, saved[k]); inst.instanceMatrix.needsUpdate = true; }); },
        });
      }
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
  gridGroup.add(playFloor);

  // ================================================================== TRAFFIC LIGHTS
  const junctions = intersections(cells);
  const gridSignalLights = []; // { axis, offset, mats: {red,yellow,green}, last }
  let signalLights = gridSignalLights;

  function spawnSignalLight(x, z, ry, axis, offset = 0, parent = gridGroup, list = gridSignalLights, occList = gridOccluders) {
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
    root.userData.ownMaterials = [mats.red, mats.yellow, mats.green].filter(Boolean);
    parent.add(root);
    list.push({ axis, offset, mats, last: '' });
    root.updateMatrixWorld(true);
    _box.setFromObject(root);
    occList.push({
      minX: _box.min.x, maxX: _box.max.x, minZ: _box.min.z, maxZ: _box.max.z, hidden: false,
      hide() { root.visible = false; },
      show() { root.visible = true; },
    });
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
      const st = signalState(time + l.offset, l.axis);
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
  arrowRoot.scale.setScalar(0.85);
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

  // Where the passenger stands: on the sidewalk behind the kerb spot, facing the road.
  function spotPos(spot) {
    return { x: spot.px != null ? spot.px : spot.x, z: spot.pz != null ? spot.pz : spot.z, yaw: spot.yaw || 0 };
  }

  function spawnPassenger(index, spot, anim, loop) {
    discardPassenger();
    passengerIndex = index;
    passengerObj = instantiateModel(models, PASSENGER_MODELS[index] || PASSENGER_MODELS[0]);
    const p = spotPos(spot);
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
      const p = spotPos(spot);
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

  // ================================================================== TRAFFIC (AI in trafficNet.js)
  const trafficGroup = new THREE.Group();
  trafficGroup.name = 'traffic';
  playGroup.add(trafficGroup);
  let trafficState = null;
  let traffic = [];
  let trafficInited = false;
  const trafficPaint = {};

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

  function clearTraffic() {
    for (const t of traffic) trafficGroup.remove(t.root);
    traffic = [];
    trafficState = null;
    trafficInited = false;
  }

  function initTraffic(count, player = { x: 0, z: 30 }) {
    if (!activeCity) return;
    if (!Object.keys(trafficPaint).length) buildTrafficPaint();
    clearTraffic();
    const rng = mulberry32(((Date.now() & 0xffffffff) ^ (count * 2654435761)) >>> 0);
    trafficState = createTraffic(activeCity, rng);
    const n = Math.max(0, count | 0);
    const specs = [];
    for (let i = 0; i < n; i++) {
      const model = TRAFFIC_MODELS[i % TRAFFIC_MODELS.length];
      const mesh = makeTrafficMesh(model, Math.floor(rng() * TRAFFIC_COLORS.length));
      trafficGroup.add(mesh.root);
      specs.push({ model, colliderR: COLLIDER_R[model] || 1.45, wheelR: WHEEL_R[model] || 0.34, mesh });
    }
    traffic = spawnTraffic(trafficState, specs, player);
    for (const t of traffic) {
      t.root = t.mesh.root;
      t.wheels = t.mesh.wheels;
      syncTrafficMesh(t, 0);
    }
    trafficInited = true;
  }

  function syncTrafficMesh(t, dt) {
    t.root.position.set(t.x, ROAD_Y, t.z);
    t.root.rotation.y = t.yaw;
    const roll = (t.cur * dt) / t.wheelR;
    for (const w of t.wheels) w.rotation.x += roll;
  }

  function stepTraffic(dt, sigTime, player, honkCb) {
    if (!trafficState) return;
    stepTrafficNet(trafficState, dt, sigTime, player, honkCb);
    for (const t of traffic) syncTrafficMesh(t, dt);
  }

  // Player (circle) vs traffic (circles): pushes the taxi out and reports whose fault it was.
  function collideTraffic(car) {
    if (!trafficState) return null;
    return collidePlayer(trafficState, car);
  }

  // ================================================================== CITIES
  let flashAmp = 0;
  function flash() { flashAmp = 1; }

  function disposeOsmCity() {
    if (!osmCity) return;
    cityGroup.remove(osmCity.group);
    osmCity.meshes.dispose();
    osmCity.group.traverse((o) => {
      if (o.isInstancedMesh) o.dispose();
      // light / prop clones share the model geometry: only free their own (cloned lamp) materials
      if (o.userData && o.userData.ownMaterials) for (const m of o.userData.ownMaterials) m.dispose();
    });
    osmCity = null;
  }

  // Switch the rendered world: the grid training city or a real (OpenStreetMap) city.
  function setCity(city) {
    if (!city || city === activeCity) return;
    clearOcclusion();
    clearTraffic();
    activeCity = city;
    // see further on the open motorway than between town houses
    const fog = (city.meta && city.meta.fog) || [70, 155];
    scene.fog.near = fog[0];
    scene.fog.far = fog[1];
    camera.far = Math.max(260, fog[1] + 30);
    camera.updateProjectionMatrix();
    if (city.kind === 'grid') {
      disposeOsmCity();
      gridGroup.visible = true;
      occluders = gridOccluders;
      signalLights = gridSignalLights;
      return;
    }
    disposeOsmCity();
    gridGroup.visible = false;
    const sign = portalSign(city.id);
    const meshes = buildCityMeshes(city, {
      lowPower: !shadowsOn,
      cityName: (id) => SIGN_NAMES[id] || id,
      portalLabel: sign ? sign.lines : null,
      portalRoad: sign ? sign.road : null,
    });
    const group = new THREE.Group();
    group.name = 'osm';
    group.add(meshes.group);
    const occ = [];
    const lights = [];
    for (const [name, list] of meshes.props) addInstanced(name, list, group, occ);
    // buildings are instanced per 150 m block, so blocks out of view (and out of the shadow map) cost nothing
    for (const [name, list] of meshes.archPlacements) {
      const blocks = new Map();
      for (const it of list) {
        const k = `${Math.floor(it.x / 150)},${Math.floor(it.z / 150)}`;
        if (!blocks.has(k)) blocks.set(k, []);
        blocks.get(k).push(it);
      }
      for (const block of blocks.values()) addInstanced(name, block, group, occ, true);
    }
    const offsets = new Map(city.signalNodes.map((ni) => [ni, city.nodes[ni].signalOffset || 0]));
    for (const l of meshes.lights) spawnSignalLight(l.x, l.z, l.ry, l.axis, offsets.get(l.node) || 0, group, lights, occ);
    cityGroup.add(group);
    osmCity = { city, meshes, group, occluders: occ, lights };
    occluders = occ;
    signalLights = lights;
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
  let arrowYaw = 0;

  function applyModeVisibility() {
    showroom.visible = mode === 'showroom';
    playGroup.visible = mode === 'play';
    // The showroom sits at the world origin, inside the city's centre blocks: hide the city in menus,
    // otherwise the orbiting camera ends up inside a building and the city is rendered for nothing.
    cityGroup.visible = mode === 'play';
  }

  function setMode(next) {
    mode = next === 'play' ? 'play' : 'showroom';
    clearOcclusion();
    camSnapped = false;
    applyModeVisibility();
  }

  function setCameraMode(next) {
    if (!['chase', 'top', 'hood'].includes(next)) return;
    camMode = next;
    camSnapped = false;
    camPull = 1;
    clearOcclusion();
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

  // ------------------------------------------------------------------ camera occlusion
  // Buildings: the chase camera is pulled in front of them (it never sits inside a block).
  // Thin props (lamps, trees, traffic lights, stops) and traffic cars between the camera and the taxi are hidden.
  // Visual building footprints reach ~5.35 m from the tile centre (awnings, balconies), wider than the
  // 4.5 m collision boxes. The taxi centre never gets closer than 4.5 + CAR_RADIUS = 5.6 m, so it is
  // always outside these boxes, even with the padding.
  const SOLID_BOXES = buildBoxes(cells, 5.35).filter((b) => b.kind !== 'park');
  const CAM_PAD = 0.2;      // keep the near plane off the wall
  const CAM_MIN_BACK = 0.8; // never closer than this behind the taxi centre
  const CAM_RISE = 4;       // extra height when fully pulled in
  const PROP_PAD = 0.25;
  let hiddenTraffic = [];

  function clearOcclusion() {
    for (const o of occluders) if (o.hidden) { o.show(); o.hidden = false; }
    for (const t of hiddenTraffic) t.root.visible = true;
    hiddenTraffic = [];
  }

  function resolveCameraOcclusion(car, desiredBack) {
    const ax = car.x, az = car.z;
    let bx = camera.position.x, bz = camera.position.z;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-3) { clearOcclusion(); return 1; }
    // 1) buildings: pull the camera in along the same line (snaps in at once, the lerp eases it back out)
    const t = activeCity && activeCity.kind !== 'grid'
      ? cityCameraClearance(activeCity, ax, az, bx, bz, CAM_PAD)
      : cameraClearance(ax, az, bx, bz, SOLID_BOXES, CAM_PAD);
    let pull = 1;
    if (t < 1) {
      const back = Math.max(CAM_MIN_BACK, t * len);
      bx = ax + ((bx - ax) / len) * back;
      bz = az + ((bz - az) / len) * back;
      camera.position.x = bx;
      camera.position.z = bz;
      // the closer it is pulled in, the higher it climbs, so it looks down over the taxi roof
      pull = Math.min(1, back / Math.max(back, desiredBack || len));
      camera.position.y = Math.max(camera.position.y, 3 + (1 - pull) * CAM_RISE);
    }
    // 2) thin props between the taxi and the camera (only change instance matrices when the state flips)
    for (const o of occluders) {
      const blocks = segmentBoxEntry(ax, az, bx, bz, o, PROP_PAD) != null;
      if (blocks !== o.hidden) {
        o.hidden = blocks;
        if (blocks) o.hide(); else o.show();
      }
    }
    // 3) traffic cars the camera is inside of, or that sit right on the sight line
    for (const tr of hiddenTraffic) tr.root.visible = true;
    hiddenTraffic = [];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz;
    for (const tr of traffic) {
      const u = Math.max(0, Math.min(1, ((tr.x - ax) * dx + (tr.z - az) * dz) / l2));
      const px = ax + dx * u, pz = az + dz * u;
      if (u > 0.15 && Math.hypot(tr.x - px, tr.z - pz) < tr.colliderR * 0.85) {
        tr.root.visible = false;
        hiddenTraffic.push(tr);
      }
    }
    return pull; // 1 = full distance, smaller = pulled in towards the taxi
  }

  // ------------------------------------------------------------------ play camera
  const _look = new THREE.Vector3();
  let camPull = 1; // last chase-camera pull-in ratio (1 = free, smaller = pulled towards the taxi)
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
      // when pulled in, aim closer to the taxi so it stays in frame under the higher camera
      camPull = resolveCameraOcclusion(car, back);
      const ahead = 6 * camPull;
      _look.set(car.x + Math.sin(h) * ahead, 1.2, car.z + Math.cos(h) * ahead);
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
    // the arrow floats 3 m above the taxi: hide it while the camera is pulled in close above the roof
    if (arrowCtx && (camMode !== 'chase' || camPull > 0.6)) {
      arrowRoot.visible = true;
      const bob = Math.sin(playTime * 3.4) * 0.13;
      // from the driver's seat the arrow floats ahead of the bonnet, otherwise above the roof
      const lead = camMode === 'hood' ? 7 : 0;
      arrowRoot.position.set(car.x + Math.sin(car.heading) * lead, (lead ? 2.5 : 3.15) + bob, car.z + Math.cos(car.heading) * lead);
      const dx = arrowCtx.x - car.x;
      const dz = arrowCtx.z - car.z;
      if (dx * dx + dz * dz > 0.0001) arrowYaw = Math.atan2(dx, dz);
      arrowRoot.quaternion.setFromAxisAngle(_yAxis, arrowYaw);
      if (camMode !== 'top') {
        // the flat arrow is edge-on to a camera at its height: lean its top face towards the viewer
        _p.setFromMatrixColumn(camera.matrixWorld, 0);
        arrowRoot.quaternion.premultiply(_q.setFromAxisAngle(_p, 0.85));
      }
    } else {
      arrowRoot.visible = false;
    }

    updateSignalMeshes(ctx.signalTime || 0);
    // speed-camera flash: a short white burst of ambient light
    if (flashAmp > 0.01) {
      hemi.intensity = 1.45 + flashAmp * 3.5;
      flashAmp *= Math.exp(-step * 9);
    } else if (flashAmp > 0) { flashAmp = 0; hemi.intensity = 1.45; }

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
    clearTraffic();
    disposeOsmCity();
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
    initTraffic, collideTraffic, getTraffic: () => traffic, setCity, flash,
    signalStateAt: (time, axis) => signalState(time, axis),
    // passengers
    passengerWait, passengerEnter, passengerCheer, passengerHide,
    // debug / introspection
    get mode() { return mode; },
    get cameraMode() { return camMode; },
    get trafficTime() { return trafficState ? trafficState.time : 0; },
    get city() { return activeCity; },
    get signalLightCount() { return signalLights.length; },
    get spotCount() { return activeCity ? activeCity.spots.length : 0; },
    three: { scene, camera, renderer, sun, playerTaxi, showTaxi },
  };
}

// src/game/taxiModels.js — GLB loading cache + cloning helpers for King Taxi.
// Every model is loaded once from public/models/taxi/<name>.glb and cloned with SkeletonUtils.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';

export const MODEL_NAMES = [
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

export const TRAFFIC_MODELS = ['car_sedan', 'car_hatch', 'car_van', 'car_pickup', 'car_sedan', 'bus'];
export const PASSENGER_MODELS = ['passenger_a', 'passenger_b', 'passenger_c', 'passenger_d', 'passenger_e', 'passenger_f'];

export function modelUrl(name, base) {
  const root = base != null ? base : (import.meta.env && import.meta.env.BASE_URL) || '/';
  const prefix = root.endsWith('/') ? root : `${root}/`;
  // the artifact build ships the same models as embedded glTF JSON (hosts that do not serve .glb)
  const ext = (import.meta.env && import.meta.env.VITE_MODEL_EXT) || 'glb';
  return `${prefix}models/taxi/${name}.${ext}`;
}

// glTF JSON with its one buffer embedded as a base64 data: URI -> GLB bytes. Parsing the GLB needs no fetch of
// a data: URL, which strict content security policies (claude.ai artifacts) refuse.
export function gltfJsonToGlb(json) {
  const gltf = { ...json, buffers: (json.buffers || []).map((b) => ({ ...b })) };
  let bin = new Uint8Array(0);
  const buf = gltf.buffers[0];
  if (buf && typeof buf.uri === 'string' && buf.uri.startsWith('data:')) {
    const b64 = buf.uri.slice(buf.uri.indexOf(',') + 1);
    const raw = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
    bin = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bin[i] = raw.charCodeAt(i);
    delete buf.uri;
    buf.byteLength = bin.length;
  }
  const enc = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonLen = (enc.length + 3) & ~3;
  const binLen = (bin.length + 3) & ~3;
  const total = 12 + 8 + jsonLen + (bin.length ? 8 + binLen : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true); dv.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonLen); out.set(enc, 20);
  if (bin.length) {
    const o = 20 + jsonLen;
    dv.setUint32(o, binLen, true); dv.setUint32(o + 4, 0x004e4942, true);
    out.set(bin, o + 8);
  }
  return out.buffer;
}

// A flaky mobile connection should not kill the whole boot: try each GLB up to `attempts` times.
export async function loadWithRetry(loader, url, attempts = 3, delayMs = 400) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      if (url.endsWith('.json')) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
        return await loader.parseAsync(gltfJsonToGlb(await res.json()), '');
      }
      return await loader.loadAsync(url);
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((res) => setTimeout(res, delayMs * (i + 1)));
    }
  }
  throw lastErr;
}

export async function loadTaxiModels(onProgress, base) {
  const loader = new GLTFLoader();
  const total = MODEL_NAMES.length;
  let done = 0;
  const entries = await Promise.all(MODEL_NAMES.map(async (name) => {
    const gltf = await loadWithRetry(loader, modelUrl(name, base));
    gltf.scene.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    done += 1;
    if (onProgress) onProgress(done, total, name);
    return [name, gltf];
  }));
  return Object.fromEntries(entries);
}

// Deep clone (keeps skinning / animations bound correctly for passengers).
export function instantiateModel(models, name) {
  const tpl = models[name];
  if (!tpl) throw new Error(`Unknown taxi model: ${name}`);
  return skeletonClone(tpl.scene);
}

export function eachMesh(root, fn) {
  if (!root) return;
  root.traverse((o) => { if (o.isMesh) fn(o); });
}

export function findNode(root, name) {
  return root ? root.getObjectByName(name) : null;
}

// Give this instance its own materials for meshes whose material name matches `predicate`.
// Returns the cloned materials so callers can tweak emissive / colour.
export function ownMaterials(root, predicate, options = {}) {
  const owned = new Map();
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const mapped = mats.map((m) => {
      if (!predicate(m.name || '')) return m;
      if (owned.has(m)) return owned.get(m);
      const c = m.clone();
      if (options.transparent) {
        c.transparent = true;
        c.depthWrite = false;
      }
      if (options.roughness != null) c.roughness = options.roughness;
      owned.set(m, c);
      return c;
    });
    o.material = Array.isArray(o.material) ? mapped : mapped[0];
  });
  return [...owned.values()];
}

// Recolour every paint_* material. With own=false it mutates the instance's (already unique) materials.
export function applyPaint(root, color, own = false) {
  const mats = own ? ownMaterials(root, (n) => n.startsWith('paint')) : [];
  if (!own) eachMesh(root, (o) => { if (o.material && (o.material.name || '').startsWith('paint')) mats.push(o.material); });
  for (const m of mats) {
    if (m.color) m.color.set(color);
    if (m.emissive) { m.emissive.set(color); m.emissiveIntensity = 0.04; }
    m.needsUpdate = true;
  }
  return mats;
}

// Make glass slightly see-through for the arcade look.
export function tuneGlass(root) {
  const seen = new Set();
  eachMesh(root, (o) => {
    const m = o.material;
    if (!m || seen.has(m) || !/glass/i.test(m.name || '')) return;
    seen.add(m);
    m.transparent = true;
    m.opacity = 0.62;
    m.roughness = 0.15;
    m.metalness = 0.1;
    m.depthWrite = false;
  });
}

// Prepare one taxi instance (player or showroom). Returns { root, wheels, brakeMats, paintMats }.
export function createTaxiInstance(models, name, paint) {
  const root = instantiateModel(models, name);
  tuneGlass(root);
  const paintMats = applyPaint(root, paint, true);
  const brakeMats = ownMaterials(root, (n) => n === 'taillight');
  for (const m of brakeMats) {
    if (m.emissive) { m.emissive.set('#ff3b30'); m.emissiveIntensity = 0.25; }
  }
  for (const m of ownMaterials(root, (n) => n === 'sign')) {
    if (m.emissive) { m.emissive.set('#ffc928'); m.emissiveIntensity = 0.55; }
  }
  for (const m of ownMaterials(root, (n) => n === 'headlight')) {
    if (m.emissive) { m.emissive.set('#fff4c2'); m.emissiveIntensity = 0.5; }
  }
  const wheels = {
    fl: findNode(root, 'wheel_FL'),
    fr: findNode(root, 'wheel_FR'),
    rl: findNode(root, 'wheel_RL'),
    rr: findNode(root, 'wheel_RR'),
  };
  return { root, wheels, brakeMats, paintMats };
}

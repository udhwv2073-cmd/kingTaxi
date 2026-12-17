// src/game/cityMesh.js — turns a street-network city (roadNet.js) into three.js meshes:
// asphalt ribbons + junction discs, kerbs/sidewalks, lane markings, extruded buildings with German facade
// colours, parks, water, fuel stations and speed cameras. Everything static is merged into a handful of
// meshes so even a big city centre costs only a few draw calls. Street furniture and traffic lights are
// returned as placement lists; taxi3d.js instances them with the existing glTF models.
import * as THREE from 'three';
import { edgePoint, insideBuilding, laneOffset, signalAxis } from './roadNet.js';

export const ROAD_Y = 0.1;
export const WALK_Y = 0.26;

const FACADES = ['#efe6d2', '#e8d7b5', '#d9c29a', '#f2e8dc', '#cfd6cf', '#e6cfc2', '#d8d2c4', '#c9b79c', '#f0dfbf', '#bfc8cf'];
const ROOFS = ['#8c3b2c', '#7a3424', '#5f5a57', '#9a4a32', '#4f4b49'];
const CHURCH = '#bdb3a2';

function hash(i) {
  let x = (i + 1) * 2654435761;
  x ^= x >>> 15;
  x = Math.imul(x, 2246822519);
  x ^= x >>> 13;
  return (x >>> 0) / 4294967296;
}

// Accumulates triangles (positions, normals, colours) for one merged mesh.
class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.col = [];
  }

  tri(a, b, c, n, color) {
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(n[0], n[1], n[2]);
      this.col.push(color.r, color.g, color.b);
    }
  }

  quad(a, b, c, d, n, color) {
    this.tri(a, b, c, n, color);
    this.tri(a, c, d, n, color);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }

  get empty() {
    return this.pos.length === 0;
  }
}

const UP = [0, 1, 0];

// Flat ribbon of `width` along a polyline at height y (mitred joints).
function ribbon(mb, pts, width, y, color) {
  const h = width / 2;
  const left = [];
  const right = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    let tx = b.x - a.x, tz = b.z - a.z;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    // mitre: scale the offset at sharp bends, but never beyond 2x
    let scale = 1;
    if (i > 0 && i < pts.length - 1) {
      const ux = p.x - a.x, uz = p.z - a.z, vx = b.x - p.x, vz = b.z - p.z;
      const ul = Math.hypot(ux, uz) || 1, vl = Math.hypot(vx, vz) || 1;
      const cos = (ux * vx + uz * vz) / (ul * vl);
      scale = Math.min(2, 1 / Math.max(0.5, Math.sqrt((1 + cos) / 2)));
    }
    const rx = -tz * h * scale, rz = tx * h * scale;
    left.push([p.x - rx, y, p.z - rz]);
    right.push([p.x + rx, y, p.z + rz]);
  }
  // counter-clockwise seen from above, so the faces point up (back faces are culled)
  for (let i = 0; i < pts.length - 1; i++) mb.quad(left[i], right[i], right[i + 1], left[i + 1], UP, color);
}

function disc(mb, x, z, r, y, color, seg = 18) {
  for (let k = 0; k < seg; k++) {
    const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
    mb.tri([x, y, z], [x + Math.cos(a1) * r, y, z + Math.sin(a1) * r], [x + Math.cos(a0) * r, y, z + Math.sin(a0) * r], UP, color);
  }
}

function flatPolygon(mb, pts, y, color) {
  const contour = pts.map((p) => new THREE.Vector2(p.x, p.z));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  for (const [a, b, c] of tris) {
    const A = [pts[a].x, y, pts[a].z], B = [pts[b].x, y, pts[b].z], C = [pts[c].x, y, pts[c].z];
    // make the face point up
    const cross = (B[0] - A[0]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[0] - A[0]);
    if (cross > 0) mb.tri(A, C, B, UP, color); else mb.tri(A, B, C, UP, color);
  }
}

function extrude(mb, b, wallColor, roofColor) {
  const pts = b.pts;
  const h = b.h;
  const y0 = WALK_Y - 0.05;
  const shade = new THREE.Color();
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k], q = pts[(k + 1) % pts.length];
    const dx = q.x - p.x, dz = q.z - p.z;
    const l = Math.hypot(dx, dz) || 1;
    // buildings are counter-clockwise (positive area) after roadNet normalises them: outward = (dz, -dx)
    const nx = dz / l, nz = -dx / l;
    // cheap baked lighting so facades read without shadows
    const lit = 0.78 + 0.22 * Math.max(0, nx * 0.55 + nz * -0.83);
    shade.copy(wallColor).multiplyScalar(lit);
    mb.quad([p.x, y0, p.z], [q.x, y0, q.z], [q.x, y0 + h, q.z], [p.x, y0 + h, p.z], [nx, 0, nz], shade);
  }
  flatPolygon(mb, pts, y0 + h, roofColor);
}

// Build every static mesh for an OSM city. Returns { group, props, lights, dispose }.
export function buildCityMeshes(city, opts = {}) {
  const group = new THREE.Group();
  group.name = `city:${city.id}`;
  const lowPower = !!opts.lowPower;

  // ground
  const size = city.half * 2 + 400;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshStandardMaterial({ color: 0x8d9a86, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  ground.receiveShadow = true;
  group.add(ground);

  const asphalt = new THREE.Color('#3d4148');
  const walk = new THREE.Color('#b7b1a6');
  const kerbLine = new THREE.Color('#d9d4ca');
  const white = new THREE.Color('#f4f4f0');
  const parkCol = new THREE.Color('#6f9a58');
  const waterCol = new THREE.Color('#5d93b8');

  // parks + water (flat)
  const areas = new MeshBuilder();
  for (const p of city.parks) if (p.pts && p.pts.length >= 3) flatPolygon(areas, p.pts, 0.03, parkCol);
  for (const w of city.water) if (w.pts && w.pts.length >= 3) flatPolygon(areas, w.pts, 0.035, waterCol);

  // sidewalks under the roads, then asphalt, junctions, markings
  const side = new MeshBuilder();
  const road = new MeshBuilder();
  const marks = new MeshBuilder();
  for (const e of city.edges) {
    ribbon(side, e.pts, e.width + 3.4, ROAD_Y - 0.04, walk);
    ribbon(side, e.pts, e.width + 0.5, ROAD_Y - 0.03, kerbLine);
    ribbon(road, e.pts, e.width, ROAD_Y, asphalt);
  }
  for (const n of city.nodes) {
    if (n.degree === 2 && !n.signal) continue;
    disc(side, n.x, n.z, n.radius + 1.7, ROAD_Y - 0.04, walk);
    disc(road, n.x, n.z, n.radius + 0.15, ROAD_Y + 0.002, asphalt);
  }
  // dashed centre lines on two-way streets wide enough for two lanes
  for (const e of city.edges) {
    if (e.oneway || e.width < 6) continue;
    const na = city.nodes[e.a], nb = city.nodes[e.b];
    const s0 = na.radius + 2, s1 = e.len - nb.radius - 2;
    for (let s = s0; s + 3 <= s1; s += 7) {
      const p = edgePoint(e, s), q = edgePoint(e, s + 3);
      ribbon(marks, [p, q], 0.16, ROAD_Y + 0.01, white);
    }
  }
  // stop lines at traffic lights
  for (const ni of city.signalNodes) {
    const n = city.nodes[ni];
    for (const ei of n.edges) {
      const e = city.edges[ei];
      const atEnd = e.b === ni;
      if (atEnd === false && e.oneway) continue; // one-way street leaving the junction
      const s = atEnd ? e.len - n.radius - 2.2 : n.radius + 2.2;
      if (s <= 0 || s >= e.len) continue;
      const p = edgePoint(e, s);
      const dir = atEnd ? 1 : -1;
      // the approaching lane is on the right of the travel direction
      const off = laneOffset(e);
      const half = e.oneway ? e.width / 2 : e.width / 2;
      const from = e.oneway ? -half : 0;
      const a = { x: p.x + p.rx * dir * from, z: p.z + p.rz * dir * from };
      const b = { x: p.x + p.rx * dir * half, z: p.z + p.rz * dir * half };
      if (off >= 0) ribbon(marks, [a, b], 0.45, ROAD_Y + 0.011, white);
    }
  }

  const vcMat = (rough = 0.95) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: 0 });
  const meshes = [];
  const add = (mb, mat, name, { cast = false, receive = true } = {}) => {
    if (mb.empty) return null;
    const m = new THREE.Mesh(mb.geometry(), mat);
    m.name = name;
    m.castShadow = cast;
    m.receiveShadow = receive;
    group.add(m);
    meshes.push(m);
    return m;
  };
  add(areas, vcMat(1), 'areas');
  add(side, vcMat(1), 'sidewalks');
  add(road, vcMat(0.9), 'roads');
  add(marks, vcMat(0.6), 'markings', { receive: false });

  // buildings
  const bld = new MeshBuilder();
  const wall = new THREE.Color();
  const roof = new THREE.Color();
  for (const b of city.buildings) {
    if (b.kind === 'park') continue;
    const r = hash(b.i);
    if (b.kind === 1 || b.kind === 'church') wall.set(CHURCH); else wall.set(FACADES[Math.floor(r * FACADES.length)]);
    roof.set(ROOFS[Math.floor(hash(b.i + 7919) * ROOFS.length)]);
    extrude(bld, b, wall, roof);
  }
  add(bld, vcMat(0.92), 'buildings', { cast: !lowPower, receive: true });

  // fuel stations: canopy on four pillars + a price sign
  const fuelMat = new THREE.MeshStandardMaterial({ color: 0xf6f7f9, roughness: 0.6 });
  const fuelAccent = new THREE.MeshStandardMaterial({ color: 0xd92d20, emissive: 0x7a1010, emissiveIntensity: 0.4, roughness: 0.5 });
  for (const f of city.fuel) {
    const g = new THREE.Group();
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(9, 0.5, 6), fuelMat);
    canopy.position.y = 4.6;
    const band = new THREE.Mesh(new THREE.BoxGeometry(9.1, 0.35, 6.1), fuelAccent);
    band.position.y = 4.25;
    g.add(canopy, band);
    for (const [px, pz] of [[-3.8, -2.4], [3.8, -2.4], [-3.8, 2.4], [3.8, 2.4]]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4.2, 0.3), fuelMat);
      pillar.position.set(px, 2.1, pz);
      g.add(pillar);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.2, 1.4), fuelAccent);
    sign.position.set(5.6, 3.2, 0);
    g.add(sign);
    g.position.set(f.x, ROAD_Y, f.z);
    g.traverse((o) => { if (o.isMesh) { o.castShadow = !lowPower; o.receiveShadow = true; } });
    group.add(g);
  }

  // speed cameras: grey box on a pole at the kerb
  const camMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.5, metalness: 0.4 });
  const lensMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x330000, roughness: 0.2 });
  for (const c of city.cameras || []) {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.4, 8), camMat);
    pole.position.y = 1.2;
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.7), camMat);
    box.position.y = 2.6;
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.05, 12), lensMat);
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0, 2.6, 0.37);
    g.add(pole, box, lens);
    const k = c.width / 2 + 1;
    g.position.set(c.x + c.rx * k, WALK_Y, c.z + c.rz * k);
    g.rotation.y = Math.atan2(-c.rx, -c.rz) + Math.PI / 2;
    group.add(g);
  }

  // street furniture placements (instanced by taxi3d.js): lamps and trees along the sidewalks
  const props = new Map();
  const put = (name, x, z, ry = 0, s = 1) => {
    if (!props.has(name)) props.set(name, []);
    props.get(name).push({ x, y: WALK_Y, z, ry, s });
  };
  const spacing = lowPower ? 34 : 24;
  for (const e of city.edges) {
    if (e.cls === 'service') continue;
    const na = city.nodes[e.a], nb = city.nodes[e.b];
    const s0 = na.radius + 4, s1 = e.len - nb.radius - 4;
    let k = 0;
    for (let s = s0 + spacing / 2; s < s1; s += spacing, k++) {
      const p = edgePoint(e, s);
      for (const side of [1, -1]) {
        const off = e.width / 2 + 1.25;
        const x = p.x + p.rx * side * off, z = p.z + p.rz * side * off;
        if (insideBuilding(city, x, z)) continue;
        const yaw = Math.atan2(-p.rx * side, -p.rz * side);
        const r = hash(e.i * 131 + k * 7 + (side > 0 ? 1 : 0));
        if ((k + (side > 0 ? 0 : 1)) % 2 === 0) put('street_lamp', x, z, yaw);
        else if (r < 0.55) put(r < 0.3 ? 'tree' : 'tree_round', x, z, r * 6.28, 0.8 + r * 0.4);
      }
    }
  }

  // traffic lights: one per approach, on the right-hand kerb before the junction, facing the traffic
  const lights = [];
  for (const ni of city.signalNodes) {
    const n = city.nodes[ni];
    for (const ei of n.edges) {
      const e = city.edges[ei];
      const atEnd = e.b === ni;
      if (!atEnd && e.oneway) continue;
      const s = atEnd ? e.len - n.radius - 1.5 : n.radius + 1.5;
      if (s <= 0 || s >= e.len) continue;
      const p = edgePoint(e, s);
      const dir = atEnd ? 1 : -1;
      const tx = p.tx * dir, tz = p.tz * dir;
      const off = e.width / 2 + 0.6;
      const x = p.x - tz * off, z = p.z + tx * off;
      lights.push({ x, z, ry: Math.atan2(-tx, -tz), node: ni, axis: signalAxis(n, tx, tz) });
    }
  }

  function dispose() {
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) m.dispose();
    });
  }

  return { group, props, lights, dispose };
}

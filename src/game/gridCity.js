// src/game/gridCity.js — the original 12x12 grid map ("training ground") expressed as a street network,
// so the same engine (routing, traffic, collisions, kerb spots) drives both it and the real German cities.
import {
  CITY_1, GRID, TILE, WORLD_HALF, BUILDING_HALF, LANDMARKS, STREET_KEYS, START, parseCity, isRoad, tileCenter, roadMask, popcount,
} from './taxiCity.js';
import { buildCity } from './roadNet.js';

export const TRAINING_ID = 'training';

export function gridToCityData(map = CITY_1) {
  const cells = parseCity(map);
  const nodes = [];
  const index = new Map();
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      if (!isRoad(cells, r, c)) continue;
      const p = tileCenter(r, c);
      index.set(`${r},${c}`, nodes.length);
      nodes.push({
        x: p.x, z: p.z,
        signal: popcount(roadMask(cells, r, c)) >= 3,
        signalMain: { x: 0, z: 1 }, // grid lights: the 'NS' phase is the north-south axis
      });
    }
  }
  const edges = [];
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const a = index.get(`${r},${c}`);
      if (a == null) continue;
      for (const [dr, dc] of [[0, 1], [1, 0]]) {
        const b = index.get(`${r + dr},${c + dc}`);
        if (b != null) {
          // straight runs share a translated street name (rows and columns cycle through STREET_KEYS)
          const nameKey = STREET_KEYS[(dr === 0 ? r : c + 2) % STREET_KEYS.length];
          edges.push({ a, b, cls: 'residential', oneway: false, speed: 50, name: '', nameKey, mid: [], width: 7 });
        }
      }
    }
  }
  const buildings = [];
  const places = [];
  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const cell = cells[r][c];
      if (cell.kind === 'road') continue;
      const { x, z } = tileCenter(r, c);
      const h = BUILDING_HALF;
      buildings.push({
        h: cell.kind === 'park' ? 0.4 : 12,
        kind: cell.kind,
        pts: [{ x: x - h, z: z - h }, { x: x + h, z: z - h }, { x: x + h, z: z + h }, { x: x - h, z: z + h }],
      });
      if (cell.kind === 'landmark') {
        const p2 = tileCenter(r, c + 1);
        places.push({ x: (x + p2.x) / 2, z: z, name: LANDMARKS[cell.num], key: LANDMARKS[cell.num], kind: 'landmark' });
      }
    }
  }
  const s = tileCenter(START.r, START.c);
  return {
    id: TRAINING_ID,
    name: 'Training',
    kind: 'grid',
    half: WORLD_HALF,
    nodes, edges, buildings, places,
    parks: [], water: [],
    fuel: [{ x: tileCenter(5, 6).x, z: tileCenter(5, 6).z, name: '' }],
    start: { x: s.x, z: s.z },
  };
}

let cached = null;
// The grid city, built once. Signals keep a shared phase (offset 0) so the existing grid light meshes match.
export function trainingCity() {
  if (!cached) {
    cached = buildCity(gridToCityData(), {
      kind: 'grid', signalOffsets: false, spotGap: 2, spotSpacing: 6, placeDist: 16,
    });
    // spawn exactly where the old game did: intersection row 8 / col 2, right lane, facing north
    const p = tileCenter(START.r, START.c);
    cached.start = { x: p.x + 1.75, z: p.z, heading: START.heading };
    // grid tiles are short (10 m): allow kerb spots every tile and shorter trips
    cached.meta = { minPickup: 40, maxPickup: 200, minDest: 40, maxDest: 400, tile: TILE };
  }
  return cached;
}

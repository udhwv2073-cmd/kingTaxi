// src/game/cityCatalog.js — the cities a driver can work in, and how each is loaded.
// The grid training town is built in code; real cities are baked OpenStreetMap files in public/cities/.
import { buildCity, decodeCityData } from './roadNet.js';
import { trainingCity, TRAINING_ID } from './gridCity.js';
import { isAutobahnId, linkById, buildAutobahn } from './autobahn.js';

// status: 'ready' cities can be picked; 'soon' ones are shown but locked until their map is baked.
export const CITY_LIST = [
  { id: 'weimar', status: 'ready', file: 'cities/weimar.json' },
  { id: TRAINING_ID, status: 'ready', file: null },
  { id: 'berlin', status: 'ready', file: 'cities/berlin.json' },
  { id: 'hamburg', status: 'soon', file: 'cities/hamburg.json' },
  { id: 'muenchen', status: 'soon', file: 'cities/muenchen.json' },
  { id: 'koeln', status: 'soon', file: 'cities/koeln.json' },
  { id: 'frankfurt', status: 'soon', file: 'cities/frankfurt.json' },
];

// Well-known places a long-distance passenger asks for (names as they appear in the baked OpenStreetMap data).
export const CITY_LANDMARKS = {
  weimar: ['Goethe-Wohnhaus', 'Goethe-Schiller-Denkmal', 'Schillers Wohnhaus', 'Goethe-Nationalmuseum'],
  berlin: ['Brandenburger Tor', 'Berliner Dom', 'Rotes Rathaus', 'Berliner Fernsehturm', 'Friedrichstadt-Palast'],
};

const cache = new Map();

export function cityEntry(id) {
  return CITY_LIST.find((c) => c.id === id) || null;
}

// Load (once) and build a city. `fetchImpl` and `base` are injectable for tests.
export async function loadCity(id, { fetchImpl = typeof fetch === 'function' ? fetch : null, base = '/' } = {}) {
  if (id === TRAINING_ID) return trainingCity();
  if (isAutobahnId(id)) {
    const link = linkById(id);
    if (!link) throw new Error(`unknown motorway ${id}`);
    return buildAutobahn(link);
  }
  if (cache.has(id)) return cache.get(id);
  const entry = cityEntry(id);
  if (!entry || !entry.file || !fetchImpl) throw new Error(`unknown city ${id}`);
  const res = await fetchImpl(`${base}${entry.file}`);
  if (!res || !res.ok) throw new Error(`city ${id}: HTTP ${res ? res.status : '?'}`);
  const json = await res.json();
  const city = buildCity(decodeCityData(json), { kind: 'osm' });
  cache.set(id, city);
  return city;
}

export function clearCityCache() {
  cache.clear();
}

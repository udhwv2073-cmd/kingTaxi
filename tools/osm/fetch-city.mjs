// Download one city's raw OpenStreetMap data from Overpass into tools/osm/raw/<id>.json.
// Usage: NODE_USE_ENV_PROXY=1 node tools/osm/fetch-city.mjs weimar
// Data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cities = JSON.parse(readFileSync(join(here, 'cities.json'), 'utf8'));
const id = process.argv[2];
const city = cities[id];
if (!city) {
  console.error(`unknown city "${id}". Known: ${Object.keys(cities).join(', ')}`);
  process.exit(1);
}

export function bbox({ center: [lat, lon], half }) {
  const dLat = half / 111320;
  const dLon = half / (111320 * Math.cos((lat * Math.PI) / 180));
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon].map((v) => v.toFixed(6)).join(',');
}

const b = bbox(city);
const roads = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
const query = `[out:json][timeout:180];
(
  way["highway"~"^(${roads})$"]["area"!="yes"](${b});
  way["highway"="service"]["name"](${b});
  way["building"](${b});
  node["highway"="traffic_signals"](${b});
  nwr["amenity"="fuel"](${b});
  nwr["name"]["tourism"~"^(museum|attraction|hotel|gallery|viewpoint)$"](${b});
  nwr["name"]["amenity"~"^(theatre|university|townhall|library|hospital|cinema|place_of_worship|marketplace)$"](${b});
  nwr["name"]["railway"="station"](${b});
  nwr["name"]["shop"~"^(mall|department_store)$"](${b});
  nwr["name"]["historic"~"^(monument|memorial|castle)$"](${b});
  way["leisure"="park"](${b});
  way["natural"="water"](${b});
  relation["natural"="water"](${b});
  way["waterway"="river"](${b});
);
out body geom;`;

// `--print` writes the query to tools/osm/queries/<id>.overpassql (paste it into overpass-turbo.eu,
// run it, then Export -> "raw OSM data" and save the file as tools/osm/raw/<id>.json).
if (process.argv.includes('--print')) {
  mkdirSync(join(here, 'queries'), { recursive: true });
  writeFileSync(join(here, 'queries', `${id}.overpassql`), query + '\n');
  console.log(`wrote queries/${id}.overpassql`);
  process.exit(0);
}

const endpoint = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';

async function overpass(q) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'king-taxi-map-baker/1.0' },
    body: 'data=' + encodeURIComponent(q),
  });
  if (!res.ok) {
    console.error(`overpass ${res.status}: ${(await res.text()).slice(0, 300)}`);
    process.exit(2);
  }
  const text = await res.text();
  if (!text.trimStart().startsWith('{')) {
    console.error(`overpass returned no JSON: ${text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300)}`);
    process.exit(3);
  }
  return text;
}

mkdirSync(join(here, 'raw'), { recursive: true });
const text = await overpass(query);
writeFileSync(join(here, 'raw', `${id}.json`), text);
console.log(`saved raw/${id}.json (${(text.length / 1e6).toFixed(2)} MB, bbox ${b})`);

// Petrol stations a little outside the map: the bake tool moves the closest onto the map's edge streets.
const wide = bbox({ ...city, half: city.half + (city.fuelReach ?? 1500) });
const fuelText = await overpass(`[out:json][timeout:60];\nnwr["amenity"="fuel"](${wide});\nout center tags;`);
writeFileSync(join(here, 'raw', `${id}-fuel.json`), fuelText);
console.log(`saved raw/${id}-fuel.json`);

// glTF JSON (artifact build) -> GLB bytes: the round trip must give back the same model.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gltfJsonToGlb, modelUrl } from '../src/game/taxiModels.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function chunks(buf) {
  const dv = new DataView(buf);
  const out = {};
  for (let o = 12; o < dv.getUint32(8, true);) {
    const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true);
    out[type] = new Uint8Array(buf, o + 8, len);
    o += 8 + len;
  }
  return out;
}

test('a GLB turned into glTF JSON and back keeps its scene and geometry', () => {
  const file = fs.readFileSync(path.join(ROOT, 'public/models/taxi/taxi.glb'));
  const glb = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  const src = chunks(glb);
  const json = JSON.parse(new TextDecoder().decode(src[0x4e4f534a]));
  const bin = src[0x004e4942];
  json.buffers[0].uri = `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}`;

  const back = gltfJsonToGlb(JSON.parse(JSON.stringify(json)));
  const dv = new DataView(back);
  assert.equal(dv.getUint32(0, true), 0x46546c67, 'glTF magic');
  assert.equal(dv.getUint32(8, true), back.byteLength);
  const out = chunks(back);
  const j2 = JSON.parse(new TextDecoder().decode(out[0x4e4f534a]).trimEnd());
  assert.equal(j2.buffers[0].uri, undefined);
  assert.deepEqual(j2.meshes, json.meshes);
  assert.deepEqual(Buffer.from(out[0x004e4942].subarray(0, bin.length)), Buffer.from(bin));
  assert.equal(json.buffers[0].uri.startsWith('data:'), true, 'input left untouched');
});

test('model URLs default to .glb', () => {
  assert.equal(modelUrl('taxi', '/'), '/models/taxi/taxi.glb');
});

// The light 3D path without Blender: mesh_from_sdf.py meshes a distance function and the asset skill's
// mesh_export.py writes it as a GLB and an OBJ with its MTL. A ball of radius 0.5 is checked in both files.
// Needs Python with numpy and scipy.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const python = process.platform === 'win32' ? 'python' : 'python3';
const blender = fileURLToPath(new URL('../skills/motlab/scripts/blender/', import.meta.url));
const exporter = fileURLToPath(new URL('../skills/motlab-assets/scripts/mesh_export.py', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'motlab-mesh-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const py = args => {
  const r = spawnSync(python, args, { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return r.stdout;
};

// A GLB as { json, bin }, after checking its header and chunk types.
function readGlb(file) {
  const b = readFileSync(file);
  assert.equal(b.readUInt32LE(0), 0x46546C67, 'glTF magic'); assert.equal(b.readUInt32LE(4), 2, 'glTF 2');
  assert.equal(b.readUInt32LE(8), b.length, 'the header gives the file length');
  const jsonLength = b.readUInt32LE(12); assert.equal(b.readUInt32LE(16), 0x4E4F534A, 'JSON chunk');
  const json = JSON.parse(b.toString('utf8', 20, 20 + jsonLength));
  const at = 20 + jsonLength; assert.equal(b.readUInt32LE(at + 4), 0x004E4942, 'BIN chunk');
  return { json, bin: b.subarray(at + 8, at + 8 + b.readUInt32LE(at)) };
}

test('mesh_from_sdf.py and mesh_export.py turn a distance function into a GLB and an OBJ that agree', () => {
  py(['-c', `
import sys
sys.path.insert(0, sys.argv[1])
import numpy as np
from mesh_from_sdf import nets
nets(lambda x, y, z: np.sqrt(x * x + y * y + z * z) - 0.5, lo=(-0.6, -0.6, -0.6), hi=(0.6, 0.6, 0.6), step=0.05, name='ball', out=sys.argv[2])`, blender, dir]);
  // an absolute path to the part, which on Windows starts with a drive letter and its colon
  assert.match(py([exporter, join(dir, 'kit'), 'ball', `${join(dir, 'ball.npz')}:#E8743B:0.3:0.1`, '--smooth', '0']), /ball\.glb .* 1 parts, \d+ triangles/);

  const { json, bin } = readGlb(join(dir, 'kit', 'ball.glb'));
  assert.equal(json.asset.version, '2.0');
  assert.deepEqual(json.scenes, [{ nodes: [1] }]);
  assert.deepEqual(json.nodes[1], { name: 'ball', children: [0] });
  const [pos, nor, idx] = json.accessors, view = a => json.bufferViews[a.bufferView];
  assert.equal(pos.count, nor.count); assert.equal(idx.count % 3, 0);
  // every vertex lies on the ball, within a fraction of the 0.05 grid step
  const p = new Float32Array(bin.buffer.slice(bin.byteOffset + view(pos).byteOffset, bin.byteOffset + view(pos).byteOffset + view(pos).byteLength));
  let worst = 0;
  for (let i = 0; i < p.length; i += 3) worst = Math.max(worst, Math.abs(Math.hypot(p[i], p[i + 1], p[i + 2]) - 0.5));
  assert.ok(worst < 0.02, `a vertex is ${worst.toFixed(4)} off the surface`);
  for (const k of [0, 1, 2]) { assert.ok(Math.abs(pos.max[k] - 0.5) < 0.02 && Math.abs(pos.min[k] + 0.5) < 0.02, `bounds ${pos.min} ${pos.max}`); }
  // the material: the colour in linear light for glTF, roughness and metalness as given
  const m = json.materials[0].pbrMetallicRoughness, lin = c => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  [0xE8, 0x74, 0x3B].forEach((c, i) => assert.ok(Math.abs(m.baseColorFactor[i] - lin(c)) < 1e-6));
  assert.equal(m.roughnessFactor, 0.3); assert.equal(m.metallicFactor, 0.1);

  // the OBJ has the same vertices and triangles, and its MTL the colour in sRGB
  const obj = readFileSync(join(dir, 'kit', 'ball.obj'), 'utf8').split('\n');
  assert.equal(obj[0], 'mtllib ball.mtl');
  assert.equal(obj.filter(l => l.startsWith('v ')).length, pos.count);
  assert.equal(obj.filter(l => l.startsWith('vn ')).length, pos.count);
  assert.equal(obj.filter(l => l.startsWith('f ')).length, idx.count / 3);
  assert.match(readFileSync(join(dir, 'kit', 'ball.mtl'), 'utf8'), /newmtl ball\nKd 0\.9098 0\.4549 0\.2314\nPr 0\.300\nPm 0\.100/);
});

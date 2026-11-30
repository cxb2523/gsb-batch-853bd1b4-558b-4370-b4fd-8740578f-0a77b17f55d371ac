// skills/motlab/scripts/blender/tracks.py, the animation curves for Blender scenes, in plain Python: a curve passes
// through every key, never overshoots between two of them and holds its ends. Needs Python.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const python = process.platform === 'win32' ? 'python' : 'python3';
const blender = fileURLToPath(new URL('../skills/motlab/scripts/blender/', import.meta.url));

test('mono passes through every key, stays between neighbouring keys, moves one way between them and holds its ends', () => {
  const r = spawnSync(python, ['-c', `
import sys, json
sys.path.insert(0, sys.argv[1])
from tracks import mono, tracks, smooth
keys = [(0, -1.2), (2.0, 0.2), (4.0, 0.5), (5.0, 0.5), (6.0, -1.0), (6.5, 3.0)]
f = mono(list(reversed(keys)))   # any order
spans = []
for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
    vals = [f(t0 + (t1 - t0) * k / 200) for k in range(201)]
    steps = [b - a for a, b in zip(vals, vals[1:])]
    spans.append({ 'lo': min(vals) - min(v0, v1), 'hi': max(vals) - max(v0, v1), 'up': min(steps), 'down': max(steps), 'rising': v1 > v0, 'flat': v1 == v0 })
p = tracks([(0, (0, -5, 1)), (4.0, (2, -12, 1))])
print(json.dumps({ 'at_keys': [f(t) - v for t, v in keys], 'ends': [f(-3), f(99)], 'spans': spans, 'path': [p(0), p(2), p(4)],
  'smooth': [smooth(-1), smooth(0), smooth(0.25), smooth(0.5), smooth(1), smooth(2)] }))`, blender], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  for (const d of o.at_keys) assert.ok(Math.abs(d) < 1e-12, 'the curve passes through its keys');
  assert.deepEqual(o.ends, [-1.2, 3.0], 'before the first key and after the last it holds');
  o.spans.forEach((s, i) => {
    assert.ok(s.lo >= -1e-12 && s.hi <= 1e-12, `span ${i} leaves the range of its two keys (${s.lo}, ${s.hi})`);
    if (s.flat) assert.ok(s.up > -1e-12 && s.down < 1e-12, `span ${i} between equal keys moves`);
    else if (s.rising) assert.ok(s.up >= -1e-12, `span ${i} goes back down`);
    else assert.ok(s.down <= 1e-12, `span ${i} goes back up`);
  });
  assert.deepEqual(o.path[0], [0, -5, 1]); assert.deepEqual(o.path[2], [2, -12, 1]);
  assert.ok(o.path[1][0] > 0 && o.path[1][0] < 2 && o.path[1][2] === 1, `each value has its own curve: ${o.path[1]}`);
  assert.deepEqual(o.smooth, [0, 0, 0.15625, 0.5, 1, 1]);
});

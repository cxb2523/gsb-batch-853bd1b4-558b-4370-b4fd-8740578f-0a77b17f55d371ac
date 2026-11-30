// End to end: needs Chrome and ffmpeg, and Python with numpy and scipy for the model. Every template the skills start
// a page from loads in the renderer and draws a frame, with the files the skills put next to it (gl3d.js, puppet.js,
// transition.js, fonts.css, an SVG, a GLB). The templates that load three.js or p5.js from jsDelivr are tried only
// when it can be reached.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { findChrome, launchChrome } from '../src/chrome.js';
import { readPageInfo, renderShot } from '../src/render.js';
import { startServer } from '../src/server.js';

const python = process.platform === 'win32' ? 'python' : 'python3';
const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'motlab-templates-'));
process.env.MOTLAB_CACHE_DIR = join(dir, 'cache');
after(() => rmSync(dir, { recursive: true, force: true }));

// The darkest and lightest of a still shrunk to 32 x 18 grey pixels, or of its alpha.
function range(file, alpha = false) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `${alpha ? 'alphaextract,' : ''}scale=32:18:flags=area,format=gray`, '-frames:v', '1', '-f', 'rawvideo', '-']);
  assert.equal(r.status, 0, String(r.stderr));
  return [Math.min(...r.stdout), Math.max(...r.stdout)];
}

test('every template draws a frame in the renderer', { timeout: 240000 }, async t => {
  const templates = [];
  for (const skill of ['motlab', 'motlab-styles', 'motlab-assets']) for (const f of readdirSync(join(skills, skill, 'templates')))
    if (/\.(html|js)$/.test(f) && f !== 'overlay.js') { copyFileSync(join(skills, skill, 'templates', f), join(dir, f)); if (f.endsWith('.html')) templates.push(f); }
  for (const f of ['gl3d.js', 'puppet.js']) copyFileSync(join(skills, 'motlab', 'scripts', f), join(dir, f));
  // what the pages read: a font that is missing (the specimen shows it as failed), an SVG, and a GLB from the light 3D path
  writeFileSync(join(dir, 'fonts.css'), '@font-face { font-family: Missing; src: url("fonts/missing.woff2") format("woff2"); }');
  writeFileSync(join(dir, 'source.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><rect x="5" y="5" width="50" height="50" fill="#E8743B"/><circle cx="75" cy="30" r="20" fill="#2C6FE0"/></svg>');
  const mesh = spawnSync(python, ['-c', `
import sys, subprocess
sys.path.insert(0, sys.argv[1])
import numpy as np
from mesh_from_sdf import nets
nets(lambda x, y, z: np.sqrt(x * x + y * y + z * z) - 0.5, lo=(-0.6,) * 3, hi=(0.6,) * 3, step=0.05, name='ball', out=sys.argv[3])
subprocess.run([sys.executable, sys.argv[2], sys.argv[3], 'model', sys.argv[3] + '/ball.npz:#E8743B:0.4'], check=True)`,
  join(skills, 'motlab', 'scripts', 'blender'), join(skills, 'motlab-assets', 'scripts', 'mesh_export.py'), dir], { encoding: 'utf8' });
  assert.equal(mesh.status, 0, mesh.stderr);

  const online = await fetch('https://cdn.jsdelivr.net/npm/three@0.186.1/package.json', { signal: AbortSignal.timeout(8000) }).then(r => r.ok, () => false);
  const needsCdn = f => readFileSync(join(dir, f), 'utf8').includes('cdn.jsdelivr.net');
  assert.ok(templates.length >= 11, `found ${templates.length} templates`);

  const server = await startServer({ root: dir }), chrome = await launchChrome({ chromePath: findChrome() });
  try {
    for (const f of templates) await t.test(f, { skip: !online && needsCdn(f) && 'jsDelivr cannot be reached' }, async () => {
      const page = join(dir, f), scale = 0.5;
      const info = await readPageInfo({ page, root: dir, server, browser: chrome, scale });
      assert.ok(info.total > 0, `${f}: TOTAL is ${info.total}`);
      const at = info.total / 2;   // for transition.html, the cut
      const out = await renderShot({ page, root: dir, server, browser: chrome, t: at, scale, out: join(dir, `${f}.png`) });
      if (f === 'transition.html') {
        // the template's own rule: at the cut the frame is fully covered
        assert.equal(range(out, true)[0], 255, 'the transition covers the whole frame at the cut');
      } else {
        const [lo, hi] = range(out);
        assert.ok(hi - lo > 20, `${f} drew a flat frame at ${at.toFixed(2)} s (grey ${lo} to ${hi})`);
      }
    });
  } finally { await chrome.close(); await server.close(); }
});

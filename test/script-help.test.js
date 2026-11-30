// Every Python script of the skills answers --help with how to call it, without a Python error and without
// writing anything. An agent tries --help first; synth_sfx.py used to take it for a folder and fill one named --help.
// The scripts in blender/ run inside Blender and are left out.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const python = process.platform === 'win32' ? 'python' : 'python3';
const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const scripts = ['motlab', 'motlab-assets'].flatMap(s => readdirSync(join(skills, s, 'scripts')).filter(f => f.endsWith('.py')).map(f => join(skills, s, 'scripts', f)));

const run = (script, cwd) => new Promise((ok, no) => {
  const p = spawn(python, [script, '--help'], { cwd, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  let out = '';
  p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  p.on('error', no); p.on('close', code => ok({ code, out }));
});

test('every skill script answers --help with its usage and writes nothing', { timeout: 120000 }, async () => {
  assert.ok(scripts.length >= 15, `found ${scripts.length} scripts`);
  const dir = mkdtempSync(join(tmpdir(), 'motlab-help-'));
  try {
    await Promise.all(scripts.map(async script => {
      const name = script.split(/[\\/]/).pop(), cwd = mkdtempSync(join(dir, name.replace('.py', '-')));
      const { code, out } = await run(script, cwd);
      assert.ok(!out.includes('Traceback'), `${name} --help ended in a Python error (exit ${code}):\n${out}`);
      assert.ok(out.includes(name), `${name} --help does not say how to call it:\n${out}`);
      assert.deepEqual(readdirSync(cwd), [], `${name} --help wrote files`);
    }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

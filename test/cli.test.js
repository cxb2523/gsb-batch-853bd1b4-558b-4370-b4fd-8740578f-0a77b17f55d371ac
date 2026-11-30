import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/motlab.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });

test('motlab help, --help and -h print the commands and succeed; no command prints them and fails', () => {
  for (const args of [['help'], ['--help'], ['-h']]) {
    const r = run(...args);
    assert.equal(r.status, 0, args.join(' '));
    assert.match(r.stdout, /motlab render <project>/);
    assert.match(r.stdout, /Engine folder: /);
  }
  assert.equal(run().status, 1);
  assert.match(run('nope').stderr + run('nope').stdout, /unknown mode "nope" .* help or version/);
});

test('motlab version, --version and -v print the version from package.json and succeed', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const args of [['version'], ['--version'], ['-v']]) {
    const r = run(...args);
    assert.equal(r.status, 0, args.join(' '));
    assert.equal(r.stdout.trim(), version, args.join(' '));
  }
});

test('--gpu still works but warns that it is deprecated', () => {
  const r = run('version', '--gpu');
  assert.equal(r.status, 0);
  assert.match(r.stderr, /--gpu is deprecated and does nothing/);
  assert.doesNotMatch(run('version').stderr, /deprecated/);
});

// The package exports only package.json, so its modules in src/ are not part of the promise (docs/stability.md).
// A package can import itself by name, which tries the package's own exports.
test('the package exports package.json and keeps src/ to itself', async () => {
  const { default: pkg } = await import('@motlab/cli/package.json', { with: { type: 'json' } });
  assert.equal(pkg.name, '@motlab/cli');
  await assert.rejects(import('@motlab/cli/src/render.js'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  await assert.rejects(import('@motlab/cli'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
});

test('motlab new copies the sample project without renders or notes, and only into an empty folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-new-'));
  try {
    const r = spawnSync(process.execPath, [bin, 'new', 'my-video'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /motlab edit "my-video"/);
    const project = JSON.parse(readFileSync(join(dir, 'my-video', 'project.json'), 'utf8'));
    for (const s of project.scenes) assert.ok(existsSync(join(dir, 'my-video', typeof s === 'string' ? s : s.file)), 'every scene is there');
    for (const a of project.audio) assert.ok(existsSync(join(dir, 'my-video', a.file)), 'every audio file is there');
    for (const f of ['out', 'selection', 'selection.json', '.motlab']) assert.ok(!existsSync(join(dir, 'my-video', f)), `${f} is left out`);
    const again = spawnSync(process.execPath, [bin, 'new', 'my-video'], { cwd: dir, encoding: 'utf8' });
    assert.equal(again.status, 1); assert.match(again.stderr, /is not empty/);
    assert.match(run('new').stderr, /new needs a folder/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('motlab depth checks its images before it starts Chrome', () => {
  const none = run('depth');
  assert.equal(none.status, 1);
  assert.match(none.stderr + none.stdout, /depth needs one or more images/);
  const text = run('depth', 'README.md');
  assert.equal(text.status, 1);
  assert.match(text.stderr + text.stdout, /README\.md: a depth map needs a JPEG, PNG, WebP, AVIF or BMP image/);
});

test('motlab matte checks its clip and clicks before it starts Chrome', () => {
  assert.match(run('matte').stderr, /matte needs a video file/);
  assert.match(run('matte', 'README.md', '--click', '10').stderr, /--click takes 2 numbers separated by commas, got "10"/);
  assert.match(run('matte', 'README.md').stderr, /matte needs --click, --box or --points: where the object is/);
  assert.match(run('matte', 'nothing.mp4', '--click', '1,2').stderr, /nothing\.mp4 not found/);
  assert.match(run('matte', 'README.md', '--click', '1,2', '--name', 'a b').stderr, /--name "a b": letters, numbers, - and _ only/);
});

test('motlab working checks its note and scene numbers before it looks for a viewer', () => {
  const r = run('working', 'example', '--note', '3,x');
  assert.equal(r.status, 1);
  assert.match(r.stderr + r.stdout, /--note: "x" is not a note number/);
  assert.match(run('working').stderr + run('working').stdout, /working needs the project folder or project file/);
});

test('motlab restart leaves the domain viewer running when the password is invalid', async () => {
  const home = mkdtempSync(join(tmpdir(), 'motlab-viewer-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const password = 'sample-test-password', domain = 'viewer.example.com';
  delete env.MOTLAB_VIEWER_PASSWORD;
  const control = (args, vars = env) => spawnSync(process.execPath, [bin, ...args], { cwd: home, env: vars, encoding: 'utf8' });
  let url;
  try {
    const started = control(['start', '--domain', domain], { ...env, MOTLAB_VIEWER_PASSWORD: password });
    assert.equal(started.status, 0, started.stderr);
    url = started.stdout.match(/^Viewer: (http:\/\/127\.0\.0\.1:\d+) and https:/)?.[1];
    assert.ok(url, started.stdout);
    const tokenFile = join(home, '.motlab', 'viewer-token');
    const viewer = async () => (await fetch(`${url}/__motlab/editor`, {
      headers: { Connection: 'close', 'x-motlab-token': readFileSync(tokenFile, 'utf8') },
      signal: AbortSignal.timeout(3000),
    })).json();
    const before = await viewer();
    assert.equal(before.domain, domain);
    assert.ok(before.pid);
    for (const vars of [env, { ...env, MOTLAB_VIEWER_PASSWORD: 'too short' }]) {
      const restarted = control(['restart'], vars);
      assert.equal(restarted.status, 1, restarted.stderr);
      assert.match(restarted.stderr, /MOTLAB_VIEWER_PASSWORD.*at least 12 characters/);
      assert.doesNotMatch(restarted.stdout, /Stopped the viewer/);
      assert.deepEqual(await viewer(), before);
    }
    const restarted = control(['restart'], { ...env, MOTLAB_VIEWER_PASSWORD: password });
    assert.equal(restarted.status, 0, restarted.stderr);
    const after = await viewer();
    assert.notEqual(after.pid, before.pid);
    assert.equal(after.domain, before.domain);
    assert.equal(after.workspace, before.workspace);
  } finally {
    if (url) control(['stop']);
    rmSync(home, { recursive: true, force: true });
  }
});

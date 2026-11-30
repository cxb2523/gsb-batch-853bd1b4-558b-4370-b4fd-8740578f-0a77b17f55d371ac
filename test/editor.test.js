import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';

const editor = new URL('../src/editor.js', import.meta.url).href;

for (const target of ['', 'project.json', 'project-alt.json']) test(`editor URLs preserve ${target || 'a folder'}`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-editor-'));
  for (const file of ['project.json', 'project-alt.json', 'project-a & b.json']) writeFileSync(join(dir, file), JSON.stringify({ scenes: [] }));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { startEditor } from ${JSON.stringify(editor)}; startEditor(process.argv[1], 4199);`, join(dir, target)], { cwd: dir, env: { ...process.env, HOME: dir } });
  try {
    const output = await new Promise((ok, no) => {
      let text = '';
      child.stdout.on('data', d => { text += d; if (text.includes('in the menu:')) ok(text); });
      child.on('error', no);
      child.on('exit', code => no(new Error(`editor exited: ${code}`)));
    });
    const base = 'http://127.0.0.1:4199', path = `/p/${basename(dir).toLowerCase()}/`;
    const expected = path + (target === 'project-alt.json' ? '?v=project-alt.json' : '');
    assert.ok(output.includes(base + expected + '  ('), output);
    assert.equal((await fetch(base, { redirect: 'manual' })).headers.get('location'), expected);
    for (const file of ['', 'project.json', 'project-alt.json', 'project-a & b.json', 'project.json']) {
      const r = await fetch(base + '/open', { method: 'POST', body: JSON.stringify({ file: join(dir, file) }) });
      const url = path + (file && file !== 'project.json' ? `?v=${encodeURIComponent(file)}` : '');
      assert.equal((await r.json()).url, url);
    }
    assert.equal((await fetch(base + '/open', { method: 'POST', body: '{}' })).status, 400);
  } finally {
    const exited = new Promise(ok => child.once('exit', ok));
    child.kill(); await exited;
    rmSync(dir, { recursive: true, force: true });
  }
});

// A request the viewer cannot read, or one sent to another name, is refused, and the viewer keeps running. Another
// name is what a site gets when its DNS points it at 127.0.0.1 (DNS rebinding).
test('the viewer refuses bad addresses and other host names, and keeps running', { timeout: 15000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-editor-'));
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ scenes: [] }));
  writeFileSync(join(dir, 'notes.txt'), 'private');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createServer } from 'node:http';
    import { startEditor } from ${JSON.stringify(editor)};
    const server = createServer();
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => startEditor(process.argv[1], port)); });
  `, dir], { cwd: dir, env: { ...process.env, HOME: dir, USERPROFILE: dir, MOTLAB_VIEWER_PASSWORD: '' } });
  try {
    const port = await new Promise((ok, no) => {
      let text = '';
      child.stdout.on('data', d => { text += d; const m = /Editor: http:\/\/127\.0\.0\.1:(\d+)/.exec(text); if (m) ok(Number(m[1])); });
      child.stderr.on('data', d => text += d);
      child.on('error', no);
      child.on('exit', code => no(new Error(`editor exited: ${code} ${text}`)));
    });
    // node:http sends the path and the Host header as given, as a browser after DNS rebinding or a raw client would
    const call = (path, host = `127.0.0.1:${port}`, method = 'GET') => new Promise((ok, no) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers: { host } }, res => {
        let text = ''; res.on('data', d => text += d).on('end', () => ok({ status: res.statusCode, text }));
      });
      req.on('error', no); req.end();
    });
    const file = `/p/${basename(dir).toLowerCase()}/notes.txt`;
    assert.equal((await call(file)).text, 'private');
    assert.equal((await call(file, `localhost:${port}`)).text, 'private');
    for (const path of ['/%E0%A4%A', '/%', '//', `/p/${basename(dir).toLowerCase()}/%zz`]) assert.equal((await call(path)).status, 400, path);
    for (const [path, method] of [[file, 'GET'], ['/projects', 'GET'], ['/__motlab/editor', 'GET'], ['/open', 'POST']]) {
      const r = await call(path, `evil.example:${port}`, method);
      assert.equal(r.status, 403, path); assert.ok(!r.text.includes('private'));
    }
    assert.equal((await call(file)).text, 'private', 'the viewer is still running');
    assert.equal(child.exitCode, null);
  } finally {
    const exited = new Promise(ok => child.once('exit', ok));
    child.kill(); await exited;
    rmSync(dir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { renderVideo } from '../src/render.js';
import { startServer } from '../src/server.js';

// A deadline that only keeps a broken test from hanging. message may be a function, read when the time runs out.
function within(promise, ms, message) {
  const { promise: deadline, reject } = Promise.withResolvers();
  const timer = setTimeout(() => reject(new Error(typeof message === 'function' ? message() : message)), ms);
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

const closeMarker = marker => new Promise(r => { marker.close(r); marker.closeAllConnections(); });

// A static server like renderVideo's own, recording the sink paths the render asks for.
async function recordingServer(root) {
  const server = await startServer({ root }), sinks = [];
  return {
    ...server, sinks,
    createPipeSink: stream => { const sink = server.createPipeSink(stream); sinks.push({ kind: 'pipe' }); return sink; },
    createSink: async path => { const sink = await server.createSink(path); sinks.push({ kind: 'file', path }); return sink; },
  };
}

// renderVideo makes its temp folder under the system temp dir as motlab-render-XXXX. While a render runs, an interval
// records every such folder that appears (one already there belongs to some other run); afterwards none of the new ones
// may still exist, whichever way the render ended.
function watchRenderTemps() {
  const here = () => new Set(readdirSync(tmpdir()).filter(n => n.startsWith('motlab-render-')));
  const before = here(), seen = new Set(), tick = () => { for (const n of here()) if (!before.has(n)) seen.add(n); };
  const timer = setInterval(tick, 5);
  return { seen, stop() { clearInterval(timer); tick(); }, left() { return [...seen].filter(n => existsSync(join(tmpdir(), n))); } };
}

// A render cancelled at a given point leaves nothing behind, fails with the signal's AbortError, and writes no output.
async function cancelledRender({ page, out, server, codec, workers, signal, after }) {
  const temps = watchRenderTemps();
  const run = within(renderVideo({ page, out, server, codec, workers, fps: 30, scale: 1, signal, log: () => {} }).then(() => { throw new Error('the render finished instead of cancelling'); },
    e => e), 90000, 'the cancelled render did not settle in 90 s');
  try {
    await after();
    const error = await run;
    assert.equal(error.name, 'AbortError', `${error.name}: ${error.message}`);
  } finally { temps.stop(); }
  assert.ok(!existsSync(out), 'a cancelled render must not write the output file');
  assert.ok(!existsSync(out + '.part'), 'a cancelled render must not leave the .part file');
  assert.deepEqual(temps.left(), [], `temp folders were left behind: ${temps.left()}`);
}

// A scene page: a canvas of 64x64, a TOTAL the test sets, and a ready it may hold. It calls notice (a value the page
// reads) on its first renderAt, which is when the render starts encoding. With stall, it stops drawing from its second
// frame, so however fast or slow the machine is the encode is still running when the test cancels.
const scenePage = ({ total = 1, hold = false, notice = '0', stall = false } = {}) => `<!doctype html><canvas id="c" width="64" height="64"></canvas><script>
  const c = document.getElementById('c').getContext('2d');
  window.TOTAL = ${total}; window.ready = ${hold ? 'new Promise(() => {})' : 'Promise.resolve(true)'};
  let started = false;
  window.renderAt = t => {
    if (!started) { started = true; ${notice}; }
    if (${stall} && t > 0.02) return new Promise(() => {});   // the page holds, like a slow renderAt
    c.fillStyle = '#123'; c.fillRect(0, 0, 64, 64);
  };
</script>`;

test('cancelling while the page waits for its contract closes every worker and leaves no temp files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-cancel-pre-'));
  const page = join(dir, 'scene.html'), out = join(dir, 'out.mp4'), server = await recordingServer(dir);
  // A script that never answers keeps the workers waiting for the contract. The cancel comes when the first worker has
  // loaded the page, while the second is still opening: both the page that opened and the one on its way must be closed.
  const marker = createServer(() => {});   // answers nothing: the script request stays open
  const { promise: firstAsk, resolve: seen } = Promise.withResolvers();
  let requests = 0;
  marker.on('request', () => { if (++requests === 1) seen(); });
  await new Promise(r => marker.listen(0, '127.0.0.1', r));
  try {
    writeFileSync(page, `<canvas id="c" width="64" height="64"></canvas><script src="http://127.0.0.1:${marker.address().port}/waiting.js"></script>`);
    const controller = new AbortController();
    await cancelledRender({ page, out, server, workers: 2, signal: controller.signal, after: async () => {
      await within(firstAsk, 30000, 'no worker loaded the blocked script');
      controller.abort();
    } });
    assert.deepEqual(server.sinks, [], 'nothing should have been encoded');
  } finally { await server.close(); await closeMarker(marker); rmSync(dir, { recursive: true, force: true }); }
});

test('cancelling during the encode kills the page work, leaves no temp files and no output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-cancel-encode-'));
  const page = join(dir, 'scene.html'), out = join(dir, 'out.mp4'), server = await recordingServer(dir);
  const contact = createServer(() => {});   // the page's notice ends here, and an encode once started cannot finish
  await new Promise(r => contact.listen(0, '127.0.0.1', r));
  const { promise: reached, resolve: seen } = Promise.withResolvers();
  contact.on('request', () => seen());
  try {
    // A long scene held at its first frames, so the encode is still running when the cancel lands.
    writeFileSync(page, scenePage({ total: 240, stall: true, notice: `fetch('http://127.0.0.1:${contact.address().port}/started')` }));
    const controller = new AbortController();
    await cancelledRender({ page, out, server, signal: controller.signal, after: async () => {
      await within(reached, 60000, 'the encode never started');
      controller.abort();
    } });
    assert.ok(server.sinks.some(s => s.kind === 'file' && s.path.includes('mediabunny-0.mp4')), `expected the Mediabunny path, sinks: ${server.sinks}`);
  } finally { await server.close(); await closeMarker(contact); rmSync(dir, { recursive: true, force: true }); }
});

test('cancelling the ProRes pipe kills ffmpeg and leaves no temp files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-cancel-prores-'));
  const page = join(dir, 'scene.html'), out = join(dir, 'out.mov'), server = await recordingServer(dir);
  const contact = createServer(() => {});
  await new Promise(r => contact.listen(0, '127.0.0.1', r));
  const { promise: reached, resolve: seen } = Promise.withResolvers();
  contact.on('request', () => seen());
  try {
    writeFileSync(page, scenePage({ total: 240, stall: true, notice: `fetch('http://127.0.0.1:${contact.address().port}/started')` }));
    const controller = new AbortController();
    await cancelledRender({ page, out, server, codec: 'prores4444', signal: controller.signal, after: async () => {
      await within(reached, 60000, 'the ProRes capture never started');
      controller.abort();
    } });
    assert.deepEqual(server.sinks, [{ kind: 'pipe' }], 'the ProRes path streams to ffmpeg, with no file sink of its own');
  } finally { await server.close(); await closeMarker(contact); rmSync(dir, { recursive: true, force: true }); }
});

// A temp dir of its own for everything the render makes there: its temp folder and Chrome's profile folders, which
// launchChrome creates as motlab-chrome-XXXX. TMPDIR is what tmpdir() follows (before TEMP on Windows). Returns the
// folder and a restore, so the change does not reach the other tests.
function isolatedTempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'motlab-iso-')), saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP };
  process.env.TMPDIR = process.env.TEMP = root;
  return { root, restore() { for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v; } };
}

test('a worker failing to open closes the workers that did open, and its failure is the one reported', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-cancel-open-'));
  const page = join(dir, 'scene.html'), out = join(dir, 'out.mp4');
  // Two workers load the same page; the script it fetches gives the first a ready that resolves and the second a ready
  // that rejects, so the second worker fails while the first is open. Both Chromes (and their profiles) must be gone.
  let loads = 0;
  const script = createServer((req, res) => {
    const ok = ++loads === 1;
    // no-store, like motlab's own server: without it the second worker would reuse the first's cached answer
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    res.end(ok ? 'window.ready = Promise.resolve(true);' : 'window.ready = Promise.reject(new Error("ready failed"));');
  });
  await new Promise(r => script.listen(0, '127.0.0.1', r));
  // Chrome profiles go to the isolated temp dir too, so the test can see the Chromes the render launched.
  const temp = isolatedTempRoot();
  try {
    writeFileSync(page, `<!doctype html><canvas id="c" width="64" height="64"></canvas><script>
      const c = document.getElementById('c').getContext('2d'); window.TOTAL = 1; window.renderAt = t => { c.fillStyle = '#123'; c.fillRect(0, 0, 64, 64); };
    </script><script src="http://127.0.0.1:${script.address().port}/ready.js"></script>`);
    // The failure must come from the worker that failed, not be swallowed: an open one errors with "ready failed", a
    // worker that put the page up before the failing one was even reached still reaches it. (A machine running many
    // Chromes can also fail a worker with "did not expose" — that is a failed open too, and no Chromes may survive it.)
    await assert.rejects(within(renderVideo({ page, out, workers: 2, fps: 30, scale: 1, log: () => {} }), 60000, 'the failed open did not settle in 60 s'), /ready failed|did not expose/);
    assert.ok(loads >= 1, `the page was loaded at least once (${loads})`);   // a worker may fail before reaching it on a busy machine
    assert.deepEqual(readdirSync(temp.root).filter(n => n.startsWith('motlab-chrome-')), [], 'both Chromes were closed and their profiles removed');
    assert.deepEqual(readdirSync(temp.root).filter(n => n.startsWith('motlab-render-')), [], 'the render removed its temp folder');
    assert.ok(!existsSync(out) && !existsSync(out + '.part'), 'a failed render writes no output');
  } finally {
    await closeMarker(script); rmSync(dir, { recursive: true, force: true });
    rmSync(temp.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); temp.restore();
  }
});

test('a finished render leaves no temp folder or .part file behind', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-cancel-ok-'));
  const page = join(dir, 'scene.html'), out = join(dir, 'out.mp4'), temps = watchRenderTemps();
  try {
    writeFileSync(page, scenePage({ total: 0.5 }));
    const summary = await within(renderVideo({ page, out, fps: 30, scale: 1, log: () => {} }), 60000, 'the render did not finish in 60 s');
    assert.equal(summary.frames, 15);
    assert.ok(existsSync(out), 'the output file is written');
    assert.ok(!existsSync(out + '.part'), 'the .part file is renamed, not left behind');
  } finally { temps.stop(); rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(temps.left(), [], `the render removed its temp folders: ${temps.left()}`);
});

test('viewer cancellation releases a scene waiting for ready before accepting another export', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-cancel-'));
  const { promise: waiting, resolve: reached } = Promise.withResolvers();
  // Leave the response pending so window.ready cannot finish on its own.
  const marker = createServer(() => reached());
  await new Promise(r => marker.listen(0, '127.0.0.1', r));
  const reservation = createServer();
  await new Promise(r => reservation.listen(0, '127.0.0.1', r));
  const port = reservation.address().port;
  await new Promise(r => reservation.close(r));
  const base = `http://127.0.0.1:${port}`;
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ fps: 1, scenes: ['scene.html'] }));
  writeFileSync(join(dir, 'scene.html'), `<canvas id="c" width="64" height="64"></canvas><script>
    window.TOTAL = 1; window.renderAt = () => {};
    window.ready = { then(resolve, reject) { fetch('http://127.0.0.1:${marker.address().port}/ready').then(resolve, reject); } };
  </script>`);
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { startEditor } from ${JSON.stringify(new URL('../src/editor.js', import.meta.url).href)}; startEditor(${JSON.stringify(dir)}, ${port}); process.on('disconnect', () => process.exit());`],
  { env: { ...process.env, MOTLAB_CACHE_DIR: join(dir, 'cache') }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let logs = '';
  child.stderr.on('data', d => { logs += d; });
  try {
    await new Promise((ok, no) => {
      const timeout = setTimeout(() => no(new Error(logs || 'viewer did not start')), 10000);
      child.stdout.on('data', d => { logs += d; if (logs.includes('Editor:')) { clearTimeout(timeout); ok(); } });
    });
    const viewer = await fetch(`${base}/p/${basename(dir).toLowerCase()}/`);
    assert.equal(viewer.status, 200);
    // Generous: on a Windows runner busy with the other test files, Chrome took more than 15 s to load the scene.
    const post = (path, ms = 30000) => fetch(base + path, {
      method: 'POST', body: JSON.stringify({ scale: 1, tag: 'cancel', parallel: 1 }), signal: AbortSignal.timeout(ms),
    });
    const path = `/p/${basename(dir).toLowerCase()}/export`;
    const first = await post(path, 120000);
    assert.equal(first.status, 200);
    await within(waiting, 60000, () => `scene did not reach ready in 60 s. Viewer output:\n${logs}`);
    assert.equal((await post('/export/cancel')).status, 204);
    const next = await post(path);
    assert.equal(next.status, 200, 'follow-up export must not be busy after cancel responds');
    assert.match(await first.text(), /CANCELLED/);
    assert.equal((await post('/export/cancel')).status, 204);
    assert.match(await next.text(), /CANCELLED/);
    assert.equal((await post('/export/cancel')).status, 204, 'cancel without a job is harmless');
  } finally {
    if (child.connected) child.disconnect();
    await new Promise(r => child.exitCode !== null || child.signalCode !== null ? r() : child.once('exit', r));
    await closeMarker(marker);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startup cancellation handles multiple workers, missing contract and an already aborted signal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motlab-cancel-workers-'));
  const page = join(dir, 'scene.html'), out = join(dir, 'out.mp4');
  const controller = new AbortController();
  let arrivals = 0;
  // A blocked script keeps the documents loading while both workers are cancelled. The cancel comes after the second
  // worker has had time to start (a second request, or a short wait), so one worker is open and one is still opening.
  const marker = createServer(() => { if (++arrivals >= 2 && !controller.signal.aborted) controller.abort(); });
  await new Promise(r => marker.listen(0, '127.0.0.1', r));
  const timer = setTimeout(() => { if (!controller.signal.aborted) controller.abort(); }, 5000);
  let rendering;
  try {
    writeFileSync(page, `<script src="http://127.0.0.1:${marker.address().port}/waiting.js"></script>`);
    rendering = renderVideo({ page, out, workers: 2, signal: controller.signal });
    await assert.rejects(within(rendering, 30000, 'both workers must stop without waiting for the contract timeout'), { name: 'AbortError' });
    await assert.rejects(renderVideo({ page, out, signal: controller.signal }), { name: 'AbortError' });
    writeFileSync(page, '<script>window.renderAt = () => {}; window.ready = Promise.reject(new Error("ready failed"));</script>');
    await assert.rejects(renderVideo({ page, out }), /ready failed/);
  } finally {
    clearTimeout(timer);
    await closeMarker(marker);
    await rendering?.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

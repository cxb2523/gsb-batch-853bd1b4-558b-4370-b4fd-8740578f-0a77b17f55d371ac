// Source-level pins for the spectator safe-zone wiring that cannot be
// exercised under `node --test` (it lives behind NetMatch, which needs
// window/document, and SpectatorController, which imports the PixiJS-backed
// render package). The behaviour itself -- monotonic boundary, reset on
// reconnect, no residual state -- is covered with real assertions in
// spectator-arena-tracker.test.ts, spectator-snapshot-adapter.test.ts and
// spectator-boundary-consistency.test.ts. These pins only guard the few
// call sites that connect those pieces, so a later refactor cannot quietly
// drop the rebuild-from-latest / release-on-leave guarantees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const netMatch = readFileSync(join(here, '../src/net-match.ts'), 'utf8');
const main = readFileSync(join(here, '../src/main.ts'), 'utf8');

test('net-match ingests the authoritative arena sample from every applied snapshot', () => {
  assert.match(netMatch, /this\.spectatorArena\.ingest\(\{/, 'handleBinary must feed SpectatorArenaTracker');
  assert.match(netMatch, /snap\.arena\.aliveCount/, 'the alive count comes from the snapshot header sample');
  assert.match(netMatch, /snap\.arena\.blastMinX/, 'the boundary comes from the snapshot header sample');
});

test('net-match resets the arena tracker (rebuild-from-latest) on a new/resumed match', () => {
  const start = netMatch.indexOf('private startMatch(');
  assert.ok(start >= 0, 'expected startMatch');
  const body = netMatch.slice(start, netMatch.indexOf('private tick(', start));
  assert.match(body, /this\.spectatorArena\.reset\(\)/, 'startMatch must reset the tracker before any frame');
  // The raw snapshot caches are dropped too, so the first frame rebuilds.
  assert.match(body, /this\.currSnapState = null;/);
  assert.match(body, /this\.prevSnapState = null;/);
});

test('net-match draws the boundary from the tracker, not a locally re-derived rect', () => {
  assert.match(netMatch, /liveArenaBounds: this\.spectatorArena\.bounds\(\) \?\?/);
  assert.match(netMatch, /this\.spectatorArena\.aliveCount\(\) \?\?/);
});

test('net-match exposes a per-frame transformFrame hook for the spectator camera', () => {
  assert.match(netMatch, /transformFrame\?\(frame: RenderFrame\): RenderFrame;/);
  assert.match(netMatch, /this\.events\.transformFrame \? this\.events\.transformFrame\(frame\) : frame/);
});

test('main builds an online spectator camera backed by the snapshot stream, gated on a live boundary', () => {
  assert.match(main, /new SnapshotMatchAdapter\(/);
  assert.match(main, /arenaBounds: \(\) => current\.spectatorArenaBounds\(\)/);
  assert.match(main, /const arena = current\.spectatorArenaBounds\(\);/);
  assert.match(main, /if \(!arena\) return frame;/, 'must not start spectating until the first authoritative boundary arrives');
  assert.match(main, /return \{ \.\.\.frame, liveArenaBounds: arena, cameraOverride, localPlayerIndex: undefined \};/);
});

test('main releases the online spectator (deactivate) when leaving spectating or starting another match', () => {
  // Leaving the spectate view once the local player has a fighter again.
  assert.match(main, /onlineSpectator\.deactivate\(\);/, 'deactivate must be called');
  // Both beginOnlineMatch and beginMatch drop the controller on entry.
  const onlineStart = main.indexOf('async function beginOnlineMatch(');
  const localStart = main.indexOf('async function beginMatch(');
  assert.ok(onlineStart >= 0 && localStart >= 0);
  assert.match(main.slice(onlineStart, localStart), /onlineSpectator\?\.deactivate\(\);\s*onlineSpectator = null;/);
  assert.ok(main.indexOf('onlineSpectator?.deactivate();\n  onlineSpectator = null;', localStart) > localStart);
});

test('TAB/O spectator controls reach the online spectator too', () => {
  assert.match(main, /onlineSpectator\?\.isActive/);
  assert.match(main, /onlineSpectator\)\?\.cycleNext\(\)/);
  assert.match(main, /onlineSpectator\)\?\.toggleOverview\(\)/);
});

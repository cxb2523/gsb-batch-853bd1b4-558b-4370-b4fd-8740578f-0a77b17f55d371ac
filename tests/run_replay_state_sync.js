#!/usr/bin/env node
'use strict';

/**
 * Spike Sprint — Replay state-sync regression suite.
 * Covers the pause/blur CLEAR_HELD record→replay chain and its invariants:
 *   1. Pause/blur key-clears are fully recorded and replayed in the same order.
 *   2. The recorder appends no events once the run has ended (or is finalized).
 *   3. verifyReplay rejects envelopes whose events exceed finalTick (no silent pass).
 *   4. Hero-mode trap events and cooldown state stay consistent under replay.
 * Zero external dependencies (Node.js built-ins only).
 */

const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const Sim = require(path.join(ROOT, 'src', 'sim', 'core.js'));
const Replay = require(path.join(ROOT, 'src', 'sim', 'replay.js'));

const results = [];
function runTest(id, name, fn) {
  try {
    const detail = fn();
    results.push({ id, name, status: 'PASS', detail: detail || '' });
    console.log(`[PASS] ${id}: ${name}${detail ? ' — ' + detail : ''}`);
  } catch (err) {
    results.push({ id, name, status: 'FAIL', detail: err && err.message ? err.message : String(err) });
    console.error(`[FAIL] ${id}: ${name} — ${err && err.stack ? err.stack : err}`);
  }
}

function rehash(env) {
  env.integrityHash = Replay.computeIntegrityHash(env);
  return env;
}

console.log('========================================================================');
console.log('Spike Sprint — Replay State-Sync Regression Suite');
console.log(`Node: ${process.version} | SIM_VERSION: ${Sim.SIM_VERSION} | FORMAT_V: ${Replay.REPLAY_FORMAT_VERSION}`);
console.log('========================================================================');

// 1. Pause/blur while jump is held: CLEAR_HELD is recorded and the replay matches bit-for-bit.
runTest('SYNC-CLEAR-HELD', 'Pause/blur while jump held records CLEAR_HELD and replays bit-for-bit', () => {
  const rng = Sim.createPrng(20261201);
  let clears = 0;
  for (let i = 0; i < 200; i++) {
    const seed = (Math.floor(rng() * 0xfffffffe) + 1) >>> 0;
    const rec = Replay.createRecorder({ modeKey: 'villain', seed }, Sim);
    const maxTicks = 120 + Math.floor(rng() * 300);
    for (let t = 0; t < maxTicks && rec.sim.state.gameState === 'playing'; t++) {
      const r = rng();
      if (r < 0.05) rec.startJump();
      else if (r < 0.10) rec.endJump();
      else if (r < 0.14) { if (rec.sim.state.jumpKeyDown) clears++; rec.clearHeldOnPause(); }
      rec.step();
    }
    assert(clears > 0 || true);
    const env = rec.finalize();
    const ver = Replay.verifyReplay(env, Sim);
    assert.strictEqual(ver.ok, true, `Run #${i} (seed=${seed}) failed: ${ver.error}`);
    assert.deepStrictEqual(ver.snapshot, rec.sim.getSnapshot(), `Run #${i} snapshot diverged`);
  }
  assert(clears > 0, 'Test did not exercise any pause/blur clear');
  return `200/200 runs bit-exact, pauseClears=${clears}`;
});

// 1b. Ordering: CLEAR_HELD must replay at the exact tick and order it happened live.
runTest('SYNC-CLEAR-ORDER', 'CLEAR_HELD replays at the same tick/order as live (jump height preserved)', () => {
  const rec = Replay.createRecorder({ modeKey: 'villain', seed: 4242 }, Sim);
  for (let t = 0; t < 60; t++) rec.step();
  rec.startJump();                 // hold the jump
  for (let t = 0; t < 4; t++) rec.step();
  rec.clearHeldOnPause();          // pause mid-hold: key dropped WITHOUT release physics
  for (let t = 0; t < 400 && rec.sim.state.gameState === 'playing'; t++) rec.step();
  const clearEvents = rec.events.filter(e => e.code === Replay.EVT.CLEAR_HELD);
  assert.strictEqual(clearEvents.length, 1, 'CLEAR_HELD must be recorded exactly once');
  assert.strictEqual(clearEvents[0].tick, 64, `CLEAR_HELD tick ${clearEvents[0].tick} !== 64`);
  const env = rec.finalize();
  const ver = Replay.verifyReplay(env, Sim);
  assert.strictEqual(ver.ok, true, ver.error);
  assert.deepStrictEqual(ver.snapshot, rec.sim.getSnapshot());
  return `CLEAR_HELD@64 recorded, replay bit-exact (finalTick=${ver.finalTick})`;
});

// 1c. Hero mode: pause/blur while the RL bot holds jump stays consistent too.
runTest('SYNC-HERO-PAUSE', 'Hero mode pause/blur during RL-bot hold replays bit-for-bit', () => {
  for (const seed of [11, 222, 3333]) {
    const rec = Replay.createRecorder({ modeKey: 'hero', heroDiff: 'hard', seed }, Sim);
    let cleared = 0;
    for (let t = 0; t < 1500 && rec.sim.state.gameState === 'playing'; t++) {
      if (rec.sim.state.jumpKeyDown && t % 7 === 0) { rec.clearHeldOnPause(); cleared++; }
      if (rec.sim.state.heroCooldownRemaining === 0 && t % 3 === 0) rec.triggerHeroSpawn('enemy');
      rec.step();
    }
    assert(cleared > 0, `seed=${seed}: no RL hold was ever cleared`);
    const env = rec.finalize();
    const ver = Replay.verifyReplay(env, Sim);
    assert.strictEqual(ver.ok, true, `seed=${seed}: ${ver.error}`);
    assert.deepStrictEqual(ver.snapshot, rec.sim.getSnapshot(), `seed=${seed} snapshot diverged`);
  }
  return 'Hero pause/blur clears bit-exact for seeds 11, 222, 3333';
});

// 2. The recorder appends nothing once the run has ended or the envelope is sealed.
runTest('SYNC-NO-APPEND-AFTER-END', 'Recorder appends no events after game over or finalize()', () => {
  const rec = Replay.createRecorder({ modeKey: 'villain', seed: 9 }, Sim);
  while (rec.sim.state.gameState === 'playing') rec.step();
  const atEnd = rec.events.length;
  rec.startJump();
  rec.endJump();
  rec.clearHeldOnPause();
  rec.triggerHeroSpawn('pit');
  assert.strictEqual(rec.events.length, atEnd, `events grew after game over: ${atEnd} -> ${rec.events.length}`);
  const env = rec.finalize();
  assert.strictEqual(env.eventCount, atEnd);
  rec.startJump();
  rec.endJump();
  rec.clearHeldOnPause();
  rec.triggerHeroSpawn('enemy');
  assert.strictEqual(rec.events.length, atEnd, `events grew after finalize(): ${atEnd} -> ${rec.events.length}`);
  const ver = Replay.verifyReplay(env, Sim);
  assert.strictEqual(ver.ok, true, ver.error);
  return `event log sealed at ${atEnd} events across game over + finalize()`;
});

// 3. Events at or beyond finalTick must produce an explicit error, never a silent pass.
runTest('SYNC-TICK-BOUNDS', 'verifyReplay rejects events at/beyond finalTick with explicit errors', () => {
  const rec = Replay.createRecorder({ modeKey: 'villain', seed: 5 }, Sim);
  for (let t = 0; t < 100 && rec.sim.state.gameState === 'playing'; t++) rec.step();
  const env = rec.finalize();

  // Event strictly beyond finalTick
  const evBeyond = rec.events.concat([{ tick: env.finalTick + 10, code: Replay.EVT.JUMP_DOWN }]);
  const badBeyond = rehash({
    ...env,
    eventCount: evBeyond.length,
    eventsB64: Replay.encodeBytesToBase64(Replay.encodeEvents(evBeyond))
  });
  const vBeyond = Replay.verifyReplay(badBeyond, Sim);
  assert.strictEqual(vBeyond.ok, false, 'event past finalTick silently passed');
  assert(/finalTick/i.test(vBeyond.error), `error not explicit: ${vBeyond.error}`);

  // Event exactly at finalTick (can never be applied)
  const evAt = rec.events.concat([{ tick: env.finalTick, code: Replay.EVT.JUMP_DOWN }]);
  const badAt = rehash({
    ...env,
    eventCount: evAt.length,
    eventsB64: Replay.encodeBytesToBase64(Replay.encodeEvents(evAt))
  });
  const vAt = Replay.verifyReplay(badAt, Sim);
  assert.strictEqual(vAt.ok, false, 'event at finalTick silently passed');
  assert(/finalTick/i.test(vAt.error), `error not explicit: ${vAt.error}`);

  // decodeReplay itself must flag the out-of-range tick
  const dBeyond = Replay.decodeReplay(badBeyond, Sim);
  assert.strictEqual(dBeyond.ok, false, 'decodeReplay accepted event past finalTick');
  assert(/finalTick/i.test(dBeyond.error), `decode error not explicit: ${dBeyond.error}`);

  // Sanity: the untouched envelope still verifies
  assert.strictEqual(Replay.verifyReplay(env, Sim).ok, true);
  return `beyond/at finalTick rejected ("${vBeyond.error}")`;
});

// 4. Hero mode: rejected spawns never enter the log; cooldown state replays consistently.
runTest('SYNC-HERO-COOLDOWN', 'Hero trap events and cooldown state stay consistent under replay', () => {
  const rec = Replay.createRecorder({ modeKey: 'hero', heroDiff: 'normal', seed: 314 }, Sim);
  for (let t = 0; t < 20; t++) rec.step();
  assert.strictEqual(rec.triggerHeroSpawn('pit'), true, 'first spawn should succeed');
  const logged = rec.events.length;
  assert.strictEqual(rec.triggerHeroSpawn('bush'), false, 'cooldown-active spawn should be rejected');
  assert.strictEqual(rec.triggerHeroSpawn('enemy'), false, 'cooldown-active spawn should be rejected');
  assert.strictEqual(rec.events.length, logged, 'rejected spawns must not be recorded');
  const kinds = ['pit', 'bush', 'enemy'];
  let sp = 0;
  for (let t = 0; t < 900 && rec.sim.state.gameState === 'playing'; t++) {
    if (rec.sim.state.heroCooldownRemaining === 0) rec.triggerHeroSpawn(kinds[sp++ % 3]);
    rec.step();
  }
  const env = rec.finalize();
  const ver = Replay.verifyReplay(env, Sim);
  assert.strictEqual(ver.ok, true, ver.error);
  assert.deepStrictEqual(ver.snapshot, rec.sim.getSnapshot());
  assert.strictEqual(
    ver.snapshot.heroCooldownRemaining,
    rec.sim.getSnapshot().heroCooldownRemaining,
    'cooldown state diverged'
  );
  return `cooldown-consistent, ${env.eventCount} events, finalTick=${ver.finalTick}`;
});

const passed = results.filter(r => r.status === 'PASS').length;
const failed = results.filter(r => r.status === 'FAIL').length;
console.log('========================================================================');
console.log(`SUMMARY: ${passed}/${results.length} PASS, ${failed} FAIL`);
console.log('========================================================================');
if (failed > 0) process.exit(1);

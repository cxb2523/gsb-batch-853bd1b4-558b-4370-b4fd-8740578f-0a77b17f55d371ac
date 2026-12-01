// Acceptance tests for the spectator safe-zone boundary fix.
//
// Background: the collapsing ring is a pure function of (tick, aliveCount,
// arena geometry), but a spectator (eliminated player or ?watch= link) only
// has snapshots, at a reduced rate, so re-deriving the boundary locally let
// it lag behind or freeze on a stale rect relative to the fighters. The
// server now stamps the authoritative boundary+aliveCount into every
// snapshot (WireArenaSample); SpectatorArenaTracker is the client-side
// consumer. These tests exercise the exact properties the task asks for,
// using locally constructed snapshot sequences (no server, no DOM):
//
//   1. spectator boundary matches the authoritative samples the fighters
//      are playing against,
//   2. an out-of-order snapshot never bounces the boundary back out,
//   3. reconnecting (reset + first snapshot) rebuilds from the latest
//      snapshot, not a cached one,
//   4. leaving spectating leaves no residual state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpectatorArenaTracker, type SnapshotArenaSample } from '../src/spectator/arena-tracker.ts';

/** A ring closing in by `step` on every edge each sample, with a matching
 *  alive count. Mirrors the real direction of travel: min edges rise, max
 *  edges fall, alive count drops. */
function closingSample(i: number, alive: number): SnapshotArenaSample {
  return {
    tick: 100 + i,
    aliveCount: alive,
    minX: -500 + i * 10,
    maxX: 500 - i * 10,
    minY: -300 + i * 5,
    maxY: 300 - i * 5,
  };
}

test('spectator boundary tracks the authoritative sample the fighters play against', () => {
  const tracker = new SpectatorArenaTracker();
  const samples: SnapshotArenaSample[] = [];
  let alive = 20;
  for (let i = 0; i < 10; i++) {
    samples.push(closingSample(i, alive));
    alive -= i % 3 === 0 ? 1 : 0; // occasionally lose a fighter
  }
  for (const s of samples) {
    const bounds = tracker.ingest(s);
    assert.deepEqual(bounds, { minX: s.minX, maxX: s.maxX, minY: s.minY, maxY: s.maxY });
  }
  const last = samples[samples.length - 1]!;
  assert.deepEqual(tracker.bounds(), { minX: last.minX, maxX: last.maxX, minY: last.minY, maxY: last.maxY });
  assert.equal(tracker.aliveCount(), last.aliveCount);
});

test('an out-of-order (stale) snapshot never expands the boundary back out', () => {
  const tracker = new SpectatorArenaTracker();
  tracker.ingest(closingSample(5, 12));
  const afterFive = tracker.bounds();
  // A late packet from an OLDER tick (wider ring) arrives now.
  const late = closingSample(1, 19);
  const result = tracker.ingest(late);
  assert.deepEqual(result, afterFive, 'stale sample must be ignored, not applied');
  assert.deepEqual(tracker.bounds(), afterFive);
  assert.equal(tracker.aliveCount(), 12, 'alive count must not jump back up either');
});

test('a newer sample that somehow reports a wider rect is clamped to monotonic tightening', () => {
  const tracker = new SpectatorArenaTracker();
  tracker.ingest(closingSample(5, 12));
  const afterFive = tracker.bounds()!;
  // Same/newer tick but a boundary that is WIDER on one edge (bad data,
  // or a replayed frame): the ring must still only ever close.
  const wider: SnapshotArenaSample = {
    tick: 200,
    aliveCount: 20,
    minX: afterFive.minX - 50,
    maxX: afterFive.maxX + 50,
    minY: afterFive.minY - 50,
    maxY: afterFive.maxY + 50,
  };
  const result = tracker.ingest(wider)!;
  assert.deepEqual(result, afterFive, 'no edge may expand even on a "newer" sample');
  assert.equal(tracker.aliveCount(), 12, 'alive count may only fall');
});

test('a duplicate tick is a no-op', () => {
  const tracker = new SpectatorArenaTracker();
  const s = closingSample(3, 15);
  tracker.ingest(s);
  const before = tracker.current();
  tracker.ingest({ ...s });
  assert.deepEqual(tracker.current(), before);
});

test('reconnect / mid-match join: reset() then the latest snapshot rebuilds the boundary fresh', () => {
  const tracker = new SpectatorArenaTracker();
  // A previous connection/match with a fully-shut ring.
  for (let i = 20; i >= 0; i--) tracker.ingest({ tick: 1, aliveCount: 1, minX: -5, maxX: 5, minY: -5, maxY: 5 });
  assert.deepEqual(tracker.bounds(), { minX: -5, maxX: 5, minY: -5, maxY: 5 });

  // Reconnect into a DIFFERENT (current) match: reset drops everything,
  // and the first snapshot after reset is adopted verbatim even though it
  // is a much wider ring than the stale one.
  tracker.reset();
  assert.equal(tracker.bounds(), null, 'reset leaves nothing to render from until the first fresh snapshot');

  const fresh: SnapshotArenaSample = { tick: 5000, aliveCount: 14, minX: -400, maxX: 400, minY: -260, maxY: 260 };
  const result = tracker.ingest(fresh);
  assert.deepEqual(result, { minX: -400, maxX: 400, minY: -260, maxY: 260 });
  assert.equal(tracker.aliveCount(), 14);
});

test('malformed first sample yields no boundary; malformed later samples are ignored', () => {
  const tracker = new SpectatorArenaTracker();
  const bad: SnapshotArenaSample = { tick: 1, aliveCount: 5, minX: Number.NaN, maxX: 10, minY: 0, maxY: 10 };
  assert.equal(tracker.ingest(bad), null);
  assert.equal(tracker.bounds(), null);

  tracker.ingest(closingSample(0, 20));
  const before = tracker.bounds();
  const inverted: SnapshotArenaSample = { tick: 999, aliveCount: 3, minX: 100, maxX: -100, minY: 0, maxY: 10 };
  assert.deepEqual(tracker.ingest(inverted), before, 'inverted (min>max) rect is rejected');
});

test('leaving spectating: reset() releases all state so the next match starts clean', () => {
  const tracker = new SpectatorArenaTracker();
  tracker.ingest(closingSample(4, 16));
  assert.notEqual(tracker.bounds(), null);
  tracker.reset();
  assert.equal(tracker.bounds(), null);
  assert.equal(tracker.aliveCount(), null);
  assert.equal(tracker.current(), null);
});

test('the ring is monotonically non-expanding across a long shuffled-looking stream', () => {
  const tracker = new SpectatorArenaTracker();
  // Build the true (monotonic) sequence, then feed every pair out of order
  // by tick (simulating reordered delivery), plus a few exact duplicates.
  const truth: SnapshotArenaSample[] = [];
  for (let i = 0; i < 30; i++) truth.push(closingSample(i, Math.max(1, 20 - Math.floor(i / 3))));
  const order = [0, 2, 1, 3, 5, 4, 4, 7, 6, 9, 8, 11, 10, 13, 12, 15, 14, 17, 16, 19, 18,
    21, 20, 23, 22, 25, 24, 27, 26, 29, 28];
  let prev: { minX: number; maxX: number; minY: number; maxY: number } | null = null;
  let prevAlive = Infinity;
  for (const idx of order) {
    const s = truth[idx]!;
    tracker.ingest(s);
    const b = tracker.bounds()!;
    if (prev) {
      assert.ok(b.minX >= prev.minX && b.maxX <= prev.maxX && b.minY >= prev.minY && b.maxY <= prev.maxY,
        `ring expanded at idx ${idx}`);
    }
    assert.ok(tracker.aliveCount()! <= prevAlive, `alive count rose at idx ${idx}`);
    prev = b;
    prevAlive = tracker.aliveCount()!;
  }
  // And the final state is the true final (widest-closed) sample.
  const last = truth[truth.length - 1]!;
  assert.deepEqual(tracker.bounds(), { minX: last.minX, maxX: last.maxX, minY: last.minY, maxY: last.maxY });
  assert.equal(tracker.aliveCount(), last.aliveCount);
});

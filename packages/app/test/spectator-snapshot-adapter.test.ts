// Tests for SnapshotMatchAdapter -- the online spectator's MatchAdapter,
// fed by NetMatch's snapshot stream rather than a locally-owned Sim. It is
// the read side the spectator camera uses to decide who to follow and which
// rectangle to frame; its boundary comes straight from the monotonic
// SpectatorArenaTracker (arena-tracker.ts), so these tests also prove the
// camera-facing adapter reports exactly the authoritative ring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FighterSnapshot } from '@bash-fighter/sim';
import { SpectatorArenaTracker } from '../src/spectator/arena-tracker.ts';
import { SnapshotMatchAdapter, type SpectatorSnapshotSource } from '../src/spectator/snapshot-adapter.ts';

function fighter(over: Partial<FighterSnapshot> = {}): FighterSnapshot {
  return {
    posX: 0,
    posY: 0,
    velX: 0,
    velY: 0,
    state: 0,
    facing: 1,
    grounded: true,
    moveId: -1,
    moveFrame: 0,
    percent: 0,
    stocks: 1,
    shieldHealth: 0,
    shieldStun: 0,
    hitstun: 0,
    koCount: 0,
    deathCount: 0,
    invulnTicks: 0,
    eliminated: false,
    eliminatedTick: -1,
    placement: 0,
    jumpsUsed: 0,
    inRingDanger: false,
    hitstopTicks: 0,
    lastAttacker: -1,
    ...over,
  };
}

function makeSource(fighters: FighterSnapshot[], tracker: SpectatorArenaTracker, over = false): SpectatorSnapshotSource {
  return {
    fighterCount: fighters.length,
    fighters: () => fighters,
    arenaBounds: () => tracker.bounds(),
    aliveCount: () => tracker.aliveCount(),
    isOver: () => over,
  };
}

test('status/survivors read the snapshot stream faithfully', () => {
  const tracker = new SpectatorArenaTracker();
  const fighters = [
    fighter(),
    fighter({ eliminated: true, eliminatedTick: 40, placement: 4, koCount: 2 }),
    fighter({ koCount: 1 }),
  ];
  const adapter = new SnapshotMatchAdapter(makeSource(fighters, tracker));
  assert.equal(adapter.fighterCount, 3);
  assert.equal(adapter.status(1).eliminated, true);
  assert.equal(adapter.status(1).eliminationTick, 40);
  assert.equal(adapter.status(1).placement, 4);
  assert.equal(adapter.status(0).placement, null);
  assert.deepEqual(adapter.survivorIndices(), [0, 2]);
});

test('liveArenaBounds and aliveCount mirror the tracker (the authoritative ring)', () => {
  const tracker = new SpectatorArenaTracker();
  const fighters = [fighter(), fighter()];
  const adapter = new SnapshotMatchAdapter(makeSource(fighters, tracker));
  // Before any snapshot: no boundary yet, fall back to survivor count.
  assert.equal(adapter.liveArenaBounds(), null);
  assert.equal(adapter.aliveCount(), 2);

  tracker.ingest({ tick: 10, aliveCount: 1, minX: -50, maxX: 50, minY: -20, maxY: 20 });
  assert.deepEqual(adapter.liveArenaBounds(), { minX: -50, maxX: 50, minY: -20, maxY: 20 });
  assert.equal(adapter.aliveCount(), 1);
});

test('leaving/rejoining (tracker reset) shows no stale boundary through the adapter', () => {
  const tracker = new SpectatorArenaTracker();
  const adapter = new SnapshotMatchAdapter(makeSource([fighter()], tracker));
  tracker.ingest({ tick: 1, aliveCount: 1, minX: -5, maxX: 5, minY: -5, maxY: 5 });
  assert.notEqual(adapter.liveArenaBounds(), null);
  tracker.reset();
  assert.equal(adapter.liveArenaBounds(), null);
});

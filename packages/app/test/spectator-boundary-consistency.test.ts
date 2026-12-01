// End-to-end acceptance test for the spectator safe-zone boundary fix:
// runs a REAL shrinking Sim (the same one a fighting client runs), encodes
// each tick's snapshot exactly as the server now does -- stamping the sim's
// own live blast rect + alive count into the frame -- and feeds the decoded
// frames through the spectator-side SpectatorArenaTracker. Asserts that the
// boundary an eliminated/spectating client would frame the camera against is
// identical to the sim's authoritative blast rect at every drawn frame, and
// that a reconnect (fresh decoder + tracker reset) lands on the correct
// first-frame boundary rather than a stale one.
//
// Uses only pure packages (sim/content/net) plus the DOM-free
// SpectatorArenaTracker, so it runs under `node --test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, fixed as fx, makeInputFrame, type InputFrame } from '@bash-fighter/sim';
import { createMatchSim, PLACEHOLDER_CHARACTER } from '@bash-fighter/content';
import { SnapshotStreamEncoder, SnapshotStreamDecoder } from '@bash-fighter/net';
import { SpectatorArenaTracker } from '../src/spectator/arena-tracker.ts';

const N = 20;
const SEED = 424242;

function idleInputs(): InputFrame[] {
  return Array.from({ length: N }, () => makeInputFrame());
}

/** A Sim that is actually shrinking (battle-royale default settings). */
function makeShrinkingSim(): Sim {
  // createMatchSim resolves a real arena; override settings only enough to
  // make the shrink schedule fast so it visibly closes within the ticks
  // this test runs.
  const characters = new Array(N).fill(PLACEHOLDER_CHARACTER);
  return createMatchSim(SEED, N, { shrinkFullyClosedTick: 600 }, characters, 'battle-royale-20');
}

interface Frame {
  tick: number;
  arena: { aliveCount: number; blastMinX: number; blastMaxX: number; blastMinY: number; blastMaxY: number };
}

/** Encode exactly as the server's onSnapshot now does: one sim.saveState +
 *  the live blast rect/alive count, per snapshot tick. Returns the encoded
 *  frames plus the ground-truth rect the sim held at that tick. */
function encodeFrames(sim: Sim, snapshotEveryNTicks: number, ticks: number): {
  frames: Uint8Array[];
  truth: Frame[];
} {
  const encoder = new SnapshotStreamEncoder();
  const buf = sim.createStateBuffer();
  const frames: Uint8Array[] = [];
  const truth: Frame[] = [];
  const inputs = idleInputs();
  for (let t = 1; t <= ticks; t++) {
    sim.advance(inputs);
    if (t % snapshotEveryNTicks !== 0) continue;
    sim.saveState(buf);
    const blast = sim.getCurrentBlastRect();
    const arena = {
      aliveCount: sim.getAliveCount(),
      blastMinX: blast.minX,
      blastMaxX: blast.maxX,
      blastMinY: blast.minY,
      blastMaxY: blast.maxY,
    };
    truth.push({ tick: t, arena });
    frames.push(encoder.encode(t, 0, buf, arena));
  }
  return { frames, truth };
}

test('the boundary a spectator decodes from snapshots equals the fighters\' live blast rect, every frame', () => {
  const sim = makeShrinkingSim();
  const { frames, truth } = encodeFrames(sim, 3, 300); // ~20Hz-ish over 5s
  assert.ok(frames.length > 10, 'need several snapshots to test against');

  const decoder = new SnapshotStreamDecoder();
  const tracker = new SpectatorArenaTracker();
  let applied = 0;
  for (let i = 0; i < frames.length; i++) {
    const snap = decoder.decode(frames[i]!);
    assert.ok(snap, `frame ${i} failed to decode`);
    applied++;

    const t = truth[i]!;
    // The decoded arena sample is byte-for-byte the sim's own rect.
    assert.equal(snap!.arena.aliveCount, t.arena.aliveCount, `aliveCount mismatch at tick ${t.tick}`);
    assert.equal(snap!.arena.blastMinX, t.arena.blastMinX);
    assert.equal(snap!.arena.blastMaxX, t.arena.blastMaxX);
    assert.equal(snap!.arena.blastMinY, t.arena.blastMinY);
    assert.equal(snap!.arena.blastMaxY, t.arena.blastMaxY);

    // And the tracker a spectator camera reads reports exactly that rect
    // (in world floats), preserving the equality through the spectator path.
    const bounds = tracker.ingest({
      tick: snap!.tick,
      aliveCount: snap!.arena.aliveCount,
      minX: fx.toFloat(snap!.arena.blastMinX),
      maxX: fx.toFloat(snap!.arena.blastMaxX),
      minY: fx.toFloat(snap!.arena.blastMinY),
      maxY: fx.toFloat(snap!.arena.blastMaxY),
    });
    assert.deepEqual(bounds, {
      minX: fx.toFloat(t.arena.blastMinX),
      maxX: fx.toFloat(t.arena.blastMaxX),
      minY: fx.toFloat(t.arena.blastMinY),
      maxY: fx.toFloat(t.arena.blastMaxY),
    });
  }
  assert.equal(applied, frames.length);
});

test('reconnect: a fresh decoder + tracker reset lands on the current boundary, not a stale one', () => {
  const sim = makeShrinkingSim();
  const buf = sim.createStateBuffer();
  const encoder = new SnapshotStreamEncoder();
  const inputs = idleInputs();
  const tracker = new SpectatorArenaTracker();

  // First connection: run partway, apply frames.
  let enc1 = encoder;
  let dec1 = new SnapshotStreamDecoder();
  const encodeOne = (tick: number): Uint8Array => {
    sim.advance(inputs);
    sim.saveState(buf);
    const b = sim.getCurrentBlastRect();
    return enc1.encode(tick, 0, buf, {
      aliveCount: sim.getAliveCount(),
      blastMinX: b.minX,
      blastMaxX: b.maxX,
      blastMinY: b.minY,
      blastMaxY: b.maxY,
    });
  };
  for (let t = 1; t <= 60; t++) {
    if (t % 3 !== 0) { sim.advance(inputs); continue; }
    const f = encodeOne(t);
    const snap = dec1!.decode(f);
    assert.ok(snap);
    tracker.ingest({
      tick: snap!.tick,
      aliveCount: snap!.arena.aliveCount,
      minX: fx.toFloat(snap!.arena.blastMinX),
      maxX: fx.toFloat(snap!.arena.blastMaxX),
      minY: fx.toFloat(snap!.arena.blastMinY),
      maxY: fx.toFloat(snap!.arena.blastMaxY),
    });
  }
  const staleBounds = tracker.bounds();
  assert.ok(staleBounds);

  // "Reconnect": brand-new encoder/decoder (as a fresh connection gets),
  // and the spectator resets its tracker. The next authoritative frame --
  // now a bit later in the SAME match -- must rebuild the boundary from
  // ITS OWN sample, not be clamped against (or stuck on) the stale one.
  enc1 = new SnapshotStreamEncoder();
  dec1 = new SnapshotStreamDecoder();
  tracker.reset();
  assert.equal(tracker.bounds(), null);

  // Run further so the ring has genuinely closed further.
  let snapAfter: ReturnType<SnapshotStreamDecoder['decode']> = null;
  for (let t = 61; t <= 180; t++) {
    if (t % 3 !== 0) { sim.advance(inputs); continue; }
    const f = encodeOne(t); // new encoder -> keyframe
    const s = dec1.decode(f);
    assert.ok(s);
    tracker.ingest({
      tick: s!.tick,
      aliveCount: s!.arena.aliveCount,
      minX: fx.toFloat(s!.arena.blastMinX),
      maxX: fx.toFloat(s!.arena.blastMaxX),
      minY: fx.toFloat(s!.arena.blastMinY),
      maxY: fx.toFloat(s!.arena.blastMaxY),
    });
    snapAfter = s;
  }
  assert.ok(snapAfter);
  // Rebuilt boundary equals the authoritative rect of the last frame...
  assert.deepEqual(tracker.bounds(), {
    minX: fx.toFloat(snapAfter!.arena.blastMinX),
    maxX: fx.toFloat(snapAfter!.arena.blastMaxX),
    minY: fx.toFloat(snapAfter!.arena.blastMinY),
    maxY: fx.toFloat(snapAfter!.arena.blastMaxY),
  });
  // ...and the ring only closed (never bounced back out relative to stale).
  assert.ok(tracker.bounds()!.minX >= staleBounds!.minX);
  assert.ok(tracker.bounds()!.maxX <= staleBounds!.maxX);
});

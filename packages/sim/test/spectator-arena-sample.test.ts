// Public accessors the server uses to stamp each snapshot's arena sample
// (see WireArenaSample in packages/net and server/src/index.ts's
// onSnapshot). A spectator's boundary comes straight from these, so they
// must be exactly what the sim itself is using -- aliveCount is the same
// count the shrink schedule reads, and the blast rect is the live one the
// blast-zone check uses, not a re-derived guess.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim } from '../src/sim.ts';
import { makeInputFrame } from '../src/types.ts';
import type { InputFrame } from '../src/types.ts';

function idleInputs(n: number): InputFrame[] {
  return Array.from({ length: n }, () => makeInputFrame());
}

test('getAliveCount() matches the fighters not eliminated, and drops as they fall', () => {
  const N = 4;
  const sim = new Sim(7, N, undefined, undefined, { shrinkFullyClosedTick: 1 });
  assert.equal(sim.getAliveCount(), N);
  // Let the (instantly fully-closed) ring/pressure run a while; anyone it
  // eliminates must reduce the public count in lockstep with getFighter().
  const inputs = idleInputs(N);
  for (let t = 0; t < 400; t++) sim.advance(inputs);
  let manual = 0;
  for (let i = 0; i < N; i++) if (!sim.getFighter(i).eliminated) manual++;
  assert.equal(sim.getAliveCount(), manual);
});

test('getCurrentBlastRect() is the live rect the sim checks fighters against', () => {
  const sim = new Sim(9, 6, undefined, undefined, { shrinkFullyClosedTick: 300 });
  const before = sim.getCurrentBlastRect();
  const inputs = idleInputs(6);
  for (let t = 0; t < 200; t++) sim.advance(inputs);
  const after = sim.getCurrentBlastRect();
  // The ring only ever closes: min edges rise, max edges fall (never out).
  assert.ok(after.minX >= before.minX);
  assert.ok(after.maxX <= before.maxX);
  assert.ok(after.minY >= before.minY);
  assert.ok(after.maxY <= before.maxY);
  // And it is a buildable sample: finite, well-ordered ints.
  for (const v of [after.minX, after.maxX, after.minY, after.maxY]) {
    assert.ok(Number.isInteger(v), 'blast rect words are Q16.16 ints');
  }
  assert.ok(after.minX < after.maxX && after.minY < after.maxY);
});

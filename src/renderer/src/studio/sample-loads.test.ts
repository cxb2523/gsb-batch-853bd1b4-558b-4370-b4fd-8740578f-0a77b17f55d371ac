/**
 * Run with `npm test`. Plain assertions, no test framework.
 *
 * Covers async sample-load sequencing: rapid drops / clears / synth switches
 * on one pad, proving the stale decode can never overwrite the last choice.
 */
import { SampleLoadQueue } from './sample-loads'

let checks = 0
function assert(condition: boolean, message: string): void {
  checks += 1
  if (!condition) throw new Error(`check ${checks} failed: ${message}`)
}

const queue = new SampleLoadQueue()
const pad = 'kick'
const otherPad = 'snare'

// The first load is current until a newer one begins.
const first = queue.begin(pad)
assert(queue.isCurrent(pad, first), 'the newest load is current')
const second = queue.begin(pad)
assert(!queue.isCurrent(pad, first), 'a newer load makes the earlier token stale')
assert(queue.isCurrent(pad, second), 'the latest token stays current')

// Simulate the first (slow) decode resolving after the second drop: it must be rejected.
assert(
  !queue.isCurrent(pad, first) && queue.isCurrent(pad, second),
  'a slow earlier decode cannot apply over a more recent choice'
)

// cancel() (sample cleared / synth model selected) invalidates the in-flight load too.
queue.cancel(pad)
assert(!queue.isCurrent(pad, second), 'clearing the sample invalidates the pending load')

// A fresh begin after a cancel is again the authority.
const third = queue.begin(pad)
assert(queue.isCurrent(pad, third) && !queue.isCurrent(pad, second), 'a new load after clearing is current')

// Tokens are independent per pad: activity on one pad never invalidates another.
const snareToken = queue.begin(otherPad)
queue.begin(pad)
assert(queue.isCurrent(otherPad, snareToken), 'loads on different pads do not interfere')

// Deterministic, monotonically increasing generations make "last write wins" testable.
const a = queue.begin(pad)
const b = queue.begin(pad)
const c = queue.begin(pad)
assert(a < b && b < c, 'each begin advances the generation in order')
assert(queue.isCurrent(pad, c) && !queue.isCurrent(pad, a) && !queue.isCurrent(pad, b), 'only the final of rapid switches is current')

// delete just forgets the pad; a later begin starts from a fresh generation.
queue.delete(pad)
const restarted = queue.begin(pad)
assert(queue.isCurrent(pad, restarted), 'a pad can start loading again after being forgotten')

console.log(`sample-loads: ${checks} checks passed`)

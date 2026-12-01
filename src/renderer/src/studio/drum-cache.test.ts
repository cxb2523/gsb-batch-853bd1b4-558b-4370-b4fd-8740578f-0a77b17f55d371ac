/**
 * Run with `npm test`. Plain assertions, no test framework: bundled with
 * esbuild and executed by node, throws on the first failure.
 *
 * Covers the drum sound-cache contract:
 *  - keys are built only from output-affecting (and clamped) parameters
 *  - identical settings reuse one buffer; any audible change invalidates it
 *  - a missing / not-ready sample falls back to the synthesized key
 */
import { VoiceBufferCache, drumBufferKey, drumKeyString } from './drum-cache'
import { DRUM_VOICES, type DrumVoiceId } from './types'

let checks = 0
function assert(condition: boolean, message: string): void {
  checks += 1
  if (!condition) throw new Error(`check ${checks} failed: ${message}`)
}

const voice = (over: Partial<{ model: string; tune: number; decay: number; tone: number; drive: number }> = {}) => ({
  model: '808',
  tune: 0,
  decay: 1,
  tone: 0.5,
  drive: 0,
  ...over
})

const id: DrumVoiceId = 'kick'
const RATE = 48000

// ---------- Key construction ----------

// No sample, or sample not yet registered: both resolve to the synthesized key.
const synthKey = drumBufferKey(id, voice(), RATE, null, false)
assert(synthKey.kind === 'synth', 'a pad with no sample resolves to a synth key')
const pendingKey = drumBufferKey(id, voice(), RATE, 'builtin:tr808/bd0000.wav', false)
assert(drumKeyString(pendingKey) === drumKeyString(synthKey), 'a still-loading sample falls back to the synth key')

// A ready sample wins over synthesis.
const sampleKey = drumBufferKey(id, voice(), RATE, 'builtin:tr808/bd0000.wav', true)
assert(sampleKey.kind === 'sample' && sampleKey.path === 'builtin:tr808/bd0000.wav', 'a ready sample resolves to a sample key')

// Each output-affecting parameter changes the key; level/pan/reverb are not part of it
// (they shape playback, not the rendered buffer), so they are absent from the key string.
const baseline = drumKeyString(drumBufferKey(id, voice(), RATE, null, false))
for (const [label, params] of [
  ['tune', { tune: 7 }],
  ['decay', { decay: 2 }],
  ['tone', { tone: 0.9 }],
  ['drive', { drive: 0.4 }]
] as const) {
  assert(
    drumKeyString(drumBufferKey(id, voice(params), RATE, null, false)) !== baseline,
    `changing ${label} invalidates the cache key`
  )
}
for (const model of ['909', 'boom', 'rumble']) {
  assert(
    drumKeyString(drumBufferKey(id, voice({ model }), RATE, null, false)) !== baseline,
    `changing model to ${model} invalidates the cache key`
  )
}

// Out-of-range values are clamped the same way renderDrum clamps, so they
// collide with the in-range value they actually render as (reuse, no miss).
const overTune = drumBufferKey(id, voice({ tune: 99 }), RATE, null, false)
const clampedTune = drumBufferKey(id, voice({ tune: 24 }), RATE, null, false)
assert(drumKeyString(overTune) === drumKeyString(clampedTune), 'tune above the range clamps to the max key')
const overDrive = drumBufferKey(id, voice({ drive: -5 }), RATE, null, false)
const clampedDrive = drumBufferKey(id, voice({ drive: 0 }), RATE, null, false)
assert(drumKeyString(overDrive) === drumKeyString(clampedDrive), 'negative drive clamps to zero')
const nanKey = drumBufferKey(id, voice({ decay: Number.NaN }), RATE, null, false)
assert(nanKey.kind === 'synth' && (nanKey as { decay: number }).decay === 0.1, 'non-finite decay falls back to the minimum')

// An unknown model name resolves to the voice's first available model.
const badModel = drumBufferKey(id, voice({ model: 'not-a-model' }), RATE, null, false)
assert(
  badModel.kind === 'synth' && badModel.model === '808',
  'an invalid model falls back to the default model in the key'
)

// Sample rate is part of the key because renderDrum produces a different buffer per rate.
assert(
  drumKeyString(drumBufferKey(id, voice(), 44100, null, false)) !== baseline,
  'a different sample rate invalidates the key'
)

// Every voice builds a valid synth key (guards against per-id key mistakes).
for (const drumId of DRUM_VOICES) {
  const key = drumBufferKey(drumId, voice({ model: '808' }), RATE, null, false)
  assert(key.kind === 'synth' && key.id === drumId, `voice ${drumId} builds a synth key`)
}

// ---------- VoiceBufferCache: reuse vs invalidation ----------

const cache = new VoiceBufferCache<string>()
let renders = 0
const render = (key: ReturnType<typeof drumBufferKey>): string => {
  renders += 1
  return `buffer:${drumKeyString(key)}`
}

const first = cache.resolve(synthKey, render)
assert(renders === 1, 'the first resolve renders once')
assert(cache.missCount === 1 && cache.hitCount === 0, 'first resolve is a miss')

// Same key again: same object reference, no new render.
const second = cache.resolve(drumBufferKey(id, voice(), RATE, null, false), render)
assert(second === first, 'an unchanged key returns the exact same buffer object')
assert(renders === 1, 'a cache hit does not render again')
assert(cache.hitCount === 1, 'the repeat resolve counts as a hit')

// A parameter change: new buffer, another render.
const changed = cache.resolve(drumBufferKey(id, voice({ tune: 5 }), RATE, null, false), render)
assert(changed !== first, 'a changed key produces a new buffer')
assert(renders === 2 && cache.missCount === 2, 'a parameter change is a miss and re-renders')

// Returning to the original settings still produces a correct buffer (single
// slot holds only the latest; it re-renders rather than handing back stale audio).
const back = cache.resolve(synthKey, render)
assert(back === first, 'the re-rendered buffer for restored settings matches the original content key')
assert(cache.currentKey !== null && drumKeyString(cache.currentKey) === drumKeyString(synthKey), 'current key follows the latest setting')

// Switching to a sample replaces the slot with the sample buffer atomically.
const sampleBuffer = 'sample-buffer'
const resolved = cache.resolve(sampleKey, () => sampleBuffer)
assert(resolved === sampleBuffer, 'a sample key resolves to the sample buffer')
assert(cache.currentKey?.kind === 'sample', 'the slot no longer reports a synth buffer after switching to a sample')

// Back to synth: no sample residue — the slot holds the synth buffer again.
const backToSynth = cache.resolve(pendingKey, render)
assert(backToSynth !== sampleBuffer && cache.currentKey?.kind === 'synth', 'switching back to synth leaves no sample buffer behind')

// invalidate() forces the next resolve to render even if the key is unchanged.
cache.invalidate()
assert(cache.currentBuffer === null && cache.currentKey === null, 'invalidate clears the slot')
const rendersBefore = renders
const afterInvalidate = cache.resolve(pendingKey, render)
assert(afterInvalidate === backToSynth && renders === rendersBefore + 1, 'after invalidation the same key renders fresh')

// Two independent caches never share counters or buffers.
const other = new VoiceBufferCache<string>()
other.resolve(synthKey, render)
assert(other.hitCount === 0 && other.missCount === 1, 'each voice has its own independent cache')

console.log(`drum-cache: ${checks} checks passed`)

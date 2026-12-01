/**
 * Run with `npm test`. Plain assertions, no test framework.
 *
 * Integration test for the whole drum sound-switching chain inside StudioEngine,
 * driven by a minimal fake AudioContext (no real audio, node-runnable). It proves:
 *
 *  - repeated triggers with unchanged settings hit the cache (one render, same buffer)
 *  - changing tune/decay/tone/drive/model invalidates and re-renders
 *  - a sample that is loading / failed / missing falls back to the synthesized sound
 *  - once the sample is registered it replaces the synth buffer, and removing it
 *    returns cleanly to synthesis with no sample residue
 *  - rapid kit switches always leave the engine on the final selection
 */
import { StudioEngine } from './engine'
import { DRUM_VOICES, type DrumKit, type DrumVoiceId } from './types'

const SAMPLE_RATE = 48000
let checks = 0
function assert(condition: boolean, message: string): void {
  checks += 1
  if (!condition) throw new Error(`check ${checks} failed: ${message}`)
}

// ---------- Minimal Web Audio fakes (only what StudioEngine touches) ----------

class FakeParam {
  value: number
  constructor(value = 0) {
    this.value = value
  }
  setValueAtTime(v: number): this {
    this.value = v
    return this
  }
  linearRampToValueAtTime(v: number): this {
    this.value = v
    return this
  }
  exponentialRampToValueAtTime(v: number): this {
    this.value = v
    return this
  }
  setTargetAtTime(v: number): this {
    this.value = v
    return this
  }
  cancelAndHoldAtTime(): void {}
  cancelScheduledValues(): void {}
}

class FakeNode {
  readonly connectCalls: Array<{ dest: FakeNode; out: number; in: number }> = []
  disconnect(): void {
    this.connectCalls.length = 0
  }
  connect(dest: FakeNode, out = 0, inp = 0): FakeNode {
    this.connectCalls.push({ dest, out, in: inp })
    return dest
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam(1)
}
class FakeStereoPanner extends FakeNode {
  pan = new FakeParam(0)
}
class FakeBiquadFilter extends FakeNode {
  type = 'lowpass'
  frequency = new FakeParam(1000)
  Q = new FakeParam(1)
  gain = new FakeParam(0)
}
class FakeWaveShaper extends FakeNode {
  curve: Float32Array | null = null
  oversample: OverSampleType = 'none'
}
class FakeDelay extends FakeNode {
  delayTime = new FakeParam(0)
}
class FakeDynamicsCompressor extends FakeNode {
  threshold = new FakeParam()
  knee = new FakeParam()
  ratio = new FakeParam()
  attack = new FakeParam()
  release = new FakeParam()
}
class FakeConvolver extends FakeNode {
  buffer: FakeAudioBuffer | null = null
}

class FakeBufferSource extends FakeNode {
  buffer: FakeAudioBuffer | null = null
  playbackRate = new FakeParam(1)
  onended: (() => void) | null = null
  start(): void {}
  stop(): void {}
}

class FakeAudioBuffer {
  readonly numberOfChannels: number
  readonly length: number
  readonly sampleRate: number
  private readonly channels: Float32Array[]
  /** Marker so tests can tell a decoded sample apart from a rendered synth buffer. */
  tag: string

  constructor(channels: number, length: number, sampleRate: number, tag = 'buffer') {
    this.numberOfChannels = channels
    this.length = length
    this.sampleRate = sampleRate
    this.tag = tag
    this.channels = Array.from({ length: channels }, () => new Float32Array(length))
  }
  getChannelData(channel: number): Float32Array {
    return this.channels[channel]
  }
  get duration(): number {
    return this.length / this.sampleRate
  }
}

class FakeAudioContext {
  readonly sampleRate = SAMPLE_RATE
  currentTime = 0
  createdBuffers: FakeAudioBuffer[] = []
  startedSources: FakeBufferSource[] = []

  createGain(): FakeGain {
    return new FakeGain()
  }
  createStereoPanner(): FakeStereoPanner {
    return new FakeStereoPanner()
  }
  createBiquadFilter(): FakeBiquadFilter {
    return new FakeBiquadFilter()
  }
  createWaveShaper(): FakeWaveShaper {
    return new FakeWaveShaper()
  }
  createDelay(): FakeDelay {
    return new FakeDelay()
  }
  createDynamicsCompressor(): FakeDynamicsCompressor {
    return new FakeDynamicsCompressor()
  }
  createConvolver(): FakeConvolver {
    return new FakeConvolver()
  }
  createBufferSource(): FakeBufferSource {
    const source = new FakeBufferSource()
    this.startedSources.push(source)
    return source
  }
  createBuffer(channels: number, length: number, rate: number, tag = 'synth-render'): FakeAudioBuffer {
    const buffer = new FakeAudioBuffer(channels, length, rate, tag)
    this.createdBuffers.push(buffer)
    return buffer
  }
  // The crusher worklet is optional; resolve to nothing so init() keeps moving.
  audioWorklet = {
    addModule: async (): Promise<void> => undefined
  }
  resume(): Promise<void> {
    return Promise.resolve()
  }
}

// ---------- Helpers ----------

function makeKit(): DrumKit {
  return {
    name: 'test',
    description: '',
    voices: Object.fromEntries(
      DRUM_VOICES.map((d) => [
        d,
        { model: '808', sample: null, tune: 0, decay: 1, tone: 0.5, drive: 0, level: 0.8, pan: 0, reverb: 0.1 }
      ])
    ) as DrumKit['voices'],
    punch: 0.4,
    crunch: 0.15,
    room: 0.12
  }
}

function sampleBuffer(tag = 'decoded-sample'): FakeAudioBuffer {
  // A short stereo buffer standing in for a decoded user/built-in sample.
  // Its samples carry a sentinel the synth renderer never produces, so a
  // trigger can be proven to play the sample by content rather than by tag.
  const buffer = new FakeAudioBuffer(2, SAMPLE_RATE / 4, SAMPLE_RATE, tag)
  for (const channel of [0, 1]) {
    const data = buffer.getChannelData(channel)
    for (let i = 0; i < data.length; i++) data[i] = 0.42
  }
  return buffer
}

/**
 * True when the buffer's audio is the sentinel-filled decoded sample. The
 * engine peak-normalizes samples, so the 0.42 sentinel becomes 0.9: match by
 * "flat, near-full-scale content" rather than an exact value. A synthesized
 * drum is an oscillating waveform, never a long run of identical full-scale samples.
 */
function isSampleContent(buffer: FakeAudioBuffer | null | undefined): boolean {
  if (!(buffer instanceof FakeAudioBuffer) || buffer.length < 200) return false
  const data = buffer.getChannelData(0)
  const flat = data[50] === data[100] && data[100] === data[150]
  return flat && Math.abs(data[100]) > 0.8
}

const ctx = new FakeAudioContext()
const engine = new StudioEngine()
engine.init(ctx as unknown as AudioContext, new FakeGain() as unknown as AudioNode)

const kick: DrumVoiceId = 'kick'
const kit = makeKit()
engine.setKit(kit)

// The engine's per-voice miss counter is the observable seam: every invalidation
// renders once (a miss), every unchanged resolve reuses the buffer (a hit).
const missesAfter = (): number => engine.drumCacheStats(kick).misses
// Strict-boolean wrappers so optional chaining never yields `undefined` into assert().
const keyStarts = (prefix: string): boolean => engine.drumSoundKey(kick)?.startsWith(prefix) === true

// ---------- 1. First resolve + cache hit on repeat ----------

const beforeMisses = missesAfter()
assert(engine.drumIsSample(kick) === false, 'a fresh pad plays a synthesized buffer, not a sample')
assert(keyStarts('synth:kick:'), `synth key shape, got ${engine.drumSoundKey(kick)}`)
engine.triggerDrum(kick)
engine.triggerDrum(kick)
const firstBuffer = ctx.startedSources.at(-1)?.buffer
assert(missesAfter() === beforeMisses, 'repeated triggers with unchanged settings do not re-render (cache hit)')
assert(engine.drumCacheStats(kick).hits >= 0, 'cache stats are readable')
assert(firstBuffer instanceof FakeAudioBuffer && firstBuffer.tag === 'synth-render', 'the triggered source uses the rendered synth buffer')

// ---------- 2. Each sound parameter and model invalidates ----------

for (const patch of [
  { tune: 7 },
  { decay: 2 },
  { tone: 0.9 },
  { drive: 0.5 },
  { model: '909' }
] as const) {
  const m0 = missesAfter()
  const next = makeKit()
  Object.assign(next.voices[kick], patch)
  engine.setKit(next)
  assert(missesAfter() === m0 + 1, `changing ${Object.keys(patch)[0]} invalidates and re-renders once`)
  assert(keyStarts('synth:kick:'), `key rebuilt after ${Object.keys(patch)[0]}`)
}

// A non-audible field (level) must NOT invalidate — level is applied at trigger time, not baked in.
// Start from a known kit, change only level, and confirm the buffer is reused.
{
  const base = makeKit()
  engine.setKit(base)
  const m0 = missesAfter()
  const levelOnly = makeKit()
  levelOnly.voices[kick].level = 0.2
  engine.setKit(levelOnly)
  assert(missesAfter() === m0, 'changing level alone keeps the cached buffer')
}

// ---------- 3. Sample loading / failure / missing -> synth fallback ----------

const samplePath = 'builtin:tr808/bd0000.wav'

// 3a. The kit points at a sample that has not been registered yet (still loading / failed / missing).
const waiting = makeKit()
waiting.voices[kick].sample = { path: samplePath, name: 'bd0000.wav' }
engine.setKit(waiting)
assert(engine.drumIsSample(kick) === false, 'an unregistered sample falls back to synthesis')
assert(keyStarts('synth:kick:'), 'fallback key is the synth key while the sample is pending')
engine.triggerDrum(kick)
assert(ctx.startedSources.at(-1)?.buffer?.tag === 'synth-render', 'you hear the synthesized drum while the sample is not ready')

// 3b. Sample arrives: it replaces the synth buffer.
engine.setDrumSample(samplePath, sampleBuffer() as unknown as AudioBuffer)
assert(engine.drumIsSample(kick) === true, 'a registered sample switches the pad to the sample')
assert(engine.drumSoundKey(kick) === `sample:kick:${samplePath}`, 'sample key identifies the pad and path')
engine.triggerDrum(kick)
assert(isSampleContent(ctx.startedSources.at(-1)?.buffer as FakeAudioBuffer), 'the trigger now plays the decoded sample')

// Repeated triggers while on the sample reuse it (no synth re-render).
{
  const m0 = missesAfter()
  engine.triggerDrum(kick)
  engine.triggerDrum(kick)
  assert(missesAfter() === m0, 'sample triggers reuse the prepared sample without re-rendering')
}

// 3c. Sample load fails / is forgotten (setDrumSample null): back to synthesis, no residue.
engine.setDrumSample(samplePath, null)
assert(engine.drumIsSample(kick) === false, 'removing/failing the sample returns the pad to synthesis')
assert(keyStarts('synth:kick:'), 'the key reverts to synth with no sample residue')
engine.triggerDrum(kick)
assert(ctx.startedSources.at(-1)?.buffer?.tag === 'synth-render', 'after a failed/removed sample you hear synthesis again')

// ---------- 4. Switching to a sample and back leaves no stale sample ----------

const back = makeKit() // no sample at all
engine.setKit(back)
assert(engine.drumIsSample(kick) === false, 'clearing the sample from the kit plays synthesis')
engine.setDrumSample(samplePath, sampleBuffer('second-load') as unknown as AudioBuffer)
// Kit still has no sample, so registering an orphan path must not hijack the pad.
assert(engine.drumIsSample(kick) === false, 'a registered sample not referenced by the kit is ignored')

// Re-attach then clear via the kit to confirm clean round-trip.
const withSample = makeKit()
withSample.voices[kick].sample = { path: samplePath, name: 'bd0000.wav' }
engine.setKit(withSample)
assert(engine.drumIsSample(kick) === true, 're-referencing the registered sample plays it again')
engine.setKit(back)
assert(engine.drumIsSample(kick) === false && keyStarts('synth:'), 'switching back to synth is clean')

// ---------- 5. Rapid switching: final state always matches the last selection ----------

const rapid = makeKit()
for (const tune of [-12, 0, 12, 5, -3]) {
  rapid.voices[kick].tune = tune
  engine.setKit(rapid)
}
assert(engine.drumIsSample(kick) === false, 'after rapid synth edits the pad is still on synthesis')
const finalSynthKey = engine.drumSoundKey(kick)
assert(finalSynthKey !== null && finalSynthKey.includes(':-3:'), `the final tune (-3) wins; key=${finalSynthKey}`)

// Rapid alternation synth -> sample -> synth: the last one wins.
const synthOnly = makeKit()
const onSample = makeKit()
onSample.voices[kick].sample = { path: samplePath, name: 'bd0000.wav' }
engine.setKit(onSample)
engine.setKit(synthOnly)
engine.setKit(onSample)
engine.setKit(synthOnly)
assert(engine.drumIsSample(kick) === false, 'the last of rapid alternations (synth) is what remains')
engine.setKit(onSample)
assert(engine.drumIsSample(kick) === true, 'ending on the sample leaves the sample active')

// Two different sample paths, switched quickly: the engine ends on the second path.
const pathA = 'builtin:tr808/bd0000.wav'
const pathB = 'builtin:tr808/bd0050.wav'
engine.setDrumSample(pathA, sampleBuffer('A') as unknown as AudioBuffer)
engine.setDrumSample(pathB, sampleBuffer('B') as unknown as AudioBuffer)
const kitA = makeKit()
kitA.voices[kick].sample = { path: pathA, name: 'A' }
const kitB = makeKit()
kitB.voices[kick].sample = { path: pathB, name: 'B' }
engine.setKit(kitA)
engine.setKit(kitB)
engine.setKit(kitA)
engine.setKit(kitB)
assert(engine.drumSoundKey(kick) === `sample:kick:${pathB}`, 'rapid sample-path switches settle on the final path')

// ---------- 6. Pre-init registration: sample known before init still resolves ----------

const fresh = new StudioEngine()
const preCtx = new FakeAudioContext()
fresh.setDrumSample('builtin:tr808/ch.wav', sampleBuffer('pre-init') as unknown as AudioBuffer)
const preKit = makeKit()
preKit.voices[kick].sample = { path: 'builtin:tr808/ch.wav', name: 'ch.wav' }
fresh.setKit(preKit) // before init: no context, nothing renders yet
fresh.init(preCtx as unknown as AudioContext, new FakeGain() as unknown as AudioNode)
assert(fresh.drumIsSample(kick) === true, 'a sample registered before init is prepared and used on init')
assert(fresh.drumSoundKey(kick) === 'sample:kick:builtin:tr808/ch.wav', 'pre-init sample key is correct after init')

console.log(`engine drum switching: ${checks} checks passed`)

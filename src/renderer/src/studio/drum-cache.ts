/**
 * Cache keys and per-voice buffers for the drum pads.
 *
 * A pad either plays a decoded user/built-in *sample*, or a buffer *synthesized*
 * by renderDrum from its model/tune/decay/tone/drive. The cache key is built
 * only from parameters that actually change the audible output, and every value
 * is run through the same clamping renderDrum applies — so two settings that
 * render identically share a key (and a buffer), while any audible change
 * invalidates it.
 *
 * Everything here is plain data with no AudioContext dependency, which lets the
 * cache-hit / invalidation / fallback rules be exercised from node tests.
 */
import { DRUM_MODELS, type DrumVoiceId } from './types'

const clamp = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min

/** Synthesis settings after the same clamping renderDrum() performs. */
export interface SynthDrumKey {
  kind: 'synth'
  id: DrumVoiceId
  /** Model name resolved against the voice's available models (invalid names fall back to the first). */
  model: string
  tune: number
  decay: number
  tone: number
  drive: number
  sampleRate: number
}

/** A decoded sample is identified solely by its registered path. */
export interface SampleDrumKey {
  kind: 'sample'
  id: DrumVoiceId
  path: string
}

export type DrumBufferKey = SynthDrumKey | SampleDrumKey

/** The subset of a DrumVoice that feeds the synthesized render. */
export interface SynthVoiceParams {
  model: string
  tune: number
  decay: number
  tone: number
  drive: number
}

/**
 * Key for the buffer a pad should be playing right now. When the pad has a
 * sample whose decoded audio is registered, that is the key; otherwise — sample
 * missing, still loading, or failed to decode — it falls back to the
 * synthesized key built from the voice's model and clamped sound parameters.
 *
 * `sampleReady` is the single decision point for the synth fallback: callers
 * pass whether decoded audio for the path is currently held, so "loading",
 * "failed" and "missing" all look the same here and all play synthesis.
 */
export function drumBufferKey(
  id: DrumVoiceId,
  voice: SynthVoiceParams,
  sampleRate: number,
  samplePath: string | null,
  sampleReady: boolean
): DrumBufferKey {
  if (samplePath !== null && sampleReady) {
    return { kind: 'sample', id, path: samplePath }
  }
  const available = DRUM_MODELS[id] as readonly string[]
  const model = available.includes(voice.model) ? voice.model : available[0]
  return {
    kind: 'synth',
    id,
    model,
    tune: clamp(voice.tune, -24, 24),
    decay: clamp(voice.decay, 0.1, 4),
    tone: clamp(voice.tone, 0, 1),
    drive: clamp(voice.drive, 0, 1),
    sampleRate: clamp(sampleRate, 8000, 192000)
  }
}

/** Stable string form of a key, used as a Map key and for readable test output. */
export function drumKeyString(key: DrumBufferKey): string {
  if (key.kind === 'sample') return `sample:${key.id}:${key.path}`
  return [
    'synth',
    key.id,
    key.model,
    key.tune,
    key.decay,
    key.tone,
    key.drive,
    key.sampleRate
  ].join(':')
}

/**
 * One-entry buffer cache per drum voice. A voice only ever has one audible
 * buffer, so a single slot is enough: an unchanged key hands back the exact
 * same buffer object (the source nodes keep sharing it), and a changed key
 * replaces the slot atomically — there is no moment where an old buffer can be
 * read for a new setting, and no map that grows without bound while a knob
 * sweeps.
 */
export class VoiceBufferCache<TBuffer> {
  private key: DrumBufferKey | null = null
  private buffer: TBuffer | null = null
  private hits = 0
  private misses = 0

  /**
   * Resolve the buffer for `key`, reusing the cached one when the key matches
   * (without calling `render`) or building a fresh one otherwise. `render`
   * runs only on a miss, which is what makes "same params = no re-render"
   * observable in tests by spying on it.
   */
  resolve(key: DrumBufferKey, render: (key: DrumBufferKey) => TBuffer): TBuffer {
    if (this.buffer !== null && this.key !== null && drumKeyString(this.key) === drumKeyString(key)) {
      this.hits += 1
      return this.buffer
    }
    this.misses += 1
    const buffer = render(key)
    this.key = key
    this.buffer = buffer
    return buffer
  }

  /** Drop the cached buffer so the next resolve() renders/loads again. */
  invalidate(): void {
    this.key = null
    this.buffer = null
  }

  get currentKey(): DrumBufferKey | null {
    return this.key
  }

  get currentBuffer(): TBuffer | null {
    return this.buffer
  }

  get hitCount(): number {
    return this.hits
  }

  get missCount(): number {
    return this.misses
  }
}

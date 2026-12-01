// @vitest-environment happy-dom
import type { Track } from '@vue-player/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HLS_A, HLS_B, mountPlayer, MP4, stubTrackElement } from '../helpers'
import { type HlsMockInstance, hlsMockModule } from '../mocks/hls'

vi.mock('hls.js', () => ({
  ...hlsMockModule,
  default: hlsMockModule.Hls,
}))

const { Hls } = hlsMockModule

type Harness = Awaited<ReturnType<typeof mountPlayer>>

const TRACKS_A: Track[] = [
  { src: '/a/en.vtt', label: 'English', language: 'en', default: true },
  { src: '/a/ru.vtt', label: 'Русский', language: 'ru' },
]

const TRACKS_B: Track[] = [
  { src: '/b/en.vtt', label: 'English', language: 'en' },
  { src: '/b/fr.vtt', label: 'Français', language: 'fr', default: true },
]

const TRACKS_C: Track[] = [{ src: '/c/de.vtt', label: 'Deutsch', language: 'de' }]

function addTrackElements(video: HTMLVideoElement, tracks: Track[]) {
  return tracks.map((track) => stubTrackElement(video, track))
}

function setLevels(instance: HlsMockInstance) {
  instance.levels = [{ height: 720, bitrate: 2_500_000 }]
}

function manifest(instance: HlsMockInstance) {
  instance.emit(Hls.Events.MANIFEST_PARSED, { levels: instance.levels })
}

describe('usePlayer — subtitle track convergence across source switches', () => {
  let harness: Harness

  beforeEach(() => {
    Hls.reset()
  })

  afterEach(() => {
    harness?.unmount()
    document.body.innerHTML = ''
  })

  it('selects the default track on first load and enables only that TextTrack', async () => {
    harness = await mountPlayer(TRACKS_A)
    addTrackElements(harness.video, TRACKS_A)

    await harness.loadSource(HLS_A)
    const instance = Hls.last()
    setLevels(instance)
    manifest(instance)
    harness.emit('canplay')

    expect(harness.state.currentTrack).toMatchObject({ language: 'en', label: 'English' })
    const modes = Array.from(harness.video.querySelectorAll('track')).map((el) => el.track.mode)
    expect(modes).toEqual(['hidden', 'disabled'])
  })

  it('keeps the current track on switch when it still exists in the new tracks', async () => {
    harness = await mountPlayer(TRACKS_A)
    addTrackElements(harness.video, TRACKS_A)

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first)
    manifest(first)
    harness.emit('canplay')

    // User explicitly picks Russian on stream A.
    harness.controls.setTrack(TRACKS_A[1])
    expect(harness.state.currentTrack).toMatchObject({ language: 'ru' })

    // Switch to stream B, which still has English but not Russian.
    harness.tracksRef.value = [...TRACKS_B]
    harness.video.innerHTML = ''
    const elsB = addTrackElements(harness.video, TRACKS_B)

    await harness.loadSource(HLS_B)
    const second = Hls.last()
    setLevels(second)
    manifest(second)
    harness.emit('canplay')

    // Russian is gone → fall back to the new default (Français), not a stale track.
    expect(harness.state.currentTrack).toMatchObject({ language: 'fr', label: 'Français' })
    expect(elsB.map((el) => el.track.mode)).toEqual(['disabled', 'hidden'])
  })

  it('preserves the selected track across a switch when the new source contains it', async () => {
    harness = await mountPlayer(TRACKS_A)
    addTrackElements(harness.video, TRACKS_A)

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first)
    manifest(first)
    harness.emit('canplay')

    harness.controls.setTrack(TRACKS_A[0]) // English

    harness.tracksRef.value = [...TRACKS_B]
    harness.video.innerHTML = ''
    const elsB = addTrackElements(harness.video, TRACKS_B)

    await harness.loadSource(HLS_B)
    const second = Hls.last()
    setLevels(second)
    manifest(second)
    harness.emit('canplay')

    expect(harness.state.currentTrack).toMatchObject({ language: 'en', label: 'English' })
    expect(elsB.map((el) => el.track.mode)).toEqual(['hidden', 'disabled'])
  })

  it('remembers an explicit Off choice and stays off after switching', async () => {
    harness = await mountPlayer(TRACKS_A)
    addTrackElements(harness.video, TRACKS_A)

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first)
    manifest(first)
    harness.emit('canplay')

    harness.controls.setTrack(null)
    expect(harness.state.currentTrack).toBeNull()

    harness.tracksRef.value = [...TRACKS_B]
    harness.video.innerHTML = ''
    const elsB = addTrackElements(harness.video, TRACKS_B)

    await harness.loadSource(HLS_B)
    const second = Hls.last()
    setLevels(second)
    manifest(second)
    harness.emit('canplay')

    expect(harness.state.currentTrack).toBeNull()
    expect(elsB.every((el) => el.track.mode === 'disabled')).toBe(true)
  })

  it('falls back to default, then Off, when neither the track nor a default exists', async () => {
    harness = await mountPlayer(TRACKS_A)
    addTrackElements(harness.video, TRACKS_A)

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first)
    manifest(first)
    harness.emit('canplay')
    harness.controls.setTrack(TRACKS_A[1]) // Russian

    harness.tracksRef.value = [...TRACKS_C]
    harness.video.innerHTML = ''
    const elsC = addTrackElements(harness.video, TRACKS_C)

    await harness.loadSource(MP4)
    harness.emit('canplay')

    // Russian missing and TRACKS_C declares no default → Off, with no Hls instance created.
    expect(Hls.instances).toHaveLength(1)
    expect(harness.state.currentTrack).toBeNull()
    expect(elsC[0].track.mode).toBe('disabled')
  })

  it('re-applies track modes after every switch because video.load() resets them', async () => {
    harness = await mountPlayer(TRACKS_A)
    const elsA = addTrackElements(harness.video, TRACKS_A)

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first)
    manifest(first)
    harness.emit('canplay')
    harness.controls.setTrack(TRACKS_A[0])
    expect(elsA[0].track.mode).toBe('hidden')

    // Simulate the browser reset performed by video.load() during the switch.
    elsA.forEach((el) => (el.track.mode = 'disabled'))

    await harness.loadSource(HLS_B)
    const second = Hls.last()
    setLevels(second)
    manifest(second)
    harness.emit('canplay')

    expect(elsA[0].track.mode).toBe('hidden')
    expect(elsA[1].track.mode).toBe('disabled')
  })
})

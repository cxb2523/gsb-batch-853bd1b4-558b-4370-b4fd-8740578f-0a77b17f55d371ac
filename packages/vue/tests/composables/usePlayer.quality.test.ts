// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HLS_A, HLS_B, LEVELS_A, LEVELS_B, LEVELS_C_NO_1080, mountPlayer, MP4 } from '../helpers'
import { type HlsMockInstance, hlsMockModule } from '../mocks/hls'

vi.mock('hls.js', () => ({
  ...hlsMockModule,
  default: hlsMockModule.Hls,
}))

const { Hls } = hlsMockModule

function setLevels(instance: HlsMockInstance, levels: typeof LEVELS_A) {
  instance.levels = levels.map((level) => ({ ...level }))
}

function manifest(instance: HlsMockInstance) {
  instance.emit(Hls.Events.MANIFEST_PARSED, { levels: instance.levels })
}

type Harness = Awaited<ReturnType<typeof mountPlayer>>

describe('usePlayer — quality convergence across source switches', () => {
  let harness: Harness

  beforeEach(() => {
    Hls.reset()
  })

  afterEach(() => {
    harness?.unmount()
    document.body.innerHTML = ''
  })

  it('clears qualities immediately when a switch starts, before the new manifest parses', async () => {
    harness = await mountPlayer()

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first, LEVELS_A)
    manifest(first)

    expect(harness.state.availableQualities.map((q) => q.value)).toEqual([1080, 720, 480])
    expect(harness.state.currentQuality).toBe('auto')

    const switching = harness.loadSource(HLS_B)
    // Synchronous slice of the switch: old state must already be gone.
    expect(harness.state.availableQualities).toEqual([])
    expect(harness.state.currentQuality).toBe('auto')
    expect(first.destroyed).toBe(true)

    await switching
    expect(Hls.last()).not.toBe(first)
  })

  it('restores a manually selected quality on the next stream when the height exists', async () => {
    harness = await mountPlayer()

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first, LEVELS_A)
    manifest(first)

    harness.controls.setQuality(720)
    expect(first.nextLevel).toBe(LEVELS_A.findIndex((l) => l.height === 720))
    expect(harness.state.currentQuality).toBe(720)

    await harness.loadSource(HLS_B)
    const second = Hls.last()
    setLevels(second, LEVELS_B)
    manifest(second)

    expect(harness.state.availableQualities.map((q) => q.value)).toEqual([1080, 720, 360])
    // Same height available → preference restored and applied to hls.js.
    expect(harness.state.currentQuality).toBe(720)
    expect(second.nextLevel).toBe(LEVELS_B.findIndex((l) => l.height === 720))
  })

  it('falls back to Auto, and reflects it in the menu, when the new stream lacks the chosen height', async () => {
    harness = await mountPlayer()

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first, LEVELS_A)
    manifest(first)
    harness.controls.setQuality(1080)

    await harness.loadSource(HLS_B)
    const second = Hls.last()
    setLevels(second, LEVELS_C_NO_1080)
    manifest(second)

    expect(harness.state.availableQualities.map((q) => q.value)).toEqual([720, 480])
    expect(harness.state.currentQuality).toBe('auto')
    expect(second.nextLevel).toBe(-1)
  })

  it('auto re-selection clears the manual preference, so later streams stay Auto', async () => {
    harness = await mountPlayer()

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first, LEVELS_A)
    manifest(first)

    harness.controls.setQuality(720)
    harness.controls.setQuality('auto')
    expect(first.currentLevel).toBe(-1)

    await harness.loadSource(HLS_B)
    const second = Hls.last()
    setLevels(second, LEVELS_B)
    manifest(second)

    expect(harness.state.currentQuality).toBe('auto')
    expect(second.nextLevel).toBe(-1)
  })

  it('hides the quality menu for a non-HLS source and does not create an Hls instance', async () => {
    harness = await mountPlayer()

    await harness.loadSource(MP4)
    expect(Hls.instances).toHaveLength(0)
    expect(harness.state.availableQualities).toEqual([])
    expect(harness.state.currentQuality).toBe('auto')
    // VpSettingsButton renders the Quality row only when levels exist.
    expect(harness.video.getAttribute('src')).toBe(MP4)
  })

  it('keeps an empty quality menu while switching HLS → mp4 → HLS', async () => {
    harness = await mountPlayer()

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first, LEVELS_A)
    manifest(first)
    harness.controls.setQuality(720)

    await harness.loadSource(MP4)
    expect(first.destroyed).toBe(true)
    expect(harness.state.availableQualities).toEqual([])
    expect(harness.state.currentQuality).toBe('auto')

    await harness.loadSource(HLS_B)
    const third = Hls.last()
    setLevels(third, LEVELS_B)
    manifest(third)
    // Manual preference from the first HLS session survives the mp4 detour.
    expect(harness.state.currentQuality).toBe(720)
  })

  it('ignores a late MANIFEST_PARSED event from the destroyed previous instance', async () => {
    harness = await mountPlayer()

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first, LEVELS_A)
    manifest(first)

    await harness.loadSource(HLS_B)
    const second = Hls.last()
    expect(second).not.toBe(first)

    // The old instance resolves its manifest only after the switch completed.
    setLevels(first, LEVELS_A)
    manifest(first)

    expect(harness.state.availableQualities).toEqual([])
    expect(harness.state.currentQuality).toBe('auto')

    setLevels(second, LEVELS_B)
    manifest(second)
    expect(harness.state.availableQualities.map((q) => q.value)).toEqual([1080, 720, 360])
  })

  it('ignores a fatal ERROR event from the destroyed previous instance', async () => {
    harness = await mountPlayer()

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first, LEVELS_A)
    manifest(first)

    await harness.loadSource(HLS_B)

    first.emit(Hls.Events.ERROR, { fatal: true, response: { code: 404 } })
    expect(harness.state.error).toBeNull()
    expect(harness.state.isLoading).toBe(true)

    const second = Hls.last()
    second.emit(Hls.Events.ERROR, { fatal: true, response: { code: 404 } })
    expect(harness.state.error).toMatchObject({ code: 404, type: 'network' })
    expect(harness.state.isLoading).toBe(false)
  })

  it('confirms a manual level once LEVEL_SWITCHED reports the applied height', async () => {
    harness = await mountPlayer()

    await harness.loadSource(HLS_A)
    const first = Hls.last()
    setLevels(first, LEVELS_A)
    manifest(first)

    harness.controls.setQuality(480)
    first.emit(Hls.Events.LEVEL_SWITCHED, { level: LEVELS_A.findIndex((l) => l.height === 480) })
    expect(harness.state.currentQuality).toBe(480)
  })

  it('destroys the Hls instance on unmount', async () => {
    harness = await mountPlayer()
    await harness.loadSource(HLS_A)
    const instance = Hls.last()

    harness.unmount()
    expect(instance.destroyed).toBe(true)
    document.body.innerHTML = ''
  })
})

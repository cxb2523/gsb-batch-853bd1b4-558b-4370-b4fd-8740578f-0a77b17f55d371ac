// @vitest-environment happy-dom
import type { Track } from '@vue-player/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import VideoPlayer from '../../src/components/VideoPlayer/VideoPlayer.vue'
import { HLS_A, HLS_B, LEVELS_A, LEVELS_B, MP4 } from '../helpers'
import { hlsMockModule } from '../mocks/hls'

vi.mock('hls.js', () => ({
  ...hlsMockModule,
  default: hlsMockModule.Hls,
}))

const { Hls } = hlsMockModule

const TRACKS: Track[] = [{ src: '/en.vtt', label: 'English', language: 'en', default: true }]

const flush = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

// Apps created per test; unmounted in afterEach so their document-level click
// listeners (settings/subtitles menus) never leak into subsequent tests.
const mountedApps = new Set<{ unmount: () => void }>()

function mountWithSwitchableSrc(initialSrc: string) {
  const src = ref(initialSrc)
  const Wrapper = defineComponent({
    setup: () => () => h(VideoPlayer, { src: src.value, tracks: TRACKS }),
  })
  const container = document.createElement('div')
  document.body.append(container)
  const app = createApp(Wrapper)
  app.mount(container)
  mountedApps.add(app)
  return {
    container,
    video: container.querySelector('video') as HTMLVideoElement,
    setSrc: async (next: string) => {
      src.value = next
      await nextTick()
      await flush()
    },
    unmount: () => {
      app.unmount()
      mountedApps.delete(app)
    },
  }
}

async function emitManifest(container: HTMLElement, levels: typeof LEVELS_A) {
  const instance = Hls.last()
  instance.levels = levels.map((level) => ({ ...level }))
  instance.emit(Hls.Events.MANIFEST_PARSED, { levels: instance.levels })
  container.querySelector('video')?.dispatchEvent(new Event('canplay'))
  await nextTick()
  return instance
}

async function waitFor<T>(fn: () => T | null | undefined, timeout = 2000): Promise<T> {
  const deadline = Date.now() + timeout
  let last: T | null | undefined
  // Date.now is available in vitest (the workflow restriction doesn't apply here).
  for (;;) {
    last = fn()
    if (last) return last
    if (Date.now() > deadline) {
      throw new Error('waitFor timed out')
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
}

// Non-bubbling click: Vue's @click fires on the target while the event never
// reaches the menu's document-level outside-click handler, so menu open/close
// is deterministic regardless of other listeners on the document.
async function stoppedClick(el: Element) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: false, cancelable: true }))
  await nextTick()
}

async function openSettings(container: HTMLElement) {
  const button = await waitFor(() => container.querySelector('[aria-label="Settings"]'))
  await stoppedClick(button)
  await waitFor(() => document.body.querySelector('.vp-settings-menu'))
}

function menuRowLabels() {
  return Array.from(document.body.querySelectorAll('.vp-settings-row-label')).map(
    (el) => el.textContent,
  )
}

async function openQualityPanel() {
  const row = await waitFor(() =>
    Array.from(document.body.querySelectorAll('.vp-settings-row')).find((el) =>
      el.textContent?.includes('Quality'),
    ),
  )
  await stoppedClick(row)
  await waitFor(() =>
    Array.from(document.body.querySelectorAll('.vp-quality-label')).find(
      (el) => el.textContent === 'Auto',
    ),
  )
}

async function pickQualityOption(label: string) {
  const option = await waitFor(() =>
    Array.from(document.body.querySelectorAll('.vp-quality-label'))
      .find((el) => el.textContent === label)
      ?.closest('button'),
  )
  await stoppedClick(option)
}

describe('videoPlayer — rendered menu and subtitle overlay convergence', () => {
  beforeEach(() => {
    Hls.reset()
  })

  afterEach(() => {
    mountedApps.forEach((app) => app.unmount())
    mountedApps.clear()
    document.body.innerHTML = ''
  })

  it('shows the Quality row for HLS and removes it after switching to mp4', async () => {
    const mounted = mountWithSwitchableSrc(HLS_A)
    await flush()
    await emitManifest(mounted.container, LEVELS_A)

    await openSettings(mounted.container)
    expect(menuRowLabels()).toContain('Quality')

    // HLS → mp4: qualities are cleared on switch start, so the row vanishes.
    await mounted.setSrc(MP4)
    expect(Hls.instances.at(-1)?.destroyed).toBe(true)
    await openSettings(mounted.container)
    expect(menuRowLabels()).not.toContain('Quality')
    expect(Hls.instances).toHaveLength(1) // no new Hls instance for the mp4 source

    // mp4 → HLS: the row comes back once the new manifest parses.
    await mounted.setSrc(HLS_B)
    expect(menuRowLabels()).not.toContain('Quality') // still empty mid-switch
    await emitManifest(mounted.container, LEVELS_B)
    await openSettings(mounted.container)
    expect(menuRowLabels()).toContain('Quality')

    mounted.unmount()
  })

  it('marks Auto as the selected quality in the menu after a switch with no matching level', async () => {
    const mounted = mountWithSwitchableSrc(HLS_A)
    await flush()
    const first = await emitManifest(mounted.container, LEVELS_A)

    // Manually pick 1080p via the settings menu.
    await openSettings(mounted.container)
    await openQualityPanel()
    await pickQualityOption('1080p')
    expect(first.nextLevel).toBe(0)

    // New stream has no 1080p level → honest Auto fallback, rendered as selected.
    await mounted.setSrc(HLS_B)
    const second = await emitManifest(
      mounted.container,
      LEVELS_B.filter((l) => l.height !== 1080),
    )
    expect(second.nextLevel).toBe(-1)

    await openSettings(mounted.container)
    await openQualityPanel()
    const autoButton = (await waitFor(() =>
      Array.from(document.body.querySelectorAll('.vp-quality-option')).find((el) =>
        el.textContent?.includes('Auto'),
      ),
    )) as HTMLElement
    expect(autoButton.classList.contains('vp-active')).toBe(true)

    mounted.unmount()
  })

  it('clears the custom subtitle overlay immediately when the src prop changes', async () => {
    const mounted = mountWithSwitchableSrc(HLS_A)
    await flush()
    await emitManifest(mounted.container, LEVELS_A)

    // Simulate a cue rendered by the custom overlay for the first stream.
    const trackEl = mounted.container.querySelector('track') as HTMLTrackElement
    Object.defineProperty(trackEl, 'track', {
      configurable: true,
      value: {
        language: 'en',
        label: 'English',
        mode: 'hidden',
        activeCues: [{ text: 'Hello from stream A' }],
      },
    })
    mounted.video.dispatchEvent(new Event('timeupdate'))
    await nextTick()
    expect(mounted.container.textContent).toContain('Hello from stream A')

    // The src watcher must drop stale cues before the new stream starts.
    await mounted.setSrc(HLS_B)
    expect(mounted.container.textContent).not.toContain('Hello from stream A')
    expect(mounted.container.querySelector('.vp-subtitles')).toBeNull()

    mounted.unmount()
  })
})

import type { Track } from '@vue-player/core'
import type { Ref } from 'vue'
import { defineComponent, h, ref } from 'vue'
import { usePlayer } from '../src/composables/usePlayer'

export interface TextTrackStub {
  language: string
  label: string
  mode: TextTrackMode
}

export interface TrackElementStub {
  track: TextTrackStub
}

/**
 * happy-dom does not implement HTMLTrackElement.track mode transitions, so the
 * harness installs a minimal TextTrack double on every <track> element.
 */
export function stubTrackElement(
  video: HTMLVideoElement,
  spec: Pick<Track, 'language' | 'label'>,
): TrackElementStub {
  const el = document.createElement('track') as HTMLTrackElement & {
    track?: TextTrackStub
  }
  el.setAttribute('srclang', spec.language)
  el.setAttribute('label', spec.label)
  const textTrack: TextTrackStub = {
    language: spec.language,
    label: spec.label,
    mode: 'disabled',
  }
  Object.defineProperty(el, 'track', {
    configurable: true,
    get: () => textTrack,
  })
  video.append(el)
  return { track: textTrack }
}

export interface PlayerHarness {
  video: HTMLVideoElement
  videoRef: Ref<HTMLVideoElement | null>
  state: ReturnType<typeof usePlayer>['state']
  controls: ReturnType<typeof usePlayer>['controls']
  loadSource: (src: string) => Promise<void>
  tracksRef: Ref<Track[]>
  emit: (event: string, init?: EventInit) => void
  unmount: () => void
  app: ReturnType<typeof mountPlayer>['app']
}

/**
 * Mounts a headless component so usePlayer's lifecycle hooks run, mirroring how
 * VideoPlayer.vue consumes the composable.
 */
export function mountPlayer(initialTracks: Track[] = []) {
  const videoRef = ref<HTMLVideoElement | null>(null)
  const tracksRef = ref<Track[]>([...initialTracks])

  const Holder = defineComponent({
    setup() {
      const player = usePlayer(videoRef, tracksRef)
      return { player }
    },
    render() {
      return h('video', { ref: videoRef })
    },
  })

  const container = document.createElement('div')
  document.body.append(container)

  // Mount manually with the runtime to avoid a @vue/test-utils dependency.
  return import('vue').then(({ createApp }) => {
    const app = createApp(Holder)
    const vm = app.mount(container)
    const video = container.querySelector('video') as HTMLVideoElement
    const { player } = vm as unknown as { player: ReturnType<typeof usePlayer> }

    const flush = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

    return {
      app,
      video,
      videoRef,
      tracksRef,
      state: player.state,
      controls: player.controls,
      loadSource: async (src: string) => {
        const p = player.loadSource(src)
        await flush() // let the dynamic hls.js import resolve
        await p
      },
      emit: (event: string) => video.dispatchEvent(new Event(event)),
      unmount: () => app.unmount(),
      flush,
    }
  })
}

export const HLS_A = 'https://example.test/stream-a/index.m3u8'
export const HLS_B = 'https://example.test/stream-b/index.m3u8'
export const MP4 = 'https://example.test/movie.mp4'

export const LEVELS_A = [
  { height: 1080, bitrate: 5_000_000 },
  { height: 720, bitrate: 2_500_000 },
  { height: 480, bitrate: 1_200_000 },
]

export const LEVELS_B = [
  { height: 1080, bitrate: 4_800_000 },
  { height: 720, bitrate: 2_400_000 },
  { height: 360, bitrate: 800_000 },
]

export const LEVELS_C_NO_1080 = [
  { height: 720, bitrate: 2_400_000 },
  { height: 480, bitrate: 1_100_000 },
]

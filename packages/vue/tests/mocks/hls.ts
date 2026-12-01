/**
 * Controllable hls.js double for source-switching tests.
 *
 * The real hls.js is loaded dynamically (`await import('hls.js')`) inside
 * usePlayer. Test files opt into this double with `vi.mock('hls.js')` and
 * drive the player through the exported registry: grab the active instance,
 * emit MANIFEST_PARSED / LEVEL_SWITCHED / ERROR and assert level changes.
 */

export interface MockLevel {
  height: number
  bitrate: number
}

export interface MockHlsInstance {
  levels: MockLevel[]
  currentLevel: number
  nextLevel: number
  destroyed: boolean
  attached: HTMLVideoElement | null
  loadedSrc: string | null
  loadSource: (src: string) => void
  attachMedia: (video: HTMLVideoElement) => void
  destroy: () => void
  on: (event: string, handler: (...args: any[]) => void) => void
  emit: (event: string, data?: unknown) => void
}

export interface HlsMock {
  Hls: {
    isSupported: () => boolean
    Events: Record<string, string>
    instances: MockHlsInstance[]
    last: () => MockHlsInstance
    reset: () => void
  }
  default: unknown
}

const Events = {
  MANIFEST_PARSED: 'hlsManifestParsed',
  LEVEL_SWITCHED: 'hlsLevelSwitched',
  ERROR: 'hlsError',
}

function createHlsMock() {
  const Hls = class {
    static Events = Events
    static instances: MockHlsInstance[] = []
    static isSupported() {
      return true
    }

    static reset() {
      Hls.instances = []
    }

    static last() {
      const instance = Hls.instances[Hls.instances.length - 1]
      if (!instance) throw new Error('No Hls instance has been created')
      return instance
    }

    levels: MockLevel[] = []
    currentLevel = -1
    nextLevel = -1
    destroyed = false
    attached: HTMLVideoElement | null = null
    loadedSrc: string | null = null
    private handlers = new Map<string, Array<(...args: any[]) => void>>()

    constructor(config?: unknown) {
      this.config = config
      Hls.instances.push(this as unknown as MockHlsInstance)
    }

    private config?: unknown

    on(event: string, handler: (...args: any[]) => void) {
      const list = this.handlers.get(event) ?? []
      list.push(handler)
      this.handlers.set(event, list)
    }

    emit(event: string, data: unknown = {}) {
      ;(this.handlers.get(event) ?? []).forEach((handler) => handler(event, data))
    }

    loadSource(src: string) {
      this.loadedSrc = src
    }

    attachMedia(video: HTMLVideoElement) {
      this.attached = video
    }

    destroy() {
      this.destroyed = true
    }
  }

  const mock: HlsMock = { Hls: Hls as unknown as HlsMock['Hls'], default: Hls }
  return mock
}

export const hlsMockModule = createHlsMock()
export type { MockHlsInstance as HlsMockInstance }

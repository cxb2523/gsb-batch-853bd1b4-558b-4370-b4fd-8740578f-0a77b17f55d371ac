// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { assetImage, releaseAssetImage } from '../src/shapes.js'
import { Store } from '../src/store.js'
import { Editor } from '../src/editor.js'

// A controllable stand-in for Image: jsdom never decodes, so the test drives
// onload/onerror by hand and can assert exactly how many decodes were started.
class FakeImage {
  constructor() {
    FakeImage.created.push(this)
    this.onload = null
    this.onerror = null
    this._src = ''
    this.complete = false
  }
  set src(v) { this._src = v }
  get src() { return this._src }
  load() { this.complete = true; this.onload?.(new Event('load')) }
  fail() { this.onerror?.(new Event('error')) }
}
FakeImage.created = []

const assetStore = (id = 'a1', src = 'data:image/png;base64,AAA') => {
  const store = new Store()
  store.put({ id, typeName: 'asset', src, w: 4, h: 3 })
  return store
}

beforeEach(() => {
  FakeImage.created = []
  vi.stubGlobal('Image', FakeImage)
})
afterEach(() => {
  vi.unstubAllGlobals()
  releaseAssetImage('a1')
  releaseAssetImage('a2')
})

describe('assetImage', () => {
  it('is null while loading, then returns the decoded image', () => {
    const store = assetStore()
    expect(assetImage(store, 'a1')).toBeNull()
    const img = FakeImage.created[0]
    expect(img.src).toBe('data:image/png;base64,AAA')
    img.load()
    expect(assetImage(store, 'a1')).toBe(img)
    // ready images need no further decode
    expect(FakeImage.created).toHaveLength(1)
  })

  it('shares one Image across concurrent requests and fires every callback', () => {
    const store = assetStore()
    const a = vi.fn()
    const b = vi.fn()
    const c = vi.fn()
    expect(assetImage(store, 'a1', a)).toBeNull()
    expect(assetImage(store, 'a1', b)).toBeNull()
    expect(assetImage(store, 'a1', c)).toBeNull()
    expect(FakeImage.created).toHaveLength(1)
    FakeImage.created[0].load()
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    expect(c).toHaveBeenCalledTimes(1)
    for (const fn of [a, b, c]) expect(fn).toHaveBeenCalledWith(true)
  })

  it('notifies every waiter when the load fails', () => {
    const store = assetStore()
    const a = vi.fn()
    const b = vi.fn()
    assetImage(store, 'a1', a)
    assetImage(store, 'a1', b)
    FakeImage.created[0].fail()
    expect(a).toHaveBeenCalledWith(false)
    expect(b).toHaveBeenCalledWith(false)
  })

  it('retries on the next draw after a failure instead of caching the error', () => {
    const store = assetStore()
    assetImage(store, 'a1')
    FakeImage.created[0].fail()
    // the failed decode is not returned as ready
    expect(assetImage(store, 'a1')).toBeNull()
    expect(FakeImage.created).toHaveLength(2)
    FakeImage.created[1].load()
    expect(assetImage(store, 'a1')).toBe(FakeImage.created[1])
  })

  it('reloads after its cache is released', () => {
    const store = assetStore()
    assetImage(store, 'a1')
    FakeImage.created[0].load()
    const first = FakeImage.created[0]
    expect(assetImage(store, 'a1')).toBe(first)

    expect(releaseAssetImage('a1')).toBe(true)
    expect(releaseAssetImage('a1')).toBe(false) // already gone

    expect(assetImage(store, 'a1')).toBeNull()
    expect(FakeImage.created).toHaveLength(2)
    FakeImage.created[1].load()
    expect(assetImage(store, 'a1')).toBe(FakeImage.created[1])
  })

  it('invalidates the decode when the same asset id points at a new src', () => {
    const store = assetStore()
    assetImage(store, 'a1')
    FakeImage.created[0].load()
    const first = FakeImage.created[0]
    expect(assetImage(store, 'a1')).toBe(first)

    store.put({ id: 'a1', typeName: 'asset', src: 'data:image/png;base64,BBB', w: 4, h: 3 })
    expect(assetImage(store, 'a1')).toBeNull() // stale decode dropped, reload started
    expect(FakeImage.created).toHaveLength(2)
    expect(FakeImage.created[1].src).toBe('data:image/png;base64,BBB')
    FakeImage.created[1].load()
    expect(assetImage(store, 'a1')).toBe(FakeImage.created[1])
  })

  it('drops a cached decode once its asset record is gone', () => {
    const store = assetStore()
    assetImage(store, 'a1')
    FakeImage.created[0].load()
    store.remove(['a1'])
    expect(assetImage(store, 'a1')).toBeNull()
    // a re-added asset with the same id loads afresh
    store.put({ id: 'a1', typeName: 'asset', src: 'data:image/png;base64,AAA', w: 4, h: 3 })
    assetImage(store, 'a1')
    expect(FakeImage.created).toHaveLength(2)
  })
})

describe('editor asset lifecycle', () => {
  const imgShape = (id, assetId) => ({
    id, typeName: 'shape', type: 'image', x: 0, y: 0, rot: 0, z: 1,
    props: { w: 40, h: 30, assetId },
  })

  it('deleting the image shape frees its asset decode', () => {
    const store = assetStore()
    const editor = new Editor({ container: document.createElement('div'), store })
    try {
      store.put(imgShape('s1', 'a1'))
      assetImage(store, 'a1')
      FakeImage.created[0].load()
      expect(assetImage(store, 'a1')).toBe(FakeImage.created[0])

      editor.setSelection(['s1'])
      editor.deleteSelection()
      // the asset record remains, but nothing draws it — the decode is freed
      expect(assetImage(store, 'a1')).toBeNull()
      expect(FakeImage.created).toHaveLength(2)
    } finally { editor.destroy() }
  })

  it('keeps the decode while another image shape still uses the asset', () => {
    const store = assetStore()
    const editor = new Editor({ container: document.createElement('div'), store })
    try {
      store.put(imgShape('s1', 'a1'))
      store.put(imgShape('s2', 'a1'))
      assetImage(store, 'a1')
      FakeImage.created[0].load()

      editor.setSelection(['s1'])
      editor.deleteSelection()
      expect(assetImage(store, 'a1')).toBe(FakeImage.created[0])
      expect(FakeImage.created).toHaveLength(1)
    } finally { editor.destroy() }
  })

  it('editing an asset to a new src drops the old decode', () => {
    const store = assetStore()
    const editor = new Editor({ container: document.createElement('div'), store })
    try {
      store.put(imgShape('s1', 'a1'))
      assetImage(store, 'a1')
      FakeImage.created[0].load()

      store.update('a1', { src: 'data:image/png;base64,CCC' })
      expect(assetImage(store, 'a1')).toBeNull()
      expect(FakeImage.created).toHaveLength(2)
      expect(FakeImage.created[1].src).toBe('data:image/png;base64,CCC')
    } finally { editor.destroy() }
  })

  it('releaseAsset is the public per-id entry point', () => {
    const store = assetStore()
    const editor = new Editor({ container: document.createElement('div'), store })
    try {
      assetImage(store, 'a1')
      FakeImage.created[0].load()
      editor.releaseAsset('a1')
      expect(assetImage(store, 'a1')).toBeNull()
      expect(FakeImage.created).toHaveLength(2)
    } finally { editor.destroy() }
  })
})

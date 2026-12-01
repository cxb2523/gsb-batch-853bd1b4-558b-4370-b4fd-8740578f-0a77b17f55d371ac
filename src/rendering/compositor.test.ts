import { afterEach, describe, expect, it, vi } from 'vitest'
import { Compositor } from './compositor'

class TestOffscreenCanvas {
  width: number
  height: number
  readonly ctx = {
    clearRect: vi.fn(),
    setTransform: vi.fn(),
  }

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
  }

  getContext(): CanvasRenderingContext2D {
    return this.ctx as unknown as CanvasRenderingContext2D
  }
}

function screenContext(): CanvasRenderingContext2D {
  return {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
  } as unknown as CanvasRenderingContext2D
}

afterEach(() => vi.unstubAllGlobals())

describe('Partial repaint boundaries', () => {
  it.each([1, 1.25, 1.5, 2, 3])('keeps damage alignment idempotent at DPR %s', dpr => {
    vi.stubGlobal('OffscreenCanvas', TestOffscreenCanvas)
    const canvas = document.createElement('canvas')
    ;(canvas as any).getContext = vi.fn(() => screenContext())
    const compositor = new Compositor(canvas)
    compositor.resize(100, 100, dpr)
    const aligned = compositor.getPaintRect({ x: 0.3, y: 2.1, width: 8.2, height: 6.3 })
    expect(aligned.x).toBeLessThanOrEqual(0.3)
    expect(aligned.y).toBeLessThanOrEqual(2.1)
    expect(aligned.x + aligned.width).toBeGreaterThanOrEqual(8.5)
    expect(aligned.y + aligned.height).toBeGreaterThanOrEqual(8.4 - 1e-10)
    expect(compositor.getPaintRect(aligned)).toEqual(aligned)
    compositor.clearLayer('main', aligned)
    expect(compositor.getContext('main').ctx.clearRect).toHaveBeenLastCalledWith(aligned.x, aligned.y, aligned.width, aligned.height)
  })

  it('clamps offscreen damage and skips empty rectangles', () => {
    vi.stubGlobal('OffscreenCanvas', TestOffscreenCanvas)
    const canvas = document.createElement('canvas')
    ;(canvas as any).getContext = vi.fn(() => screenContext())
    const compositor = new Compositor(canvas)
    compositor.resize(100, 80, 2)
    expect(compositor.getPaintRect({ x: -20, y: -10, width: 200, height: 100 }))
      .toEqual({ x: 0, y: 0, width: 100, height: 80 })
    expect(compositor.getPaintRect({ x: 0.2, y: 0.2, width: 0, height: 10 }).width).toBe(0)
  })


  it('clears the complete backing store and normalizes invalid damage', () => {
    vi.stubGlobal('OffscreenCanvas', TestOffscreenCanvas)
    const canvas = document.createElement('canvas')
    ;(canvas as any).getContext = vi.fn(() => screenContext())
    const compositor = new Compositor(canvas)
    compositor.resize(101, 81, 1.25)
    const full = compositor.getPaintRect()
    expect(full.width * 1.25).toBe(canvas.width)
    expect(full.height * 1.25).toBe(canvas.height)
    expect(compositor.getPaintRect({ x: NaN, y: 0, width: 10, height: 10 })).toEqual(full)
    compositor.clearLayer('main')
    expect(compositor.getContext('main').ctx.clearRect).toHaveBeenLastCalledWith(0, 0, full.width, full.height)
    compositor.composite()
    compositor.markDirtyRect('main', { x: -100, y: -100, width: 10, height: 10 })
    expect(compositor.isDirty('main')).toBe(false)
  })
})

interface SoftwareRect { x: number; y: number; width: number; height: number }

/** 极简软件 Canvas：单通道像素缓冲，只实现 Compositor 用到的 2D 操作子集 */
class SoftwareCanvas {
  width: number
  height: number
  readonly pixels: Uint8ClampedArray
  readonly ctx: SoftwareContext

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.pixels = new Uint8ClampedArray(width * height)
    this.ctx = new SoftwareContext(this)
  }

  getContext(): SoftwareContext {
    return this.ctx
  }
}

class SoftwareContext {
  fillStyle: unknown = 0
  private a = 1
  private d = 1
  private e = 0
  private f = 0
  private clipRegion: SoftwareRect | null = null
  private path: SoftwareRect | null = null
  private readonly stateStack: Array<Pick<this, 'a' | 'd' | 'e' | 'f'> & { clip: SoftwareRect | null }> = []

  constructor(private readonly canvas: SoftwareCanvas) {}

  setTransform(a: number, _b: number, _c: number, d: number, e: number, f: number): void {
    this.a = a; this.d = d; this.e = e; this.f = f
  }

  save(): void {
    this.stateStack.push({ a: this.a, d: this.d, e: this.e, f: this.f, clip: this.clipRegion })
  }

  restore(): void {
    const state = this.stateStack.pop()
    if (!state) return
    this.a = state.a; this.d = state.d; this.e = state.e; this.f = state.f
    this.clipRegion = state.clip
  }

  beginPath(): void { this.path = null }

  rect(x: number, y: number, width: number, height: number): void {
    this.path = this.toDevice(x, y, width, height)
  }

  clip(): void {
    if (!this.path) return
    this.clipRegion = this.clipRegion ? intersectRect(this.clipRegion, this.path) : this.path
  }

  clearRect(x: number, y: number, width: number, height: number): void {
    this.fill(x, y, width, height, 0)
  }

  fillRect(x: number, y: number, width: number, height: number): void {
    this.fill(x, y, width, height, Number(this.fillStyle))
  }

  drawImage(source: SoftwareCanvas, dx: number, dy: number): void {
    const ox = Math.round(dx * this.a + this.e)
    const oy = Math.round(dy * this.d + this.f)
    for (let sy = 0; sy < source.height; sy++) {
      for (let sx = 0; sx < source.width; sx++) {
        const value = source.pixels[sy * source.width + sx]!
        if (value === 0) continue  // 0 视为透明
        this.putPixel(ox + sx, oy + sy, value)
      }
    }
  }

  private toDevice(x: number, y: number, width: number, height: number): SoftwareRect {
    return {
      x: Math.round(x * this.a + this.e),
      y: Math.round(y * this.d + this.f),
      width: Math.round(width * this.a),
      height: Math.round(height * this.d),
    }
  }

  private fill(x: number, y: number, width: number, height: number, value: number): void {
    const r = this.toDevice(x, y, width, height)
    for (let py = r.y; py < r.y + r.height; py++) {
      for (let px = r.x; px < r.x + r.width; px++) {
        this.putPixel(px, py, value)
      }
    }
  }

  private putPixel(px: number, py: number, value: number): void {
    if (px < 0 || py < 0 || px >= this.canvas.width || py >= this.canvas.height) return
    const clip = this.clipRegion
    if (clip && (px < clip.x || py < clip.y || px >= clip.x + clip.width || py >= clip.y + clip.height)) return
    this.canvas.pixels[py * this.canvas.width + px] = value
  }
}

function intersectRect(a: SoftwareRect, b: SoftwareRect): SoftwareRect {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
}

describe('Fractional DPR repaint equivalence', () => {
  it.each([1.25, 1.5, 1.75])('produces identical pixels for partial and full repaints at DPR %s', dpr => {
    vi.stubGlobal('OffscreenCanvas', SoftwareCanvas)
    const logicalSize = 20
    const physicalSize = Math.round(logicalSize * dpr)
    const damage = { x: 3.3, y: 2.7, width: 8.2, height: 6.3 }

    const run = (mode: 'partial' | 'full'): Uint8ClampedArray => {
      const screen = new SoftwareCanvas(physicalSize, physicalSize)
      const compositor = new Compositor(screen as unknown as HTMLCanvasElement, dpr)
      const background = compositor.getContext('background').ctx as unknown as SoftwareContext
      background.fillStyle = 50
      background.fillRect(0, 0, logicalSize, logicalSize)
      const main = compositor.getContext('main').ctx as unknown as SoftwareContext
      main.fillStyle = 100
      main.fillRect(0, 0, logicalSize, logicalSize)
      compositor.composite()  // 初始全量合成

      // 只修改 main 层脏区内的内容
      const aligned = compositor.getPaintRect(damage)
      compositor.clearLayer('main', aligned)
      main.fillStyle = 200
      main.fillRect(aligned.x, aligned.y, aligned.width, aligned.height)

      if (mode === 'partial') compositor.markDirtyRect('main', damage)
      else compositor.markDirty('main')
      compositor.composite()
      return screen.pixels
    }

    const partial = run('partial')
    const full = run('full')
    expect([...partial]).toEqual([...full])
    //  sanity：脏区内是新像素，脏区外保留旧像素
    const at = (pixels: Uint8ClampedArray, x: number, y: number) => pixels[y * physicalSize + x]
    expect(at(partial, Math.round(5 * dpr), Math.round(5 * dpr))).toBe(200)
    expect(at(partial, 0, 0)).toBe(100)
  })
})

describe('Layer lifecycle', () => {
  function createCompositor(dpr = 1): { compositor: Compositor; canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    vi.stubGlobal('OffscreenCanvas', TestOffscreenCanvas)
    const canvas = document.createElement('canvas')
    const ctx = screenContext()
    ;(canvas as any).getContext = vi.fn(() => ctx)
    return { compositor: new Compositor(canvas, dpr), canvas, ctx }
  }

  it('rebuilds every registered layer at the new physical size and marks all layers dirty on resize', () => {
    const { compositor, canvas } = createCompositor()
    compositor.registerLayer('custom', 1)
    const orderBefore = compositor.getLayerOrder()
    expect(orderBefore[1]).toBe('custom')
    const oldCanvases = new Map(
      orderBefore.map(name => [name, (compositor as any).layers.get(name) as TestOffscreenCanvas]),
    )
    compositor.composite()  // 清空初始脏标记
    for (const name of orderBefore) expect(compositor.isDirty(name)).toBe(false)

    compositor.resize(640, 480, 2)

    expect(canvas.width).toBe(1280)
    expect(canvas.height).toBe(960)
    expect(compositor.getLayerOrder()).toEqual(orderBefore)  // 顺序与自定义层保留
    for (const name of orderBefore) {
      const layer = (compositor as any).layers.get(name) as TestOffscreenCanvas
      expect(layer.width).toBe(1280)
      expect(layer.height).toBe(960)
      expect(layer).not.toBe(oldCanvases.get(name))  // 旧尺寸画布被替换
      expect(compositor.isDirty(name)).toBe(true)  // 重置为全层脏
    }
  })

  it('does not implicitly resurrect an unregistered layer', () => {
    const { compositor, ctx } = createCompositor()
    compositor.unregisterLayer('main')
    expect(compositor.getLayerOrder()).not.toContain('main')

    compositor.clearLayer('main')
    compositor.getContext('main')
    compositor.markDirty('main')
    compositor.markDirtyRect('main', { x: 0, y: 0, width: 10, height: 10 })

    expect(compositor.getLayerOrder()).not.toContain('main')
    expect((compositor as any).layers.has('main')).toBe(false)
    expect(compositor.isDirty('main')).toBe(false)

    // 合成只处理仍注册的层
    compositor.composite()
    expect((ctx.drawImage as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(compositor.getLayerOrder().length)

    // 显式重新注册（带 index）可以恢复到合法位置
    compositor.registerLayer('main', 1)
    expect(compositor.getLayerOrder()[1]).toBe('main')
    expect(compositor.isDirty('main')).toBe(true)
  })

  it('appends out-of-range registration indexes to the end and inserts legal ones', () => {
    const { compositor } = createCompositor()
    const defaults = compositor.getLayerOrder()

    compositor.registerLayer('overflow', 99)
    expect(compositor.getLayerOrder()).toEqual([...defaults, 'overflow'])

    compositor.registerLayer('negative', -3)
    expect(compositor.getLayerOrder()).toEqual([...defaults, 'overflow', 'negative'])

    compositor.registerLayer('inserted', 1)
    expect(compositor.getLayerOrder()).toEqual([defaults[0], 'inserted', defaults[1], defaults[2], defaults[3], defaults[4], 'overflow', 'negative'])

    // 注销后重新带越界 index 注册同样追加到末尾
    compositor.unregisterLayer('inserted')
    compositor.registerLayer('inserted', 1000)
    const order = compositor.getLayerOrder()
    expect(order[order.length - 1]).toBe('inserted')
  })

  it('leaves the screen canvas untouched when nothing is dirty', () => {
    const { compositor, ctx } = createCompositor()
    compositor.composite()  // 消费构造时的全层脏
    for (const mock of Object.values(ctx)) {
      if (typeof mock === 'function' && 'mockClear' in mock) (mock as ReturnType<typeof vi.fn>).mockClear()
    }
    compositor.composite()
    expect(ctx.clearRect).not.toHaveBeenCalled()
    expect(ctx.drawImage).not.toHaveBeenCalled()
    expect(ctx.save).not.toHaveBeenCalled()
  })
})

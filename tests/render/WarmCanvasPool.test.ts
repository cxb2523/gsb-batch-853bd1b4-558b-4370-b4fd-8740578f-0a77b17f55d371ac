import { afterEach, describe, expect, it, jest } from "bun:test";
import { acquirePlotCanvas, adoptWarmBackend, parkPlotCanvas } from "../../src/render/webgl2/WarmCanvasPool.ts";
import { releaseWarm } from "../../src/render/webgl2/warm.ts";
import type { GpuBackend } from "../../src/render/webgl2/types.ts";

/** A canvas double with just what the pool touches. */
function makeDoc(): Document {
  const doc = {
    createElement: () => {
      const attributes = new Map<string, string>([["width", "300"], ["height", "150"], ["class", "blazeplot-canvas"], ["style", "position:absolute"]]);
      return {
        ownerDocument: doc,
        width: 300,
        height: 150,
        removed: 0,
        getAttributeNames: () => [...attributes.keys()],
        removeAttribute: (name: string) => void attributes.delete(name),
        attributeNames: () => [...attributes.keys()],
        remove() {
          this.removed++;
        },
      };
    },
  };
  return doc as unknown as Document;
}

interface FakeBackend extends GpuBackend {
  destroyed: number;
  releases: number;
  lost: boolean;
  throwsOnContext: boolean;
  readonly viewportCalls: Array<readonly [number, number, number, number]>;
  attachCount: number;
  detachCount: number;
  attachResult: boolean;
}

function makeBackend(): FakeBackend {
  const backend: FakeBackend = {
    destroyed: 0,
    releases: 0,
    lost: false,
    throwsOnContext: false,
    viewportCalls: [],
    attachCount: 0,
    detachCount: 0,
    attachResult: true,
    viewport(...box: [number, number, number, number]) {
      backend.viewportCalls.push(box);
    },
    clear() {},
    submit() {},
    destroy() {
      backend.destroyed++;
    },
    detachCanvasListeners() {
      backend.detachCount++;
    },
    attachCanvasListeners() {
      backend.attachCount++;
      return backend.attachResult && !backend.lost;
    },
    getContext: () => {
      if (backend.throwsOnContext) throw new Error("context object is gone");
      return {
        isContextLost: () => backend.lost,
        getExtension: (name: string) => (name === "WEBGL_lose_context" ? { loseContext: () => void backend.releases++ } : null),
      } as unknown as WebGL2RenderingContext;
    },
  };
  return backend;
}

afterEach(() => {
  releaseWarm();
  jest.useRealTimers();
});

describe("WarmCanvasPool", () => {
  it("hands a parked canvas, reset and with its warm backend, to the next chart on the same document", () => {
    const doc = makeDoc();
    const first = acquirePlotCanvas(doc);
    const backend = makeBackend();
    expect(parkPlotCanvas(first, backend)).toBe(true);
    expect((first as unknown as { removed: number }).removed).toBe(1);
    // The drawing buffer is not resized (that reallocates it) while parked or on reuse.
    expect([first.width, first.height]).toEqual([300, 150]);
    // Parking keeps the context: nothing is destroyed or released while the canvas waits.
    expect([backend.destroyed, backend.releases]).toEqual([0, 0]);

    const second = acquirePlotCanvas(doc);
    expect(second).toBe(first);
    expect((second as unknown as { attributeNames(): string[] }).attributeNames()).toEqual(["width", "height"]);
    expect(adoptWarmBackend(second)).toBe(backend);
    // The backend is handed over once.
    expect(adoptWarmBackend(second)).toBeUndefined();
  });

  it("does not hand a canvas to a chart in another document", () => {
    const canvas = acquirePlotCanvas(makeDoc());
    parkPlotCanvas(canvas, makeBackend());
    expect(acquirePlotCanvas(makeDoc())).not.toBe(canvas);
  });

  it("only parks canvases it created, and only healthy ones", () => {
    const doc = makeDoc();
    const foreign = doc.createElement("canvas");
    expect(parkPlotCanvas(foreign, makeBackend())).toBe(false);

    const canvas = acquirePlotCanvas(doc);
    const lost = makeBackend();
    lost.lost = true;
    expect(parkPlotCanvas(canvas, lost)).toBe(false);
  });

  it("drops a parked context that was lost while it waited", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    parkPlotCanvas(canvas, backend);
    backend.lost = true;
    expect(acquirePlotCanvas(doc)).not.toBe(canvas);
    expect(backend.destroyed).toBe(1);
  });

  it("keeps at most two warm canvases and releases the oldest first", () => {
    const doc = makeDoc();
    const backends = [makeBackend(), makeBackend(), makeBackend()];
    // Three charts alive at once, then disposed one after another.
    const canvases = backends.map(() => acquirePlotCanvas(doc));
    canvases.forEach((canvas, index) => parkPlotCanvas(canvas, backends[index]!));
    expect(backends.map((backend) => backend.destroyed)).toEqual([1, 0, 0]);
    expect(backends.map((backend) => backend.releases)).toEqual([1, 0, 0]);
  });

  it("releases a warm canvas after it has waited too long, and releaseWarm does it at once", () => {
    jest.useFakeTimers();
    const doc = makeDoc();
    const idle = makeBackend();
    parkPlotCanvas(acquirePlotCanvas(doc), idle);
    jest.advanceTimersByTime(1_000);
    expect(idle.destroyed).toBe(0);
    jest.advanceTimersByTime(1_500);
    expect([idle.destroyed, idle.releases]).toEqual([1, 1]);

    const flushed = makeBackend();
    parkPlotCanvas(acquirePlotCanvas(doc), flushed);
    releaseWarm();
    expect([flushed.destroyed, flushed.releases]).toEqual([1, 1]);
    // Nothing left to expire later.
    jest.advanceTimersByTime(10_000);
    expect(flushed.destroyed).toBe(1);
  });

  it("detaches the backend's canvas listeners while parked and re-attaches them on reuse", () => {
    const doc = makeDoc();
    const backend = makeBackend();
    parkPlotCanvas(acquirePlotCanvas(doc), backend);
    expect(backend.detachCount).toBe(1);

    acquirePlotCanvas(doc);
    expect(backend.attachCount).toBe(1);
  });

  it("never admits a backend whose context reports lost, even when no loss event was observed", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    // The GL itself says "lost" although nobody dispatched webglcontextlost.
    backend.lost = true;
    expect(parkPlotCanvas(canvas, backend)).toBe(false);
    // Rejected at the door: nothing is parked, so a later acquire builds a fresh canvas.
    expect(acquirePlotCanvas(doc)).not.toBe(canvas);
  });

  it("treats a backend whose context cannot even answer as lost and refuses to park it", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    backend.throwsOnContext = true;
    expect(() => parkPlotCanvas(canvas, backend)).not.toThrow();
    expect(parkPlotCanvas(canvas, backend)).toBe(false);
    expect(acquirePlotCanvas(doc)).not.toBe(canvas);
  });

  it("releases a parked entry whose backend fails to re-attach instead of handing it out", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    parkPlotCanvas(canvas, backend);
    // A loss and restore while parked leaves the context live but the backend's objects invalid.
    backend.attachResult = false;
    const next = acquirePlotCanvas(doc);
    expect(next).not.toBe(canvas);
    expect(backend.destroyed).toBe(1);
    expect(backend.releases).toBe(1);
    // The stale backend never reaches a chart through adoption.
    expect(adoptWarmBackend(next)).toBeUndefined();
  });

  it("re-syncs the adopted backend's viewport to the canvas size when taken from the pool", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    parkPlotCanvas(canvas, backend);
    expect(backend.viewportCalls).toEqual([]);

    const reused = acquirePlotCanvas(doc);
    expect(reused).toBe(canvas);
    // The drawing buffer kept its size (no reallocation) and the backend now matches it.
    expect([reused.width, reused.height]).toEqual([300, 150]);
    expect(backend.viewportCalls).toEqual([[0, 0, 300, 150]]);
    expect(adoptWarmBackend(reused)).toBe(backend);
  });

  it("keeps a lost-then-parked canvas out of the pool and releases its backend", () => {
    const doc = makeDoc();
    const canvas = acquirePlotCanvas(doc);
    const backend = makeBackend();
    parkPlotCanvas(canvas, backend);
    // The context is lost while the canvas waits. Both the usability probe and re-attach must reject it.
    backend.lost = true;
    backend.attachResult = false;
    const replacement = acquirePlotCanvas(doc);
    expect(replacement).not.toBe(canvas);
    expect(backend.destroyed).toBe(1);
    expect(backend.releases).toBe(1);
  });
});

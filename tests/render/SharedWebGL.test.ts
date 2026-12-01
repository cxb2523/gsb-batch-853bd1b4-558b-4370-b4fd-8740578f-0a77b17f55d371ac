import { afterEach, describe, expect, it, jest } from "bun:test";
import type { ChartRenderer } from "../../src/render/ChartRenderer.ts";
import { SharedWebGLContext } from "../../src/render/webgl2/SharedWebGL.ts";
import { releaseWarm } from "../../src/render/webgl2/warm.ts";
import { FakeContext2D, fakeCanvas2d } from "./fake2d.ts";
import type { GpuBackend } from "../../src/render/webgl2/types.ts";

/** A recording backend: counts builds/destroys/context releases and can flip into a lost state. */
class RecordingBackend implements GpuBackend {
  static built = 0;
  static reset(): void {
    RecordingBackend.built = 0;
  }
  readonly id: number;
  destroyCount = 0;
  contextReleases = 0;
  lost = false;
  failRebuild = false;
  readonly viewports: Array<readonly [number, number, number, number]> = [];
  private readonly gl = {
    isContextLost: () => this.lost,
    getExtension: (name: string) => (name === "WEBGL_lose_context" ? { loseContext: () => void this.contextReleases++ } : null),
  } as unknown as WebGL2RenderingContext;

  constructor(_canvas: HTMLCanvasElement) {
    this.id = RecordingBackend.built++;
  }
  viewport(x: number, y: number, w: number, h: number): void {
    this.viewports.push([x, y, w, h]);
  }
  clear(): void {}
  submit(): void {}
  getContext(): WebGL2RenderingContext {
    return this.gl;
  }
  destroy(): void {
    this.destroyCount++;
  }
}

interface Harness {
  readonly hidden: HTMLCanvasElement;
  readonly context: SharedWebGLContext;
  readonly backends: RecordingBackend[];
}

/** A shared context whose hidden canvas is an event target and every backend build is recorded. */
function makeContext(): Harness {
  const backends: RecordingBackend[] = [];
  const hidden = new EventTarget() as unknown as HTMLCanvasElement;
  const doc = { createElement: () => hidden } as unknown as Document;
  const context = new SharedWebGLContext(doc, (canvas) => {
    const backend = new RecordingBackend(canvas);
    backends.push(backend);
    return backend;
  });
  return { hidden, context, backends };
}

function makeChartCanvas(): HTMLCanvasElement {
  return fakeCanvas2d(new FakeContext2D());
}

/** Attach a child chart renderer (the factory's declared handle is narrower than the real engine). */
function mount(context: SharedWebGLContext): ChartRenderer {
  return context.renderer()({ canvas: makeChartCanvas() }) as ChartRenderer;
}

afterEach(() => {
  releaseWarm();
  jest.useRealTimers();
  RecordingBackend.reset();
});

describe("SharedWebGLContext disposal ownership", () => {
  it("keeps the one shared context alive when a child chart is disposed", () => {
    const { context, backends } = makeContext();
    const factory = context.renderer();
    const a = factory({ canvas: makeChartCanvas() }) as ChartRenderer;
    const b = factory({ canvas: makeChartCanvas() }) as ChartRenderer;
    expect(context.chartCount).toBe(2);
    expect(backends).toHaveLength(1);

    a.dispose();
    // The child only detached: no backend destruction, no context release, context still warm.
    expect(context.chartCount).toBe(1);
    expect(backends[0]!.destroyCount).toBe(0);
    expect(backends[0]!.contextReleases).toBe(0);

    b.dispose();
    expect(context.chartCount).toBe(0);
    expect(backends[0]!.destroyCount).toBe(0);
    // Only the idle teardown (after the warm period) releases the shared context.
    releaseWarm();
    expect(backends[0]!.destroyCount).toBe(1);
    expect(backends[0]!.contextReleases).toBe(1);
  });

  it("reuses the warm context for a chart mounted before the idle period ends, never rebuilding", () => {
    const { context, backends } = makeContext();
    mount(context).dispose();
    expect(backends).toHaveLength(1);
    mount(context);
    expect(backends).toHaveLength(1);
    releaseWarm();
    expect(backends[0]!.contextReleases).toBe(0);
  });

  it("disposes a child renderer more than once without double-detaching or releasing the context", () => {
    const { context, backends } = makeContext();
    const renderer = mount(context);
    renderer.dispose();
    expect(() => renderer.dispose()).not.toThrow();
    expect(context.chartCount).toBe(0);
    expect(backends[0]!.destroyCount).toBe(0);
    // A re-attach after a double dispose still works and keeps the same context.
    mount(context);
    expect(backends).toHaveLength(1);
  });

  it("releases an idle shared context immediately on context.dispose(), but never while a chart is attached", () => {
    const { context, backends } = makeContext();
    const renderer = mount(context);
    context.dispose();
    expect(backends[0]!.contextReleases).toBe(0);
    renderer.dispose();
    context.dispose();
    expect(backends[0]!.destroyCount).toBe(1);
    expect(backends[0]!.contextReleases).toBe(1);
  });

  it("treats every attached surface as a client: one surface's dispose cannot release the others' context", () => {
    const { context, backends } = makeContext();
    const chart = mount(context);
    const surface = chart.createSurface(makeChartCanvas());
    expect(context.chartCount).toBe(2);
    surface.dispose();
    expect(context.chartCount).toBe(1);
    expect(backends[0]!.contextReleases).toBe(0);
    chart.dispose();
    releaseWarm();
    expect(backends[0]!.contextReleases).toBe(1);
  });
});

describe("SharedWebGLContext context loss", () => {
  it("fans loss and restore out to every attached child and rebuilds the shared backend once", () => {
    const { hidden, context, backends } = makeContext();
    const states: string[] = [];
    const a = mount(context);
    const b = mount(context);
    a.setLossListener((state) => states.push(`a:${state}`));
    b.setLossListener((state) => states.push(`b:${state}`));

    const lost = new Event("webglcontextlost", { cancelable: true });
    hidden.dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    expect(a.isLost).toBe(true);
    expect(backends[0]!.contextReleases).toBe(0);

    hidden.dispatchEvent(new Event("webglcontextrestored"));
    expect(a.isLost).toBe(false);
    expect(backends).toHaveLength(2);
    expect(backends[0]!.destroyCount).toBe(1);
    expect(backends[1]!.destroyCount).toBe(0);
    expect(states).toEqual(["a:lost", "b:lost", "a:restored", "b:restored"]);

    a.dispose();
    b.dispose();
    releaseWarm();
  });

  it("does not notify a child disposed while the context is lost, and never retries on its behalf", () => {
    jest.useFakeTimers();
    const { hidden, context, backends } = makeContext();
    const states: string[] = [];
    const renderer = mount(context);
    renderer.setLossListener((state) => states.push(state));
    hidden.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(states).toEqual(["lost"]);

    // Dispose while lost: the child goes away and the idle release tears the dead context down.
    renderer.dispose();
    expect(context.chartCount).toBe(0);
    releaseWarm();
    expect(backends[0]!.destroyCount).toBe(1);

    // A later restore reaches the hidden canvas with no client attached and no pending retry:
    // nothing is rebuilt and the disposed listener stays silent.
    hidden.dispatchEvent(new Event("webglcontextrestored"));
    jest.advanceTimersByTime(60_000);
    expect(backends).toHaveLength(1);
    expect(states).toEqual(["lost"]);
  });

  it("stops retrying a failed shared-context rebuild once the last child is disposed", () => {
    jest.useFakeTimers();
    try {
      const backends: RecordingBackend[] = [];
      const hidden = new EventTarget() as unknown as HTMLCanvasElement;
      const doc = { createElement: () => hidden } as unknown as Document;
      let failures = 0;
      const context = new SharedWebGLContext(doc, (canvas) => {
        const backend = new RecordingBackend(canvas);
        // Every rebuild after the first build fails until the test flips it back.
        if (backends.length > 0 && failures > 0) {
          failures--;
          throw new Error("no WebGL2");
        }
        backends.push(backend);
        return backend;
      });
      const errors = jest.spyOn(console, "error").mockImplementation(() => {});
      const renderer = mount(context);
      hidden.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      failures = 5; // more than the retry budget
      hidden.dispatchEvent(new Event("webglcontextrestored"));
      expect(errors).toHaveBeenCalledTimes(1);

      renderer.dispose();
      releaseWarm();
      jest.advanceTimersByTime(60_000);
      // Disposal cancelled the retry timer: only the initial backend was ever built.
      expect(backends).toHaveLength(1);
      expect(backends[0]!.destroyCount).toBe(1);
      errors.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps serving other charts after one child is disposed during a loss", () => {
    const { hidden, context, backends } = makeContext();
    const a = mount(context);
    const b = mount(context);
    hidden.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    a.dispose();
    expect(context.chartCount).toBe(1);
    expect(backends[0]!.contextReleases).toBe(0);

    hidden.dispatchEvent(new Event("webglcontextrestored"));
    expect(b.isLost).toBe(false);
    expect(backends).toHaveLength(2);
    b.dispose();
    releaseWarm();
    expect(backends[1]!.contextReleases).toBe(1);
  });
});

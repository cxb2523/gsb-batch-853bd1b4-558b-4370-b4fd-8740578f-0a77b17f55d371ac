import { beforeEach, describe, expect, it } from "vitest";
import {
    CoordinateTransformer,
    type DrawHandle,
    type ICamera,
    type ImageItem,
    type Rect,
} from "@canvas-tile-engine/core";
import {
    CanvasDraw,
    type Canvas2DContextLike,
    type OffscreenCanvasFactory,
} from "@canvas-tile-engine/renderer-shared/canvas2d";
import { DrawContext, Layer } from "@canvas-tile-engine/renderer-shared/scene";

// Static layer lifecycle: re-registering a cacheKey must replace the old layer
// callback and bitmap instead of stacking two blits; removing the layer must
// release the offscreen bitmap while leaving other keys alone; a pixel-ratio
// change re-records once, and a failed re-record keeps the old bitmap without
// retrying until the ratio changes again. Node has no OffscreenCanvas, so the
// same recording fakes as static-cache-dpr.test.ts stand in for it.

type Call = { name: string; args: unknown[] };

type RecordingContext = Canvas2DContextLike<FakeOffscreenCanvas | FakeImage> & { calls: Call[] };

/** A 2D context that records every method call and keeps assigned properties. */
function recordingContext(): RecordingContext {
    const calls: Call[] = [];
    const props = new Map<PropertyKey, unknown>();
    const ctx = new Proxy({} as Record<PropertyKey, unknown>, {
        get(_target, key) {
            if (key === "calls") {
                return calls;
            }
            if (props.has(key)) {
                return props.get(key);
            }
            // Leave optional members (roundRect, measureText, canvas) absent.
            if (key === "roundRect" || key === "measureText" || key === "canvas" || key === "then") {
                return undefined;
            }
            return (...args: unknown[]) => {
                calls.push({ name: String(key), args });
            };
        },
        set(_target, key, value) {
            props.set(key, value);
            return true;
        },
    });
    return ctx as unknown as RecordingContext;
}

class FakeOffscreenCanvas {
    static created: FakeOffscreenCanvas[] = [];
    readonly ctx = recordingContext();
    constructor(
        public width: number,
        public height: number,
    ) {
        FakeOffscreenCanvas.created.push(this);
    }
}

class FakeImage {
    constructor(
        public readonly width: number,
        public readonly height: number,
    ) {}
}

type TestDraw = CanvasDraw<RecordingContext, FakeImage, FakeOffscreenCanvas>;
type StaticCacheEntry = { canvas: FakeOffscreenCanvas; requestedRatio: number };

/** Read the private cache/ownership maps without widening production types. */
function internalsOf(draw: TestDraw) {
    return draw as unknown as {
        staticCaches: Map<string, StaticCacheEntry>;
        staticRegistrations: Map<string, DrawHandle>;
    };
}

type TestFactory = OffscreenCanvasFactory<RecordingContext, FakeOffscreenCanvas> & { failNext: boolean };

function makeFactory(): TestFactory {
    const factory = ((width: number, height: number) => {
        if (factory.failNext) {
            factory.failNext = false;
            return null;
        }
        const canvas = new FakeOffscreenCanvas(width, height);
        return { canvas, ctx: canvas.ctx };
    }) as TestFactory;
    factory.failNext = false;
    return factory;
}

function setup(pixelRatio: () => number = () => 1, factory: TestFactory = makeFactory()) {
    const camera = { x: 0, y: 0, scale: 10 } as unknown as ICamera;
    const transformer = new CoordinateTransformer(camera);
    const layers = new Layer<DrawContext<RecordingContext>>();
    const draw: TestDraw = new CanvasDraw(layers, transformer, camera, factory, pixelRatio);
    // Defaults to a 100 CSS px viewport covering the cached rect.
    const render = (): Call[] => {
        const ctx = recordingContext();
        layers.drawAll({
            ctx,
            camera,
            transformer,
            config: { size: { width: 100, height: 100 }, scale: 10 } as never,
            topLeft: { x: -4.5, y: -4.5 },
        });
        return ctx.calls.filter((call) => call.name === "drawImage");
    };
    return { draw, render, factory };
}

// 10 world units at scale 10: 100 CSS px, covering world [-4.5, 5.5].
const rect: Rect = { x: 0, y: 0, size: 10, style: { fillStyle: "#ff0000" } };
const imageItem: ImageItem<FakeImage> = { x: 0, y: 0, size: 10, img: new FakeImage(10, 10) };

beforeEach(() => {
    FakeOffscreenCanvas.created = [];
});

describe("static cache re-registration with the same cacheKey", () => {
    it.each(["rect", "circle", "image"] as const)(
        "removes the old blit callback and replaces the bitmap for %s without stacking two layers",
        (kind) => {
            const { draw, render } = setup();
            const register = (style?: Rect["style"]) => {
                const items: Rect[] = [{ ...rect, ...(style ? { style } : {}) }];
                if (kind === "rect") {
                    return draw.drawStaticRect(items, "k");
                }
                if (kind === "circle") {
                    return draw.drawStaticCircle(items, "k");
                }
                return draw.drawStaticImage([imageItem], "k");
            };

            const first = register();
            const firstCanvas = internalsOf(draw).staticCaches.get("k")!.canvas;
            expect(FakeOffscreenCanvas.created).toHaveLength(1);

            const second = register({ fillStyle: "#0000ff" });

            // One cache entry, one owning handle: the old registration is gone.
            const internals = internalsOf(draw);
            expect(internals.staticCaches.size).toBe(1);
            expect(internals.staticRegistrations.size).toBe(1);
            expect(internals.staticRegistrations.get("k")).toBe(second);
            expect(internals.staticCaches.get("k")!.canvas).not.toBe(firstCanvas);
            expect(FakeOffscreenCanvas.created).toHaveLength(2);

            // Only one blit per frame: the old callback no longer paints.
            const blits = render();
            expect(blits).toHaveLength(1);
            expect(blits[0].args[0]).toBe(FakeOffscreenCanvas.created[1]);

            // The retired handle is a no-op on removal.
            expect(() => draw.removeDrawHandle(first)).not.toThrow();
            expect(render()).toHaveLength(1);
        },
    );

    it("retires the old static layer even when the replacement falls back to dynamic drawing", () => {
        const { draw, render, factory } = setup();
        draw.drawStaticRect([rect], "k");
        expect(render()).toHaveLength(1);

        // Force the next recording to fail: drawStaticRect falls back to a
        // dynamic drawRect callback, but the old static blit must still leave.
        factory.failNext = true;
        draw.drawStaticRect([rect], "k");

        const internals = internalsOf(draw);
        expect(internals.staticCaches.size).toBe(0);
        expect(internals.staticRegistrations.size).toBe(0);
        // No static blit remains; the dynamic fallback draws rects instead.
        expect(render()).toHaveLength(0);
    });
});

describe("static cache release on layer teardown", () => {
    it("removeDrawHandle releases the owned offscreen bitmap and keeps other cache keys", () => {
        const { draw, render } = setup();
        const handleA = draw.drawStaticRect([rect], "a", 1);
        draw.drawStaticRect([rect], "b", 2);
        const canvasB = internalsOf(draw).staticCaches.get("b")!.canvas;

        draw.removeDrawHandle(handleA);

        const internals = internalsOf(draw);
        expect(internals.staticCaches.has("a")).toBe(false);
        expect(internals.staticRegistrations.has("a")).toBe(false);
        expect(internals.staticCaches.has("b")).toBe(true);
        expect(internals.staticCaches.get("b")!.canvas).toBe(canvasB);
        // The surviving layer still blits exactly once.
        const blits = render();
        expect(blits).toHaveLength(1);
        expect(blits[0].args[0]).toBe(canvasB);
    });

    it("clearLayer releases only the static caches registered on that layer", () => {
        const { draw, render } = setup();
        draw.drawStaticRect([rect], "a", 1);
        draw.drawStaticRect([rect], "b", 2);

        draw.clearLayer(1);

        const internals = internalsOf(draw);
        expect(internals.staticCaches.has("a")).toBe(false);
        expect(internals.staticRegistrations.has("a")).toBe(false);
        expect(internals.staticCaches.has("b")).toBe(true);
        expect(internals.staticRegistrations.has("b")).toBe(true);
        const blits = render();
        expect(blits).toHaveLength(1);
        expect(blits[0].args[0]).toBe(internals.staticCaches.get("b")!.canvas);

        // Clearing an already-empty layer is a no-op on the surviving cache.
        expect(() => draw.clearLayer(1)).not.toThrow();
        expect(internalsOf(draw).staticCaches.has("b")).toBe(true);
    });

    it("clearAll releases every offscreen bitmap and every registration", () => {
        const { draw, render } = setup();
        draw.drawStaticRect([rect], "a", 1);
        draw.drawStaticCircle([rect], "b", 2);

        draw.clearAll();

        const internals = internalsOf(draw);
        expect(internals.staticCaches.size).toBe(0);
        expect(internals.staticRegistrations.size).toBe(0);
        expect(render()).toHaveLength(0);

        // The scene can be rebuilt from scratch afterwards.
        draw.drawStaticRect([rect], "c", 1);
        expect(internalsOf(draw).staticCaches.has("c")).toBe(true);
        expect(render()).toHaveLength(1);
    });

    it("different cache keys never touch each other's caches or layer callbacks", () => {
        const { draw, render } = setup();
        draw.drawStaticRect([rect], "a", 1);
        const handleB = draw.drawStaticRect([rect], "b", 1);
        const canvasA = internalsOf(draw).staticCaches.get("a")!.canvas;
        const canvasB = internalsOf(draw).staticCaches.get("b")!.canvas;

        // Replacing one key leaves the other bitmap and its blit untouched.
        draw.drawStaticRect([{ ...rect, style: { fillStyle: "#00ff00" } }], "a", 1);
        const internals = internalsOf(draw);
        expect(internals.staticCaches.get("b")!.canvas).toBe(canvasB);
        expect(internals.staticRegistrations.get("b")).toBe(handleB);

        // Releasing one key leaves the other fully intact.
        draw.removeDrawHandle(internals.staticRegistrations.get("a")!);
        expect(internalsOf(draw).staticCaches.has("a")).toBe(false);
        expect(internalsOf(draw).staticCaches.get("b")!.canvas).toBe(canvasB);

        const blits = render();
        expect(blits).toHaveLength(1);
        expect(blits[0].args[0]).toBe(canvasB);
        expect(canvasA).not.toBe(canvasB);
    });

    it("clearStaticCache alone only drops the stored bitmap while the layer keeps blitting", () => {
        const { draw, render } = setup();
        draw.drawStaticRect([rect], "a");
        const canvas = internalsOf(draw).staticCaches.get("a")!.canvas;

        draw.clearStaticCache("a");
        const internals = internalsOf(draw);
        expect(internals.staticCaches.has("a")).toBe(false);
        expect(internals.staticRegistrations.has("a")).toBe(true);
        // The blit callback captured the bitmap directly, so painting continues.
        expect(render()[0].args[0]).toBe(canvas);
    });
});

describe("static cache pixel-ratio re-recording", () => {
    it("re-records once at the new ratio and blits the new bitmap on every later frame", () => {
        let dpr = 1;
        const { draw, render } = setup(() => dpr);
        draw.drawStaticRect([rect], "k");
        const firstCanvas = FakeOffscreenCanvas.created[0];

        dpr = 2;
        const firstFrame = render();
        expect(FakeOffscreenCanvas.created).toHaveLength(2);
        const secondCanvas = FakeOffscreenCanvas.created[1];
        expect([secondCanvas.width, secondCanvas.height]).toEqual([202, 202]);
        expect(firstFrame[0].args[0]).toBe(secondCanvas);
        const internals = internalsOf(draw);
        expect(internals.staticCaches.get("k")!.canvas).toBe(secondCanvas);
        expect(internals.staticCaches.get("k")!.requestedRatio).toBe(2);

        // No further re-records while the ratio stays put.
        render();
        render();
        expect(FakeOffscreenCanvas.created).toHaveLength(2);
        expect(render()[0].args[0]).toBe(secondCanvas);
        expect(firstCanvas).not.toBe(secondCanvas);
    });

    it("keeps the old bitmap and does not retry a failed re-record until the ratio changes again", () => {
        let dpr = 1;
        const { draw, render, factory } = setup(() => dpr);
        draw.drawStaticRect([rect], "k");
        const oldCanvas = FakeOffscreenCanvas.created[0];
        expect(FakeOffscreenCanvas.created).toHaveLength(1);

        // The 2x recording fails: the old 1x bitmap stays on screen and the
        // failed attempt is recorded against ratio 2, so it is not retried.
        dpr = 2;
        factory.failNext = true;
        const firstFrame = render();
        expect(FakeOffscreenCanvas.created).toHaveLength(1);
        expect(firstFrame[0].args[0]).toBe(oldCanvas);
        const internals = internalsOf(draw);
        expect(internals.staticCaches.get("k")!.canvas).toBe(oldCanvas);
        expect(internals.staticCaches.get("k")!.requestedRatio).toBe(2);

        // Frames at the same ratio must not allocate another offscreen.
        render();
        render();
        expect(FakeOffscreenCanvas.created).toHaveLength(1);
        expect(render()[0].args[0]).toBe(oldCanvas);

        // Another ratio change re-arms one attempt, which now succeeds and
        // replaces the bitmap.
        dpr = 3;
        const nextFrame = render();
        expect(FakeOffscreenCanvas.created).toHaveLength(2);
        expect(nextFrame[0].args[0]).toBe(FakeOffscreenCanvas.created[1]);
        const after = internalsOf(draw);
        expect(after.staticCaches.get("k")!.canvas).toBe(FakeOffscreenCanvas.created[1]);
        expect(after.staticCaches.get("k")!.requestedRatio).toBe(3);

        render();
        expect(FakeOffscreenCanvas.created).toHaveLength(2);
    });
});

describe("dynamic draws alongside static caches", () => {
    it("keep their layer behavior when static registrations are replaced and released", () => {
        const { draw, render } = setup();
        const dynamic = draw.drawRect([rect], 1);
        draw.drawStaticRect([rect], "static", 2);

        // Replace the static layer: the dynamic callback remains registered.
        draw.drawStaticRect([{ ...rect, style: { fillStyle: "#00ff00" } }], "static", 2);
        expect(render()).toHaveLength(1); // only the static blit issues drawImage

        // Clearing the dynamic layer alone must not touch the static cache.
        draw.clearLayer(1);
        expect(internalsOf(draw).staticCaches.has("static")).toBe(true);
        expect(render()).toHaveLength(1);

        // Removing the dynamic handle is a no-op against static ownership.
        expect(() => draw.removeDrawHandle(dynamic)).not.toThrow();
        expect(internalsOf(draw).staticCaches.size).toBe(1);
    });
});

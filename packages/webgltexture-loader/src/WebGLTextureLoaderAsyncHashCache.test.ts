import WebGLTextureLoaderAsyncHashCache from "./WebGLTextureLoaderAsyncHashCache.js";

const mockGL = (deleted: WebGLTexture[] = []) =>
  ({
    deleteTexture: (t: WebGLTexture) => {
      deleted.push(t);
    },
  }) as unknown as WebGLRenderingContext;

class FakeLoader extends WebGLTextureLoaderAsyncHashCache<number> {
  loadNoCacheCalls = 0;
  override canLoad(input: unknown) {
    return typeof input === "number";
  }
  override inputHash(input: number) {
    return input;
  }
  override loadNoCache(input: number) {
    this.loadNoCacheCalls++;
    return {
      promise: Promise.resolve({
        texture: { id: input } as unknown as WebGLTexture,
        width: 2,
        height: 2,
      }),
      dispose: () => {},
    };
  }
}

test("load resolves and get returns the same value afterwards", async () => {
  const loader = new FakeLoader(mockGL());
  const res = await loader.load(42);
  expect(res).toMatchObject({ width: 2, height: 2 });
  expect(loader.get(42)).toBe(res);
  expect(loader.get(43)).toBeUndefined();
  loader.dispose();
});

test("load is idempotent: same input returns the exact same Promise", () => {
  const loader = new FakeLoader(mockGL());
  const p1 = loader.load(42);
  const p2 = loader.load(42);
  expect(p1).toBe(p2);
  expect(loader.loadNoCacheCalls).toBe(1);
  loader.dispose();
});

test("cancelLoad invokes the underlying dispose and clears the promise", () => {
  let underlyingDisposed = false;
  class CancelableLoader extends WebGLTextureLoaderAsyncHashCache<number> {
    override canLoad(input: unknown) {
      return typeof input === "number";
    }
    override inputHash(input: number) {
      return input;
    }
    override loadNoCache(_input: number) {
      return {
        promise: new Promise<{
          texture: WebGLTexture;
          width: number;
          height: number;
        }>(() => {}),
        dispose: () => {
          underlyingDisposed = true;
        },
      };
    }
  }
  const loader = new CancelableLoader(mockGL());
  loader.load(42);
  loader.cancelLoad(42);
  expect(underlyingDisposed).toBe(true);
  // After cancel, a fresh load() must call loadNoCache again.
  underlyingDisposed = false;
  loader.load(42);
  expect(underlyingDisposed).toBe(false);
});

test("dispose during pending load: pending load resolves but result is dropped", async () => {
  let resolveLoad!: (v: { texture: WebGLTexture; width: number; height: number }) => void;
  class SlowLoader extends WebGLTextureLoaderAsyncHashCache<number> {
    override canLoad(input: unknown) {
      return typeof input === "number";
    }
    override inputHash(input: number) {
      return input;
    }
    override loadNoCache(_input: number) {
      return {
        promise: new Promise<{
          texture: WebGLTexture;
          width: number;
          height: number;
        }>((r) => {
          resolveLoad = r;
        }),
        dispose: () => {},
      };
    }
  }
  const loader = new SlowLoader(mockGL());
  const p = loader.load(42);
  loader.dispose();
  resolveLoad({
    texture: {} as WebGLTexture,
    width: 1,
    height: 1,
  });
  // The promise should never resolve (dispose drops the result).
  const winner = await Promise.race([
    p.then(() => "resolved"),
    new Promise((r) => setTimeout(r, 10, "timeout")),
  ]);
  expect(winner).toBe("timeout");
});

test("dispose deletes every cached texture exactly once", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new FakeLoader(mockGL(deleted));
  const a = await loader.load(1);
  const b = await loader.load(2);
  loader.dispose();
  expect(deleted).toEqual([a.texture, b.texture]);
});

test("loadNoCache rejection propagates", async () => {
  class FailingLoader extends WebGLTextureLoaderAsyncHashCache<number> {
    override canLoad(input: unknown) {
      return typeof input === "number";
    }
    override inputHash(input: number) {
      return input;
    }
    override loadNoCache(_input: number) {
      return {
        promise: Promise.reject(new Error("boom")),
        dispose: () => {},
      };
    }
  }
  const loader = new FailingLoader(mockGL());
  await expect(loader.load(42)).rejects.toThrow(/boom/);
});

/* ----------------------------------------------------------------------- *
 * Lifecycle: cancellation, disposal, context loss / restoration.
 * ----------------------------------------------------------------------- */

type DeferredResult = {
  resolve: (v: { texture: WebGLTexture; width: number; height: number }) => void;
  reject: (e: unknown) => void;
};

/** Loader whose loads stay pending until the test settles them manually. */
class ManualLoader extends WebGLTextureLoaderAsyncHashCache<number> {
  attempts = new Map<number, DeferredResult>();
  disposeCalls = new Map<number, number>();
  startCalls = 0;

  override canLoad(input: unknown) {
    return typeof input === "number";
  }
  override inputHash(input: number) {
    return input;
  }
  override loadNoCache(input: number) {
    this.startCalls++;
    const id = this.startCalls;
    let settle!: DeferredResult;
    const promise = new Promise<{
      texture: WebGLTexture;
      width: number;
      height: number;
    }>((resolve, reject) => {
      settle = { resolve, reject };
    });
    this.attempts.set(id, settle);
    return {
      promise,
      dispose: () => {
        this.disposeCalls.set(id, (this.disposeCalls.get(id) ?? 0) + 1);
      },
    };
  }
}

const tex = (id: string) => ({ __id: id }) as unknown as WebGLTexture;

test("dispose() rejects later loads instead of hanging", async () => {
  const loader = new ManualLoader(mockGL());
  loader.dispose();
  await expect(loader.load(1)).rejects.toThrow(/disposed/);
});

test("cancelLoad invalidates a pending load so its late result is not cached", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new ManualLoader(mockGL(deleted));
  const promise = loader.load(7);
  loader.cancelLoad(7);
  // Underlying work was told to stop.
  expect([...loader.disposeCalls.values()]).toEqual([1]);

  const late = tex("late");
  loader.attempts.get(1)!.resolve({ texture: late, width: 10, height: 10 });
  await Promise.resolve();
  await Promise.resolve();

  // Late result neither cached nor kept alive.
  expect(loader.get(7)).toBeUndefined();
  expect(deleted).toContain(late);

  // A fresh load after cancel starts a new attempt (new promise, new work).
  const fresh = loader.load(7);
  expect(fresh).not.toBe(promise);
  expect(loader.startCalls).toBe(2);
  const freshTex = tex("fresh");
  loader.attempts.get(2)!.resolve({ texture: freshTex, width: 4, height: 4 });
  await expect(fresh).resolves.toMatchObject({ texture: freshTex, width: 4, height: 4 });
  expect(loader.get(7)).toMatchObject({ texture: freshTex });
});

test("dispose() makes a pending load hang and drops + frees its late texture", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new ManualLoader(mockGL(deleted));
  const promise = loader.load(3);
  loader.dispose();
  const late = tex("late");
  loader.attempts.get(1)!.resolve({ texture: late, width: 1, height: 1 });

  const outcome = await Promise.race([
    promise.then(
      () => "resolved",
      () => "rejected",
    ),
    Promise.resolve().then(() => "still-pending"),
  ]);
  expect(outcome).toBe("still-pending");
  expect(deleted).toContain(late);
  expect(loader.get(3)).toBeUndefined();
});

test("context lost releases textures and blocks new work until restored", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new ManualLoader(mockGL(deleted));
  const first = loader.load(1);
  const firstTex = tex("first");
  loader.attempts.get(1)!.resolve({ texture: firstTex, width: 8, height: 8 });
  await first;
  expect(loader.get(1)!.texture).toBe(firstTex);

  loader.handleContextLost();
  expect(deleted).toContain(firstTex);
  expect(loader.get(1)).toBeUndefined();

  // A load issued while lost must not start GPU work yet.
  const duringLost = loader.load(1);
  expect(loader.startCalls).toBe(1);
  expect(loader.load(1)).toBe(duringLost);

  // Restoring rebuilds the texture and settles the deferred load.
  const restored = loader.handleContextRestored();
  expect(loader.startCalls).toBe(2);
  const rebuiltTex = tex("rebuilt");
  loader.attempts.get(2)!.resolve({ texture: rebuiltTex, width: 9, height: 9 });
  await restored;
  await expect(duringLost).resolves.toMatchObject({ texture: rebuiltTex, width: 9, height: 9 });
  expect(loader.get(1)).toBe(await duringLost);
});

test("cancelLoad after a successful load keeps the cached texture usable", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new ManualLoader(mockGL(deleted));
  const promise = loader.load(9);
  const cached = tex("cached");
  loader.attempts.get(1)!.resolve({ texture: cached, width: 5, height: 5 });
  const result = await promise;
  expect(loader.get(9)).toBe(result);

  // Nothing is pending, so cancelling is a no-op on the resolved result.
  loader.cancelLoad(9);
  expect(deleted).toEqual([]);
  expect(loader.get(9)).toBe(result);

  // A later load returns the cached result (no second texture) and `===`s get().
  const again = await loader.load(9);
  expect(again).toBe(result);
  expect(loader.get(9)).toBe(result);
  expect(loader.startCalls).toBe(1);
});

test("context listeners are auto-wired to the canvas and removed on dispose", () => {
  const canvas = new EventTarget();
  const gl = Object.assign(mockGL(), { canvas }) as unknown as WebGLRenderingContext;
  const loader = new ManualLoader(gl);

  const lost = new Event("webglcontextlost", { cancelable: true });
  canvas.dispatchEvent(lost);
  expect(lost.defaultPrevented).toBe(true);
  // Lost state is observable: a fresh load does not start GPU work.
  loader.load(1);
  expect(loader.startCalls).toBe(0);

  canvas.dispatchEvent(new Event("webglcontextrestored"));
  expect(loader.startCalls).toBe(1);

  loader.dispose();
  // After dispose the listeners are detached; dispatching no longer starts work.
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  expect(loader.startCalls).toBe(1);
});

test("pending load queued before context loss is retried after restoration", async () => {
  const deleted: WebGLTexture[] = [];
  const loader = new ManualLoader(mockGL(deleted));
  const promise = loader.load(5);
  loader.handleContextLost();
  // The in-flight attempt was cancelled so its eventual result is dropped.
  expect([...loader.disposeCalls.values()]).toEqual([1]);
  const stale = tex("stale");
  loader.attempts.get(1)!.resolve({ texture: stale, width: 2, height: 2 });
  await Promise.resolve();
  await Promise.resolve();
  expect(deleted).toContain(stale);

  const restored = loader.handleContextRestored();
  expect(loader.startCalls).toBe(2);
  const good = tex("good");
  loader.attempts.get(2)!.resolve({ texture: good, width: 3, height: 3 });
  await restored;
  // The original caller still gets a usable texture (fresh promise identity).
  await expect(promise).resolves.toMatchObject({ texture: good });
  expect(loader.get(5)!.texture).toBe(good);
});

// `VideoTextureLoader` checks `input instanceof HTMLVideoElement` and
// polls `videoWidth`. Install a minimal class on `globalThis` so the
// instanceof guard passes in plain Node.

const HTML_VIDEO_NOT_SET = Symbol("not-set");
let previousHTMLVideoElement: unknown = HTML_VIDEO_NOT_SET;
beforeAll(() => {
  const g = globalThis as { HTMLVideoElement?: unknown };
  previousHTMLVideoElement = "HTMLVideoElement" in g ? g.HTMLVideoElement : HTML_VIDEO_NOT_SET;
  if (typeof g.HTMLVideoElement !== "function") {
    g.HTMLVideoElement = class HTMLVideoElement {
      videoWidth = 0;
      videoHeight = 0;
    };
  }
});
afterAll(() => {
  const g = globalThis as { HTMLVideoElement?: unknown };
  if (previousHTMLVideoElement === HTML_VIDEO_NOT_SET) {
    delete g.HTMLVideoElement;
  } else {
    g.HTMLVideoElement = previousHTMLVideoElement;
  }
});

import VideoTextureLoader from "./VideoTextureLoader.js";

const HTMLVideoElementCtor = () =>
  (globalThis as { HTMLVideoElement: new () => HTMLVideoElement }).HTMLVideoElement;

const makeVideo = (videoWidth = 0, videoHeight = 0): HTMLVideoElement => {
  const v = new (HTMLVideoElementCtor())();
  Object.assign(v, { videoWidth, videoHeight });
  return v;
};

const mockGL = (overrides: Partial<WebGLRenderingContext> = {}) =>
  ({
    TEXTURE_2D: 0x0de1,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    deleteTexture: () => {},
    createTexture: () => ({}) as WebGLTexture,
    bindTexture: () => {},
    texImage2D: () => {},
    ...overrides,
  }) as unknown as WebGLRenderingContext;

test("canLoad accepts HTMLVideoElement instances and rejects others", () => {
  const loader = new VideoTextureLoader(mockGL());
  expect(loader.canLoad(makeVideo())).toBe(true);
  expect(loader.canLoad(null)).toBe(false);
  expect(loader.canLoad(undefined)).toBe(false);
  expect(loader.canLoad(0)).toBe(false);
  expect(loader.canLoad("foo")).toBe(false);
  expect(loader.canLoad({})).toBe(false);
});

test("inputHash is the video element itself and is idempotent", () => {
  const loader = new VideoTextureLoader(mockGL());
  const v = makeVideo();
  expect(loader.inputHash(v)).toBe(v);
  expect(loader.inputHash(v)).toBe(loader.inputHash(v));
});

test("loadNoCache resolves immediately when videoWidth is already set", async () => {
  const tex = { __id: "T" } as unknown as WebGLTexture;
  const binds: [number, WebGLTexture][] = [];
  const uploads: unknown[] = [];
  const gl = mockGL({
    createTexture: () => tex,
    bindTexture: ((target: number, t: WebGLTexture) => {
      binds.push([target, t]);
    }) as WebGLRenderingContext["bindTexture"],
    texImage2D: ((...args: unknown[]) => {
      uploads.push(args);
    }) as unknown as WebGLRenderingContext["texImage2D"],
  });
  const loader = new VideoTextureLoader(gl);
  const v = makeVideo(640, 360);
  const result = await loader.load(v);
  expect(result.width).toBe(640);
  expect(result.height).toBe(360);
  expect(result.texture).toBe(tex);
  expect(binds).toEqual([[gl.TEXTURE_2D, tex]]);
  expect(uploads).toHaveLength(1);
  expect((uploads[0] as unknown[])[5]).toBe(v);
});

test("loadNoCache polls via setTimeout until videoWidth becomes positive", async () => {
  jest.useFakeTimers();
  try {
    const loader = new VideoTextureLoader(mockGL());
    const v = makeVideo(0, 0);
    const promise = loader.load(v);
    // First check sees 0 → schedules a timeout.
    expect(jest.getTimerCount()).toBe(1);
    // Make the video become "ready" then drive the polling loop forward.
    v.videoWidth = 128;
    v.videoHeight = 64;
    jest.advanceTimersByTime(100);
    // After the next tick the promise resolves with the new dims.
    const result = await promise;
    expect(result.width).toBe(128);
    expect(result.height).toBe(64);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test("loadNoCache.dispose clears a pending poll timeout", () => {
  jest.useFakeTimers();
  try {
    const loader = new VideoTextureLoader(mockGL());
    const v = makeVideo(0, 0);
    // Reach into the protected loadNoCache.
    const { dispose } = (
      loader as unknown as {
        loadNoCache: (input: HTMLVideoElement) => {
          promise: Promise<unknown>;
          dispose: () => void;
        };
      }
    ).loadNoCache(v);
    expect(jest.getTimerCount()).toBe(1);
    dispose();
    expect(jest.getTimerCount()).toBe(0);
    // Dispose before any timeout is scheduled is a no-op too.
    const { dispose: noopDispose } = (
      loader as unknown as {
        loadNoCache: (input: HTMLVideoElement) => {
          promise: Promise<unknown>;
          dispose: () => void;
        };
      }
    ).loadNoCache(makeVideo(2, 2));
    // videoWidth > 0 means no timer was ever set; calling dispose is safe.
    expect(jest.getTimerCount()).toBe(0);
    expect(() => noopDispose()).not.toThrow();
  } finally {
    jest.useRealTimers();
  }
});

test("update binds and re-uploads the video to the cached texture", async () => {
  const binds: [number, WebGLTexture][] = [];
  const uploads: unknown[] = [];
  const tex = { __id: "T" } as unknown as WebGLTexture;
  const gl = mockGL({
    createTexture: () => tex,
    bindTexture: ((target: number, t: WebGLTexture) => {
      binds.push([target, t]);
    }) as WebGLRenderingContext["bindTexture"],
    texImage2D: ((...args: unknown[]) => {
      uploads.push(args);
    }) as unknown as WebGLRenderingContext["texImage2D"],
  });
  const loader = new VideoTextureLoader(gl);
  const v = makeVideo(2, 2);
  await loader.load(v);
  binds.length = 0;
  uploads.length = 0;
  loader.update(v);
  expect(binds).toEqual([[gl.TEXTURE_2D, tex]]);
  expect(uploads).toHaveLength(1);
  expect((uploads[0] as unknown[])[5]).toBe(v);
});

test("update is a no-op when the video has not been loaded yet", () => {
  const binds: unknown[] = [];
  const uploads: unknown[] = [];
  const gl = mockGL({
    bindTexture: ((..._args: unknown[]) => {
      binds.push(_args);
    }) as WebGLRenderingContext["bindTexture"],
    texImage2D: ((..._args: unknown[]) => {
      uploads.push(_args);
    }) as unknown as WebGLRenderingContext["texImage2D"],
  });
  const loader = new VideoTextureLoader(gl);
  loader.update(makeVideo(1, 1));
  expect(binds).toEqual([]);
  expect(uploads).toEqual([]);
});

test("dispose deletes every cached texture", async () => {
  const deleted: WebGLTexture[] = [];
  let i = 0;
  const gl = mockGL({
    createTexture: () => ({ __id: i++ }) as unknown as WebGLTexture,
    deleteTexture: ((t: WebGLTexture) => {
      deleted.push(t);
    }) as WebGLRenderingContext["deleteTexture"],
  });
  const loader = new VideoTextureLoader(gl);
  const a = await loader.load(makeVideo(2, 2));
  const b = await loader.load(makeVideo(3, 3));
  loader.dispose();
  expect(deleted).toEqual([a.texture, b.texture]);
});

/* ----------------------------------------------------------------------- *
 * Lifecycle: cancellation, disposal, context loss / restoration.
 * ----------------------------------------------------------------------- */

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

test("cancelLoad stops the polling timer and never creates a texture", async () => {
  jest.useFakeTimers();
  try {
    const created: WebGLTexture[] = [];
    const gl = mockGL({
      createTexture: () => {
        const t = { __id: `T${created.length}` } as unknown as WebGLTexture;
        created.push(t);
        return t;
      },
    });
    const loader = new VideoTextureLoader(gl);
    const v = makeVideo(0, 0);
    const promise = loader.load(v);
    expect(jest.getTimerCount()).toBe(1);

    loader.cancelLoad(v);
    // The polling timer must be gone right away.
    expect(jest.getTimerCount()).toBe(0);

    // Even if the video later becomes ready, no further work happens.
    v.videoWidth = 640;
    v.videoHeight = 360;
    jest.advanceTimersByTime(1000);
    expect(jest.getTimerCount()).toBe(0);
    expect(created).toHaveLength(0);
    expect(loader.get(v)).toBeUndefined();

    // The cancelled load's promise never resolves (no late texture leaks in).
    let settled = false;
    void promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await flush();
    expect(settled).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

test("cancelLoad then load creates a fresh timer and resolves normally", async () => {
  jest.useFakeTimers();
  try {
    const loader = new VideoTextureLoader(mockGL());
    const v = makeVideo(0, 0);
    const first = loader.load(v);
    loader.cancelLoad(v);
    const second = loader.load(v);
    expect(second).not.toBe(first);
    expect(jest.getTimerCount()).toBe(1); // only the second attempt polls

    v.videoWidth = 32;
    v.videoHeight = 16;
    jest.advanceTimersByTime(100);
    await expect(second).resolves.toMatchObject({ width: 32, height: 16 });
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test("dispose stops polling, and a late-ready video is not cached", async () => {
  jest.useFakeTimers();
  try {
    const created: WebGLTexture[] = [];
    const deleted: WebGLTexture[] = [];
    const gl = mockGL({
      createTexture: () => {
        const t = { __id: `T${created.length}` } as unknown as WebGLTexture;
        created.push(t);
        return t;
      },
      deleteTexture: ((t: WebGLTexture) => {
        deleted.push(t);
      }) as WebGLRenderingContext["deleteTexture"],
    });
    const loader = new VideoTextureLoader(gl);
    const v = makeVideo(0, 0);
    const promise = loader.load(v);
    expect(jest.getTimerCount()).toBe(1);

    loader.dispose();
    expect(jest.getTimerCount()).toBe(0);

    // Make the video "arrive" after disposal; nothing should be created.
    v.videoWidth = 128;
    v.videoHeight = 72;
    jest.advanceTimersByTime(2000);
    expect(created).toHaveLength(0);
    expect(loader.get(v)).toBeUndefined();

    // Disposed loader rejects new loads rather than hanging.
    await expect(loader.load(v)).rejects.toThrow(/disposed/);

    // Original caller is left pending (never gets a result).
    let settled = false;
    void promise.then(
      () => (settled = true),
      () => (settled = true),
    );
    await flush();
    expect(settled).toBe(false);
    expect(deleted).toHaveLength(0);
  } finally {
    jest.useRealTimers();
  }
});

test("context loss releases the loaded texture; restore recreates it with fresh size", async () => {
  const created: WebGLTexture[] = [];
  const deleted: WebGLTexture[] = [];
  const gl = mockGL({
    createTexture: () => {
      const t = { __id: `T${created.length}` } as unknown as WebGLTexture;
      created.push(t);
      return t;
    },
    deleteTexture: ((t: WebGLTexture) => {
      deleted.push(t);
    }) as WebGLRenderingContext["deleteTexture"],
  });
  const loader = new VideoTextureLoader(gl);
  const v = makeVideo(320, 240);
  const original = await loader.load(v);
  expect(loader.get(v)).toBe(original);

  loader.handleContextLost();
  // Old texture was freed and the cache is empty until restoration.
  expect(deleted).toEqual([original.texture]);
  expect(loader.get(v)).toBeUndefined();

  // The video reports a new size after the context comes back.
  v.videoWidth = 640;
  v.videoHeight = 360;
  await loader.handleContextRestored();

  const rebuilt = loader.get(v);
  expect(rebuilt).toBeDefined();
  expect(rebuilt).not.toBe(original);
  expect(rebuilt!.texture).not.toBe(original.texture);
  expect(rebuilt!.width).toBe(640);
  expect(rebuilt!.height).toBe(360);
  // Exactly one fresh texture was created for the rebuild.
  expect(created).toHaveLength(2);
});

test("load during context loss resolves after restoration; concurrent load shares one promise", async () => {
  jest.useFakeTimers();
  try {
    const created: WebGLTexture[] = [];
    const gl = mockGL({
      createTexture: () => {
        const t = { __id: `T${created.length}` } as unknown as WebGLTexture;
        created.push(t);
        return t;
      },
    });
    const loader = new VideoTextureLoader(gl);

    // Load a video, then lose the context.
    const a = makeVideo(4, 4);
    await loader.load(a);
    loader.handleContextLost();

    // A load issued while the context is lost must not poll or allocate yet.
    const v = makeVideo(0, 0);
    const p1 = loader.load(v);
    const p2 = loader.load(v);
    expect(p1).toBe(p2); // idempotent: concurrent load returns same Promise
    expect(jest.getTimerCount()).toBe(0);
    expect(created).toHaveLength(1);

    // Restore: rebuilds `a` and starts polling `v` (which is not ready yet).
    const restoreDone = loader.handleContextRestored();
    expect(jest.getTimerCount()).toBe(1); // polling for v only

    // Video becomes ready; polling resolves the deferred load.
    v.videoWidth = 16;
    v.videoHeight = 8;
    jest.advanceTimersByTime(100);
    const result = await p1;
    await restoreDone;

    expect(result.width).toBe(16);
    expect(result.height).toBe(8);
    // get() returns the exact object load() resolved with.
    expect(loader.get(v)).toBe(result);
    // `a` was also rebuilt after restoration.
    expect(loader.get(a)).toBeDefined();
    expect(loader.get(a)!.texture).not.toBe(undefined);
  } finally {
    jest.useRealTimers();
  }
});

import WebGLTextureLoader, { type TextureAndSize } from "./WebGLTextureLoader.js";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * An async loader that caches one texture per input hash and guarantees a
 * single shared Promise per input.
 *
 * All the ways a texture can disappear (caller cancellation, loader disposal,
 * WebGL context loss) are funnelled through the same bookkeeping:
 *
 * - every load attempt is tagged with a per-input generation number, so a
 *   late result from a superseded attempt is released instead of cached;
 * - `cancelLoad` / `dispose` stop the underlying work (including polling
 *   timers implemented by `loadNoCache`) and invalidate its generation;
 * - `handleContextLost` releases the textures it holds but keeps the inputs
 *   around, and `handleContextRestored` recreates them; loads requested while
 *   the context is missing resolve once restoration completes.
 */
export default class WebGLTextureLoaderAsyncHashCache<T> extends WebGLTextureLoader<T> {
  inputHash(_input: T): unknown {
    return "";
  }

  loadNoCache(_input: T): {
    promise: Promise<TextureAndSize>;
    dispose: () => void;
  } {
    return {
      promise: Promise.reject(new Error("loadNoCache is not implemented")),
      dispose: () => {},
    };
  }

  disposes: Map<unknown, () => void> = new Map();
  inputs: Map<unknown, T> = new Map();
  promises: Map<unknown, Promise<TextureAndSize>> = new Map();
  results: Map<unknown, TextureAndSize> = new Map();

  _disposed = false;

  /** Deferreds for loads that have not settled yet (exposed as `promises`). */
  private _deferreds: Map<unknown, Deferred<TextureAndSize>> = new Map();
  /** Incremented on every load attempt so late results can be discarded. */
  private _generations: Map<unknown, number> = new Map();
  private _contextLost = false;
  private _contextListeners: {
    target: EventTarget;
    lost: EventListener;
    restored: EventListener;
  } | null = null;

  constructor(gl: WebGLRenderingContext) {
    super(gl);
    this.attachContextListeners();
  }

  /**
   * Wire the loader to the canvas' WebGL context events when available.
   * `handleContextLost` / `handleContextRestored` remain public so callers
   * with a custom event plumbing can drive the lifecycle themselves.
   */
  private attachContextListeners(): void {
    const canvas = (this.gl as { canvas?: EventTarget }).canvas;
    if (!canvas || typeof canvas.addEventListener !== "function") return;
    const lost = ((event: Event) => {
      this.handleContextLost(event);
    }) as EventListener;
    const restored = ((event: Event) => {
      void this.handleContextRestored(event);
    }) as EventListener;
    try {
      canvas.addEventListener("webglcontextlost", lost, false);
      canvas.addEventListener("webglcontextrestored", restored, false);
      this._contextListeners = { target: canvas, lost, restored };
    } catch {
      // Not a real DOM EventTarget (e.g. a mock context in tests).
    }
  }

  private detachContextListeners(): void {
    const listeners = this._contextListeners;
    if (!listeners) return;
    this._contextListeners = null;
    try {
      listeners.target.removeEventListener("webglcontextlost", listeners.lost, false);
      listeners.target.removeEventListener("webglcontextrestored", listeners.restored, false);
    } catch {
      // ignore
    }
  }

  private generationOf(hash: unknown): number {
    return this._generations.get(hash) ?? 0;
  }

  private bumpGeneration(hash: unknown): number {
    const next = this.generationOf(hash) + 1;
    this._generations.set(hash, next);
    return next;
  }

  private releaseTexture(texture: WebGLTexture): void {
    try {
      this.disposeTexture(texture);
    } catch {
      // Best effort: the context may already be gone.
    }
  }

  override dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.detachContextListeners();
    for (const dispose of this.disposes.values()) dispose();
    for (const result of this.results.values()) this.releaseTexture(result.texture);
    // Invalidate any work that is still in flight so its result is released
    // instead of being cached after disposal.
    for (const hash of this._generations.keys()) this.bumpGeneration(hash);
    this.promises.clear();
    this.results.clear();
    this.inputs.clear();
    this.disposes.clear();
    this._deferreds.clear();
  }

  disposeTexture(texture: WebGLTexture): void {
    this.gl.deleteTexture(texture);
  }

  override load(input: T): Promise<TextureAndSize> {
    if (this._disposed) {
      return Promise.reject(new Error("webgltexture-loader: load() called on a disposed loader"));
    }
    const hash = this.inputHash(input);
    const maybePromise = this.promises.get(hash);
    if (maybePromise) return maybePromise;
    // Already loaded (e.g. a `cancelLoad` after resolution dropped the
    // promise cache): return the cached result without creating a second
    // texture, keeping `load()` idempotent and `===` with `get()`.
    const cached = this.results.get(hash);
    if (cached) {
      const promise = Promise.resolve(cached);
      this.promises.set(hash, promise);
      return promise;
    }
    this.inputs.set(hash, input);
    const pending = deferred<TextureAndSize>();
    this._deferreds.set(hash, pending);
    this.promises.set(hash, pending.promise);
    // While the context is lost, defer the actual work until restoration.
    if (!this._contextLost) {
      this.startLoad(hash, input);
    }
    return pending.promise;
  }

  private startLoad(hash: unknown, input: T): void {
    const generation = this.bumpGeneration(hash);
    let attempt: { promise: Promise<TextureAndSize>; dispose: () => void };
    try {
      attempt = this.loadNoCache(input);
    } catch (error) {
      this.settleError(hash, generation, error);
      return;
    }
    this.disposes.set(hash, attempt.dispose);
    attempt.promise.then(
      (result) => this.settleSuccess(hash, generation, result),
      (error) => this.settleError(hash, generation, error),
    );
  }

  private settleSuccess(hash: unknown, generation: number, result: TextureAndSize): void {
    if (this._disposed || generation !== this.generationOf(hash)) {
      // Cancelled, disposed, superseded, or context was lost meanwhile:
      // never cache a late texture, and release it to avoid a leak.
      this.releaseTexture(result.texture);
      return;
    }
    this.disposes.delete(hash);
    this.results.set(hash, result);
    const pending = this._deferreds.get(hash);
    if (pending) {
      this._deferreds.delete(hash);
      pending.resolve(result);
    }
  }

  private settleError(hash: unknown, generation: number, error: unknown): void {
    if (this._disposed || generation !== this.generationOf(hash)) return;
    this.disposes.delete(hash);
    const pending = this._deferreds.get(hash);
    if (pending) {
      this._deferreds.delete(hash);
      pending.reject(error);
    }
  }

  /**
   * Begin (or resume) loading an already-known input. Reuses the deferred of
   * a load that was queued while the context was lost, and creates a fresh one
   * for inputs that had previously resolved and therefore lost their promise.
   */
  private restart(hash: unknown, input: T): Promise<TextureAndSize> {
    let pending = this._deferreds.get(hash);
    if (!pending) {
      pending = deferred<TextureAndSize>();
      this._deferreds.set(hash, pending);
      this.promises.set(hash, pending.promise);
    }
    this.startLoad(hash, input);
    return pending.promise;
  }

  override get(input: T): TextureAndSize | undefined {
    return this.results.get(this.inputHash(input));
  }

  /**
   * Abandon a pending load for `input`. The underlying work (e.g. a video
   * readiness poll loop) is stopped immediately and the in-flight result is
   * invalidated so a late arrival never enters the cache. A texture already
   * resolved by a previous successful load is left alone: cancelling a load
   * that has nothing pending is a no-op.
   */
  cancelLoad(input: T): void {
    if (this._disposed) return;
    const hash = this.inputHash(input);
    const dispose = this.disposes.get(hash);
    if (dispose) {
      this.disposes.delete(hash);
      dispose();
    }
    // Invalidate in-flight work so its eventual result is released, not cached.
    this.bumpGeneration(hash);
    this.promises.delete(hash);
    this._deferreds.delete(hash);
    // Remember the input for post-context-loss rebuilds only while it has no
    // cached result (a resolved texture stays usable after a spurious cancel).
    if (!this.results.has(hash)) this.inputs.delete(hash);
  }

  /**
   * Notify the loader that the WebGL context was lost: stop pending work,
   * release the textures it currently holds, and remember the inputs so they
   * can be rebuilt on restoration. Loads requested while lost are queued and
   * resolve after `handleContextRestored`.
   */
  override handleContextLost(event?: Event): void {
    // Without preventDefault the browser won't restore the context.
    if (event && typeof event.preventDefault === "function") event.preventDefault();
    if (this._disposed || this._contextLost) return;
    this._contextLost = true;
    for (const dispose of this.disposes.values()) dispose();
    this.disposes.clear();
    // Any in-flight attempt now belongs to a lost context: invalidate it.
    for (const hash of this._generations.keys()) this.bumpGeneration(hash);
    // Textures from a lost context are invalid; free the JS-side handles and
    // forget the results so `get()` reports them as unloaded until rebuild.
    for (const result of this.results.values()) this.releaseTexture(result.texture);
    this.results.clear();
    // Resolved promises point at released textures. Forget them so a later
    // `load` creates a fresh promise; keep unresolved deferreds so callers
    // already waiting on a load still get a result after restoration.
    for (const hash of this.promises.keys()) {
      if (!this._deferreds.has(hash)) this.promises.delete(hash);
    }
  }

  /**
   * Recreate the textures for every known input after a context restoration.
   * Each rebuild is kicked off synchronously, so inputs that are already
   * ready (or sync sources) settle on the next microtask and loads queued
   * while the context was lost resolve as soon as their source is ready.
   * The returned promise resolves once the rebuilds have been initiated
   * rather than waiting for slow sources (e.g. a video still buffering).
   */
  override handleContextRestored(_event?: Event): Promise<void> {
    if (this._disposed || !this._contextLost) return Promise.resolve();
    this._contextLost = false;
    for (const [hash, input] of this.inputs) {
      this.restart(hash, input);
    }
    return Promise.resolve();
  }

  /** Event-style alias for {@link handleContextLost}. */
  onContextLost(event?: Event): void {
    this.handleContextLost(event);
  }

  /** Event-style alias for {@link handleContextRestored}. */
  onContextRestored(event?: Event): Promise<void> {
    return this.handleContextRestored(event);
  }
}

---
"webgltexture-loader": minor
"webgltexture-loader-dom": patch
"webgltexture-loader-dom-video": minor
---

Unify the texture lifecycle across cancellation, disposal, and WebGL context
loss/restoration.

- `WebGLTextureLoader` gains `handleContextLost(event?)` and
  `handleContextRestored(event?)` hooks (no-ops by default).
- `WebGLTextureLoaderAsyncHashCache` now tags every load attempt with a
  per-input generation so a late result from a cancelled, disposed, or
  context-lost attempt is released instead of cached.
  - `cancelLoad(input)` stops the underlying work and never lets a late
    result enter the cache; a cached result from a previous successful load
    is preserved.
  - `load()` on a disposed loader now rejects instead of hanging.
  - The canvas' `webglcontextlost` / `webglcontextrestored` events are wired
    automatically when `gl.canvas` is a DOM `EventTarget`. On loss the
    context's textures are released and marked unloaded; on restoration every
    previously loaded input is recreated. `load()` calls issued while the
    context is lost are queued and resolve once restoration completes, and a
    concurrent `load()` for the same input still returns the same Promise.
- `VideoTextureLoader` stops its `videoWidth` polling timer on
  `cancelLoad`/`dispose`/context loss and never allocates a texture after
  cancellation. After restoration, previously loaded videos are recreated
  with their updated dimensions.

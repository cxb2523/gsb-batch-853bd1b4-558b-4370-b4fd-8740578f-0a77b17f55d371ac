---
"@canvas-tile-engine/renderer-canvas": patch
"@canvas-tile-engine/renderer-server": patch
---

Fix static layer lifecycle in the Canvas2D pipeline. Re-registering `drawStaticRect`, `drawStaticCircle`, or `drawStaticImage` with an existing `cacheKey` now removes the previous blit callback from its layer before the new one is registered, so the scene no longer paints two stacked layers for one key, and the old offscreen bitmap is released with the old registration. `removeDrawHandle`, `clearLayer`, and `clearAll` now release the offscreen canvases owned by the static registrations they remove, while other cache keys keep their bitmaps. A pixel-ratio re-record that fails keeps the previous bitmap and is not retried on later frames until the ratio changes again; a successful re-record replaces it and blitting continues at the new ratio. Dynamic draws, culling, clipping, and layer ordering are unchanged.

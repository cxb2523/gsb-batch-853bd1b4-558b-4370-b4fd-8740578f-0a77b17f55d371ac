# ADR 021: Graphics quality as one state across scenes

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-01 |
| **Deciders** | Contributors |

## Context

[ADR 020](020-client-side-graphics-quality.md) added the client-only graphics quality panel
(`src/quality.js`, `src/quality-ui.js`) and applied it from `applyQuality()` in `src/main.js`.
The town (`lobby`) and the lake (`lago`) are separate scenes: only one is drawn at a time, and
the lake is built lazily the first time a player walks through the portal ([ADR 016](016-scenes-share-one-durable-object.md),
`useWorld`). Two problems followed:

- **The settings object lived, but their effect drifted.** `applyQuality()` ran on a quality
  change and once at startup, but nothing re-applied it when the scene changed, so objects the
  new scene built (the lake's lamp, its halo, its benches) were only partly in step, and the
  "apply once" model made resolution and the fps cap look scene-specific even though the
  renderer and the loop are shared.
- **A real bug: lamp shadows came back under low quality.** `applyQuality()` turned every
  shadowed light's `castShadow` off, but the per-frame `updateShadowLamps()` was not gated on
  `quality.shadows`. With shadows off, its "the nearest two lamps cast a shadow" invariant saw
  zero casters and immediately handed two town lamps their shadows back. The panel said "low"
  while the renderer still drew lamp shadows — the highlight/screen mismatch players saw.

## Decision

Make graphics quality **one state** that is persisted, re-applied on every scene build and every
change, and whose panel always reflects the effective values, with a quality-aware object
lifecycle:

- **One canonical state.** `setQuality` normalizes (`normalizeQuality`) before storing and
  applying, so `detectPreset`, the badge and the per-feature highlights can never disagree with
  the applied values. Storage is unchanged (a mode string for `full`/`low`, a JSON object for
  `custom`), and a `storage` event adopts a change made in another tab. The initial read at
  startup is what makes a reload/reconnect pick the saved choice back up.
- **Pure UI inputs.** The panel's rows move to `QUALITY_ROWS` in `src/quality.js`, and a button's
  highlight is decided by `activeOption()` / the badge by `detectPreset()`. A unit-test coupling
  check keeps every preset value an offered option, so a highlight can always land on the truth
  (including `custom`).
- **Re-apply on scene build.** `useWorld()` ends with `applyQuality()` (guarded by `qualityReady`),
  so resolution, the fps schedule, shadow enable, lamp halos, wet shine and rain/splash counts are
  re-established on whatever the new scene holds. The loop already reads `quality.fpsCap` live and
  `resize()` preserves the pixel ratio, so the cap and the resolution keep working in the new
  scene's frames.
- **Gate the shadow manager.** `updateShadowLamps()` returns immediately when `quality.shadows`
  is off, and `applyQuality()` clears every lamp's `castShadow` first (`clearLampShadows()`), so
  "shadows off" means no lamp casts one — the bug above.
- **Quality-aware creation, no stale objects.** Shadow maps are allocated by three.js only when a
  shadow-casting light renders with `renderer.shadowMap.enabled`, so under low quality none are
  built; turning shadows back on allocates them cleanly. The lake lamp is built without its halo
  sprite under low quality (`createLampPost(x, z, { glow })`, `lakeKit().lamp`), and
  `syncLakeLampGlow()` builds it when lighting effects come back on — and disposes it when they
  are turned off again. Lamp light/sprite registrations are made idempotent
  (`lampLights`/`lampGlows`/`shadowLights` never gain a duplicate), and a rebuilt lake resets the
  sprite it tracks. The lake stays cached between visits (a deliberate perf choice), so the
  registries are stable across any number of lobby↔lago switches.

## Alternatives considered

| Alternative | Why not |
|---|---|
| **Rebuild (dispose + recreate) the lake on every switch, and rebuild shadows with it** | Throws away the lake's ~5 MB of geometry/materials on each visit for no player-visible gain, and disposing a lake built from the town's borrowed pieces risks freeing shared town resources. Caching + idempotent registration + re-apply gives the same guarantees far more cheaply. |
| **Keep everything always created and only toggle visibility** | Simpler, but "not created under low quality" is the point: a lamp's six shadow maps and its halo are the expensive parts, and building them only to hide them keeps the GPU memory and the first-frame cost. |
| **Push scene id into the quality key (`quality:lago`)** | Quality is one player preference, not a per-place one; separate keys would let the two scenes disagree and reintroduce the drift the task sets out to remove. |

## Consequences

- The panel, the rendered scene and `localStorage` agree everywhere and after any number of
  scene switches or a reload/reconnect; a hand-picked mix shows as `custom`.
- Low quality no longer builds lamp shadow maps or the lazily-built lake lamp's halo, and turning
  full back on restores them once, with no leftover objects.
- `npm run sample:quality` checks all of this end to end offline (headless Chrome, real scene
  switches, two rounds each for `low`/`custom`/`full`), and the pure helpers are covered by
  `npm test`. The `window.__lofi` handle it uses is dev-only and stripped from the build.
- Future scenes/lights must be created through the same `quality` reads (or re-applied via
  `useWorld`/`applyQuality`) to stay covered — the same rule ADR 020 already set for lamps.

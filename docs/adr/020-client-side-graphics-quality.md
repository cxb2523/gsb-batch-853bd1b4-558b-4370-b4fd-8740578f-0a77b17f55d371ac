# ADR 020: Client-side graphics quality and low-performance mode

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-11-29 |
| **Deciders** | Contributors |

## Context

Lofi Lobby runs real-time 3D rendering in three.js with dynamic shadows (sun/moon directional shadow map plus 6-face point-light shadow maps on road, pond, and lake lamp posts), additive lamp halos, wet-street Phong specular shaders during rain, up to 1,800 rain drops + 400 splashes, fireflies, animated water/waterfalls, and an uncapped `requestAnimationFrame` loop.

On integrated GPUs, older laptops, and phones, players may want to trade visual richness for smoother frame rates and lower battery/GPU heat without altering the default experience for everyone else or touching multiplayer synchronization.

## Decision

Add an **integrated, client-only graphics quality system** (`src/quality.js`, `src/quality-ui.js`, `src/quality.css`), defaulting to `"full"` (unchanged visuals) and persisted in `localStorage` under `"quality"` with zero server or WebSocket protocol changes:

- **Presets (`full` / `low`) plus per-feature toggles (`custom`).** Clicking the gauge button (`#quality`) opens a compact glass settings panel (`#quality-panel`) with one-click `full` and `low (L)` presets plus individual controls for every setting; pressing `L` toggles immediately between `full` and `low`.
- **Dynamic shadows (`shadows`).** Disables `renderer.shadowMap.enabled` and sets `castShadow = false` on the directional light and all shadowed lamp point lights (including the lazily built Lago lamp post in `lakeKit().lamp`, while keeping fair-ride lamps unshadowed), allowing `WebGLLights` to compile lighter non-shadow shaders and skipping `updateLampShadows` tracking. The cheap contact circle under feet remains so trainers still feel grounded.
- **Lighting effects (`lights`).** Hides lamp halo sprites (`lampGlows`), zeroes flickering candle point light (`benchGlow`), and skips/zeroes the `prepareWet()` Phong specular street-shine shader swap during rain.
- **Rain detail (`rain`).** Scales drawn rain streaks (`rainGeometry.setDrawRange`) and instanced splashes (`splashGeometry.instanceCount`) to 35% (`0.35`) in light mode while keeping ring-buffer indices bounded and re-wrapping newly enabled drops around the player when switching back to `full`.
- **Ambient animations (`ambient`).** Freezes decorative client-only effects—fireflies, candle flame scale wobble, water/waterfall shader & UV motion, empty swing sway, and owl flights—while leaving multiplayer-synced rides (`carousel`, `wheel`, `coaster`), the capybara, and cats untouched.
- **Render resolution (`renderScale`) and FPS limit (`fpsCap`).** `low` renders at `0.75` pixel ratio (~44% fewer pixels, masked by pixel art) and caps frames at `30` fps via a fixed schedule (`nextFrameDue` in `src/quality.js`) before `clock.getDelta()` so movement speed stays constant and returning from background tabs does not burst. `fpsCap` supports `"off"`, `"mobile"` (30 fps on coarse-pointer devices only), and `"30"`.

## Alternatives considered

| Alternative | Why not |
|---|---|
| **Force lower quality automatically on mobile or low FPS** | Auto-downgrading surprises players when visuals suddenly vanish and can oscillate near thresholds; explicit opt-in presets plus a `"phones"` FPS cap option keep the default predictable. |
| **Only expose a binary `L` toggle with no settings panel** | Players on mid-range laptops or phones often want only shadows off or a mobile-only 30 fps cap while keeping full rain or ambient details; one compact panel covers both one-click `low` and custom mixes. |
| **Pause rides, capybara, or cats in low mode** | Those elements are clock-synchronized across all players in the scene and have interactive seats/feeding; disabling only decorative client-side animations preserves multiplayer consistency. |

## Consequences

- Default behavior (`"full"`) is identical to `main`; nothing changes until a player clicks the graphics button or presses `L`.
- Pure preset normalization, persistence, particle scaling, and frame-schedule logic live in `src/quality.js` and are covered by `test/quality.test.js` (`npm test`).
- Future scenes or shadow-casting lights that borrow `lakeKit()`-style factories must wire their lights into `shadowLights` and `lampGlows` so quality toggles cover them automatically.

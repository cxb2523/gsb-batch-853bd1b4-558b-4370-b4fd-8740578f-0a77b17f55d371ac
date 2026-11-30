# AGENTS.md

**Language:** Comments, documentation, commit messages, and PR descriptions should be in English. User-facing i18n covers eight locales aligned with ran.chaxus.com (`en`, `zh-CN`, `ja`, `es`, `pt`, `ko`, `de`, `fa`) via `ran-locale`.

Cordon is a **technology exploration project**: a first-person shooter in the browser with a hand-written WebGPU renderer and no runtime dependency on three.
Goals: extreme visual quality, 120 FPS, latest browsers only. Live entry point: [cordon.chaxus.com](https://cordon.chaxus.com).

Read first: `changelogs/` (process, by date) → `docs/` (assessment and roadmap) → README / docs for the module you will change (renderer: `src/engine/render/WEBGPU.md`).

## Layout

```
src/engine/
  gpu/          WebGPU renderer, baking, post-processing; RenderList only (render-list.ts); must not import game code
  gpu/wgsl/     All WGSL sources (bake / post / scene / sky / custom / water / util; ?raw import; shader-sources.ts lists assembled shaders)
  render/       createRender: scene container and camera; each frame extracts RenderList for gpu (quality tier, lightning, reflection pre-pass); extract.ts turns scene graph into RenderList; resources.ts assigns ids and packs geometry / textures / identities
  math/ three/  three-compatible shim (scene graph and math); `three` alias points here; semantics follow three r180
  core/         Events, RNG, shared utilities, quality tiers (prelude.ts)
  world/ props/ materials/ physics/ systems/   Levels, props, materials, physics, gameplay (fx, audio, HUD, weapons, enemies)
src/shell/ src/i18n/   Launch shell (language switch, style injection) and multilingual copy
  i18n/locale.ts       Shared locale registry + `ran-locale` persist (cookie on `.chaxus.com`)
  i18n/locales/        Per-locale UI catalogs (en is the key source of truth)
changelogs/     Process log, `YYYY-MM-DD-summary.md`
docs/           Architecture assessment, performance roadmap, AAA gap, tech selection, design notes
```

## Locales (sync with atlas / ran)

Eight locales match [ran.chaxus.com](https://ran.chaxus.com/): `en`, `zh-CN`, `ja`, `es`, `pt`, `ko`, `de`, `fa`.
Registry: `src/i18n/locale.ts`. Catalogs: `src/i18n/locales/<code>.ts` (English keys are authoritative; `pnpm test` checks key/placeholder parity).

- **Storage key:** `ran-locale` (BCP-47 value). Legacy `cordon-locale` (`en`|`zh`) is migrated.
- **Cross-site sync:** also write a cookie on `.chaxus.com` so [chaxus.com](https://chaxus.com) / [ran.chaxus.com](https://ran.chaxus.com) can read the same preference. Query `?lang=` wins when present.
- **UI:** Settings → language via ranui `<r-select>` / `<r-option>` on one row with its label (`.row-lang`; native labels; add a locale = one option). Short option sets (map / graphics / radio) stay custom `.seg` chips. Do not add a floating corner switch.
- **Radio TTS:** `src/i18n/voice.ts` picks the SpeechSynthesis voice for the active locale; if that pack is missing, fall back to English voice + English `fallbackText` (HUD subtitles stay localized). Pass `fallbackText` via `hudRadioCopy` / `translateFor('en', …)`.
- **Adding a locale:** one row in `locale.ts`, one file under `locales/`, wire it in `messages.ts` / `catalogs`. Keep 信达雅 tone; preserve `{placeholders}` and `<kbd>` markup.

## Rules

- Shaders live in `gpu/wgsl/*.wgsl`; do not embed WGSL strings in TS. After shader changes run `pnpm test:e2e`; the `?shadercheck=1` case compiles every shader with the browser compiler. New shaders go in `gpu/shader-sources.ts`.
- Layers: `gpu/` reads only `RenderList` (`gpu/render-list.ts`); it does not read the scene graph, materials, geometry, or texture objects (those arrive as resource ids and packed content) and must not import world / props / systems. Game scene conventions (layers, material types and names, userData params) belong only in `render/extract.ts`. For custom WGSL materials set `material.userData.gpuSpec = '<spec name>'` at creation (specs in `gpu/custom-specs.ts` / `water-specs.ts`; telegraph cone is `'telegraph'`, renderer built-in shading). Do not identify materials by name. `world/` must not import `systems/` (only systems may depend on world; guard tests enforce); shared data goes in `core/` (e.g. `core/run-variations.ts`).
- Shim math must match real three: changes under `math/` need oracle tests (`three-oracle` is three@0.180.0 devDependency, tests only).
- Do not trade visual quality for frame rate; quality is controlled only by quality tiers and automatic downshift.
- No WebGL fallback; do not add three back as a runtime dependency.
- Performance changes need before/after benchmarks: same conditions, alternate with baseline, take median (see `docs/performance-roadmap.md`).
- When a piece of work is done, add an entry under `changelogs/` (format in `changelogs/README.md`); if behavior changes, update the matching docs.

## Commands

| Command          | Purpose                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `pnpm dev`       | Vite dev server                                                                                  |
| `pnpm typecheck` | `tsc --noEmit`                                                                                   |
| `pnpm test`      | vitest (shim oracle, gpu unit tests, gameplay unit tests)                                        |
| `pnpm build`     | typecheck + production build                                                                     |
| `pnpm test:e2e`  | Playwright on `pnpm preview`; build first                                                        |
| `pnpm bench`     | Alternating benchmarks (`scripts/bench.mjs`, server running; `--uncapped`, `--dpr`, `--variant`) |
| `pnpm fmt`       | oxfmt; format-only commits separately                                                            |

Debug: `?noaudio=1` mute, `?dynres=0` disable dynamic resolution, `?q=<tier>` quality tier, `?cells=<meters>` static scene chunk merge size (0 = no chunking, default 24, see `world/level.ts`); `window.__stats()` frame stats, `window.__G` game context.

## Commits

- Messages: `feat: / fix: / perf: / chore: / refactor: / docs:` + description; stage only target files.
- Main branch merges via PR only.

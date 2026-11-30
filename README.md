# Cordon

[![Play](https://img.shields.io/badge/play-cordon.chaxus.com-0b0d0f?style=flat-square)](https://cordon.chaxus.com)
[![License: MIT](https://img.shields.io/badge/license-MIT-0b0d0f?style=flat-square)](LICENSE)

**Cordon** is a free first-person shooter that runs in the browser on a hand-written WebGPU renderer. No game engine,
no Three.js at runtime, no texture, model or audio downloads: every building, weapon, texture, sound and piece of music
is generated in your browser.

![Cordon title screen: a rainy container quay at dusk](public/og.jpg)

**Play:** [cordon.chaxus.com](https://cordon.chaxus.com) — needs a browser with WebGPU (recent Chrome, Edge, Safari or
Firefox). Install it as an app from the browser menu (PWA); repeat visits load from the service worker.

## The game

Inside the cordon, the machines still follow the last order they were given. Three missions in a rainy harbour, played
in order, each ending at an exit that leads to the next:

| Mission                          | Objective                                                                        |
| -------------------------------- | -------------------------------------------------------------------------------- |
| **Railyard** (North Spur)        | Take the gate keycard, then hold the gate panel while it charges                 |
| **Harbour Office** (North Basin) | Shut down three beacons                                                          |
| **Pier 9** (container yard)      | Cut two power feeds, destroy the signal mast's cores, escape to the boat in time |

Five weapons with fictional names modelled on well-known guns — an AK-pattern rifle, an MP5-pattern SMG, a pump
shotgun, a Glock-pattern pistol and an AWM-pattern bolt-action sniper with a scope. Ammo boxes and medkits are marked in
the world and taken with the use key. A daily run, challenges, eight UI languages and accessibility options round it out.

### Controls

|                       | Keyboard and mouse                         | Gamepad              | Touch                         |
| --------------------- | ------------------------------------------ | -------------------- | ----------------------------- |
| Move / look           | `W` `A` `S` `D` / mouse                    | sticks               | left thumb / right thumb      |
| Fire / aim            | left / right button                        | RT / LT              | `FIRE` / `AIM`                |
| Reload                | `R`                                        | `X`                  | `RLD`                         |
| Use / take            | `E` (hold for objectives, tap for pickups) | `Y`                  | `USE` (appears when in reach) |
| Jump, sprint, crouch  | `Space`, `Shift`, `C` or `Ctrl`            | A, L3, B             | `JUMP`                        |
| Weapons               | `1`–`5`, wheel, `Q` last                   | D-pad → next, ↓ last | tap the weapon strip          |
| Melee, fire mode      | `F` or `V`, `B`                            | RB or R3, D-pad ←    | mode button (rifle, SMG)      |
| Grenade launcher, EMP | `G`, `T`                                   | LB, D-pad ↑          | —                             |
| Pause                 | `Esc` or `P`                               | Start                | `II`                          |

Keys can be rebound in Settings, which also hold the quality preset (low to ultra; defined in `core/prelude.ts`),
sensitivity, field of view, invert Y, aim assist (off by default), volume, radio voice, language, map, mutations,
fullscreen and accessibility. Phones play best in landscape; portrait works too.

## What is in it

- **Renderer** (`src/engine/gpu`): physically based lighting, sky and per-building interior probes, cascaded soft
  shadows, planar reflections on the wet ground, puddles with rain ripples, procedurally baked materials (ground and
  walls at 2048 on high), HDR post chain, MSAA, dynamic resolution and automatic quality steps.
- **Viewmodel**: procedural weapons with rounded edges, wood and cerakote finishes and curvature-based edge wear,
  skinned arms and gloves, a camera-fixed light rig, recoil, breathing, aim sway and movement inertia.
- **Everything procedural**: buildings with real windows and floors, props, enemies, materials, 60+ synthesized sound
  effects and a dynamic score.
- **Loading**: a service worker precaches the build; procedural results are cached for the next visit.

## Project layout

| Path                            | What                                                                        |
| ------------------------------- | --------------------------------------------------------------------------- |
| `src/engine/gpu`                | WebGPU renderer (WGSL in `gpu/wgsl`); reads only the `RenderList`           |
| `src/engine/render`             | Scene → `RenderList` extraction, automatic quality steps                    |
| `src/engine/systems`            | Game systems: player, weapon, enemies, HUD, audio, input, missions, pickups |
| `src/engine/world`              | Levels, buildings, ground, water                                            |
| `src/engine/props`, `materials` | Procedural props and baked materials                                        |
| `src/i18n`                      | Eight locales                                                               |
| `build/`                        | Build steps for `vite.config.ts`: service worker, license notices, chunks   |
| `public/`                       | Manifest, icons, `robots.txt`, `sitemap.xml`, `llms.txt`                    |
| `e2e/`, `scripts/`              | Playwright tests, benchmarks                                                |
| `docs/`, `changelogs/`          | Design notes and roadmaps; a process note for every change                  |

Coding agents (and people) start at [`AGENTS.md`](AGENTS.md); [`llms.txt`](public/llms.txt) describes the game for AI
search.

## Development

```bash
pnpm install
pnpm dev
```

| Command          | Purpose                                                              |
| ---------------- | -------------------------------------------------------------------- |
| `pnpm typecheck` | `tsc --noEmit`                                                       |
| `pnpm lint`      | oxlint (`--deny-warnings`)                                           |
| `pnpm fmt:check` | oxfmt                                                                |
| `pnpm test`      | vitest: shim parity, GPU units, gameplay                             |
| `pnpm build`     | typecheck + production build                                         |
| `pnpm test:e2e`  | Playwright against `pnpm preview` (build first)                      |
| `pnpm bench`     | Alternating benchmarks (`scripts/bench.mjs`, needs a running server) |
| `pnpm deploy`    | Build and publish to Cloudflare Pages                                |

URL parameters for debugging: `?q=<low|medium|high|ultra>`, `?level=<railyard|office|berth4>`, `?lang=<locale>`,
`?noaudio=1`, `?dynres=0`, `?seed=<n>`, `?cells=<m>`, `?show=weapon`. In the console: `window.__stats()`,
`window.__G`.

Further reading: [performance roadmap](docs/performance-roadmap.md), [AAA gap analysis](docs/aaa-gap-analysis.md),
[technology choice](docs/tech-selection.md), [architecture](docs/architecture.md), [design notes](docs/design-notes.md).

## Languages

English, 简体中文, 日本語, Español, Português, 한국어, Deutsch and فارسی — the same eight as
[ran.chaxus.com](https://ran.chaxus.com/). The choice is stored as `ran-locale` (and a `.chaxus.com` cookie) so it is
shared with [chaxus.com](https://chaxus.com) and ran. Radio voice uses the browser's speech voices and falls back to
English when a language pack is missing.

## License

MIT — see [LICENSE](LICENSE) and [NOTICE](NOTICE). By [chaxus](https://chaxus.com/) ·
[github.com/chaxus/cordon](https://github.com/chaxus/cordon).

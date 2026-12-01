# vue-player playground

Local, fully offline demo for verifying **source-switch state convergence**:
quality menus, manual quality preferences and subtitle tracks must settle into
a clean state every time the source changes.

## Samples

All media is generated locally (no network streams) into `public/samples/`:

| Source | Path                                 | Renditions                        | Subtitles                  |
| ------ | ------------------------------------ | --------------------------------- | -------------------------- |
| HLS A  | `public/samples/stream-a/index.m3u8` | 1080p / 720p / 480p               | English (default), Русский |
| HLS B  | `public/samples/stream-b/index.m3u8` | 720p / 480p / 360p — **no 1080p** | English (default), Русский |
| MP4    | `public/samples/movie.mp4`           | none — quality row hidden         | English only (default)     |

Regenerate them with ffmpeg (uses `ffmpeg` on `PATH`, or `FFMPEG_PATH`):

```sh
pnpm --filter @vue-player/playground-vue generate-samples
# or: FFMPEG_PATH=/path/to/ffmpeg node scripts/generate-samples.mjs
```

## Run

```sh
pnpm playground
```

The **Convergence inspector** card mirrors the live player state (available
levels, current quality, subtitle track) so menu and state can be compared at
every switch. Follow the _Verification script_ in the sidebar:

1. On **HLS A**, choose **720p** (Settings → Quality) and **Русский**
   (Subtitles).
2. Switch to **HLS B**: the level list swaps immediately, **720p is restored**
   and the Russian overlay keeps working.
3. On HLS A choose **1080p**, then switch to **HLS B**: the menu honestly shows
   **Auto** because HLS B has no 1080p level.
4. Switch to **MP4**: the **Quality row disappears** and subtitles fall back to
   the English default (Russian does not exist for this source).
5. Switch back to **HLS A**: the 1080p preference is restored.
6. At every switch, old subtitle cues vanish instantly — no stale overlay.

## Headless smoke test

With the dev server running, a CDP-driven headless Chrome script automates the
exact scenario above (it lives outside the repo in the local `tools/` directory
to keep the repo free of browser-automation dependencies):

```sh
node ../../tools/cdp-smoke.mjs http://localhost:5173/
```

Unit-level coverage for the same convergence rules lives in
`packages/vue/tests/` (composable tests with an hls.js double, plus rendered
component tests).

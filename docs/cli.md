# Command line

```text
motlab render <project> [out.mp4] [--scale 2] [--only 3] [--parallel 3] [--qp 22] [--codec hevc]  all scenes and audio in project.json, as one MP4
motlab new <folder>                               a new project: a copy of the sample project to start from
motlab start [--domain viewer.example.com]       the viewer in the background at http://127.0.0.1:4173, one for all projects
motlab edit   [project]                           open a project in the viewer, starting it first if needed
motlab stop | restart                             end the viewer, or start it again from the same folder
motlab working <project> [text] [--note 3,5] [--scene 2] [--done]  show in the open viewer what the agent is working on
motlab history <project> [on | off | restore <id> [--file f]]  the project's checkpoints
motlab stills <page.html> <outDir> <t1> <t2> ...  single frames as PNG or JPEG
motlab stills <project> <outDir> <t1> <t2> ...    frames of the whole video at those times
motlab video  <page.html> <out.mp4> [options]     one page as an MP4
motlab events <page.html> <out.json>              the page's EVENTS, for syncing sound
motlab depth  <image> [<image> ...] [--cpu]       a depth map of each photo or frame, for parallax layers
motlab matte  <clip> --click x,y [...]            which pixels are one object in every frame of a clip
motlab help                                       this list and the engine folder (also motlab --help or -h)
motlab version                                    the installed version, such as 0.4.0 (also motlab --version or -v)
motlab doctor                                     check Node, Chrome, ffmpeg, the skill's Python packages and earshot
motlab setup [--skill <target>] [--update] ...    copy the skills to agent folders after npm install -g, and add the command if needed
motlab update [--dry-run]                         the newest motlab (from GitHub, or the npm commands that get it), and the skills copied again where they were installed
motlab uninstall [--dry-run] [--yes]              remove the skills, ~/.motlab, the cache folder and a clone's command
```

The viewer commands are described in [the viewer](viewer.md), `motlab working` in [Live updates](viewer.md#live-updates), `motlab history` in [History](viewer.md#history), `--domain` in [On a VPS with a domain](viewer.md#on-a-vps-with-a-domain), `motlab setup` in [From npm](install.md#from-npm), `motlab update` in [Updating](install.md#updating) and `motlab uninstall` in [Removing](install.md#removing).

`<project>` is a folder with `project.json`, or a project file in it such as `video/project-tiktok.json` (a [version](projects.md#versions)). `motlab help` (or `motlab --help`) prints the same list and the engine folder.

## Single pages

```bash
motlab stills page.html outDir 0.5 2 4.25
motlab video page.html out.mp4 --fps 25 --scale 2
motlab events page.html events.json
```

`stills` writes files named after the time with two decimals, for example `0.50.png`, `2.00.png` and `4.25.png`, or JPEG with `--format jpg`. Times that round to the same name, or the same time twice, get `-2`, `-3` and so on: `1.001 1.004 2` writes `1.00.png`, `1.00-2.png` and `2.00.png`. Another run replaces files of the same name. Its default scale is 1.

Given a project folder or project file instead of a page, `stills` takes times of the whole video and draws each frame as the render would there: the scene or the transition, with `SCENE_START` and the [overlays](projects.md#overlays). It opens every scene once first, to lay the scenes out.

`stills`, `events` and `video` serve the nearest folder above the page that has a `project.json`, the same folder the viewer serves, so a scene can load `../` files. A page outside a project is served from its own folder. Pass `--root` to serve another folder.

When the page throws while loading, the error names the file, line and column, for example `SyntaxError: Illegal return statement (/scenes/bad.html:4:1)`.

## Depth maps

*Experimental*: its options may still change in a 1.x release ([stability](stability.md)).

```bash
motlab depth photo.jpg frame-0040.png
motlab depth photo.jpg --cpu
```

`depth` writes `photo.depth.png` next to each image, as large as the image: a grey picture where nearer is lighter. It is for cutting a photo into layers for parallax (`skills/motlab/scripts/depth_layers.py`, then `/__motlab/camera.js` in the scene); the skill's `references/motion-and-libraries.md` has the steps. JPEG, PNG, WebP, AVIF and BMP are read.

The model is [Depth Anything V2 Small](https://huggingface.co/onnx-community/depth-anything-v2-small) (Apache 2.0), run by [transformers.js](https://github.com/huggingface/transformers.js) 4.3.2 in headless Chrome: through WebGPU on the GPU in half precision when Chrome has it, else on the CPU in 8-bit (`--cpu` asks for the CPU). It measures depth and makes no picture. The first run downloads transformers.js and the ONNX runtime from jsDelivr and the model from Hugging Face, about 70 MB (27 MB more for the CPU model), into a Chrome profile kept in the cache folder (`depth-chrome` in `MOTLAB_CACHE_DIR`); later runs need no network. The profile was 107 MB after the first run.

On the test laptop (Windows, RTX 3060 Laptop) the first run took 16 s with the download, and a later one 2.4 s in all for an 800x800 photo, of which the map took 0.2 s. Several images in one command load the model once. On the CPU the same photo took 3.9 s. Not tried: macOS, Linux, and a machine whose Chrome has no WebGPU.

## Mattes

*Experimental*: its options may still change in a 1.x release ([stability](stability.md)).

```bash
motlab matte footage/room.mp4 --click 910,540 --click 960,470 --name chair
motlab matte footage/street.mp4 --at 2.5 --click 640,400 --exclude 700,380 --range 2,8 --name person
motlab matte footage/hand.mp4 --points nail --name finger
```

`matte` finds which pixels are one object in every frame of a clip, so a scene can draw animation behind it (`/__motlab/comp.js`; the skill's `references/on-footage.md` has the steps). Give where the object is at `--at` seconds into the clip (default 0), in the clip's pixels: `--click x,y` on it (as many as needed), `--exclude x,y` on things next to it that are not part of it, or `--box x1,y1,x2,y2` around it. `--points name` asks with a points track from `skills/motlab/scripts/track.py` in every frame instead, and `--not name` with one that is not the object. `--range from,to` does only that part of the clip, in seconds. `--name` (default `matte`) names the result, so a clip can have several.

It writes `<clip>.<name>.matte.webm` next to the clip and adds an entry to `<clip>.track.json`, the file the tracks go in, with a score from 0 to 1 per frame (0 where the object was not found). The matte is SAM's own mask: 256 x 256 over the whole frame, a grey picture where 128 is the edge, encoded as lossless VP9. The page enlarges it and sets the edge's softness.

The model is [SAM 2.1 tiny](https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX) (Apache 2.0), run by transformers.js in headless Chrome like `depth`, which has SAM 2 for single pictures only. So the object is carried from frame to frame as SAM-PT does it: each frame is asked with three points inside the last frame's mask and the box around it, or with the points track, and of SAM's three answers the one that overlaps the last frame's most is kept, so the object does not turn into its neighbour. A frame whose answer overlaps the last one by less than 0.3 keeps the last frame's matte with a score of 0. The first run downloads about 80 MB into the same Chrome profile as `depth`.

On the test laptop: a chair in a 12 s, 1920 x 1080 clip with the camera moving (288 frames) in 90 s, 0.3 s a frame, every frame with a score of 0.92 or more; the lamp in front of it (a thin arc and a rod) in 88 s. A disc crossing a made 640 x 360 clip overlapped the true disc by 0.98 on average and 0.92 at least over 48 frames. Before keeping the mask that overlaps the last one, the chair turned into the wall after 40 frames. Not tried: people, hair, fast motion, the CPU, macOS and Linux.

## Options

`render` takes `--scale`, `--only`, `--parallel`, `--qp` and `--codec` (the last two also from `project.json`); the rest are for `video` (and `--root`, `--chrome`, `--scale` and `--format` for `stills`, and `--root` and `--chrome` for `events`).

| Option | Meaning |
|---|---|
| `--fps` | Frames per second, default 24 (`render` takes it from `project.json`) |
| `--scale` | Passed to the page as `?scale=`. 2 turns a 1920x1080 page into 4K. Default 2 for video and render, 1 for stills |
| `--audio` | Audio file to mux in (AAC 320k, or 16-bit PCM for `prores4444`), cut to the video length |
| `--encoder` | `auto`, `hw` or `sw`, see [encoder choice](rendering.md#encoder-choice) |
| `--codec` | `auto`, `h264`, `hevc` or `prores4444`. H.264 is kept unless HEVC is clearly faster; `prores4444` writes a `.mov` with alpha and PCM audio |
| `--workers` | Split the frames over this many Chrome processes and join the parts with ffmpeg concat (default 1) |
| `--qp` | Constant QP for encoders that support it (default 18 for H.264, 20 for HEVC; lower is better and larger) |
| `--bitrate` | Use variable bitrate at this many Mbit/s instead of constant QP |
| `--mux` | `auto`, `mediabunny` or `raw`. Auto tries the in-page MP4 muxer, then a raw bitstream wrapped by ffmpeg |
| `--reprobe` | Time the encoders again instead of using the saved timings |
| `--only` | Re-render only these scenes (1-based, comma separated), for example `--only 3` or `--only 3,5`, and reuse the cached parts of the rest. The transitions touching a re-rendered scene are re-rendered too. The cache holds the last render's parts, so pass the same `--scale` as that render. Only for `render`, see [Rendering a project](projects.md#rendering-a-project) |
| `--parallel` | How many scenes and transitions `render` renders at once, each in a tab of its own; the Chrome processes are reused across parts. Default 3, or fewer on a machine with under 12 CPU threads or 3 GB of free memory. 1 renders them one after another. See [Rendering a project](projects.md#rendering-a-project) |
| `--root` | Folder to serve. Default is the nearest folder above the page with a `project.json`, else the page's folder |
| `--chrome` | Path to Chrome. Default: found automatically, or the `CHROME` environment variable |
| `--format` | `png` or `jpg`, for `stills` |

`--gpu` is accepted and ignored, so older commands that pass it keep working. Chrome runs with `--enable-gpu --force_high_performance_gpu --enable-unsafe-swiftshader` (set `MOTLAB_GPU=default` to leave out `--force_high_performance_gpu` and stay on the default/integrated GPU); the last lets WebGL fall back to software where there is no GPU. When motlab runs as root, as in a container or on a VPS logged in as root, Chrome also gets `--no-sandbox`, because Chrome refuses to start as root without it; motlab only opens the user's own pages.

## Environment

| Variable | Meaning |
|---|---|
| `CHROME` | Path to Chrome or Chromium |
| `MOTLAB_GPU` | Set to `default` to leave out `--force_high_performance_gpu` so headless Chrome uses its default (integrated) GPU. Useful on dual-GPU laptops whose discrete GPU has no hardware video encoder |
| `MOTLAB_VIEWER_PASSWORD` | The viewer's password with `motlab start --domain` or `motlab restart` on a domain, at least 12 characters. See [On a VPS with a domain](viewer.md#on-a-vps-with-a-domain) |
| `MOTLAB_CACHE_DIR` | Where the encoder timings, the cached scene parts and the depth model are saved. Default `%LOCALAPPDATA%\motlab` on Windows, `~/.cache/motlab` elsewhere |

## Page contract

A scene page must have:

- `<canvas id="c">` with even width and height (H.264 and HEVC need them)
- `window.renderAt(t)`, which draws the frame at `t` seconds and may be async
- `window.TOTAL`, the length in seconds
- `window.ready`, a promise that resolves when fonts and assets are loaded

And may have:

- `window.EVENTS`, a list of `{ name, t }` for placing sound effects on beats
- support for `?t=` (show one frame, for opening the page by hand) and `?scale=` (the resolution multiplier)

The renderer and the viewer set `window.SCENE_START` before the first `renderAt`: where `t = 0` of the page falls in the whole video, in seconds, and 0 for a page rendered on its own. A page reads it inside `renderAt`, since it is not there yet while the page loads, and its `TOTAL` must not depend on it ([Where a scene starts](projects.md#where-a-scene-starts)).

The frame count is `round(TOTAL * fps)`, and frame `f` is drawn at `t = f / fps`. The page itself is never edited by the renderer: `src/page/runtime.js` is injected and drives it.

# Stability

From 1.0, motlab follows [semantic versioning](https://semver.org). This page says what that covers: what keeps working on every 1.x release, what may still change, and what is motlab's own business.

## Stable

A project, a script or an agent that uses these keeps working on every 1.x release. A change that would break one of them waits for 2.0.

- The [page contract](cli.md#page-contract): `<canvas id="c">`, `window.renderAt(t)`, `window.TOTAL`, `window.ready`, `window.EVENTS`, `window.SCENE_START`, `?t=` and `?scale=`, and the frame rule (`round(TOTAL * fps)` frames, frame `f` drawn at `t = f / fps`).
- [`project.json`](projects.md) and the other versions of a project beside it: `fps`, `scenes` (a path, or `{ file, transition }`), a transition's `type` (a built-in name or a `.glsl` file), `duration`, `ease`, `params` and `layer`, `audio` with `file`, `start`, `volume`, `from` and `duration`, `overlays`, `qp`, `codec` and `beats`.
- The commands and options in [the command line docs](cli.md), and the [environment variables](cli.md#environment): `render`, `new`, `start`, `edit`, `stop`, `restart`, `working`, `history`, `stills`, `video`, `events`, `doctor`, `setup`, `update`, `uninstall`, `help` and `version`.
- What the viewer writes for the agent: `selection.json` and `selection/<n>.png` ([selection.json](viewer.md#selectionjson)).
- The page libraries `/__motlab/footage.js`, `/__motlab/cuts.js`, `/__motlab/motion.js` and `/__motlab/transitions.js`, the module form of an overlay and of a layer transition, and the files they read: `cuts.json` and `beats.json`.

## Experimental

These work and are tested, and their options may still change in a 1.x release, as real videos show what they need. Such a change is named in the changelog. They are marked *Experimental* where they are documented.

- `motlab depth` and `motlab matte`, and the mattes they write.
- `/__motlab/camera.js`, `/__motlab/sprite.js` and `/__motlab/comp.js`.
- `<clip>.track.json`, which `track.py`, `blender/solve.py` and `motlab matte` write and `comp.js` reads.

An experimental part becomes stable in a minor release, which says so in the changelog and on this page.

## Internal

These can change in any release:

- The Node modules in `src/`. The npm package exports only its command and its `package.json`, so `import '@motlab/cli/src/render.js'` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
- The viewer's own page and routes, apart from `/__motlab/*.js` and the files above.
- The cache folder, `~/.motlab/`, and the history in a project's `.motlab/` folder. They are read through `motlab history` and the viewer.
- The exact bytes of a render. A new release may encode the same frames differently, with the same size, frame count and colour tags.
- The skills: their instructions, references, templates and helper scripts change in any release to make better videos. A video they built uses the stable parts above, so it keeps rendering.

## Deprecation

A stable part that is going away is deprecated first. It keeps working through 1.x, prints a warning that names what to use instead, and the changelog lists it under *Deprecated*. It is removed in 2.0.

Deprecated now: `--gpu`, which does nothing (the GPU has been used by default since 0.1.0) and prints a warning.

## Supported versions

The latest 1.x release gets fixes, security fixes included. How to report a security problem is in [SECURITY.md](../SECURITY.md).

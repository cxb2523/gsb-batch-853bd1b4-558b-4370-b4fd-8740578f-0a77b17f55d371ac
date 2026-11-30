# Contributing

Thanks for looking. motlab stays small on purpose: build the smallest thing that works, and add a feature when a real video needs it.

## Setup

```bash
git clone https://github.com/staryone/motlab.git
cd motlab
node install.js --link     # the skills link to this checkout, so edits apply at once
motlab doctor
npm test
```

## Repository shape

```text
bin/motlab.js          the command
src/                   engine: CLI, Chrome over CDP, render, encoder probe, ffmpeg, project, viewer server
src/page/              code that runs inside Chrome: the render runtime, footage, cut lists, motion and transitions
src/editor.html        the viewer, one file (its design is in DESIGN.md)
skills/motlab/         the video skill: SKILL.md, references, templates, helper scripts
skills/motlab-assets/  the asset skill: kits of 2D and 3D assets built as code
skills/motlab-styles/  ready-made styles: rules and templates, a guide used only when asked for
example/               a sample project
test/                  node:test, including an end-to-end render
docs/                  install, projects, viewer, command line, rendering
bench/                 one scene timed in motlab, Remotion and HyperFrames
install.js             the installer
assets/                the demo preview at the top of the README
```

The code is plain JavaScript ESM with JSDoc, no TypeScript and no build step, because half of it runs inside Chrome straight from disk. The only npm dependency is `mediabunny`, pinned to an exact version (`.npmrc` has `save-exact`). Think twice before adding another.

## Rules for a change

1. Docs move with the code in the same commit. A new flag, field or behaviour updates the README or the doc in `docs/` that describes it, `SKILL.md` if the agent uses it, and `CHANGELOG.md`. A doc that describes something the code does not do is a bug.
2. Numbers come with what produced them. "Faster" is not a change note; "1080p, 200 frames, 2.9 s to 2.1 s on an RTX 3060 laptop" is.
3. Say in the pull request what you did not test. The [roadmap](ROADMAP.md) shows what comes next; a change that builds an item from it says so.
4. Do not commit generated output: `out/`, renders, `selection.json`, `selection/`.
5. The viewer follows [DESIGN.md](DESIGN.md). Its text is in Indonesian and English, in the `TEXT` table at the top of its script; a new string needs both, short and in the same voice. `test/editor-text.test.js` checks that every key the page uses is there in both.
6. A change keeps everything [docs/stability.md](docs/stability.md) lists as stable working. Something stable that has to go is deprecated: it keeps working with a warning until 2.0, and the changelog lists it under *Deprecated*. An experimental part may change, with a changelog entry that says what changed.
7. A skill's `name` matches its folder and its `description` stays at 500 characters or less, or Codex and other agents skip it without a word. `test/skills.test.js` checks both.

## Tests

```bash
npm test
```

Every file in `test/` runs with node:test. What they need:

- Node alone: the maths and parsing, such as `codecs.test.js` (frame maths), `motion.test.js` (easings, springs, keyframes, transition names and a `.glsl` transition's uniforms), `cuts.test.js`, `notes.test.js`, `live.test.js`, `access.test.js` (the viewer's login on a domain), `cli.test.js`, `install.test.js` (what setup, `--update` and uninstall write and remove), `skills.test.js` (the skills' frontmatter) and `editor-text.test.js` (the viewer's `TEXT` table).
- Chrome and ffmpeg: the end-to-end tests. `render.test.js` renders `test/fixtures/basic.html` through every path (default encoder, software, raw mux, three workers, audio, stills, events) and checks the frame count, duration, colour tags and decoded colour values, then footage, cut lists, projects with transitions, overlays and `SCENE_START`, `--only`, and parts rendered at once with one failing. `templates.test.js` draws a frame of every template the skills start a page from, and `editor-version.test.js` opens the viewer in Chrome.
- Python with the packages in `skills/motlab/requirements.txt`: the skills' scripts, in `beats`, `mix-beds`, `track`, `depth-layers`, `slices`, `script-tools`, `mesh-export`, `script-help` and the others named after a script.
- Blender, from `BLENDER`, PATH or its Windows installer's folder: `solve.test.js` and the `glb` case of `slices.test.js`. Without it they are skipped.
- The network: `MOTLAB_MODEL_TESTS=1` turns on the whole `motlab matte` run in `matte.test.js`, which downloads SAM 2.1 tiny (about 80 MB) the first time. The templates that load three.js or p5.js from jsDelivr are skipped when it cannot be reached.

CI runs them on Ubuntu, Windows and macOS without Blender and without `MOTLAB_MODEL_TESTS`.

If you touch the renderer, include the render time of the sample project before and after: `motlab render example --scale 1`.

For viewer changes, run `motlab edit example`, check the change in a browser, and look at the console for errors.

## Licence

motlab is under MIT OR Apache-2.0: whoever uses it picks either licence. By opening a pull request you agree that your contribution is licensed the same way, under both, with no other terms. The people who contributed before the change from MIT alone agreed in [issue #44](https://github.com/staryone/motlab/issues/44).

## Pull requests

Before you start on something bigger than a fix, such as an item from the roadmap, open an issue or comment on one to say you're taking it. That way two people don't build the same thing, and we can agree on the approach first.

One concern per pull request. Describe what changed, what you measured, and what you could not check. Commit subjects are short and imperative, for example `Viewer: keep the box when the time changes`.

## Reporting bugs

Open an issue with the command you ran, the full output, `motlab doctor` output, your OS, and the smallest page or project that shows the problem. Security problems go through [SECURITY.md](SECURITY.md) instead.

## Code of conduct

Be kind and specific. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

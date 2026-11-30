# AGENTS.md

Instructions for a coding agent working on this repository. If you are making a video for a user, you want the skill in [skills/motlab/SKILL.md](skills/motlab/SKILL.md), for assets [skills/motlab-assets/SKILL.md](skills/motlab-assets/SKILL.md), and for a ready-made look [skills/motlab-styles/SKILL.md](skills/motlab-styles/SKILL.md), not this file.

## Read first

- [README.md](README.md): what motlab is
- [docs/rendering.md](docs/rendering.md): how a render works and the measured quirks that shaped it
- [CONTRIBUTING.md](CONTRIBUTING.md): what a change must include

## Rules

1. Keep it small. Build the smallest thing that works. No new dependency, cache, validator or abstraction unless a real video needs it or the maintainer asks for it.
2. Docs move with the change, in the same commit: the doc in `docs/` that owns the behaviour, the README if its claims change, `SKILL.md` if the agent uses it, and `CHANGELOG.md`. Grep for the old claim before committing.
3. Numbers carry their measurement: what was rendered, at what size, on what machine.
4. Say what was not tested in the pull request. [ROADMAP.md](ROADMAP.md) shows what comes next and what each release shipped; a change that builds an item from its queue moves it into the release that ships it. The README states plainly where motlab is tested and does not talk the project down ("young", "only tested on").
5. Do not break anything [docs/stability.md](docs/stability.md) lists as stable. Deprecate it instead: it keeps working with a warning until 2.0, under *Deprecated* in the changelog. An experimental part may change, with a changelog entry that says what changed.
6. Do not commit generated output (`out/`, renders, `selection.json`, `selection/`) or files from a user's project.
7. The viewer follows [DESIGN.md](DESIGN.md). Its UI text is in Indonesian and English: a new string goes into `TEXT` in `src/editor.html` in both.

## Checks before you finish

```bash
npm test
motlab doctor
```

For viewer changes, start `motlab edit example`, check the change in a browser and read the console. For renderer changes, time `motlab render example --scale 1` before and after.

## Installing motlab for a user

Follow [docs/install-for-agents.md](docs/install-for-agents.md). Its step 6 puts the viewer on the user's VPS behind a domain and a password, when they ask for that.

# Roadmap

How motlab grows from a render engine into a whole video workflow for agents: scenes as code, a viewer for notes on frames, and skills that build the video. [README.md](README.md) covers what motlab does, and [docs/](docs/) covers how.

## Where we are

The latest release is [v1.0.0](https://github.com/staryone/motlab/releases/tag/v1.0.0): the engine, the viewer and three skills (motlab, motlab-assets and motlab-styles), on npm as `@motlab/cli`, with what every 1.x release keeps working written down in [docs/stability.md](docs/stability.md). What changed is in the [release notes](https://github.com/staryone/motlab/releases/tag/v1.0.0) and the [changelog](CHANGELOG.md), and the queue below is what comes next.

## What's next

| Version | Item | What it means |
|---------|------|---------------|
| Later | Marks on footage | Points, the corners of a screen and outlines drawn on footage in the viewer, saved as data the scene reads. |
| Later | Render on your own machine | Export in the viewer on a VPS hands the render to your laptop when it is on. |
| Later | The viewer on a phone with less setup | `motlab start --tailscale` starts the viewer on your tailnet name, and `motlab start --tunnel` serves it through Cloudflare Tunnel, with no Caddy and no open ports. |
| Later | A dark sign-in page | The sign-in page of a viewer on a domain follows dark mode, as the viewer does. |

## Release history

Every version below links to its notes on [GitHub](https://github.com/staryone/motlab/releases).

| Version | What shipped |
|---------|--------------|
| [v0.1.0](https://github.com/staryone/motlab/releases/tag/v0.1.0) | The first release: the engine, the viewer with notes, versions and export, scene transitions, cut lists for talking heads, the installer for Windows, macOS and Linux, and the asset skill. |
| [v0.2.0](https://github.com/staryone/motlab/releases/tag/v0.2.0) | On npm as `@motlab/cli`, with `motlab setup` putting the skills in place after an npm install. |
| [v0.2.1](https://github.com/staryone/motlab/releases/tag/v0.2.1) | A working `motlab` command under nvm for Windows 2.0, and setup through `npx @motlab/cli setup`. |
| [v0.2.2](https://github.com/staryone/motlab/releases/tag/v0.2.2) | Setup reads PATH right on macOS and Linux, a scene transition survives a lost WebGL context, and `motlab doctor` gives the Linux commands for Chrome. |
| [v0.3.0](https://github.com/staryone/motlab/releases/tag/v0.3.0) | Hermes Agent, a player bar in full screen, notes you can move and resize, a phone layout for the viewer, and renders as root in containers and on servers. |
| [v0.4.0](https://github.com/staryone/motlab/releases/tag/v0.4.0) | The viewer on your own domain behind a password, scenes rendered several at a time, `--only`, scenes that reload when saved, the pencil, layer and `.glsl` transitions, and one recording split into scenes with captions. |
| [v0.4.1](https://github.com/staryone/motlab/releases/tag/v0.4.1) | `motlab --version`, the skills through `npx skills add`, and fixes across the viewer, cut lists and setup. |
| [v1.0.0](https://github.com/staryone/motlab/releases/tag/v1.0.0) | A written promise of what 1.x keeps working, animation on real footage (tracks, mattes and a solved 3D camera), a camera, depth layers and sprites for scene pages, overlays, video with alpha, scenes timed to music, a history of each project, dark mode, the motlab-styles skill and `motlab new`. |

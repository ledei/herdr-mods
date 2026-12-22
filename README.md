# 🧩 herdr-mods

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-macOS_15%2B-lightgrey.svg)](#requirements)
[![Node](https://img.shields.io/badge/Node-20%2B-339933.svg)](#requirements)

> *Extend stock [Herdr](https://github.com/herdrdev/herdr-app) with a real docked browser, live mobile simulators, interactive design canvases, GitHub PRs, a unified sessions sidebar, and agent-ready CLIs/MCP servers.*

## 🌟 Highlights

- **One shared side panel:** Browser, Atelier, Simulator, and PRs live as tabs beside Files and Changes in a single panel, with per-session open/active tab memory and `$HC_TERMINAL_ID`-scoped agent launches.
- **Full-height sessions sidebar:** See live **Needs you**, **Working**, and expandable swarm helper trees alongside pinned folders, search, a **Show subsessions** toggle (hidden by default), and 1-click resume for closed Antigravity, Claude Code, Codex, and Pi sessions.
- **Native `herdr-chat` experience:** Vendored chat UI with a unified Agent/Model/Effort/Permissions popover, Folder/Worktree/Branch context strip, and direct staging from every panel mod.
- **Agent-first tools included:** Ships companion CLIs and MCP servers (`herdr-browser`, `herdr-simulator`, `atelier`, `herdr-prs`, `herdr-handoff`, `herdr-sessions`, `herdr-panel`) so coding agents can inspect and drive your workspace.
- **Safe, idempotent installs:** Works with stock Herdr (no app fork needed), backs up every touched file into `<home>/backups/herdr-mods-<time>/`, and preserves your personal layouts and sidebar choices across updates.

## ℹ️ Overview

**herdr-mods** is a collection of modular plugins for [Herdr](https://github.com/herdrdev/herdr-app) that turn your terminal and agent workspace into an integrated product workbench. Instead of juggling separate simulator windows, browser tabs, PR dashboards, and buried session logs, each mod docks directly into Herdr's native side panel or sidebar and wires structured context straight back to your coding agent.

Every `./install.sh <mod>` installs into your Herdr home (`~/.config/herdr-app` by default) and extends your layout without replacing it: Herdr's built-in layout is copied to **Herdr + mods** (`herdr-mods-main`, selectable in **Settings > Look**), while any personal layout that already has a `panel` / `panel-body` stack gets the new tabs added in place.

| Mod | What it does |
|---|---|
| [browser](browser/README.md) | Real native WebKit browser docked in the side panel: tabs, element picker that copies structured XML for your coding agent, Chrome sign-in import, and `herdr-browser` agent tools. |
| [ios-sim](ios-sim/README.md) | Live iOS Simulator and Android emulator in the side panel with touch, keys, hardware buttons, rotation, iOS annotate mode, and the `herdr-simulator` CLI/MCP server. |
| [atelier](atelier/README.md) | Live design canvases (`.dc.html` boards) in the side panel: pan and zoom, pinned agent comments, Play prototype mode, variants, and MCP tools so agents edit while you watch. |
| [prs](prs/README.md) | GitHub pull requests scoped per chat or tab session: link PRs across repos, inspect checks, review threads, linked issues, and files, send blockers straight to chat, plus the `herdr-prs` CLI/MCP server. |
| [sessions-sidebar](sessions-sidebar/README.md) | Full-height sessions sidebar for Herdr: live status and swarm trees, pinned folders, cross-provider search, hidden subsessions by default, and 1-click resume for Antigravity, Claude Code, Codex, and Pi via `herdr-sessions`. |
| [quest-pill](quest-pill/README.md) | Floating pill at the top centre of the chat window showing the quest (swarm) running for the focused chat: progress per plan step, a steps list, and **Complete quest** when the plan is done. Needs the `swarm` mod. |
| [handoff](handoff/README.md) | Hand off a Claude Code, Codex, or Antigravity session to another agent tab, a fresh `herdr-chat` tab, or the clipboard, and spawn isolated `hc` co-workers (`reviewer`, `worktree`, or `split`). |
| [herdr-chat](herdr-chat/README.md) | Vendored native chat UI (`./install.sh chat`) for Pi, Claude Code, Codex, Antigravity, omp, and Devin with unified composer controls, Folder/Worktree/Branch strip, and direct panel staging. |

### ✍️ Authors

Created and maintained by [ledei](https://github.com/ledei) and contributors in [ledei/herdr-mods](https://github.com/ledei/herdr-mods). Licensed under [Apache-2.0](LICENSE), matching Herdr.

## 🚀 Usage

### Install with your AI agent

Paste any one-liner below into a coding agent running inside Herdr (Claude Code, Codex, Antigravity, or similar). It reads Herdr's mod guide (`AGENTS.md`) and follows the mod's `RECIPE.md`:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/ledei/herdr-mods/tree/main/browser
```

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/ledei/herdr-mods/tree/main/ios-sim
```

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/ledei/herdr-mods/tree/main/atelier
```

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/ledei/herdr-mods/tree/main/prs
```

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/ledei/herdr-mods/tree/main/sessions-sidebar
```

### Shortcuts and panel workflow

Once installed, open any panel with its shortcut or the command palette:

| Shortcut | Action |
|---|---|
| `⇧⌘B` | Open Browser |
| `⇧⌘A` | Open Atelier |
| `⇧⌘S` | Open Simulator |
| `⇧⌘G` | Open PRs |
| `⌘.` | Show or hide the side panel |

- The panel header lists open panels for the current space, a `+` button to add one, and a hide toggle. Each space shares its open panel tabs, while each tab remembers whether the panel is open and which tab it was viewing.
- The installer adds these bindings to `keys.json` (asking before overwriting any chord you already use), enables Browser's Cmd-click localhost links, and includes the `usage-limits` bar in **Herdr + mods** when installed.
- See each mod's README ([browser](browser/README.md), [ios-sim](ios-sim/README.md), [atelier](atelier/README.md), [prs](prs/README.md), [sessions-sidebar](sessions-sidebar/README.md), [handoff](handoff/README.md), [herdr-chat](herdr-chat/README.md)) for mod-specific usage and CLI/MCP reference.

### Working alongside an agent

- **Step in:** click or type in a browser tab or simulator an agent is using, or change something on its Atelier canvas, and it stops there until you press **Continue**. Scrolling and moving the pointer do not stop it.
- **Stuck:** after three actions in a row that change nothing, the agent stops by itself and the bar says what it tried.
- **See the panel:** `herdr-panel shot` gives an agent a picture of the side panel as you see it, page included.
- **Marks:** an agent can draw a box, circle, arrow or label over the page to show you what it means. Your clicks go through, and each mark goes away after 30 seconds, when you step in, or with **Clear marks**.

This is about working together, not security: an agent that runs `xcrun simctl` or `adb` itself, or writes a board file directly, is not stopped. Each mod's README has the details.

## ⬇️ Installation

Clone the repository and run `./install.sh` for any mod you want:

```sh
git clone https://github.com/ledei/herdr-mods.git
cd herdr-mods
./install.sh browser    # or: ios-sim, atelier, prs, handoff, sessions-sidebar, chat, panel
```

Options: `./install.sh [--connect-agents|--no-connect] <mod> [--home DIR]`

- Target home defaults to `--home`, then `$HERDR_APP_HOME`, then `~/.config/herdr-app`.
- Pass `--connect-agents` to register MCP servers and hooks in Claude Code, Codex, and Antigravity via `handoff/bin/setup-agents.mjs`, or `--no-connect` to skip agent config edits.
- Re-run `./install.sh <mod>` after a `git pull` to update safely (any overwritten file is reported, and layout/key backups are saved in `<home>/backups/herdr-mods-<time>/`).

<details>
<summary>What each install target sets up</summary>

- **`browser`**: Installs the Browser mods, builds `herdr-web` (needs `swiftc`), and builds `herdr-browser` if Rust is available.
- **`ios-sim`**: Builds `herdr-sim` in `<home>/bin` plus `herdr-android` and `herdr-simulator` (requires Node 20+).
- **`atelier`**: Installs the Atelier mod, builds `herdr-atelier`, and installs the `atelier` CLI / MCP server.
- **`prs`**: Installs the `prs` mod plus the `herdr-prs` CLI and MCP server (`<home>/bin/herdr-prs`).
- **`sessions-sidebar`**: Installs the `sessions-sidebar` mod and `herdr-sessions` CLI/indexer (`<home>/bin/herdr-sessions`), and activates it in **Herdr + mods**.
- **`quest-pill`**: Installs the `quest-pill` mod and adds its floating block to the chat tab block of **Herdr + mods** and your panel layouts (idempotent; remove with `node quest-pill/install-layout.mjs <home> --remove`).
- **`handoff`**: Installs the `handoff` mod, `herdr-handoff` CLI, `setup-agents.mjs`, and co-worker templates.
- **`chat`**: Runs the vendored `herdr-chat/install.sh` against your Herdr home.
- **`panel`**: Installs or updates only the shared side panel mods and the session-targeted `<home>/bin/herdr-panel` CLI (`open`, `take`, `release`, `list`, `shot`). `herdr-panel shot` saves a picture of the side panel as you see it, for an agent: Herdr's own drawing with the Browser, Atelier or Simulator page in its place. It never records the screen, so no other app can be in it. A Browser tab you did not share is a plain box, a popped-out Atelier is left out, and whatever is missing is said in the picture. `--window` takes the whole Herdr window, other chats included. The pictures are in your temp folder, readable by you only; each new one removes those older than an hour and all but the newest 20. Right after you switch tab or page it waits up to a second, until Herdr has drawn the change. Limits: a layout option that moves or resizes the panel's neighbours is not counted, so the place can be off by that much; with `--window`, a Browser mod docked outside the side panel is not covered; Browser's mobile view has square corners in the picture; another app's window over the panel is not shown; while someone types in the Browser's address field, it can show an older address than the page's, in the picture as on screen. During a quest an agent may drive the tab you are looking at: the panel header names it with a **Take back** button, the Quest panel's **Tabs** view lists who uses which tab with a per-quest switch, the Simulator tools refuse a drive the map (`panel.owners`, mirrored in `data/panel/owners.json`) does not allow, the Atelier tools refuse reviewers and verifiers, and an agent's `open --url` / `--canvas` on your tab counts as a take. In a Browser tab it drives, the agent clicks and types in your own page, and its named cursor shows there while it acts. Requests are one file each in `data/panel/ask/`.

</details>

### Requirements

- **Base:** [Herdr](https://github.com/herdrdev/herdr-app) on macOS, plus **Node 20+** on `PATH` for `sessions-sidebar`, `prs`, `handoff`, `panel`, and `ios-sim` agent tools.
- **`browser`:** `swiftc` (Xcode Command Line Tools); optional Rust toolchain for `herdr-browser`.
- **`prs`:** [GitHub CLI (`gh`)](https://cli.github.com/) signed in (`gh auth login`).
- **`ios-sim`:** macOS 15+ (tested on macOS 26.6 with Xcode 27.0 / iOS 26.4), full Xcode for iOS simulators and/or Android SDK (`emulator` + `platform-tools`) for Android emulators, plus network access on first build to fetch `FBSimulatorControl` 1.7.8 (MIT).

<details>
<summary>Stock <code>ios-sim</code> window trade-offs</summary>

Because stock Herdr's mod API cannot draw another app's live video directly, the simulator screen is a borderless overlay window tracked over the side panel:

- Herdr menus, dialogs, and toasts draw underneath the simulator screen where they overlap.
- Switching back to Herdr from another app can show the simulator a frame late.
- Docked right side panel only (floating windows and in-tab panes are not supported).
- Uses private macOS/Xcode CoreSimulator frameworks through `FBSimulatorControl`; an Xcode update may require reinstalling.
- Mission Control and screen sharing show the simulator screen as its own window.

</details>

## 💭 Feedback and Contributing

Found a bug, have a mod idea, or want to share your Herdr setup?

- Open an [Issue](https://github.com/ledei/herdr-mods/issues) for bug reports and feature requests.
- Start a [Discussion](https://github.com/ledei/herdr-mods/discussions) for questions, ideas, or feedback.
- Pull requests are welcome! Each mod lives in its own folder with a `README.md`, `RECIPE.md`, and `test/` suite (`node --test <mod>/test/*.test.mjs`).

## 📄 License

[Apache-2.0](LICENSE), the same as Herdr.

## 🙏 Credits

- The F1 car on the wall of Quest Forge room 6 is pixel art by **pixelyourcar**, used with the artist's permission. See [`swarm/mod/CREDITS.md`](swarm/mod/CREDITS.md).
- The Hall's agent motion is a port of the [Pixel Agents](https://github.com/pablodelucca/pixel-agents) character engine (MIT).

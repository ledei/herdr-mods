# herdr-mods

Mods for [Herdr](https://github.com/herdrdev/herdr-app) that install into the stock app.

| Mod | What it does |
|---|---|
| [ios-sim](ios-sim/README.md) | A live iOS Simulator or Android emulator in the side panel, with touch, keys, hardware buttons, rotation and an annotate mode (iOS) that turns picked screen elements into a prompt for your coding agent, and `herdr-simulator`: a CLI and MCP server for AI agents to see and drive simulators and emulators. |
| [browser](browser/README.md) | A browser panel with a real native WebKit view docked in the Herdr window: tabs, element select that copies XML for your coding agent, tools for AI agents to drive their own tabs, and Chrome sign-in import. |
| [atelier](atelier/README.md) | Live design canvases (Claude Design `.dc.html` boards) in a side panel: pan and zoom, pinned comments your agent answers, Play to click through a board as a prototype, variants, and MCP tools so Claude Code, Codex and opencode edit the canvas while you watch. |
| [prs](prs/README.md) | GitHub pull requests in the side panel, scoped per chat or tab session: link PRs across repos, inspect checks, review threads, linked issues and files, send blockers or comments straight to chat, and `herdr-prs`: a CLI and MCP server for coding agents. |
| [handoff](handoff/README.md) | Hand off a Claude Code, Codex, or Antigravity session to another agent tab, a fresh `herdr-chat` tab, or the clipboard, and spawn isolated `hc` co-workers (`reviewer`, `worktree`, or `split` mode). |
| [sessions-sidebar](sessions-sidebar/README.md) | Full-height sessions sidebar for Herdr: browse active, recent, and closed Claude Code, Codex, and Antigravity sessions with pinning, folders, search, and one-click resume via `herdr-sessions`. |
| [herdr-chat](herdr-chat/README.md) | Vendored native chat UI (`./install.sh chat`) for Pi, Claude Code, Codex, Antigravity, omp and Devin inside Herdr, wired with direct panel staging from Browser, Simulator, Atelier, PRs and Handoff. |

## Install with your AI agent

Paste one of these into the coding agent running in Herdr (Claude Code, Codex, or similar). It reads
Herdr's own mod guide first, then follows the mod's `RECIPE.md`:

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

Or install by hand, below.

## One side panel

The mods are an extension of your own layout, not layouts of their own: every `./install.sh <mod>` adds Browser,
Atelier, Simulator and PRs (the ones you installed) as tabs in your layout's side panel, beside Files and Changes, like
Claude Desktop's.

- **Herdr's own layout (Herdr)** can't be changed, so the installer copies it to **Herdr + mods**
  (`herdr-mods-main`) and adds the panel there; pick it in Settings > Look. Each run copies Herdr's layout again, so
  the copy follows Herdr updates; your clicks on it (sizes, what shows), `herdr-chat` slots, and any active custom
  sidebar mod (such as `sessions-sidebar` or `better-sidebar`) are kept.
- **Your own layouts** that have a side panel (a `panel` node with a `panel-body` stack, as Herdr's has) get the
  tabs added in place. A layout without one is left alone, and the installer says so.
- The panel's header shows the panels open in this space, a + to add one and a button that hides the panel. Each space
  shares its open panel tabs, while each session (tab) remembers whether the panel is open and which tab it was viewing.
- ⇧⌘B opens Browser, ⇧⌘A Atelier, ⇧⌘S Simulator, ⇧⌘G PRs; ⌘. shows or hides the panel. The command palette has the same. The
  installer adds these keys to your `keys.json` and asks before it takes a key you already use.
- With the `usage-limits` mod installed, Herdr + mods also gets its bar at the bottom.
- Browser's terminal links (Cmd-click on a localhost link) are turned on in each layout it joins.
- Every file the installer changes is backed up first in `<home>/backups/herdr-mods-<time>/`; a second run changes
  nothing. The layouts older versions installed (atelier, browser, ios-sim, herdr-mods) are removed when they are the
  ones herdr-mods shipped (backed up too).

`./install.sh panel` installs or updates only the panel (including `<home>/bin/herdr-panel`, a session-targeted CLI so agents open panels on their own `$HC_TERMINAL_ID` tab without hijacking another focused tab).

## Requirements (ios-sim)

- macOS 15 or later (the helper's minimum). Tested on macOS 26.6 with Xcode 27.0 and an iOS 26.4
  simulator; older versions are untested.
- For iOS simulators: Xcode with its iOS simulators (not only the Command Line Tools). The helper is built
  with Xcode's Swift.
- For Android emulators: the Android SDK (`emulator` and `platform-tools`) and Node 20 or later on your
  PATH when you run the installer. One of iOS or Android is enough.
- Network access for the first build. Swift Package Manager fetches FBSimulatorControl 1.7.8
  (Meta's [idb](https://github.com/facebook/idb) frameworks, from the `facebook/homebrew-fb`
  package, MIT-licensed). You don't need Homebrew itself.

## Requirements (prs)

- Node 20 or later on `PATH` when running `./install.sh prs`.
- [GitHub CLI (`gh`)](https://cli.github.com/) signed in (`gh auth login`).

## Install by hand

```sh
git clone https://github.com/ledei/herdr-mods.git
cd herdr-mods
./install.sh browser    # or: ios-sim, atelier, prs, handoff, sessions-sidebar, chat, panel
```

`install.sh [--connect-agents|--no-connect] <mod> [--home DIR]` installs into your Herdr home: `--home`, else
`$HERDR_APP_HOME`, else `~/.config/herdr-app`. It copies the mod into `<home>/mods/<mod>` and wires its tools:

- **ios-sim**: builds `herdr-sim` and installs it in `<home>/bin` with, when Node 20 or later is on your PATH,
  `herdr-android` and `herdr-simulator` (the agent tools).
- **browser**: installs two mods, builds `herdr-web` (needs `swiftc`) and, if Rust is installed, `herdr-browser`.
- **atelier**: installs the Atelier mod, builds `herdr-atelier`, and installs the `atelier` CLI / MCP server.
- **prs**: installs the `prs` mod and the `herdr-prs` CLI and MCP server (`<home>/bin/herdr-prs`, `<home>/bin/prs/`).
- **handoff**: installs the `handoff` mod, `herdr-handoff` CLI, `setup-agents.mjs`, and co-worker templates.
- **sessions-sidebar**: installs the `sessions-sidebar` mod, the `herdr-sessions` CLI and indexer (`<home>/bin/herdr-sessions`, `<home>/bin/sessions-sidebar/`), and enables it in `Herdr + mods` (needs Node 20 or later).
- **chat**: runs the vendored `herdr-chat/install.sh` against your Herdr home.

Pass `--connect-agents` to register the mod's MCP servers and hooks in Claude Code, Codex, and Antigravity via
`handoff/bin/setup-agents.mjs`, or `--no-connect` to skip agent config edits. Then it adds the mod to your layouts'
side panel (see One side panel). Run it again after a `git pull` to update: it overwrites the installed mod's files,
and names each one that differed, so keep your own changes to a mod elsewhere.

Then see the mod's README ([ios-sim](ios-sim/README.md), [browser](browser/README.md), [atelier](atelier/README.md),
[prs](prs/README.md), [handoff](handoff/README.md), [sessions-sidebar](sessions-sidebar/README.md), [herdr-chat](herdr-chat/README.md)) for how to open and use it.

## Trade-offs of the stock version

Stock Herdr's mod API can't draw another app's live video, so the simulator screen is a separate
borderless window, kept over an empty area the mod draws. That costs a few things:

- Herdr's menus, dialogs and toasts draw under the simulator screen where they overlap it.
- Switching to Herdr from another app can show the screen a frame late (a brief flash).
- Docked only: the simulator sits in the side panel, at the right edge of the window. Floating windows and panes inside
  tabs aren't supported.
- The helper uses private macOS and Xcode frameworks (CoreSimulator through
  FBSimulatorControl). An Xcode update can break it until you reinstall.
- Mission Control and screen sharing show the screen as its own window.

## License

Apache-2.0, the same as Herdr. See [LICENSE](LICENSE).

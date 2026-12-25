# atelier

Live design canvases inside Herdr. A canvas is a folder with `canvas.json` and one `.dc.html` file per board, the
format Claude Design uses. Atelier shows it in a side panel next to your coding agent's chat, and the agent edits it
through Atelier's MCP tools while you watch.

- Pan and zoom the canvas, open pages, select elements or whole boards.
- Drag a board to place it somewhere else (Select tool); ⌘Z puts it back. Scroll, or drag empty space, to pan.
- Pin comments on an element; your agent reads them and answers in the thread.
- **Play**: the ▷ PLAY pill on a board's name strip clicks through it as a live prototype, on the canvas or full screen.
- Variants of a board, side by side, and a copy of the whole canvas to try things in.
- Context for your agent: pick elements on the canvas or in Layers (⌘ or ⇧-click, or +), add marked screenshots; they go
  to the agent you pick with your next message in its terminal.
- Your agent can see the canvas: a shot of the panel as you see it, the whole page or one part of it, plus a list of
  overlapping boards and spread variant groups.

## Requirements

- macOS, with `swiftc` (Xcode or the Command Line Tools). The canvas is a native WebKit view built from
  `helpers/web/main.swift`.
- Node 22 or later on your `PATH` (the server, `atelierd`, has no dependencies).
- **The board runtime.** Boards load `./support.js`, which is Claude Design's `dc-runtime.js`. This repository does
  not include it. Point the installer at your copy: `ATELIER_RUNTIME=/path/to/dc-runtime.js ./install.sh atelier`,
  or put it at `atelier/vendor/runtime/support.js` (gitignored). Without it the panel opens but boards don't render.

## Install

```sh
./install.sh atelier
```

It installs the `atelier` mod, builds `atelier-web` into `<home>/bin`, copies the server, canvas UI and runtime into
`<home>/atelier`, and adds an Atelier tab to your layout's side panel (see
[One side panel](../README.md#one-side-panel)). Run it again after a `git pull` to update.

**Installing again reloads open canvases:** a played board starts over, and text typed in a board or a half-written
comment is lost. Send or copy it first. When you update both, run `./install.sh panel` before `./install.sh atelier`:
the server reads `<home>/lib` once, when it starts, and only the panel step copies it.

## Open it

- Press ⇧⌘A, or pick Atelier in the side panel's + menu. While Atelier shows, the canvas takes the room and the chat
  narrows to a column.
- In the panel, **Open a canvas** and pick the canvas folder.
- A board that uses a design system reads it from `<canvas>/ds/<namespace>/`; a canvas without one falls back to
  `<home>/data/atelier/ds/`.

Hiding the side panel ends what Atelier runs: `atelier-web` quits, and `atelierd` and its thumbnail Chrome leave
within about a minute of their last use (a popped-out canvas stays). Opening the panel starts them again, and so does an
agent's next Atelier tool call.

## Connect your agents

```sh
node atelier/bin/atelier-register.mjs install --real
```

It adds the `atelier` MCP server and the Atelier skill to Claude Code (`~/.claude.json`, `~/.claude/`), Codex
(`~/.codex/`) and opencode (`~/.config/opencode/`), plus two Claude Code hooks: one gives the agent what you see in
Atelier with each prompt, one warns it when it edits a board outside the part you locked. Every file it changes is backed up first (`*.bak-atelier-*`).
`--only claude,codex,opencode` picks agents; without `--real` it refuses your real config folders. Restart running
agents afterwards. The MCP server runs from this clone, so keep it where it is.

**What `--real` changes if your tools already ran.** When they were connected by `./install.sh --connect-agents`, they
start from the installed copy (`<home>/atelier`). `--real` starts them from this folder instead. The tools are then
whatever is checked out here: on another branch, or with edits, your agents get those, and they may not match the running
server and view. To start them from the installed copy again, keeping the skill and the hooks:

```sh
node handoff/bin/setup-agents.mjs install --app-home ~/.config/herdr-app --real
```

It does this for Claude Code, Codex and Antigravity, and sets the other herdr-mods tools too, as `--connect-agents` does.
opencode keeps starting from this folder.

Undo with `node atelier/bin/atelier-register.mjs uninstall --real`. It takes the Atelier tools, skill and hooks out. A
tools entry from before `register` comes back only if the config file hasn't changed since (Claude Code changes its own
all the time), so run the command above if you want to keep the tools. Of the skill folder it removes `SKILL.md`; files
of your own stay.

The skill text reaches your agents only through `register`: run it again after a `git pull` that changes it. A skill you
have changed is copied before it is replaced or removed, to `<home>/data/atelier/register/` as
`claude-SKILL.md.bak-atelier-*` (or `codex-`, `opencode-`).

## Four things your agents can do

The skill tells them when and how:

- **Canvas check:** goes through every board and lists script errors, missing pictures, text that doesn't fit, small
  buttons and low contrast.
- **Real screen:** takes a picture of one screen of your React app, with the app's own parts.
- **Panel width:** makes the side panel wider or narrower while you look, then gives your width back. Never against your
  own drag of its edge.
- **Move the view:** shows you the board it means. It waits for your hand, and you can go back or block it.

For something new, an agent draws one main flow first and asks before it draws the other states and sizes.

## Remove

Delete `<home>/mods/atelier`, the `atelier` block in your layouts' `panel-body`, `<home>/atelier`,
`<home>/bin/atelier-web` and, with your settings and comments' state, `<home>/data/atelier`.

## Trade-offs

The canvas is a native WebKit view in its own borderless window, kept over the panel, as in
[ios-sim](../ios-sim/README.md): Herdr's menus and toasts draw under it where they overlap, and all canvas controls
live inside the page.

`herdr-panel shot` puts the canvas, as the panel shows it, into its picture of the side panel. Popped out, it is left out and
the picture says so. It only reads: it works while the canvas is paused and does not count as a step.

When you step in on a canvas an agent is using, every agent there stops until you press Continue. Stepping in is changing
or operating something: moving a board or a layer, undoing a move, changing a value in Inspector or Tweaks, playing a
board, Keep, Archive, New variant, Show live, restoring a version. Selecting, commenting, scrolling and looking through
Layers, Inspector or Versions do not stop them. Atelier can only stop its own tools: a change an agent writes straight into a board file still lands.

An agent that is stuck stops by itself: after three steps or edits in a row that change nothing, the canvas is paused, the
bar says what it tried (`3 steps, nothing changed`) and it waits for Continue. After that the same step may run once more; if
it changes nothing again, that step is refused with "try something else" and the canvas is not paused again. Atelier
compares the board (its elements, text, field values, focus, caret, scroll, media, logic state, storage, console lines and
requests: the bridge's `mark`) and the saved files. An edit that saves the same text changes nothing. A comment,
a checkpoint, a variant, a Tweak or a restored version always counts as a change; so does a board that shows a canvas
element, a frame or a plugin, which cannot be compared, and a press into a text field. Not seen: a style that only `:hover`
or an animation shows, and sound. A mock that answers late (over a second after the third step) and shows no loading state counts as nothing changed.
If the person takes back the Atelier tab the agent drives during that last wait, the agent is told so and nothing is paused.
Pictures, marks, reading, refused and failed steps don't count. Headless runs, and edits while Atelier is closed, are not counted.

An agent can draw on the canvas to show you something: `atelier_mark` puts boxes, circles, arrows and short labels over the
boards, at most 20 at a time. They take no clicks. A mark on an element follows it when you pan, zoom or scroll, and hides
while the element is out of sight. Each goes after 30 seconds, and with its element or board; all of an agent's go when you
take the tab back, turn agent drives off or the agent ends; all on the canvas go when you press Clear marks, step in or open
another page, or when an agent is stuck. Nothing is saved: board files, checkpoints, board shots and recordings never have
them. A picture of the panel (`herdr-panel shot`, `atelier_shot` `view: true`) does. Edit an element's own text and its mark
goes too: Atelier can no longer tell that it is the same element.

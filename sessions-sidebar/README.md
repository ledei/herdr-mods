# sessions-sidebar

A unified sessions sidebar for Herdr combining live operational status (Needs you, Working with expandable swarm helper trees), Pinned folders and sessions, and resumable cross-provider history (Antigravity, Claude Code, Codex, and Pi) with 1-click resume.

## Requirements

- Node 20 or later on `PATH` for the `herdr-sessions` CLI indexer and state store.
- Optional: `herdr-chat` (`chat` mod) for native chat tabs; falls back cleanly to terminal CLI commands (`claude --resume`, `codex resume`, `agy --conversation`, `pi --session`) when `chat` is not installed.

## Install

```sh
./install.sh sessions-sidebar
```

Installs the `sessions-sidebar` mod into `<home>/mods/sessions-sidebar`, installs `herdr-sessions` into `<home>/bin/herdr-sessions` (with modules in `<home>/bin/sessions-sidebar/`), and wires `sessions-sidebar` into your sidebar layout.

## What you see

- **+ New** opens a new session in your default folder (`~/Documents` by default). The tucked **Spaces** button beside it opens a popover for switching your default folder or existing Herdr spaces.
- **Search + Filter** searches live tabs and closed history simultaneously across titles, folders, providers, and swarm helper names. The trailing filter popover switches between **Active** (default: live tabs + pinned sessions + a quiet `Closed sessions N >` reveal row at the bottom), **All**, and **Closed**, plus a **Show subsessions** toggle (off by default to hide subagents, swarm workers, headless evals, and `/btw` side chats).
- **Names**: a Claude chat has the same name as in the Claude app: yours, else the one Claude gave it, else the first message. A name you give the row or its tab goes first. The chat's `@` menu shows the same names.
- **Needs you** and **Working** stay pinned to the top for live agents. Agents running sub-agents show an expandable tree with live status marks; any blocked helper forces its parent tree open.
- **Pinned** keeps pinned sessions and user-created collapsible folders visible even after tabs are closed.
- **Today / Yesterday / Date buckets** show live idle tabs and chronological closed history with swarm branch counts.
- **1-click Resume and row actions**: clicking a live row focuses its pane; clicking a closed row resumes it directly (or shows an inline missing-folder recovery card offering to resume in your default folder). Hovering reveals **Resume** and a `...` menu for Pin/Unpin, Move to folder, New folder, Rename, and Hide from history (reversible via an inline **Undo** toast).
- **Folded 44px rail**: when the sidebar folds below 120px, the mod switches to a compact icon rail showing `+` and live agents with compact `!`, spinner, and idle marks.

## CLI

`herdr-sessions` supports `--json` on every subcommand and stores sidebar state atomically in `<home>/data/sessions-sidebar/state.json` (`0600` in a `0700` directory) plus an incremental mtime/size index cache in `<home>/data/sessions-sidebar/index-cache.json`:

```sh
herdr-sessions list [--limit <n>] [--query <q>] [--home <appHome>] [--json]
herdr-sessions pin <key> [--home <appHome>] [--json]
herdr-sessions unpin <key> [--home <appHome>] [--json]
herdr-sessions folder-create <name> [--home <appHome>] [--json]
herdr-sessions folder-move <key> [folderId] [--home <appHome>] [--json]
herdr-sessions folder-toggle <folderId> [--home <appHome>] [--json]
herdr-sessions rename <key> <title> [--home <appHome>] [--json]
herdr-sessions hide <key> [--home <appHome>] [--json]
herdr-sessions unhide <key> [--home <appHome>] [--json]
herdr-sessions set-default-folder <dir> [--home <appHome>] [--json]
herdr-sessions set-filter <active|all|closed> [--home <appHome>] [--json]
herdr-sessions set-show-subsessions <true|false> [--home <appHome>] [--json]
herdr-sessions check-dir <dir> [--json]
```

## Security & disclosure

- **Network:** none. All indexing and state operations are strictly local.
- **Programs executed:** runs `<home>/bin/herdr-sessions` (Node 20+) via `exec` with no shell interpolation, and read-only `git --no-optional-locks` inside `herdr-sessions check-dir`.
- **Files accessed:** reads local session logs under `~/.gemini/antigravity-cli` (head/tail transcript slices plus read-only `conversation_summaries.db`), `~/.claude/projects`, `~/.codex/sessions`, and `~/.pi/agent/sessions`, reads `<home>/data/herdr-chat/chats/*.json` and `<home>/mods/chat/mod.json`, and reads/writes `<home>/data/sessions-sidebar/state.json` and `index-cache.json` atomically.

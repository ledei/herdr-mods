# Recipe: add the sessions-sidebar mod to Herdr

For a coding agent. Read `~/.config/herdr-app/AGENTS.md` first (Herdr's own mod guide), then follow this.
Do not delete any file the user already has. Back up any layout before editing it.

## Disclosure (tell the user before installing)

Per `~/.config/herdr-app/AGENTS.md`, tell the user before writing files that this mod:

- **Reaches the network:** never. Everything runs locally.
- **Runs external programs** via `exec` (no shell interpolation): `<home>/bin/herdr-sessions` (Node 20+) and read-only `git --no-optional-locks` (for `check-dir`).
- **Reads/writes outside its mod folder:** reads head/tail slices of local session logs in `~/.gemini/antigravity-cli`, `~/.claude/projects`, `~/.codex/sessions`, and `~/.pi/agent/sessions`; checks `<home>/mods/chat/mod.json`; reads/writes `<home>/data/sessions-sidebar/state.json` and `index-cache.json` (`0600` in a `0700` dir).

## What you see

1. **Top controls (expanded 268px sidebar):**
   - Row 1: quiet borderless `+ New` pill (`32px` height, `t.hover` bg) paired with a compact `Spaces` popover trigger (`layers` icon) for default folder selection and Herdr spaces switching.
   - Row 2: quiet `Search` field (`30px` height) with inline `Input`, `x` clear button when typing, and a trailing `Active / All / Closed` filter popover with live/closed counts and accent checkmark.
2. **Scrollable session list:**
   - **Needs you** (`t.blocked`) and **Working** (`t.working`) live agent groups with provider icons, optional folder tag (`folder · title`) when outside the default folder, elapsed age, spinning amber ring (`mods/workspace-chrome/spinner.svg`), and expandable swarm helper trees (`├`, `└`, `│`).
   - **Pinned** collapsible section holding user-created collapsible folders (indented children) and standalone pinned sessions, staying visible even when closed.
   - **Chronological history** (`Today`, `Yesterday`, `MMM D`) with live idle hollow-ring rows, closed rows with purple branch badges (`git-branch` + count), and a quiet bottom `Closed sessions N >` reveal button in `Active` mode.
3. **Folded rail (< 120px width):** compact `+` button, hairline divider, and live agent icons with `!`, spinner, or hollow-ring marks.

## How it behaves

- Clicking a live row runs `pane.focus`. Clicking a swarm helper focuses its pane if kept, opens a chat peek dialog if it is a `herdr-chat` host, or runs `terminal.peek`.
- Clicking a closed row opens a `herdr-chat` tab (`tab.new` with `mod: "chat"`, `props: { chat, provider, cwd, session }`) when `mods/chat/mod.json` exists, else launches a terminal tab with provider resume flags (`claude --resume`, `codex resume`, `agy --conversation`, `pi --session`).
- If a closed session's `cwd` no longer exists (`cwdExists === false`), clicking shows an inline recovery card (`Folder no longer exists` + `Resume in ~/Documents` + `Dismiss`).
- Hovering a closed row shows a `Resume` pill and a `...` popover (`Resume session`, `Pin`/`Unpin`, `Move to folder` + `New folder...`, `Rename session`, and `Hide from history` with a bottom `Undo` toast).
- Typing in Search filters across both live and closed sessions even while the filter is set to `Active`.
- A blocked swarm helper always forces its parent's helper tree open.

## Built from

- Mod folder: `sessions-sidebar/mod/` (`mod.json`, `main.js`, `lib/model.js`, `icons/*.svg` uniform 1.8px Lucide strokes).
- CLI & store: `sessions-sidebar/bin/herdr-sessions.mjs` + `lib/store.mjs` + `lib/index.mjs`.
- Herdr APIs: `agents()`, `terminals()`, `panes()`, `spaces()`, `focused()`, `layout()`, `layoutOptions()`, `setAgentOrder()`, `exec()`, `watchFolder()`, `readTextFile()`, `pickFolder()`, `openOverlay()`, `closeOverlay()`, `run()`.
- Layout placement: replaces the `sidebar-lists` children with a single block `{ "id": "sessions", "type": "block", "content": { "mod": "sessions-sidebar" } }` between `sidebar-top` and `sidebar-footer`.

## Watch out

- Guard all timers, `watchFolder`, `exec`, and `localStorage` writes behind `if (checking()) return;` so `herdr-app check` exits cleanly without side effects.
- Skip background refreshes when `window()?.visible === false`.
- Keep `mod/lib/model.js` free of Node built-ins and GPUI imports so it runs both inside Herdr and under `node --test`.

## Steps

1. Check Node 20+: `node --version`.
2. Run `./install.sh sessions-sidebar` from the `herdr-mods` clone.
3. Validate the installed mod: `herdr-app check ~/.config/herdr-app/mods/sessions-sidebar` (must print `check passed`).
4. Run unit tests: `node --test sessions-sidebar/test/*.test.mjs`.
5. Restart or reload Herdr and verify Needs you, Working, Pinned, Search, Active/All/Closed filtering, 1-click resume, and folded rail mode.

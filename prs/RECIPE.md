# Recipe: add the prs mod to Herdr

For a coding agent. Read `~/.config/herdr-app/AGENTS.md` first (Herdr's own mod guide), then follow this.
Do not delete any file the user already has. The installer adds the panel to the user's layouts (with backups).

## Disclosure (tell the user before installing)

Per `~/.config/herdr-app/AGENTS.md`, tell the user before writing files that this mod:

- **Reaches the network** via the GitHub CLI (`gh`) using the user's existing `gh` authentication to read PR summaries, checks, comments, files, and linked issues (and perform explicit user-triggered PR actions).
- **Runs external programs** via `exec` / `execFile` (no shell interpolation): `<home>/bin/herdr-prs` (Node 20+), `gh`, read-only `git --no-optional-locks`, and optionally `herdr-app` and `hc` (active session lookup and sending prompts to terminal sessions).
- **Reads/writes outside its mod folder:** reads `<home>/shared.json` and reads/writes `<home>/data/prs/sessions.json` (`0600` in a `0700` dir).
- **Explicit writes only:** GitHub mutations (comment, reply, resolve, merge with `--match-head-commit`, auto-merge, close/reopen, request review) only run on explicit user clicks; MCP tools (`prs_list`, `prs_link`, `prs_unlink`, `prs_status`, `prs_detail`, `prs_detect`) are read/session-link only and prefix GitHub text with an untrusted-data warning.

## Steps

1. Check the tools:
   - `node --version` must be 20 or later.
   - `gh --version` and `gh auth status` should succeed (if not, continue installing and tell the user to install `gh` and run `gh auth login`).
2. Get the source: `git clone https://github.com/ledei/herdr-mods.git` into a scratch or lasting folder (not into the Herdr home).
3. Run `./install.sh prs` from that clone. It installs the `prs` mod into `~/.config/herdr-app/mods/prs`, copies `herdr-prs.mjs` and its `lib/*.mjs` into `~/.config/herdr-app/bin/prs/`, creates the executable wrapper `~/.config/herdr-app/bin/herdr-prs`, and adds a PRs tab and `cmd-shift-g` (`panel-prs`) to the side panel of the user's layouts (and `keys.json`). Herdr's home is `$HERDR_APP_HOME` if set.
4. Validate: `herdr-app check ~/.config/herdr-app/mods/prs`, `herdr-app check ~/.config/herdr-app/mods/panel-header`, and `herdr-app check ~/.config/herdr-app/mods/panel-prs`. All must print `check passed`.
5. Only if the user says yes, since it edits their agents' config files: run `node handoff/bin/setup-agents.mjs install --app-home "${HERDR_APP_HOME:-$HOME/.config/herdr-app}" --real` (or pass `--connect-agents` to `./install.sh prs`) to register the `herdr-prs` MCP server in Claude Code, Codex, and Antigravity.
6. Tell the user to restart Herdr, then press ⇧⌘G (or pick PRs in the side panel's + menu). Usage, CLI, and MCP details are in `prs/README.md`.

Report what was installed, what was skipped (and why), and the output of the checks.

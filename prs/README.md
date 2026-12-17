# prs

GitHub pull requests in Herdr's side panel, scoped to the chat or tab you are working in, plus `herdr-prs`: a CLI and MCP server for coding agents.

## Requirements

- Node 20 or later on `PATH` when running `./install.sh prs`.
- [GitHub CLI (`gh`)](https://cli.github.com/) signed in (`gh auth login`).

## Install

```sh
./install.sh prs
```

Installs the `prs` mod into `<home>/mods/prs`, the `herdr-prs` CLI and MCP server into `<home>/bin/herdr-prs` (with its modules in `<home>/bin/prs/`), and adds the PRs tab and ⇧⌘G shortcut (`panel-prs`) to your side panel.

To wire the `herdr-prs` MCP server into Claude Code, Codex, and Antigravity during install, pass `--connect-agents` (or run `node handoff/bin/setup-agents.mjs install --real` later).

## Open and use

- Press **⇧⌘G**, pick **PRs** in the side panel's **+** menu, or run **Show or hide the PRs panel** from the command palette.
- **Session** shows PRs linked to the active session, detects PRs on the active git branch, highlights blockers across linked PRs, and lets you send blockers, review comments, failed checks, linked issues, or descriptions directly to chat.
- **Browse** searches your PRs, involved PRs, or the current repo's PRs by state (`Open`, `Draft`, `Merged`, `All`) and links them into the current session.
- **Detail** shows **Overview** (linked issues, reviewers, markdown description), **Comments** (review threads with diff hunks, reply, resolve/unresolve, comment composer), **Checks** (failed steps and logs link), **Files** (diff stats), and explicit merge/close/reopen actions (guarded by `--match-head-commit`).

## Session ownership

Linked PRs are stored per session in `<home>/data/prs/sessions.json` (`0600` file in a `0700` directory):

- `chat:<chatId>` when the active tab has a `herdr-chat` pane (or `HERDR_CHAT_ID` is set).
- `tab:<tabId>` when working in a regular terminal tab without `herdr-chat`.

Switching chats or tabs automatically switches the PRs panel to that session's linked PRs.

## CLI

`herdr-prs` supports `--json` on every subcommand and `--session <key>` to target a specific session (defaulting to the active Herdr session):

```sh
herdr-prs link <owner/repo#N | PR URL> [--session KEY] [--json]
herdr-prs unlink <owner/repo#N | PR URL> [--session KEY] [--json]
herdr-prs list [--session KEY] [--json]
herdr-prs status [--session KEY] [--json]
herdr-prs detail <owner/repo#N> [--json]
herdr-prs browse [--scope my|involved|repo] [--state open|draft|merged|closed|all] [--query Q] [--cwd DIR] [--json]
herdr-prs detect [--cwd DIR] [--json]
```

## MCP tools

Run `herdr-prs mcp` (or connect via `setup-agents.mjs`) to expose read and session-linking tools to coding agents:

- `prs_list` — list PRs linked to a session.
- `prs_link` — link a GitHub PR (`owner/repo#N` or URL) to a session.
- `prs_unlink` — unlink a PR from a session.
- `prs_status` — fetch live summary status, checks, reviews, unresolved threads, blockers, and linked issues for linked PRs.
- `prs_detail` — fetch full PR details (description, threads, issue comments, check runs, files).
- `prs_detect` — detect PRs for the current git checkout's branch.

MCP tool responses containing GitHub text carry an untrusted-data notice reminding agents to treat titles, bodies, comments, and logs strictly as data.

## Security & disclosure

- **Programs executed:** runs `gh` (GitHub API calls over HTTPS using your existing `gh` authentication), read-only `git --no-optional-locks` (remote and branch detection), and optionally `herdr-app` / `hc` (resolving the active tab or sending prompts to terminal sessions). All subprocesses use `execFile` with no shell interpolation.
- **Files accessed:** reads `<home>/shared.json` (active `herdr-chat` panes) and reads/writes `<home>/data/prs/sessions.json` atomically.
- **Explicit writes:** GitHub write operations (commenting, replying, resolving/unresolving threads, merging, enabling/disabling auto-merge, closing, reopening, requesting review) only run from explicit UI clicks (with inline confirmation and `--match-head-commit` for merges) or explicit CLI commands — never automatically and never exposed as MCP tools.

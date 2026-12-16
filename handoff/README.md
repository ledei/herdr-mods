# handoff

Hand off a Claude Code, Codex, or Antigravity session to another agent tab, a fresh `herdr-chat` tab, or the clipboard, and spawn isolated `hc` co-workers (`reviewer`, `worktree`, or `split` mode).

## Install

```sh
./install.sh handoff
```

Installs the `handoff` mod into `<home>/mods/handoff`, the `herdr-handoff`, `setup-agents.mjs`, and `agy-preinvocation-hook.mjs` binaries into `<home>/bin`, and the `*-coworker.md` templates into `${HERDR_CORE_CONFIG:-~/.config/herdr-core}/templates` (preserving customized templates).

Use `--connect-agents` or `--no-connect` to control whether `setup-agents.mjs` wires MCP servers and Antigravity's `PreInvocation` hook during install.

## Open and use

- **Command palette:** run **Hand off or spawn co-worker** (`handoff`).
  - **Hand off to…** opens a fresh agent tab (`--no-daemon` for Codex), opens a **Fresh herdr-chat tab** with the redacted checkpoint staged in the composer, or copies the checkpoint to the clipboard.
  - **Spawn Co-Worker…** launches `codex-coworker`, `agy-coworker`, or `claude-coworker` in `reviewer` (read-only), `worktree` (isolated git worktree), or `split` mode, with **Peek / Keep / Float** controls for live co-workers.
- **CLI:**

```sh
herdr-handoff <id|file> [--cwd DIR] [--turns N] [--json]
herdr-handoff [<id|file>] --brief --to <codex|agy|claude>-coworker [--mode reviewer|worktree|split] [--goal TEXT] [--allow f1,f2] [--spawn] [--dry-run]
```

Transcripts are scrubbed with `redactSecrets` and written with `0600` permissions inside `~/.local/state/herdr-handoff` (`0700`).

## Connect or inspect agents

```sh
node handoff/bin/setup-agents.mjs status --real
node handoff/bin/setup-agents.mjs install --real
node handoff/bin/setup-agents.mjs uninstall --real
```

Without `--real`, `setup-agents.mjs` refuses to modify real `~/.claude*`, `~/.codex`, or `~/.gemini` configs.

# herdr-swarm

Cross-provider Swarm orchestrator (`herdr-swarm` MCP server + CLI + `/quest` skill) over Herdr Core (`hc`) and `herdr-chat-subagent`. Lets Claude Code, Antigravity (`agy`), and Codex coordinate mixed-model worker teams on a single disk-backed board (`board.jsonl`, `members.json`, `plan.json`).

## Install

```sh
./install.sh --connect-agents swarm
```

This installs:
- `~/.config/herdr-app/bin/herdr-swarm` (MCP server + CLI wrapper) and its `lib/store.mjs` module
- `/quest` skill (`~/.agents/skills/quest/SKILL.md`, linked into `~/.claude/skills` and `~/.codex/skills`)
- `herdr-swarm` stdio MCP registration in Claude Code (`~/.claude.json`), Codex (`~/.codex/config.toml`), and Antigravity (`~/.gemini/config/mcp_config.json`) via `handoff/bin/setup-agents.mjs`

(Pass `--no-connect` to skip writing global CLI configs.)

## MCP Tools

1. `swarm_models`: probes installed CLIs (`claude`, `agy`, `codex`), reads live `agy models` when `agy` is installed (zero-`agy` setups work cleanly), and returns failover + role recommendations.
2. `swarm_list`: lists active or historical swarms in `$HERDR_APP_HOME/data/herdr-swarm/`.
3. `swarm_plan`: creates or updates `plan.json` and `members.json` (including optional `failover` chain and `auto_failover`).
4. `swarm_add`: picks an installed provider automatically when `provider: "auto"` (or omitted), creates isolated git worktrees (when `workspace: "worktree"`), launches clickable `herdr-chat-subagent` terminals via `hc run --bg --json`, and posts the public brief. Optional `worktree_root`, `setup` (command run in the new worktree before the worker wakes; failure posts a blocked note and skips the wake) and `base` (fetches, then branches from that ref; `baseSha` goes in `members.json`) can be set on `swarm_plan` and overridden per worker. Each worktree gets a row in `~/.nova/worktrees.md` (override with `NOVA_WORKTREES_FILE`), marked `merged` or removed on `swarm_kill`.
5. `swarm_post`: appends `#seq` posts to `board.jsonl` and wakes `@mentioned` workers or `@coordinator` via `hc send`.
6. `swarm_read`: returns board messages (`since`/`seqs`), live `hc ls` worker states, worker `rateLimit` status + failover suggestions, and 0-token stall diagnostics.
7. `swarm_switch`: switches a worker, group, or `"all"` (with optional `only_provider`) onto another provider/model in-place via `herdr-chat-host op switch_provider`, preserving the terminal tab, git worktree, bypass permissions, and redacted conversation checkpoint.
8. `swarm_kill`: refuses to discard uncommitted edits or unmerged commits unless `force: true`, then closes `hc` terminals and removes merged worktrees.

## CLI Usage

```sh
herdr-swarm models
herdr-swarm list
herdr-swarm status <swarm_id>
herdr-swarm read <swarm_id> [since]
herdr-swarm switch <swarm_id> <name|all> [provider|auto] [model]
herdr-swarm logs [swarm_id] [--tail N] [--follow] [--json]
herdr-swarm call --list
herdr-swarm call swarm_plan '{"title":"Auth fix"}'
```

## Quest debug log

A local log of the whole quest, to find out what happened across processes. Off by default.

```sh
mkdir -p ~/.config/herdr-app/data/devlog && touch ~/.config/herdr-app/data/devlog/on   # the shared dev-log switch
# or, for one shell: HERDR_QUEST_LOG=1
herdr-swarm logs <swarm_id> --tail 100      # --follow to stream, --json for one object per line
```

- File: `~/.config/herdr-app/data/devlog/quest.log` (rotates at 5 MB to `quest.log.1`; folder 0700, file 0600). It lives outside the swarm folder, so it survives **Complete quest**, and it is never written into a repo, handoff, bundle or commit.
- One line per event: `ISO quest <event> {json}`, with `swarmId`, `pid` and the caller's terminal (`HC_TERMINAL_ID`), so one `grep` follows a quest across processes.
- Events: `tool.call` / `tool.result` / `tool.error` (arguments, result, ms), `exec` (every `hc` and `git` command: args, exit code, ms), `post` (every board post, watchdog alerts included; who was woken or skipped is in the `swarm_post` `tool.result`), and `plan`, `stage`, `propose`, `approve` (written by the gate code through `createServer().questLog`).
- Secrets and tokens are redacted with the worker handoff's patterns; any text over 1500 characters is cut and the cut size noted.
- With the switch off the cost is one cached `existsSync` per 2 s. The log never throws and never slows a call.
- The Quest panel's own events go into `swarm.log` (the mod's dev log).

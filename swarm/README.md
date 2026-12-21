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
8. `swarm_propose`, `swarm_report`: the gate calls below.
9. `swarm_kill`: refuses to discard uncommitted edits or unmerged commits unless `force: true`, then closes `hc` terminals and removes merged worktrees.

## Approval gate

`plan.json` carries `stage` (`summons`, `archive`, `council`, `forge`, `keep`) and `council` (`{state: drafting | awaiting_approval | approved, proposedAt, approvedAt}`). A plan with no `stage` is a running quest and counts as `forge`: it is never gated. `swarm_plan` with `approval: false` starts in `forge` too.

- `swarm_plan` starts in `summons`. Before approval `swarm_add` only takes `workspace: "reviewer"` (researchers, reviewers, verifiers); the first one moves the quest to `archive`. A researcher spawned at `council` moves it back to `archive` and the Council to `drafting`.
- `swarm_propose` runs the plan check on `plan_file` and, if it passes, moves to `council` / `awaiting_approval`. The file must be a real plan (not the generated `plan.md`) with steps written as `### Step N: name` and the lines `owner:`, `owns:` (comma separated paths), `done:` and optionally `after:` (a step number, owner or title). Steps whose `owns` overlap need an `after` between them. More than 5 independent steps is reported as a warning for the Council to ask about. Failures come back as `{ok: false, failures}` and change nothing.
- `herdr-swarm approve <swarm_id>` (CLI only, never an MCP tool; the Quest panel runs it) refuses unless the Council is `awaiting_approval`, then sets `approved`, `stage: forge` and posts `@coordinator`.
- `swarm_report` (coordinator, only in `forge`) posts the report and moves to `keep`. A `swarm_post` with `as_person: true` (set by the Quest panel, never by agents) at `keep` moves back to `forge`; the approval stays.

## Workflow

The `/quest` skill drives this order. The person writes a loose request; the coordinator restates it in one line (Keep). Read-only researchers (`workspace: "reviewer"`) read in the Archive. The coordinator writes the plan as a real `.md` file (`### Step N: name`, then `owner`, `owns`, `done`, optional `after`), passes it as `plan_file` and calls `swarm_propose`. It then stops at the Council. The person approves in the Quest panel; agents never run `approve` and spawn no writer before it. Before approval, more research means spawning researchers again (back to `archive`) and proposing again.

After approval the coordinator runs to `swarm_report` without asking the person anything: it decides, unblocks workers through the team, and writes any step that needs the person into the report. At the Keep the quest pauses. What the person writes there sends it back to `forge`, to the next report. **Complete quest** ends it. Push, pull request and merge into main are never automatic. The plan template and researcher brief are in `skill/quest/SKILL.md`.

## CLI Usage

```sh
herdr-swarm models
herdr-swarm list
herdr-swarm status <swarm_id>
herdr-swarm read <swarm_id> [since]
herdr-swarm switch <swarm_id> <name|all> [provider|auto] [model]
herdr-swarm call --list
herdr-swarm call swarm_plan '{"title":"Auth fix"}'
```

## Credits

The F1 car on the wall of Forge room 6 in the Quest Hall is pixel art by **pixelyourcar**, used with the artist's permission. See `mod/CREDITS.md` for all credits.

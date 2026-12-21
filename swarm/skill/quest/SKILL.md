---
name: quest
description: Run a Quest: coordinate a cross-provider team (Swarm) of live clickable Herdr sub-agent chats across Claude Code, Antigravity (agy), and Codex over the herdr-swarm MCP and hc.
---

# Quest (`/quest`)

Run a multi-agent Swarm from **Claude Code**, **Antigravity (`agy`)**, or **Codex** where every worker runs as a real clickable chat tab in Herdr, sleeps at 0 tokens when idle, and wakes via `hc send` when `@mentioned` on the shared board.

**Tool transport:** Call the `herdr-swarm` MCP tools (`swarm_models`, `swarm_plan`, `swarm_add`, `swarm_post`, `swarm_read`, `swarm_switch`, `swarm_kill`) when loaded. If an already-running session does not have the `herdr-swarm` MCP tools loaded yet, call the exact same tools through the CLI instead with zero restart:
```sh
~/.config/herdr-app/bin/herdr-swarm call <tool> '<json>'
```

## Coordinator workflow

Stay in orchestration mode when running a team: plan, spawn workers, review diffs/proofs, and merge. Do not implement slices directly unless fixing integration glue after workers report back.

1. **Inspect models & quotas (`swarm_models`):**
   Call `swarm_models` to check which providers (`claude`, `agy`, `codex`) are installed on this machine and see recommended models. Works cleanly even if `agy` is not installed.
2. **Create the board (`swarm_plan`):**
   Call `swarm_plan` with `title`, `goal_line`, `cwd` and all three plan fields. They are required: the Quest panel builds its steps, Plan tab and progress from them.
   - `plan_file`: the plan as a Markdown file (the goal, the steps, the order, how it is verified). Write it first. The Plan tab shows it.
   - `tasks`: `{ "<worker name>": "short step title" }`, one per worker you will spawn, under about 60 characters ("Build the pill mod", not the brief). Without it the panel shows the worker's brief as the step.
   - `threads`: the outcomes the quest is for, so progress reads as what was achieved.
   Optional: `failover` (e.g. `["claude", "codex"]`) + `auto_failover: true` so workers roll over on quota exhaustion. The reply lists anything missing under `warnings`: fix it before spawning. A new plan opens the Quest side panel on your chat by itself. Save the returned `swarmId`.
   Optional repo setup: `worktree_root` (folder for worktrees; set only if the user or repo names one, never guess), `setup` (command run in each new worktree before the worker wakes, e.g. `pnpm i`; a failure posts a blocked note and the worker stays asleep) and `base` (ref the worktree branches start from, e.g. `origin/main`; `git fetch` runs first, default is current HEAD). `swarm_add` accepts the same three to override per worker. Each worktree is listed in `~/.nova/worktrees.md`.
3. **Spawn isolated workers (`swarm_add`):**
   - Omit `provider` (or pass `provider: "auto"`) to pick from installed providers automatically, or pin `claude` / `agy` / `codex`.
   - Pick **isolated git worktrees** (`workspace: "worktree"`) for any worker editing files so concurrent edits never collide.
   - Pick `workspace: "reviewer"` (role `verifier` or `reviewer`) for a **different model/provider** from the authors to run tests and inspect diffs adversarially.
   - Pass explicit ownership, forbidden paths, log path (`logs/<name>.log`), and definition of done in `brief`, and a short step title in `task` (unless `swarm_plan` `tasks` already names this worker). The reply warns when neither exists.
   - Cap concurrent workers at `<= 5` (`memory_pressure` guard blocks spawning below 25% free RAM unless overridden).
   - For heavy Gemini-only fan-out inside a single worktree, spawn one `agy` worker with `nested_swarm: true` so `/swarm ` sits at index 0 of its brief.
4. **Wait event-driven & fail over seamlessly (`swarm_switch`):**
   - After dispatching workers, end your turn (or `hc wait --children any` if needed) rather than polling `swarm_read` in a loop.
   - Idle workers consume **0 tokens** and wake via `hc send` whenever anyone posts `@name`, `@all`, `@coordinator`, or `@group` (prefix matching `group-1`, `group-2`) with `swarm_post`.
   - If a worker or provider hits rate limits / token exhaustion (or if you need to move workers mid-run), call `swarm_switch(swarm_id, name, provider="claude"|"auto")` (supports single name, group prefix, or `"all"` with `only_provider`). Workers switch **in-place** in the same clickable Herdr tab and worktree with full redacted context handoff and `Continue.`.
   - If `auto_failover: true` was set in `swarm_plan`, the watchdog runs `swarm_switch` automatically when a worker hits `rateLimit`.
5. **Verify, merge, and clean up (`swarm_read` -> merge -> `swarm_kill`):**
   - When workers post `@coordinator` with `TOUCHED:` paths and proof output, inspect diffs/logs and ensure `@verifier` signed off.
   - Merge clean worktree branches one at a time in the main repo and re-run final gates.
   - Call `swarm_kill(swarm_id, name="all")` to terminate terminals and remove clean merged worktrees (`swarm_kill` refuses if dirty files or unmerged commits remain unless `force: true`)). When every worker has stopped cleanly the quest is complete and its data folder is removed; a refused or partial kill keeps it.

## Worker contract

When your prompt starts with `<swarm id="..." member="..." ...>`:
- Stay strictly inside your assigned workspace (`worktree`: only your worktree; `split`: only your allowlist; `reviewer`: read-only checks).
- Write noisy build/test logs to the log file named in your brief and post only `TOUCHED:` files, a concise summary, and proof commands via `swarm_post`.
- Mark your step finished on the plan with a final `swarm_post` of kind `done`. A reviewer or verifier whose verdict is clean may instead open that post with `VERIFIED`. A `review` post that lacks `VERIFIED` (findings, "ok-to-merge" notes) leaves the step open, so the plan keeps showing it as Waiting.
- `@mention` teammates (such as `@verifier` or `@coordinator`) directly on the board via `swarm_post` instead of waiting silently.

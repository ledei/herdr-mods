---
name: quest
description: Run a Quest: coordinate a cross-provider team (Swarm) of live clickable Herdr sub-agent chats across Claude Code, Antigravity (agy), and Codex over the herdr-swarm MCP and hc.
---

# Quest (`/quest`)

Run a multi-agent Swarm, gated by the person's approval of a plan, from **Claude Code**, **Antigravity (`agy`)**, or **Codex** where every worker runs as a real clickable chat tab in Herdr, sleeps at 0 tokens when idle, and wakes via `hc send` when `@mentioned` on the shared board.

**Tool transport:** Call the `herdr-swarm` MCP tools (`swarm_models`, `swarm_plan`, `swarm_add`, `swarm_council`, `swarm_propose`, `swarm_report`, `swarm_post`, `swarm_read`, `swarm_switch`, `swarm_kill`) when loaded. If an already-running session does not have the `herdr-swarm` MCP tools loaded yet, call the exact same tools through the CLI instead with zero restart:
```sh
~/.config/herdr-app/bin/herdr-swarm call <tool> '<json>'
```

## The stages

A quest moves through rooms. The stage lives in `plan.json`; the Quest panel shows it.

| Stage | Room | You |
|---|---|---|
| `summons` | Keep | Restate the request in one line. |
| `archive` | Archive | Read-only researchers read and report. No writer exists. |
| `council` | Council | `swarm_council`: the researchers discuss their findings with each other. Then write the plan, `swarm_propose`, and **stop and wait**. |
| `forge` | Forge, Watch | After approval: writers and verifiers build. You run to the report. |
| `keep` | Keep | `swarm_report` is posted. The quest pauses for the person. |

A quest with no stage counts as `forge` and is not gated. `swarm_plan` with `approval: false` on a new quest also skips the gate; a quest that started gated stays gated.

## Coordinator workflow

Stay in orchestration mode: plan, spawn workers, review diffs and proof, merge. Do not implement slices yourself unless you are fixing integration glue after workers report back.

### 1. Keep: restate the request

The person writes loosely. Say the goal back in one line (post it, or put it in `goal_line`). Do not ask more questions yet. Research comes first.

### 2. Archive: research (`swarm_models`, `swarm_plan`, `swarm_add`)

1. Call `swarm_models` to see which providers (`claude`, `agy`, `codex`) are installed.
2. Call `swarm_plan` with `title`, `goal_line`, `cwd`, and the plan fields. A new plan starts at `summons` and opens the Quest panel. Save the `swarmId`. Optional: `failover` (e.g. `["claude", "codex"]`) with `auto_failover: true`; `worktree_root`, `setup`, `base` (see below).
3. Spawn one to three researchers with `swarm_add`, `workspace: "reviewer"`, role `reviewer`. Before approval `swarm_add` takes only read-only agents and refuses writers. The first researcher moves the quest to `archive`. Give each a different angle (brief template below). Then end your turn. They post findings and wake you. Wait until every one has reported.

### 3. Council: discuss, write the plan, propose it

1. Read the findings (`swarm_read`). Note where they contradict each other, what none of them covers, and which choices the plan hangs on.
2. With two or more researchers, call `swarm_council(swarm_id, topic="<those conflicts and open choices>")` and end your turn. It seats everyone at the Council with each other's findings. They dispute, confirm and answer each other by name, then sign off to you with kind `done`. `swarm_propose` refuses until each has done both.
   - **What counts as discussing.** Each researcher takes up at least one named finding of a teammate, in a post to that teammate: `#<number> "<words quoted from that post>"` (3 words or more), then its question, objection or addition in 8 words or more of its own. Example: `#8 "writes back a stale plan.json": does switch do the same? I read line 1804 and it looks identical.` "Looks good" does not count. A sign-off before that is refused, and the agent is told what is missing. The script checks the number, the quote and the length. Whether the point is any good is for you to judge.
   - Each may send 4 posts to teammates. This also holds before the round and for researchers that join later. Sign-offs do not count towards it.
   - A sign-off needs a line of its own that starts with `Disputed:`: `Disputed: none`, or `Disputed: <what, with @name, and the view>`. Without it the sign-off is refused. "None, except ..." is a dispute. Only that line counts, not the text around it: the reply says what was saved, and a new sign-off corrects it.
   - A sign-off stays valid: posts that come later, also after `swarm_propose`, undo nothing.
   - A dispute stays open, also through a new topic and when you leave its author out, until its author signs off with `Disputed: none` or your plan settles it.
   - Each sign-off wakes you. Call `swarm_council` again to see who is missing; it wakes nobody. End your turn while someone is. One that has stopped needs a post from you by name.
   - Leave out a researcher that has stopped or is out of quota with `without: ["name"]`. Once `swarm_switch` has moved it to a working provider it has its seat back: call `swarm_council` again. It wakes only that one (and anyone who signed off while there was nobody to talk to). The others keep what they said.
   - Settle what is still disputed yourself, on the evidence. When they still disagree after their 4 posts each, the plan shows both sides and your choice (see **What the Council settled** in the template). A choice that is the person's goes under Open decisions.
   - If the talk opened something new, call `swarm_council` with a new `topic` for one more round, once this one is finished or the plan was proposed. During a round a topic is not sent, and the reply says so.
   - One researcher has nobody to discuss with: question its findings yourself on the board, then go on.
3. Write the plan from what the Council agreed, not from one report. Fill in **What the Council settled**. Write it as a real `.md` file in the template below. Pass it to `swarm_plan` as `plan_file` (call `swarm_plan` again with the same swarm; the generated `plan.md` does not count). Also pass `tasks` (`{ "<worker>": "short step title" }`, under 60 characters) and `threads` (the outcomes the quest is for). Fix anything the reply lists under `warnings`.
4. Call `swarm_propose(swarm_id)`. It runs the plan check. If it returns `ok: false`, read `failures`, fix the plan file, and propose again. Nothing changed on a failure.
5. On `ok: true` the quest is at the Council, awaiting approval. **Stop. Wait.** Spawn no writer. Never run `herdr-swarm approve`: only the person approves, in the Quest panel (**Approve and run** or **Approve plan** in the pill). It is refused in an agent's terminal.
6. Relay `warnings` to the person only through the plan's open decisions (for example, more than 5 independent steps). The Council asks its one round of questions there.

**Before approval, the person may answer or ask for changes** in the message box. Handle it like this:
- If you can answer from what you know, edit the plan file and call `swarm_propose` again.
- If it needs more reading, spawn researchers again (`workspace: "reviewer"`). That moves the quest back to `archive` and the Council to `drafting`. Read the findings, call `swarm_council` again (a new researcher has to join the discussion), update the plan, `swarm_propose` again, and wait again.
- Repeat until the person approves. These are the only times the quest asks the person anything.
- Only the coordinator's terminal can call `swarm_propose` or change `plan_file`. Did you replace the coordinator in a new session? Take its seat first: `swarm_plan` with the `swarm_id`, its `title` and `coordinator_terminal: "$HC_TERMINAL_ID"`. The approval then wakes you.
- Any edit to the plan file after `swarm_propose` needs a new `swarm_propose`: Approve refuses a plan that changed since it was proposed and sends it back to drafting (you are woken to propose again). Changing `plan_file` in `swarm_plan` does the same. `approval: false` is refused on any quest that started gated, proposed or not.

### 4. Forge: run to the report without asking

The approval posts `@coordinator`. From that post until you call `swarm_report`, **ask the person nothing.** Decide, and keep going.

1. Spawn writers (`swarm_add`, `workspace: "worktree"`) and one verifier per step on a different provider or model (`workspace: "reviewer"`). Pass explicit ownership (the step's `owns`), forbidden paths, the log path (`logs/<name>.log`), and the step's `done` check in `brief`, and the step it does in `step` (its number or name; the Quest panel lists the plan file's steps and ticks each from its workers, and a worker with no step, such as a fix round, shows as fix work). Respect the plan's `after` order.
   - Omit `provider` (or pass `"auto"`) to pick from installed providers, or pin one.
   - Cap concurrent workers at `<= 5` (`memory_pressure` guard blocks spawning below 25% free RAM unless overridden).
   - For heavy Gemini-only fan-out in one worktree, spawn one `agy` worker with `nested_swarm: true`.
   - Repo setup, optional: `worktree_root` (set only if the user or repo names one, never guess), `setup` (command run in each new worktree before the worker wakes, e.g. `pnpm i`; a failure posts a blocked note and the worker stays asleep), `base` (ref the branches start from; `git fetch` runs first). `swarm_add` accepts the same three per worker. Each worktree is listed in `~/.nova/worktrees.md`.
2. Wait event-driven. End your turn rather than polling `swarm_read`. Idle workers use 0 tokens and wake on `@name`, `@all`, `@coordinator` or `@group` (prefix matching `group-1`, `group-2`) via `swarm_post`.
3. Unblock the team yourself. A blocked worker gets an answer from you or a teammate on the board. A worker or provider at its rate limit: `swarm_switch(swarm_id, name, provider="claude"|"auto")` (a name, a group prefix, or `"all"` with `only_provider`). It switches in place, same tab and worktree, with a redacted handoff. With `auto_failover: true` the watchdog does this for you.
4. Review each `TOUCHED:` post and proof. Send work back when it falls short. Choose between options yourself. Merge clean worktree branches one at a time on the local branch and re-run the final gates.
5. A step that truly cannot finish without the person (a missing login or key, say) is **stopped**, not asked about. Write what was needed into the report. The rest of the quest keeps going.
6. **Outward actions are never automatic.** No `git push`, no pull request, no merge into main. They wait for the person after the report.

### 5. Keep: report (`swarm_report`)

When every step is verified (or stopped with a reason), call `swarm_report(swarm_id, text)`. It posts the report and moves the quest to `keep`. The report says:
- what was built, step by step;
- the proof (commands and output) and the verifier's verdict;
- anything stopped or left open, and what the person must do for it;
- the outward actions waiting (push, PR, merge).

Then stop. The person reviews.

### 6. Changes at the Keep go back to the Forge

What the person writes in the message box at the Keep moves the quest back to `forge`. The approval stays; there is no new plan or approval. Treat it as a new round: read the change, spawn or wake workers, run to the next `swarm_report` the same way, without asking. This repeats until the person presses **Complete quest**.

### 7. Clean up (`swarm_kill`)

Only after the person completes the quest, or asks you to: `swarm_kill(swarm_id, name="all")` closes terminals and removes clean merged worktrees. It refuses if files are dirty or commits are unmerged unless `force: true`. When every worker has stopped cleanly the quest is complete and its data folder is removed. A refused or partial kill keeps it.

## Plan template

Write the plan file exactly in this shape. The plan check reads the `### Step N: name` heading and the lines under it. Each step needs `owner`, `owns` and `done`. `after` is optional.

```md
# <Title>

## Goal
One or two sentences: what the person gets.

## Scope and non-goals
- In: ...
- Out: ...

## Steps

### Step 1: <name>
- owner: <worker name>
- owns: path/a/, path/b.mjs
- done: <a check anyone can run, with the expected result>

### Step 2: <name>
- owner: <worker name>
- owns: path/c/
- done: <check>
- after: Step 1

## Order
Which steps run in parallel, which wait, and why.

## What the Council settled
- Agreed: <finding the plan rests on> (@name, @name)
- Disputed: <question>. @name: <view>. @name: <view>. Settled as <choice>, because <evidence>.

## Risks
- <risk>: <how a step guards against it>

## Open decisions
- <question for the person>. Default if unanswered: <default>.
```

Rules the check enforces:
- Every step has an owner, at least one `owns` path (comma separated) and a `done` line.
- Two steps whose `owns` overlap (the same path, or one inside the other) need an `after` between them, directly or through other steps. `after` takes a step number (`Step 1`), an owner, or a step title.
- After a Council, **What the Council settled** has a `Disputed:` line for every dispute, with both sides by `@name` and `Settled as <choice>, because <evidence>`, or `- Disputed: none`. "None" is refused while a dispute is open, and so is "none, except ...". Without a Council (one researcher) the section is optional.
- More than 5 steps with no `after` is a warning: the Council asks the person to confirm the order. At most 5 workers run at once.
- Write headings as `### Step N: name`. Do not use other fields or reorder the lines inside a step.

## Researcher brief template

Spawn each researcher with `workspace: "reviewer"` and a brief like this. Give each a different angle.

```text
You are a read-only researcher for: <goal line>.
Angle: <code map | risks and prior art | how to verify>.
Read: <repos, folders, docs to start from>. Change nothing.
Report in one post (@coordinator, kind done), under 300 words:
- Code map: the files and functions this touches, and who calls them.
- Risks and prior art: what could break, what already exists, past attempts.
- How to verify: the commands and checks that prove the change works.
Cite file paths and line numbers. Say what you did not check.
Put long output in logs/<name>.log.
After the reports the Council meets: you get the other researchers' findings. Take up at least one
of them in a post to the teammate who found it: #<post number> "<words quoted from it>", then your
question, objection or addition (8 words or more; "looks good" does not count). Answer what they
ask you. Then sign off with one more kind done post. It needs a line of its own that is exactly
"Disputed: none", or "Disputed: <what, with @name, and your view>".
```

## Worker contract

When your prompt starts with `<swarm id="..." member="..." ...>`:
- Stay strictly inside your assigned workspace (`worktree`: only your worktree; `split`: only your allowlist; `reviewer`: read-only checks).
- Write noisy build/test logs to the log file named in your brief and post only `TOUCHED:` files, a concise summary, and proof commands via `swarm_post`.
- Mark your step finished on the plan with a final `swarm_post` of kind `done`. A reviewer or verifier whose verdict is clean may instead open that post with `VERIFIED`. A `review` post that lacks `VERIFIED` (findings, "ok-to-merge" notes) leaves the step open, so the plan keeps showing it as Waiting.
- `@mention` teammates (such as `@verifier` or `@coordinator`) directly on the board via `swarm_post` instead of waiting silently.

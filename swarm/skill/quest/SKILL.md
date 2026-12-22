---
name: quest
description: Run a Quest: coordinate a cross-provider team (Swarm) of live clickable Herdr sub-agent chats across Claude Code, Antigravity (agy), and Codex over the herdr-swarm MCP and hc.
---

# Quest (`/quest`)

Run a multi-agent Swarm, gated by the person's approval of a plan, from **Claude Code**, **Antigravity (`agy`)**, or **Codex** where every worker runs as a real clickable chat tab in Herdr, sleeps at 0 tokens when idle, and wakes via `hc send` when `@mentioned` on the shared board.

**Tool transport:** Call the `herdr-swarm` MCP tools (`swarm_models`, `swarm_plan`, `swarm_add`, `swarm_side_quest`, `swarm_council`, `swarm_propose`, `swarm_decide`, `swarm_report`, `swarm_post`, `swarm_read`, `swarm_switch`, `swarm_kill`) when loaded. If an already-running session does not have the `herdr-swarm` MCP tools loaded yet, call the exact same tools through the CLI instead with zero restart:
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

A quest with no stage counts as `forge` and is not gated. Rules marked (checked) are refused by the tools on quests made since they exist (`rules` in `plan.json`); older quests finish by the old ones. `swarm_plan` with `approval: false` on a new quest also skips the gate; a quest that started gated stays gated.

## Coordinator workflow

Stay in orchestration mode: plan, spawn workers, review diffs and proof, merge. Do not implement slices yourself unless you are fixing integration glue after workers report back.

**Picking up again** after a restart, a compaction or a long pause: read the plan file, the board and the decisions (`swarm_read` returns `decisions`) before anything else. Check old claims again: is that commit still the newest, does that test still pass?

### 1. Keep: restate the request

The person writes loosely. Say the goal back in one line (post it, or put it in `goal_line`). Do not ask questions yet. Research comes first. Read the lines earlier quests left in this project's notes (`quest-lessons.md`, see step 5) if there are any.

**Pick the recipe** and say which one in that line: `build`, `bug` (something goes wrong) or `question` (how, why or whether; an answer, and nobody changes a file). Read [recipes.md](recipes.md), and pass `recipe` to `swarm_plan` in every new quest. The person can change it. A question has no plan and no approval: after the research and the Council, post the answer with `swarm_report`. (checked)

**Small job?** One thing to build, one place, nothing risky: pass `small_job: true` to `swarm_plan`. Then it is one researcher, no Council, one builder, one tester, and the person still approves. (checked) A plan with more than one building step is refused: pass `small_job: false`, add researchers and hold the Council.

### 2. Archive: research (`swarm_models`, `swarm_plan`, `swarm_add`)

1. Call `swarm_models` to see which providers (`claude`, `agy`, `codex`) are installed and what is left of their quota. "Not shown" means unknown: say so, never guess a number.
2. Call `swarm_plan` with `title`, `recipe`, `goal_line`, `cwd`, and the plan fields. A new plan starts at `summons` and opens the Quest panel. Save the `swarmId`. Optional: `failover` (e.g. `["claude", "codex"]`) with `auto_failover: true`; `worktree_root`, `setup`, `base` (see below).
3. Spawn one to three researchers with `swarm_add`, `workspace: "reviewer"`, role `reviewer`. Before approval `swarm_add` takes only read-only agents and refuses writers. The first researcher moves the quest to `archive`. Give each a different angle (brief template below). Then end your turn. They post findings and wake you. Wait until every one has reported.

**Ask early.** After the research and before the Council, stop once and ask the person at most three questions about taste or scope, each with the answer you suggest. For visual work also show a sketch. Skip it on a small job unless something is unclear. A design is drawn and approved now, before the plan is proposed, and saved with `herdr-swarm design <swarm_id> add --canvas <folder> --board <name>`. (checked)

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
3. Write the plan from what the Council agreed, not from one report. Fill in **What the Council settled**. Read [evidence.md](evidence.md) and fill in **Proof** (what the work touches, and so how hard it is proven) and **Eval** (the points a judge answers at the end). (checked) More than 5 building steps, or too much for one agent to read? Read [side-quests.md](side-quests.md) and suggest side quests in the plan. (checked) Write it as a real `.md` file in the template below. Pass it to `swarm_plan` as `plan_file` (call `swarm_plan` again with the same swarm; the generated `plan.md` does not count). Also pass `tasks` (`{ "<worker>": "short step title" }`, under 60 characters) and `threads` (the outcomes the quest is for). Fix anything the reply lists under `warnings`.
4. Fill in **Recipe**. Strict, or does other code depend on the work? Then two or three challengers on different models look for what is wrong in the plan first, and in the finished code later ([recipes.md](recipes.md)). Call `swarm_propose(swarm_id)`. It runs the plan check, and `challenge` in its answer says why a challenge is needed. If it returns `ok: false`, read `failures`, fix the plan file, and propose again. Nothing changed on a failure.
5. On `ok: true` the quest is at the Council, awaiting approval. **Stop. Wait.** Spawn no writer. Never run `herdr-swarm approve`: only the person approves, in the Quest panel (**Approve and run** or **Approve plan** in the pill). It is refused in an agent's terminal.
6. Relay `warnings` to the person only through the plan's open decisions (for example, more than 5 independent steps). The person reads them there.

**Before approval, the person may answer or ask for changes** in the message box. Handle it like this:
- If you can answer from what you know, edit the plan file and call `swarm_propose` again.
- If it needs more reading, spawn researchers again (`workspace: "reviewer"`). That moves the quest back to `archive` and the Council to `drafting`. Read the findings, call `swarm_council` again (a new researcher has to join the discussion), update the plan, `swarm_propose` again, and wait again.
- Repeat until the person approves. Besides the early questions, these are the only times the quest asks the person anything.
- Only the coordinator's terminal can call `swarm_propose` or change `plan_file`. Did you replace the coordinator in a new session? Take its seat first: `swarm_plan` with the `swarm_id`, its `title` and `coordinator_terminal: "$HC_TERMINAL_ID"`. The approval then wakes you.
- Any edit to the plan file after `swarm_propose` needs a new `swarm_propose`: Approve refuses a plan that changed since it was proposed and sends it back to drafting (you are woken to propose again). Changing `plan_file` in `swarm_plan` does the same. `approval: false` is refused on any quest that started gated, proposed or not.

### 4. Forge: run to the report without asking

The approval posts `@coordinator`. From that post until you call `swarm_report`, **wait for the person on nothing.** Decide, and keep going.

**Record every decision** with `swarm_decide`; the report lists them all by itself. (checked)
- `made`: you chose something the plan does not say. Give what, why, evidence and undo.
- `ask`: the choice is the person's (an outward action, money, taste). Give the default you go on with. When they answer: `answered`, with the numbers of the question and of their post.
- `stopped`: a step that cannot be finished. Give the step, why, and what is needed.

**The finish line is fixed.** "Done when" was approved with the plan. (checked) Only an `ask` with `finish_line` and the person's own "#<number> yes" changes it. Then also change "## Done when" in the plan file to exactly the new text, or the report is refused.

**Everything is proven three times:** each step, the whole, and the final version. [evidence.md](evidence.md) says how, and what runs at each level. The level can go up, never down, and the points under "Eval" stay as approved. (checked) No formal model (TLA+, Alloy, Lean) starts unless the approved plan names its rule. (checked)

1. Spawn writers (`swarm_add`, `workspace: "worktree"`) and one tester per step on a different provider or model (`workspace: "reviewer"`), with the names from the plan's Agents section. Leave out `provider`, `model` and `effort`: the plan's are used. (checked) `<name>-2` is a second one like `<name>`. An agent the plan does not name, or one that cannot start as planned, needs a `reason` and is recorded as your decision. Pass explicit ownership (the step's `owns`), forbidden paths, the log path (`logs/<name>.log`), and the step's `done` check in `brief`, and the step it does in `step` (its number or name; the Quest panel lists the plan file's steps and ticks each from its workers, and a worker with no step, such as a fix round, shows as fix work). Respect the plan's `after` order.
   - Start as many as have work now. `swarm_add` holds back below 25% free memory, at used-up quota and at 12 at work, and says why. (checked)
   - Paused by the person or a quota limit? Start nobody and end your turn. You are woken at Resume; only the person resumes. (checked)
   - For heavy Gemini-only fan-out in one worktree, spawn one `agy` worker with `nested_swarm: true`.
   - Repo setup, optional: `worktree_root` (set only if the user or repo names one, never guess), `setup` (command run in each new worktree before the worker wakes, e.g. `pnpm i`; a failure posts a blocked note and the worker stays asleep), `base` (ref the branches start from; `git fetch` runs first). `swarm_add` accepts the same three per worker. Each worktree is listed in `~/.nova/worktrees.md`.
2. Wait event-driven. End your turn rather than polling `swarm_read`. Idle workers use 0 tokens and wake on `@name`, `@all`, `@coordinator` or `@group` (prefix matching `group-1`, `group-2`) via `swarm_post`.
3. Unblock the team yourself. A blocked worker gets an answer from you or a teammate on the board. A worker or provider at its rate limit: `swarm_switch(swarm_id, name, provider="claude"|"auto")` (a name, a group prefix, or `"all"` with `only_provider`). To another model than the plan has it needs a `reason`, and is recorded as your decision. (checked) It switches in place, same tab and worktree, with a redacted handoff. With `auto_failover: true` the watchdog does this for you. No provider left? The board says when the quota returns. The quest keeps its place: finish what does not need it, say on the board when it goes on, and end your turn.
4. Review each `TOUCHED:` post and proof. Choose between options yourself. Merge clean worktree branches one at a time on the local branch and re-run the final gates.
5. **Test results.** A tester that did not build the step answers `VERIFIED`, `NOT VERIFIED` or `INCONCLUSIVE`, with the commit and the step. (checked) A `VERIFIED` also carries `proofs` (command, output, exit code, commit) and `touches` (what the change really touches), or it is refused. (checked) Inconclusive is not a pass, and a result no longer counts once the step's files change.
   - A result counts only from a tester: the plan's line, or `workspace: "reviewer"` with a tester's role. A helper that only reads signs off with a plain `done`.
   - A `NOT VERIFIED` stays until the same tester, or a newer commit, clears it.
   - A `VERIFIED` of the whole quest covers a step that passed before and changed since, never one that nobody tested or that failed last. On a small job the one tester posts both.
6. **Fixes end.** At most two fix rounds per step, and only one when a round fixes nothing. Then record the step as `stopped`, also when it needs the person (a missing login, say). The rest goes on. Never loosen or delete a test to get a pass.
7. **A last look at the whole.** When everything is merged, start a fresh tester that built and tested none of it. It is the judge: give it what the person asked for, the approved design, the points and the commit, never the builders' reports or your summary. It uses the result as the person would, sends one of `answers` for each point, runs "Done when" on the final commit and answers `VERIFIED <commit> whole quest` with its `proofs`. A problem it finds is fixed, and then everything runs again on the new final commit.
   Does the quest change how agents behave? Then also give a real task to agents that are not told it is a test.
8. **Outward actions are never automatic.** No `git push`, no pull request, no merge into main. They wait for the person after the report.

### 5. Keep: report (`swarm_report`)

When every building step is VERIFIED on the final code, or stopped, call `swarm_report(swarm_id, text)`. (checked) Pass `commit` when the final commit is not checked out in the quest's folder. Before that, rerun the most important commands yourself. A check of the quest's level that nobody ran needs a reason in `skipped`, or the report is refused. (checked) The tool writes these parts around your text: what needs the person, the finish line, the test results, how it was proven and what was not, what was decided for them and how to undo it. An outward action that waits (push, PR, merge) is an `ask`, so it comes first. Your `text` says:
- the proof for each line of "Done when": command and result. Say "it works" only about what a saved proof shows;
- what was built, step by step, and what was not checked;
- what the next quest can learn: what the Council changed, how many fix rounds, how long the proof took, what the person corrected. Add those lines to `quest-lessons.md` in the project's notes too.

The report is refused, and says what to do, while files in the steps' paths are uncommitted, a newer branch is left out, or a file that no step owns changed after the last test of the whole. (checked) "Put back" at its end means that an older session saved the quest without what was approved: restart that session.

Then stop. The person reviews.

### 6. Changes at the Keep go back to the Forge

What the person writes in the message box at the Keep moves the quest back to `forge`. The approval stays; there is no new plan or approval. Treat it as a new round: read the change, spawn or wake workers, run to the next `swarm_report` the same way, without asking. This repeats until the person presses **Complete quest**.

### 7. Clean up (`swarm_kill`)

Only after the person completes the quest, or asks you to: `swarm_kill(swarm_id, name="all")` closes terminals and removes clean merged worktrees. It refuses if files are dirty or commits are unmerged unless `force: true`. The plan, report, decisions and test results are first copied to the project's notes; tell the person where (`record.dir`). `withoutRecord: true` closes it when that copy fails, only on the person's word. When every worker has stopped cleanly the quest is complete and its data folder is removed. A refused or partial kill keeps it.

## Plan template

Write the plan file exactly in this shape. The plan check reads the `### Step N: name` heading and the lines under it. Each step needs `owner`, `owns` and `done`. `after` is optional.

```md
# <Title>

## Goal
One or two sentences: what the person gets.

## Scope and non-goals
- In: ...
- Out: ...

## Approved designs
- `<Board>.dc.html`: <what it shows> (or "None")

## Recipe
- kind: build
- others depend on: none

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

## Agents
- size: medium
- <worker name> (builder): claude sonnet medium, because <reason>
- <tester name> (tester): codex default high, because <reason>

## Order
Which steps run in parallel, which wait, and why.

## What the Council settled
- Agreed: <finding the plan rests on> (@name, @name)
- Disputed: <question>. @name: <view>. @name: <view>. Settled as <choice>, because <evidence>.

## Risks
- <risk>: <how a step guards against it>

## Open decisions
- <question for the person>. Default if unanswered: <default>.

## Proof
- Level: Standard
- Touches: none

## Eval
1. <what the person can see or do when it is done>
2. <one thing per point, in the person's words>

## Done when
- `<command>` <what it has to show for the whole quest to be done>
```

Rules the check enforces:
- Every step has an owner, at least one `owns` path (comma separated) and a `done` line.
- Two steps whose `owns` overlap (the same path, or one inside the other) need an `after` between them, directly or through other steps. `after` takes a step number (`Step 1`), an owner, or a step title.
- After a Council, **What the Council settled** has a `Disputed:` line for every dispute, with both sides by `@name` and `Settled as <choice>, because <evidence>`, or `- Disputed: none`. "None" is refused while a dispute is open, and so is "none, except ...". Without a Council (one researcher) the section is optional.
- More than 5 steps with no `after` is a warning: the Council asks the person to confirm the order. More than 5 building steps need a **Side quests** section, or `- none` in it when the person said no.
- **Done when** names at least one command. **Agents** has the size (small, medium or large; small only with `small_job`) and a line for every step's owner and at least one tester, verifier, reviewer or judge: provider, model, effort (low, medium, high, xhigh, and for claude max) and a reason. `default` is only for a provider that lists none, as codex. Every board under **Approved designs** is saved with the quest.
- **Recipe** has the kind the quest was started with and what other code depends on the work, or `none`. A bug also says how it fails (`- fails:`), or that it was `- not reproduced:` and what was tried. Rivals run only when a line there names them. See [recipes.md](recipes.md).
- **Proof** says what the work touches (`saved data`, `sign-in`, `payments`, `privacy`, `same time`, or `none`). Any of them makes the level Strict, and a lower level than the work needs is refused. **Eval** has at least one numbered point. See [evidence.md](evidence.md).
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
- Mark your step finished on the plan with a final `swarm_post` of kind `done`. A tester starts it with `VERIFIED <commit> step <number>`; `NOT VERIFIED` and `INCONCLUSIVE` (you could not test it) leave the step open. One post for each step.
- Send what you ran in `proofs` on that post: a builder the new test failing first (`red: true`) and then passing, a tester its own runs. The `evidence.md` next to this file says what a proof holds.
- `@mention` teammates (such as `@verifier` or `@coordinator`) directly on the board via `swarm_post` instead of waiting silently.

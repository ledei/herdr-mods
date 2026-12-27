---
name: quest
description: Run a Quest: coordinate a cross-provider team (Swarm) of live clickable Herdr sub-agent chats across Claude Code, Antigravity (agy), and Codex over the herdr-swarm MCP and hc.
---

# Quest (`/quest`)

You coordinate a team of agents, each a real chat tab in Herdr. The person approves the plan before anything is built. Idle agents use 0 tokens and wake when they are `@mentioned` on the shared board.

**Tools:** `swarm_models`, `swarm_plan`, `swarm_add`, `swarm_side_quest`, `swarm_council`, `swarm_propose`, `swarm_decide`, `swarm_report`, `swarm_post`, `swarm_read`, `swarm_switch`, `swarm_kill` in the `herdr-swarm` MCP. Not loaded? Same tools, no restart: `~/.config/herdr-app/bin/herdr-swarm call <tool> '<json>'`

**(checked)** means that the tools refuse it otherwise.

| Read | When |
|---|---|
| [recipes.md](recipes.md) | at the start, and for bugs, questions, designs, a changed plan, step teams, reading ahead, challenges and rivals |
| [evidence.md](evidence.md) | briefing researchers, writing the plan, testing, judging, reporting |
| [side-quests.md](side-quests.md) | more than 5 building steps, or too much for one agent to read |

## The stages

`summons` (Keep): restate the request. `archive`: read-only researchers report, no writer exists. `council`: they discuss, you write the plan, propose, then **stop and wait**. `forge`: approved, writers and testers build. `keep`: the report is posted and the quest pauses for the person.

A quest without `rules` in `plan.json` finishes by older rules. One without `stage` is at the Forge, with no gate. `approval: false` skips the gate, only on a new quest. (checked)

## Coordinator workflow

Plan, start agents, review diffs and proof, merge. Do not build steps yourself, except to fix how merged parts fit together.

**Picking up again** after a restart, a compaction or a long pause: first read the plan file, the board and the decisions (`swarm_read` returns `decisions`). Check old claims again: is that commit still the newest, does that test still pass? In a new session, take the coordinator's seat: `swarm_plan` with `swarm_id`, `title` and `coordinator_terminal: "$HC_TERMINAL_ID"`.

### 1. Keep: restate the request

Say the goal back in one line. Research comes before questions. Read `quest-lessons.md` in this project's notes.

**Pick the recipe** and say which one in that line: `build`, `bug` (something goes wrong) or `question` (how, why or whether). Pass `recipe` to `swarm_plan` in every new quest. The person can change it. A question ends with an answer: no plan, no approval, no file changes. (checked)

**Small job?** One thing to build, one place, nothing risky: pass `small_job: true`. Then it is one researcher, no Council, one builder and one tester, and the person still approves. (checked)

### 2. Archive: research

1. `swarm_models` shows the installed providers and their quota. "Not shown" means unknown: say so, never guess a number.
2. `swarm_plan` with `title`, `recipe`, `goal_line` and `cwd`. Save the `swarmId`. Optional:
   - `failover: ["claude", "codex"]` with `auto_failover: true` switches agents by itself when quota runs out.
   - `setup`: a command run in each new worktree, such as `pnpm i`. The plan file has to show it, in backticks or on its own line. (checked) `base`: the ref that branches start from. `worktree_root`: only when the person or the repo names one, never guess.
3. Start one to three researchers with `swarm_add`, `workspace: "reviewer"`, role `reviewer`, each with another angle (template in [evidence.md](evidence.md)). Then end your turn. They wake you. Wait until everyone has reported.

**Ask early.** After the research and before the Council, stop once: at most three questions about taste or scope, each with the answer you suggest. For visual work also show a sketch. Skip it on a small job unless something is unclear.
- Say what each choice means for them: what they see, where, what they do later.
- Before asking them to press something, look where they are (`herdr-panel shot`) and use the screen's words. Could not look? Say so.

**A design?** Before the person approves it, every researcher and challenger opens it ([recipes.md](recipes.md), A design); the person has the final say. It is drawn and approved now: `~/.config/herdr-app/bin/herdr-swarm design <swarm_id> ask --canvas <folder> --board <name>`, and after their "#<number> yes" the same with `add` and `--person-post <number of the yes>`. Both before the plan is approved, and only they answer. (checked)

**What counts as the person's word** is their own post in the Quest panel. The finish line, something new, new fix rounds and a design need "#<number> yes" or "no" on a line with nothing else but @names and answers (a no counts anywhere). Any other `ask` also takes a later post of theirs or your chat. A post that starts `About "..." in the plan:` asks about a part of it: lines with `>` are quoted words, never an answer, a yes or a switch.

### 3. Council: discuss, write the plan, propose it

1. Read the findings. Note where they contradict each other, what nobody covers, and which choices the plan hangs on.
2. With two or more researchers, call `swarm_council` with those points as `topic`, and end your turn. (checked)
   - Whether the point is any good is for you to judge.
   - Each sign-off wakes you. Call `swarm_council` again to see who is missing. One that has stopped needs a post by name, or `without: ["name"]`. After `swarm_switch` it has its seat back.
   - Did the talk open something new? One more round with a new `topic`, once this one is finished.
   - Settle remaining disputes yourself, on the evidence: the plan shows both sides and your choice. A choice that is the person's goes under Open decisions.
   - One researcher has nobody to discuss with: question its findings yourself on the board.
3. Write the plan from what the Council agreed, not from one report, as a real `.md` file in the template below. Pass it as `plan_file`, with `tasks` (`{ "<worker>": "short step title" }`) and `threads` (the outcomes). For **Proof** and **Eval**, read [evidence.md](evidence.md). More than 5 building steps, or too much for one agent to read? Suggest side quests ([side-quests.md](side-quests.md)). Fix what comes back under `warnings`.
4. Is the work Strict, or does other code depend on it? Then challengers on different models look for what is wrong in the plan before the person sees it, and later in the finished code ([recipes.md](recipes.md)).
5. `swarm_propose`. On `ok: false`, fix the `failures` and propose again. `challenge` says why the work needs a challenge. What the person should know of the `warnings` goes under Open decisions.
6. On `ok: true`: **Stop. Wait.** Start no writer. Never run `herdr-swarm approve`: only the person approves, in the Quest panel.

**Does the plan change after the Council**, by the person's wish or yours? Only you edit the plan, and never `plan_file` itself: send each change with `swarm_plan` ([recipes.md](recipes.md), A changed plan). Each needs a new `swarm_propose`, once all have answered (checked). Apart from **Ask early**, ask the person nothing else.

### 4. Forge: run to the report without asking

From the approval until `swarm_report`, **wait for the person on nothing.** Decide, and keep going.

**Record every decision** with `swarm_decide`; the report lists them. (checked)
- `made`: you chose something the plan does not say.
- `ask`: the choice is the person's (an outward action, money, taste). Go on with the default you give. When they answer: `answered`, with `person_post`, or `in_chat` (their words) if they answered in your chat.
- `stopped`: a step that cannot be finished, why, and what is needed.

**The finish line is fixed.** Only an `ask` with `finish_line` and the person's own "#<number> yes" changes it. (checked) Then also change "## Done when" in the plan file to exactly that text.

**Everything is proven three times:** each step, the whole, and the final version ([evidence.md](evidence.md)). The level can go up, never down, and the points under "Eval" stay as approved. (checked) No formal model (TLA+, Alloy, Lean) starts unless the approved plan names its rule. (checked)

1. **Start** the plan's writers (`workspace: "worktree"`) and for each step a tester on another provider or model (`workspace: "reviewer"`), as many as have work now, in the plan's `after` order.
   - Leave out `provider`, `model` and `effort`: the plan's are used, or what the person switched it to. `<name>-2` is a second one like `<name>`. Anyone else, or another model, needs a `reason` and is recorded as your decision. (checked)
   - Give each its `step`, and in `brief` the paths it owns, the paths it must not touch, its log (`logs/<name>.log`), teammates and the `done` check.
   - Too little memory or quota, or 12 at work: `swarm_add` holds back and says why. (checked)
   - Paused by the person or a quota limit? Start nobody and end your turn. Only the person resumes. (checked)
2. **Wait** by ending your turn, never by polling. `@name`, `@all`, `@coordinator` and `@group` (all names that start with `group-`) wake agents.
3. **Unblock** the team yourself. At a rate limit: `swarm_switch(swarm_id, name, provider="auto")`, also for a name prefix or `"all"`. It keeps the tab and the worktree. No provider left? Finish what does not need it, say on the board when the quota returns, and end your turn.
   **The person switches an agent** in the Quest panel. Asked in your chat, give them the exact line, and never write it for them: `@coordinator switch @build: claude opus high.` Then call `swarm_switch` with `name`, `provider`, `model`, `effort` and `person_post`, the number of their newest such post (after `anyone.` you pick). A switch without `person_post` is your own decision and takes no `effort`. One at work switches after its turn; to another maker, after its jobs too. Pause and quota hold it. You cannot be switched.
   `~/.config/herdr-app/bin/herdr-swarm diagram <swarm_id>` draws who does what, only to look at.
4. **Merge** clean branches one at a time on the local branch, after reading the diff and the proof. Then run the final gates again.
5. **Test results** come from somebody who did not build the step: `VERIFIED`, `NOT VERIFIED` or `INCONCLUSIVE`, with the commit, the step and proofs. (checked)
   - The commit comes from the repository the step's files lie in. For work in more than one, name a commit of each. (checked)
   - Inconclusive is not a pass. A result stops counting when the step's files change.
   - It counts only from a tester: that role in the plan, or `workspace: "reviewer"` with a tester's role.
   - A `NOT VERIFIED` stays until the same tester, or a newer commit, clears it.
   - A `VERIFIED` of the whole quest covers a step that passed before and changed since, never one that nobody tested or that failed last. On a small job the one tester posts both.
6. **Fixes end.** At most two fix rounds per step, and only one when a round fixes nothing. Then record the step as `stopped`, also when it needs the person. The rest goes on. Never loosen or delete a test to get a pass.
7. **A last look at the whole.** When everything is merged, start a fresh tester that built and tested none of it. It is the judge: give it what the person asked for, the approved design, the points and the commit, never the builders' reports or your summary. It uses the result as the person would, answers each point, runs "Done when" and posts `VERIFIED <commit> whole quest`. A problem it finds is fixed, and then everything runs again on the new final commit.
   Does the quest change how agents behave? Then also give a real task to agents that are not told it is a test.
8. **Outward actions are never automatic.** No `git push`, no pull request, no merge into main. They wait for the person after the report.

### 5. Keep: report

Rerun the most important commands yourself. Then call `swarm_report` with `text`, and `commit` when the final commit is not checked out in the quest's folder. A check that nobody ran, or a point no judge answered (`eval`), needs a reason in `skipped`. (checked) The person reads each of them first. What needs the person, the finish line, the test results, the proof and the decisions are added by themselves. An outward action that waits is an `ask`, so it comes first. Your `text` says:
- the proof for each line of "Done when". Say "it works" only about what a saved proof shows;
- at most five leftovers, ready to start ([evidence.md](evidence.md));
- what was built, step by step, and what was not checked;
- what the next quest can learn: what the Council changed, how many fix rounds, how long the proof took, what the person corrected. Add those lines to `quest-lessons.md` in the project's notes too.

It is refused while a step is unfinished or the final code untested. (checked) "Put back" in it means that an older session saved the quest without what was approved: restart that session.

Then stop. The person reviews.

### 6. Changes at the Keep

What the person writes at the Keep moves the quest back to `forge`. The approval stays. A question goes back to `archive`: read on and answer again. Run to the next report the same way, until they press **Complete quest**.

### 7. Clean up

Only after the person completes the quest, or asks you to: `swarm_kill(swarm_id, name="all")`. It refuses unsaved or unmerged work. First the plan, report, decisions and test results are copied to the project's notes: tell the person where (`record.dir`). `force: true` discards work and `withoutRecord: true` skips a copy that fails: both only on the person's word.

## Plan template

The plan check reads the headings and the lines under them. Keep this shape, and add no other fields to a step.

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

- **Steps:** two whose `owns` overlap need an `after` between them, directly or through other steps; else it is optional. It takes a step number, an owner or a title. More than 5 building steps need **Side quests**, or `- none` there when the person said no.
- **Recipe:** what other code depends on the work, or `none`. A bug also says how it fails, or that it was not reproduced and what was tried. Rivals run only when a line there names them.
- **Agents:** small only with `small_job`. A line for every owner and at least one tester. `default` only where the provider lists no models or efforts, as codex; `none` for a model without effort levels.
- **What the Council settled:** a `Disputed:` line for every dispute, or `- Disputed: none`. Optional with one researcher.
- **A goal such as "faster"** has its number under "Done when" ([evidence.md](evidence.md)).
- **Proof:** `Touches` names `saved data`, `sign-in`, `payments`, `privacy`, `same time`, or `none`. Any of them makes the level Strict.

## Worker contract

When your prompt starts with `<swarm id="..." member="..." ...>`:
- Stay inside your workspace: `worktree` only your worktree, `split` only your allowlist, `reviewer` changes nothing.
- Write long output to your log. Post only `TOUCHED:` files, a short summary and the proof. At the Council: 10 posts to teammates a round, 80 words each. (checked)
- Answer a changed plan `v<number> fine: <what you checked>` or `v<number> change: <what is wrong>`. Any objection is `change`.
- Finish with one `swarm_post` of kind `done`. A tester starts it with `VERIFIED <commit> step <number>`, `NOT VERIFIED` or `INCONCLUSIVE` (you could not test it), one post for each step.
- Send what you ran in `proofs`: a builder the new test failing first (`red: true`) and then passing, a tester its own runs ([evidence.md](evidence.md)).
- `@mention` a teammate on the board instead of waiting.

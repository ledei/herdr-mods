# Recipes and rival models in a quest

Read this when a quest starts, to pick its recipe, and again when you write the plan. Rules marked (checked) are refused by the tools.

## Pick one at the start

| The person wants | Recipe | What is different |
|---|---|---|
| something built or changed | `build` | nothing: the normal quest, full or small |
| something fixed that goes wrong | `bug` | make it fail first, then find the cause, then fix it |
| to know how, why or whether | `question` | an answer, no plan, and nobody changes a file |

Pass it to `swarm_plan` as `recipe` in every new quest, and say which one you picked in your first line to the person. They can change it. After the approval it stays. (checked) A quest without a recipe runs as a normal quest, and then nobody asks whether other code depends on the work.

On a `build` or a `bug` you can add two things: a **challenge** and **rivals**.

## In the plan (build and bug)

```md
## Recipe
- kind: bug
- others depend on: none
- fails: `<command>` <what goes wrong>
```

- **kind:** the recipe the quest was started with. (checked)
- **others depend on:** the format, API, command or shared part that other code uses and this work changes. Look for the callers first. Write only `none`, or what relies on it: any dependency here calls for a challenge.
- **fails** or **not reproduced:** only for a bug, see below.
- **rivals:** only when you suggest them, see below.

Each field starts at the beginning of a line. Longer text goes below it, indented or in a code block. Other text goes above the first field.

## Bug

1. **Make it happen.** Before anything else, find the command or the steps that make it fail, and run them. A researcher does this without changing files.
2. **Find the cause.** Write down the possible explanations. Test each with something that can prove it wrong, and post what ruled it out. A fix for a guess is no fix.
3. **Say it in the plan.** (checked) `- fails:` has the command, or the steps on indented lines below it, and what goes wrong. Could you not make it happen? Then `- not reproduced:` says what was tried, and the person decides if the work is still worth it.
4. **The failing test first.** The builder commits the test that fails before the commit with the fix, and sends its run as a proof with `red: true`. Not reproduced? Then the test is for the cause you found, and fails before the fix in the same way.
5. **The same steps again.** The tester runs the steps from the plan on the fixed code, besides the tests. Not reproduced? Then the tester runs what was tried, and your report says that the fix is not proven against the original fault.

## Question

- Researchers read, `workspace: "reviewer"`, each from another angle. No other workspace is given out, at any stage. (checked) Tell them to change nothing: the tools refuse a place to write, but a reader's shell can still write.
- With two or more researchers the Council meets, as in a normal quest.
- There is no plan and no approval. End with `swarm_report`, in this form (checked). What the researchers still dispute is added by itself:

```md
## Answer
<what you found, in a few sentences>

## Sources
- <file and line, page, commit or command>: <what it shows>

## Recommendation
<what you would do, and why. Say how sure you are and what you did not check>
```

What the person writes at the Keep opens the question again: read on and answer with a new `swarm_report`. If they want it built, call `swarm_plan` with `recipe: "build"` or `"bug"`, at any time. It goes back to before the approval and needs a plan and a yes like any other quest. (checked)

## A design

When the first version is drawn, and again before the approval if it changed since, post it by name to every researcher and challenger, with the list below in the post. Each of them:
- opens every board, and clicks through the interactive ones headless, never in the person's own Atelier;
- reads Atelier's design pass (`<canvas>/.atelier/reference/design.md` and `craft.md`), and the `nova-design` skill where it is installed;
- compares it with the real screen it changes, run headless: what else is there that the boards leave out, and what covers what;
- posts pass or fail for each heading of the design pass, and its suggestions, each with what the person would notice.

Each fault says whether it is **on the board or on the real screen**. Headless pictures count for the pass; whoever draws takes them. A redrawn design is saved again and sent as a version (below); while the plan has no version yet, post it by name.

Done when each has posted or is named as missing. Then show the person the design with the suggestions: which you drew, which you left out and why. The person has the final say: a suggestion that goes against what they asked for is offered, not drawn.

## A changed plan

The team hears every change before the person does, in the plan, in a design and in how the quest works: told first, the person cannot hear who agrees. This holds until the approval. A quest without `rules: 2` has no versions and holds no findings, and its limit at the Council is 4 posts: edit the file and propose again.

- **Only you edit the plan,** and never `plan_file` after its first version or proposal. Edit a copy and send it: `swarm_plan(swarm_id, title, change: "<what and why>", change_file, on: <the version you copied>)`; the first time without `on`. The tool saves the version and sends each agent the changed lines.
- **Each finished change goes out at once.** A redrawn design, once there is a version: save it again, then `change` without `change_file`. How the quest works: a post by name.
- **A line in the file that you did not send** may be the person's. The tool shows it to you instead of writing over it. (checked) `restore: true` puts the newest version back.
- **They answer in one line:** `v<number> fine: <what they checked>`, or `v<number> change: <what is wrong, shown how>`. A bare "fine" is refused. (checked) `v3 fine, but change step 2` counts as fine, so any objection is `change`.
- **Answer each `change`** with a new version, or `no: {post, why}`. While one is open nothing can be proposed or approved. (checked)
- **Propose waits for every answer,** challengers' too. (checked) You are told once who has been silent for 5 minutes. Write to them by name, or excuse one with `swarm_council(without, reason)`; the person sees the reason. (checked) A late answer still counts. Crashed or out of quota: `swarm_switch`, or excuse it.
- **A correction that changes no meaning:** `typo: true`. Nobody answers, and the team and the person see it word for word.
- **Outside what the team has read?** Start another researcher for that part. It answers the newest version.
- **A new Council round** (`swarm_council` with a `topic`) only when two of them disagree, or a change moves what a step does.
- **Before `swarm_propose`:** one challenger reads the whole plan once more (no challenger? read it whole yourself, and say so), because changed lines hide two paragraphs that contradict each other. Then tell the person who agrees, who does not and why.

## A team for each step

While building, the builder, checker and prover of a step are a team. Name them by their real names in each brief, with the step's log.

- **They write to each other by name.** The checker says how to show a fault; the builder answers the same checker with the fixed commit. Who runs the step is not the messenger, and hears when it is finished or stuck. What is wrong in merged work is posted as `NOT VERIFIED`, never repaired quietly.
- **Stuck** is three messages back and forth without a new test run or commit. Then one post with both views goes to who runs the step.
- **They disagree about a result:** the coordinator of the step (with side quests, its side coordinator) decides on what was run, and writes why with `swarm_decide`. The result stays the tester's: nobody turns a `NOT VERIFIED` into a pass. Does it hang on what the person wanted? Then ask them.
- **What two agents agree** goes in the step's log (`logs/<step>.log`): what, why, who. A replacement reads it first, and its brief says so.
- The team loosens nothing: nobody approves their own work, and at most two fix rounds. Talk is not a round.

## Early to try, small steps, and an end

Three things to settle while you write the plan. Put them under `## Order`, where the person reads them before the approval. A question or a small job needs none of them.

- **Something to open, early.** The first step that builds something the person can see also gives them a way to open it: a page on this computer, or a build beside the real one. The plan names the step. After each merge, bring it up to date and say on the board, in one line, what is new and what nobody has checked yet. The work does not wait for them; what they find goes on the list of faults. It is never pushed or installed unless the approved plan says so: a shared test site such as staging is then a step of its own. Nothing to see? Say so there.
- **Small steps, side by side.** One step is one change that can be tested and taken out by itself. Steps that share no files start at the same time, as far as memory and quota allow. When several need the same file, that change comes first, as a step of its own. Name the steps that run side by side. One that waits for another needs a reason there.
- **A time when looking for faults ends,** as a date and an hour, or as "when each tester has sent one full list". After it nobody starts a new search. Serious faults ([evidence.md](evidence.md), The order of a step) are still fixed, and each fix still gets its second look. Everything else goes in `logs/later.md`, one line each. Before the report, copy it to the project's notes and name that copy beside the leftovers: the `logs` folder goes when the quest is completed. The time never ends a check that the level asks for, and it is no reason to call something tested.

## Fewer tokens, same testing

Most of the cost is long chats that are read again, not the code that is written.

- **Wake only who has work.** Name them. No `@all` once some have finished, and no thanks to an agent that rests: each post makes it read its whole chat again.
- **Long output goes to a file.** Read the exit code, the counts, the failures and the last lines. Open the file when a number looks odd. A tester always may.
- **A new job gets a fresh agent** with a short brief: goal, files, what is settled, the `done` check. A fix stays with the builder who made the fault, and the second look with the tester who found it.
- **Before a long wait,** commit, and put on the board what is done, what is wrong and what comes next. Then a fresh agent can take over.
- **A hard step gets its plan read** before it is built: another agent looks once for what is wrong or missing. Hard is: several files that depend on each other, saved data, or things that happen at the same time. The step's researcher can do it.
- **Fit the team to the step** where the level allows it: two agents on a Quick step, more on a hard one. Never lower a level to save tokens.
- **Only a test changed?** Run that test again and have a tester read the change. The code keeps its result, if the tools still count it.

These stay, whatever they cost: a tester who did not build it, a second look after every code fix, and the full test run on the final commit.

## Reading ahead

A step or side quest that waits for others can have a read-only agent meanwhile. It reads only what no running step changes, and writes to a file: where each part goes (at which commit), what is missing or contradicts, what it did not check. You settle the gaps and put the file and your answers in the builder's brief.

It takes no builder's place and does not finish the step. With side quests, a step above Quick still gets its own researcher (a one-step task only above Standard). It starts from that file, under a new name while the reader still runs: its name is taken. (checked) There only the main coordinator can start one, without a `step`. (checked) Skip it when the job is small or the wait short.

## Challenge

Two or three challengers on different models get the same task: **find what is wrong.**

- **When:** the quest is Strict (see [evidence.md](evidence.md)), or others depend on the work. That covers saved data, sign-in, payments and privacy. A small job skips it unless it has one of these.
  The answer of `swarm_propose` says why under `challenge`. Did you not expect that reason, and has nobody challenged the plan? Then do it now and propose again. Under `so_far` it says who has looked.
- **Twice:** on the plan, after the Council and before you call `swarm_propose`, and on the finished code. Save the plan with `swarm_plan` as `plan_file` first: what a challenger sends before that does not count for the plan. (checked) The second one is a proof with `check: "challenge"`, and the report asks for it. (checked)
- **Several means two agents on two models,** for each of the two on its own. (checked) Only agents with the role `challenger` count, not a researcher or tester who sends findings. (checked) The model comes from the list of agents. One that was switched without naming a model may count as no other model: name it and let it look again. Did only one look at the finished code? Get a second one, or give the reason in `skipped`; the report names the one that looked. A plan that only one or nobody challenged stands under "Needs you" as not done.
- **Start them** with `swarm_add`, role `challenger`, `workspace: "reviewer"`, each on another model (see **Which models**). They have no seat at the Council, and a small job may have them too. For the finished code, give them a line under **Agents** in the plan, such as `red (challenger)`. Work in more than one repository is read in each of them.
- **Give each** the plan or the diff, and what the person asked for. Do not give them each other's findings, or your own opinion. Once a Council with two or more researchers in it has opened, and until the approval, what one finds is held from the others until all have answered. (checked) Excuse one that stays silent, with a `reason`.
- **They send** `findings: [{ what, security, shown }]` with `swarm_post`; an empty list means that nothing is wrong. Each finding gets a number, such as #12.1, and the model of whoever sent it. `security` is true or false, and `what` and `shown` have at most 300 characters. Any other key is refused, so nothing is lost. (checked)
- **Merge first.** When several say the same thing, also in other words, answer them together: all their numbers in one `same` list. Answered apart, they count as found by one model each.
- **Weigh what comes back:**
  - What several models found comes first.
  - A finding from one model is read too. It holds the work back only when someone can show it failing. So try to.
  - A security problem is always checked, also from one model. It is dismissed only with what you ran or read that proves it wrong.
- **Answer every finding** with `swarm_post`: `findings: [{ same: ["12.1", "14.2"], outcome: "dismissed", why, checked }]`, or `outcome: "acted on"`. A later answer to the same number takes its place. The report lists them all, also those without an answer.
- **What the report waits for:** an answer to every finding that is about security, was shown failing, or was found by several models. (checked) Can nobody answer it? Record `stopped` with what is needed. For the step it is about (the `step` the challenger was started with) it works only while that step has no `VERIFIED`; after that, record it for `"whole"`, after the last test of the whole. Started without a `step`? Then only `"whole"` will do, whatever its brief says. (checked) The report opens with it.
- **After the report** a challenger can still send something. What is about security is told to the person in the quest at once, and all of it is in the copy at close.

## Rivals

Two or three agents each make their own version, and a judge picks. It costs several times as much. Suggest it only for a choice that is hard to undo, such as a file format, a public API or a data model. It runs only when the approved plan has this line (checked), and not in a quest with side quests (checked):

`- rivals: <the choice>. Agents: red, blue. Judge: <name>. Why: <why it is hard to undo>. Cost: <extra quota>`

- Every name also has a line under **Agents**. Rivals build, so none of them has a role that checks: tester, verifier, reviewer or judge. (checked) The judge made none of the versions, and is on a model that none of the rivals has, also not one that has ended. (checked) This also holds after a switch to another model: name none, and one is chosen that fits.
- The choice is **one step**, and its `owner` is one of the rivals. Start the others with that same `step`. A step for each is refused, since two steps cannot own the same files at once. (checked)
- The person approves the plan with its rivals. So versions that nobody made, or that no judge looked at, stand under "Needs you" in the report.
- Rivals work at the same time, each in its own worktree, on the same task, with the same finish line. They do not see each other's work.
- Write what the judge scores in the plan, before anyone starts. Give the judge the versions without names or models.
- Keep the best version whole. Then take over the good ideas from the others, one at a time, and test after each.
- The versions that lost stay on their branches. So pass the final commit to `swarm_report` as `commit`, and the report says that they are left out. The person decides whether they go.

## Which models

For a challenge, for rivals and for a judge, use models that do not think alike:

1. Different makers first: Claude, Gemini, Codex, as far as quota lasts. The maker is who made the model, not the app that runs it: Claude in Antigravity is still Claude.
2. When only one maker is left, different models of that maker, such as Opus and Sonnet. The same model with another effort is not a second opinion.
3. Never fill a place with the same model twice. Say in the plan that one is missing, and why.

`swarm_models` picks them by these rules under `different`: pass `swarm_id`, `count`, and for a judge the rivals' models in `not`. It leaves out what has no quota left and what did not start in this quest.

When two of them share a maker, the report says so, because models from one maker tend to miss the same things.

# Proof and eval in a quest

Read this when you write the plan, check a step, judge the whole, or write the report. The order is always the same: each step is proven, the whole is judged, and the final version is proven again.

## In the plan (coordinator)

Add both sections. The plan check reads them, and approval locks them. "## Agents" can also say who tests what, on a line of its own with no dash in front: `tests: @test-a 2, 5; @test-b 1, 3`. Each of them needs its own line there, in a role that checks.

```md
## Proof
- Level: Standard
- Touches: none

## Eval
1. <what the person can see or do when it is done>
2. <one thing per point, in the person's words>
```

- **Touches:** any of `saved data`, `sign-in`, `payments`, `privacy`, `same time` (things that happen at the same time), separated by commas, or `none`. Read the code before you write `none`. File names rarely show that code saves something, and the script finds only the common ways of saving. What it cannot see, you and the tester have to say; the report tells the person that it relied on you for that.
- **Level:** `Quick`, `Standard` or `Strict`. The script works it out from the plan, and again from the real change. The highest one counts. You can raise it, never lower it. Anything in **Touches** makes it Strict. Once it has gone up it stays up, and the report says from what and why.
- **Repositories:** a quest covers the one it runs in and those the steps' `owns` lie in, and no other. The level, what has to be tested and how old a result is all go by that list, and the report names each one it read. Work somewhere else too? Name it: `../other/db/`, or `app/` when the quest runs in a folder above them. The plan check refuses a folder without git that has repositories in it, and lists them. One that cannot be read counts as Strict. A builder's commit in a repository the plan does not name stands under "Needs you" as not tested, but only while its worktree's branch still has that commit, or when the agent whose proof it is has its own folder in that repository. So do not count on that line. Do not move the quest's folder with `swarm_plan` after the approval: name the repository in the plan and propose it again.
- **A step that changed no files** built nothing, whoever owns it. A quest in which nothing changed stays at the level the plan gives it, needs no tests nearby, and the report says which step changed no files that git can see. A tester still looks at such a step first: git cannot tell "nothing to build" from "not built yet".
- **Work in several repositories** is tested in each. The whole-quest result, the final run and the judge's answers have to cover each repository the steps own files in, and the one the quest runs in when it changed since the approval. Name one commit of each in the same post: `VERIFIED <commit>, <commit> whole quest`. Runs and answers in it count for all of them, unless they name a commit of their own.
- **Eval:** write the points from what the person asked for, before anything is built. After approval nobody changes them. If a point turns out wrong, ask the person.

**A number for the goal.** A goal such as "faster", "easier" or "fewer" gets one number: how it is measured, and what it is today, before anything is built. Somebody who built none of it measures it the same way at the end, and the report gives both, also when it got no better. No honest number? Say so, and name what the person would see instead. The line stands under "Done when" beside a command, never instead of it. A new thing, such as a button, needs none.

**Formal models** (TLA+, Alloy, Lean) never start by themselves. Two lines in `## Proof` are about them, one rule per line:

- To suggest one: `- Formal: <one rule>. Tool: TLA+. Why: <reason>. Cost: <extra time or quota>`. It runs only if the person approves the plan with that line in it.
- When a rule would get a model in Warden and you do not suggest one: `- Warden would model: <the rule>`. That means rules about states that affect each other, who can do what, retries, order, time windows, money, things that cannot be undone, or a lock that must be released. The work is then Strict, and the report says no model ran.

## What runs at each level

Each level also does everything above it in this table. The word in brackets is the `check` you put on that proof.

| Level | When | What runs |
|---|---|---|
| Quick | up to 40 lines in 3 files, or only documents up to 400 lines in 15 files, and nothing sensitive; or a question, where nothing is built or changed | the failing test first; the tests nearby (`nearby`); one tester, who also answers the eval; everything again on the final commit (`final`) |
| Standard | most quests | a fresh reviewer (`review`); edge cases (`edges`); the real app (`app`); breaking the code on purpose to see the tests notice (`break`); a judge of its own for the eval |
| Strict | anything in **Touches**, sensitive files, or over 800 lines or 25 files | a challenge by several models (`challenge`); a security review (`security`); stress tests with many random cases (`stress`) |
| Formal | the approved plan names the rule | one model per approved rule (`model`, with the rule's exact words in `rule`), and nothing else gets a model |

Whoever runs one of these sends it as a proof with that `check`. Two need no name: the runs a tester passes a step with count as `nearby`, and those of a `VERIFIED <commit> whole quest` as `final`.

When the plan's "## Recipe" says that others depend on the work, `challenge` also runs below Strict. It passes only when two challengers on two models each gave a proof that counts; without a recipe, any two who built nothing. How to challenge and answer findings: [recipes.md](recipes.md).

If a check does not fit the work, skip it and say why: `skipped: [{ check, why }]` in `swarm_report`. When no judge answered every point, that needs a reason too: `check: "eval"`. Give the true reason: the person reads each one first, under "Needs you", and it is written down as a decision you made. A check with neither proof nor reason holds the report back.

## Planted faults and fixes

- **The builder plants first** (`break`). With nova-warden installed (`~/.agents/skills/nova-warden/scripts/bite.mjs`; its header says how), commit, plant on the changed lines, write the missing tests and save its `--out` file in the quest's `logs` folder for the tester: your word is not enough, and your own `break` proof never counts. The prover, or else the tester, sends that one. The script takes code only: leave text files out, and with nothing left don't run it, and say so. Not installed: by hand, and say so.
- **Four numbers:** planted, noticed (a run that timed out counts), caught by the wider run (counted by hand), left out.
- **A tester who built none of it tries by hand** every step that changes how something behaves. This finds the most.
- **The prover** runs the unnoticed ones against the wider tests, reads what is left, and tries at most ten things a script cannot: an old version beside a new one, a crash in between, the wrong order, a whole rule taken out.
- **A missing test stops a step** only when the person could lose work, get a wrong answer or be locked out. List the others in the report. A fault in the code is no missing test.
- **After a fix** the same tester checks the fix and what it touches, not the whole step. Only tests changed: check that no product file changed, no older check is gone or weaker, and the new test fails on the planted fault; the result is posted on the new commit.
- **Before the report**, one full round on the final commit. Each unnoticed fault a person could meet stands in the report.
- **Words:** "tested" means tests or a person's try showed it; "proven" only when every case was run and counted, or a model has it.

## The order of a step

Find everything first, then fix it once. Faults that are found and fixed one at a time cost a new round of testing each.

1. **Build.** The builder runs its own tests, plants its faults and hands over one commit.
2. **Look.** Checker and prover look at that commit at the same time, each on its own: one follows the plan, one tries to break it. Neither stops at the first fault. Each sends one full list. With only one tester, that one does both.
3. **Sort.** Whoever runs the step waits for both lists. Serious is what loses work, gives a wrong answer, locks someone out, shows data to the wrong person, or breaks something the plan promises. The rest goes on the list of leftovers.
4. **Fix.** The builder fixes all the serious ones in one round, and runs only the tests of the code it changed.
5. **Look again,** both, only at the fix and what it touches.
6. **Everything, once for each batch.** Join the changes that are ready, one at a time, on a branch of their own. The whole test suite runs once for each batch, before it is merged, and again on the final commit. Does it fail? Run the failing tests on the changes one by one, and leave out the one that broke them. Never wait for a slow step to fill a batch.

A second fix round is only for a serious fault that is left. The limit on fixes stays.

With side quests the tool records one at a time: the merge, then the checker, then the prover. There only the checker can look at the builder's branch before the merge, and it sends a plain message; the prover comes after the checker. For both at once, ask @coordinator: only the main coordinator can start the second one then, without a step. Was something fixed before the merge? Merge, then record it with `do: "change"`, or the checker's result is refused as older code. After the merge checker and prover each confirm the merged commit in short, with runs of their own, and that is what counts.

## A proof

"It works" counts only with all of these. Send them as `proofs: [{ ... }]` with `swarm_post`, from your own terminal, at most 20 in one post:

- `command`: exactly what was run, so that someone else can run it again. Over 1,000 characters: put it in a script.
- `output`: what it printed, with the result at the end. Or `log`: a file in the quest's `logs` folder. A command that prints nothing when all is well (`git diff --exit-code`, `tsc --noEmit`) has `output: ""`, and the report says "no output".
- `exit`: the number the command ended with. Only 0 is a pass, so a script that expects a failure ends with 0 when it saw that failure.
- `commit`: the commit it ran on. Without it, the one your test result names. A folder without git has none: leave it out, the rest is still needed.
- `what`: in a few words, what it shows.

For a look at a window or a picture, `command` says in words what you opened and did, `output` what you saw, and `exit` is 0 when that is right, otherwise 1. Save the picture in the quest's `logs` folder and name it in `log`.

For a review, `command` is the diff you read (`git diff <base>..<head>`) and `output` is what you found. `exit` is 0 only when you found nothing that has to be fixed first, otherwise 1.

**Builder:** write the test first and run it before your change. Send that run with `red: true` and the exit code it failed with, and in `what` whether the code was missing (`red: new code`) or wrong (`red: fault`). Then send the passing run. Your own passing run never verifies your step.

**Tester:** you built none of it. Run the commands yourself, on the commit you name. Do not copy the builder's output. If a file of the step changes after your commit, your result stops counting and you run it again. A `VERIFIED` without a passing proof is refused. It also needs `touches`: read the changed code and name what it really touches (the areas above), or `["none"]`. If you or the plan names an area, the quest is Strict. Put a rule that Warden would model in `gated`; never start a model for it yourself. If you could not run something, the result is INCONCLUSIVE, which is not a pass. A helper that only reads tests nothing: it signs off with a plain `done`.

**Everyone:** when your post starts with NOT VERIFIED or INCONCLUSIVE, its passing runs and each `yes` count for nothing, also for the judge, a challenge and the final run. A failing run and a `no` still count. (checked)

## The eval

**Coordinator:** give the judge what the person asked for, the approved design, the points and the final commit. Never give it the builders' reports or your own summary. Above Quick, the judge has not built, tested or reviewed any of it.

**Judge:** use it the way the person would. Answer every point once, with `answers: [{ n, answer, seen }]` on your `swarm_post`: `yes`, `no` or `unclear`, and in `seen` what you did and what you saw. With a `no` or `unclear`, your result is NOT VERIFIED. `unclear` is not a yes. The report goes out with both, and opens with them. Judge what the point says, not what was probably meant.

When a quest changes how agents behave, also give a real task to agents that are not told it is a test.

After the eval's problems are fixed, everything runs again on the final commit.

## The report

The script writes the part about proof from what was saved: the level, each thing that works with its command, output and commit, and everything not proven. "Needs you" opens with how many of the level's checks passed. Below it stand your open questions and what stopped, then each check that failed, each point the judge did not say yes to and each check that was skipped. Each of those is said once; "Not proven" points to them. "Decided for you" gives each reason to skip on its own line. Do not claim in your own text that something works when that list does not show it. Before you report, rerun the most important commands yourself.

**Leftovers.** Your `text` ends with at most five, the most useful for the person first: what it is, why it matters to them, and an instruction to paste as `/quest ...` in a new chat, which works without having read this quest (folder, what to read, what counts as done). Only what the quest really met: a fault not fixed, something not checked, something asked for and put outside. No new ideas, no time or cost without a measurement. Nothing left? One line says so. A leftover never stands for something the approved plan promised: that is `stopped` or `ask`.

## Researcher brief template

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
After the reports the Council meets, and it tells you how. "Looks good" does not count there.
```

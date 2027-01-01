# Side quests

Read this when a plan has more than 5 building steps, when the change is too much for one agent to read in full, or when you were started as the coordinator of a side quest. Other quests never use it.

It stays one quest with one approval. Inside it are 2 to 5 side quests, and each runs itself.

## The tool

Every coordinator works with `swarm_side_quest(swarm_id, do=...)`. In a session that does not have it: `~/.config/herdr-app/bin/herdr-swarm call swarm_side_quest '{"swarm_id":"<id>","do":"next"}'`.

| `do` | For | Also give |
|---|---|---|
| `next` | your next step, from the saved lists | |
| `show` | the lists: steps, files, cases, what is missing | `quest` for one |
| `finish` | lock a side quest; refused with everything that is missing | |
| `deliver` | give the person a finished separate task | `text`: proof and report |
| `change` | record changes nobody posted: all that git knows, or `files` | `step`, `repo`, `commit` |
| `case` | a case you found on the way | `text` |
| `raise` | a higher level for a step | `step`, `level` |
| `stop` | it cannot go on | `why` |
| `reopen` | check it again; with `fix: true`, or when it stopped, ask the person for new fix rounds, then open it | `why`, `step`; the second time only `person_post` |
| `add` | ask the person about what is new in the plan file, then add it | the second time `person_post` |

`quest` is your own when you leave it out. You change only your own; the orchestrator and one-step tasks are the exception. Every answer ends with your next step.

## In the plan (main coordinator)

Suggest side quests in the plan. The person may say no: then write `- none` under the heading and go on as usual.

```md
## Side quests
- kind: one goal
- journey: <the one thing that must always work, as the person would do it>
- The daily check-in
  - coordinator: checkin
  - steps: 1, 2, 3
  - case: checking in twice on the same day counts once
  - case: <what has to work>
- The streak
  - coordinator: streak
  - steps: 4, 5
  - after: The daily check-in
  - case: a missed day starts it again from zero
```

- **kind:** `one goal` when the person accepts everything together at the end. `separate tasks` when each is accepted by itself: a stuck one never holds up the others.
- **journey:** required for `one goal`. It is tested again after each side quest.
- **A side quest** is something the person can try by itself, in every repo it touches: "the daily check-in", not "the backend".
- **steps:** every building step is in exactly one side quest. A final proof step that builds nothing can stay out: it is the orchestrator's.
- **after:** put what the others build on first, and give the others an `after`. Side quests wait for each other as a whole. An `after` between two of their steps counts for the whole side quest.
- **The same files:** two side quests that change the same file, or one inside the other's folder, need an `after`. So do the two steps.
- **case:** what has to work, one thing per line, edge cases too. The script only sees that each one has a result, not that the list is complete. That is your job.
- **A separate task of one step** has no coordinator and no house. The orchestrator starts its builder and its checker.
- A side quest never gets side quests of its own.

To leave some of the person's quota, add:

```md
## Quota limit
- leave: 30%
- agent runs: 40
```

`leave` works where the provider shows what is left. `agent runs` counts where it does not. Say in the plan which one applies.

## The orchestrator (main coordinator, after approval)

You do four things: the order, conflicts between side quests, the final test of everything together, and one report.

- Start one coordinator for each side quest whose turn it is: `swarm_add` with the name from the plan, no `step` and no `lane`. When one is gone, start it again under the same name. It needs only the lists.
- Only you start challengers and answer findings (see [recipes.md](recipes.md)). (checked) A side coordinator tells you on the board what it knows about one. Say in the finding's answer what was done. A task that is delivered while a finding that holds back the report has no answer names it. (checked) One without a step of its own is named each time.
- After each finished side quest, have the journey tested on everything merged so far.
- **The journey is a case.** A fresh tester gives its result with `cases: [{ id: "journey", result: "pass" }]` on its own test result for the whole quest.
- **When the journey fails,** the tester records it with what does not work, and the step that has to fix it (`step`) when it knows. The script opens that side quest again, else the one that began last. Each time the journey breaks it gets two fixes. After that the script records the journey itself as stopped, and the report goes out all the same.
- **When it fails while a side quest is stopped,** the tester has to say which: the finished step that has to fix it (`step`), or the side quest that stopped (`cause`). Only with `cause` is it final.
- **When a side quest stopped,** its unchecked work may not stay in the result unseen. Take it out, or let somebody who did not build it check it. Both are fine; choose what is best for the person.
- With `separate tasks`: give the person the proof and report of each one as soon as it is finished.
- When two side quests want different things, decide, and record the decision.
- At the end, have a fresh tester check the finish line on the final commit. Then report, with one guide: what to try in each side quest, what should happen, and where to say what is wrong.
- Everything that stopped stands under "Needs you" in the report: what does not work, why, and what is needed.
- What the person finds afterwards opens that side quest only, with a fix. The others stay finished.
- Closing copies the plan, the report, the decisions, the test results and these lists to the project's notes by itself. When that copy fails the quest stays open and says why.

Nothing stops in the middle for the person: they can open the proof of a finished side quest at any time, and do not have to.

You do **not** start builders in a side quest, review their steps, or pass messages between coordinators. When you stop, the side quests carry on without you: a coordinator that has finished starts the next ones.

## The coordinator of a side quest

You run it from start to finish: details, builders, tests, fixes, proof. The person can talk to you directly.

1. **Ask for the next step** (`do: "next"`). It answers from the saved lists, so you can take over at any time with an empty chat. Do not trust your memory, or an old chat, over the lists.
2. **Plan the details with the other coordinators,** on the board. The one Council and the one Hearth are in the main hall; there is none in your house.
3. **Give each step its lanes,** in this order, each a different agent. They are a team, so name them in each brief ([recipes.md](recipes.md), A team for each step):

   | Lane | Does | Quick | Standard, Strict |
   |---|---|---|---|
   | researcher | reads all of it, changes nothing | | yes |
   | builder | writes a failing test first, then builds | yes | yes |
   | checker | built none of it; reads the change and tests the cases | yes | yes |
   | prover | tries to break it, and saves the proof ([evidence.md](evidence.md), Planted faults) | | yes |

   Start each with `swarm_add` and its `step` and `lane`; name and model come from the plan, `<name>-2` is a second one. For a fix use the same builder's name again: it goes on in the same chat and worktree.

   When the real change is riskier than planned, the level goes up by itself; `raise` does it by hand. The script adds the missing lanes and asks for the check again.
4. **Start only what the script allows.** It says why a step waits: another step has the files, memory or quota is low, 12 agents are at work, or the person paused. Tell nobody to work around it. Coordinators are not counted among the 12, but the memory they use is.
5. **The posts record it.** A builder commits its work and ends with `kind: "done"`: its real change goes on the list. A tester ends with its test result, with `proofs`: the files count as checked at that commit, and its `cases` (`[{ id, result, why }]`, ids from `show`) get their result. A pass needs a proof that passed at that commit. Did the side quest change files in more than one repository? Then the tester names a commit of each: `VERIFIED <commit>, <commit> step 2`.
   **Merge before the check:** you merge your builders' branches into the main working tree, one at a time, and never while another coordinator is merging: look at `git status` first. The order is: the builder's `done`, the merge, the checker, the prover. A check of unmerged work is refused. (checked) The first look can still come before the merge, by both at once: [evidence.md](evidence.md), The order of a step.
   A case you find on the way goes on the list too. The script compares the lists with git before anything finishes. When it names a change that nobody recorded, as after a builder that died, record it and have it checked.
6. **When a check or a case fails,** the tester says what does not work, and the step needs its builder, checker and prover again, also when the side quest was finished. In a quest with `wakes: true` in `plan.json`, a failed check wakes that step's builder, and the merged fix wakes the same checker: start nobody, you only merge. `waits to be woken`: leave it. Start by hand only where a line says `Go on by hand: swarm_add …`, or that nobody is woken because a case failed (`do: "next"` names whom). A `done` that changed nothing wakes nobody. The first checker and prover of a step are still yours. In an older quest, start each with `swarm_add`, its `step` and `lane`, the builder under its own name. The builder can read the fault at once, but a `done` before that start counts for nothing. (checked) By hand, start a checker again before it checks again: the tool takes its `VERIFIED` without that, and the step stays unfinished. Never record a pass to get on. A step is fixed at most twice (checked). After that the side quest stops with the reason: the ones that build on it wait, and the others go on. Only the person gives new fixes: `reopen` with `fix: true` asks them, also when they told you themselves what is wrong, and their "#N yes" to that question opens it (`person_post`). Any other message is no yes.
   Only tests changed after a `VERIFIED`? Record it (`do: "change"`); a tester who built none of it gives a result on the new merged commit. In a finished side quest start checker and prover again.
7. **Finish it** when nothing is missing. If one of its files changes or one of its cases fails later, it opens again by itself.
8. **Then ask for the next step once more.** When another side quest is ready and has no coordinator, or a one-step task is ready, the script tells you to start it. The same when your side quest stopped, or waits for one that has lost its coordinator.

An agent that is stuck asks you, and stays in your house. One that needs the person goes to the Council in the main hall.

## How coordinators talk

- Straight to each other by `@name` on the board, not through the orchestrator.
- Say it before you change a file another side quest has: what, why, and at which commit.
- To `@coordinator` (the orchestrator), and write it yourself, since no tool tells them: your side quest is finished, somebody is stuck, a change touches another side quest, or you need the person.
- Only a coordinator starts agents and records a change (`do: "change"`). (checked) Merging is yours too.
- A new idea is not work yet. Record it with `swarm_decide` (`kind: "ask"`); that is the Ideas list, and it stands in the report. To add a side quest, step or case: write it in the plan file after what is there, one idea at a time, and call `do: "add"`. The person is asked about exactly that, word for word. Anything else you changed in the plan file is named in the question by its heading, and stays not approved. After their "#<number> yes" call it again with `person_post`. Do not change the plan file in between. The rest keeps running.

## Pause

Only the person pauses and resumes: the whole quest or one side quest. The quest also pauses itself at its quota limit, says when the quota comes back, and waits for the person.

- **You are in the middle of a step:** finish it, save it as a local commit, post your result, and rest.
- **You are a coordinator:** start nobody. Your posts are saved. Agents that rest get them after Resume.
- **After Resume,** ask the script for the next step. It goes on from the same place.

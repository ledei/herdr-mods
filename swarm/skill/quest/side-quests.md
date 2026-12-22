# Side quests

Read this when a plan has more than 5 building steps, when the change is too much for one agent to read in full, or when you were started as the coordinator of a side quest. Other quests never use it.

It stays one quest with one approval. Inside it are 2 to 5 side quests, and each runs itself.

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

- Start one coordinator for each side quest whose turn it is. When one is gone, start a new one. It needs only the lists.
- After each finished side quest, have the journey tested on everything merged so far.
- **When the journey fails,** record it with what does not work, and the step that has to fix it when the tester knows. The script opens that side quest again, else the one that began last. Each time the journey breaks it gets two fixes. After that the script records the journey itself as stopped, and the report goes out all the same.
- **When it fails while a side quest is stopped,** the tester has to say which: the finished step that has to fix it (`task`), or the side quest that stopped (`cause`). Only with `cause` is it final.
- **When a side quest stopped,** its unchecked work may not stay in the result unseen. Take it out, or let somebody who did not build it check it. Both are fine; choose what is best for the person.
- With `separate tasks`: give the person the proof and report of each one as soon as it is finished.
- When two side quests want different things, decide, and record the decision.
- At the end, have a fresh tester check the finish line on the final commit. Then report, with one guide: what to try in each side quest, what should happen, and where to say what is wrong.
- Everything that stopped stands under "Needs you" in the report: what does not work, why, and what is needed.
- What the person finds afterwards opens that side quest only, with a fix. The others stay finished.
- Before the quest closes, copy the lists (changed files, cases and what stopped) to where the quest's records are kept. Nothing on them may be lost with the quest folder.

Nothing stops in the middle for the person: they can open the proof of a finished side quest at any time, and do not have to.

You do **not** start builders in a side quest, review their steps, or pass messages between coordinators. When you stop, the side quests carry on without you: a coordinator that has finished starts the next ones.

## The coordinator of a side quest

You run it from start to finish: details, builders, tests, fixes, proof. The person can talk to you directly.

1. **Ask the script for the next step.** It answers from the saved lists, so you can take over at any time with an empty chat. Do not trust your memory, or an old chat, over the lists.
2. **Plan the details at the Council** in the main hall, with the other coordinators. There is no Council or Hearth in your house.
3. **Give each step its lanes,** in this order, each a different agent:

   | Lane | Does | Quick | Standard, Strict |
   |---|---|---|---|
   | researcher | reads all of it, changes nothing | | yes |
   | builder | writes a failing test first, then builds | yes | yes |
   | checker | built none of it; reads the change and tests the cases | yes | yes |
   | prover | breaks it on purpose to see the tests notice, and saves the proof | | yes |

   When the real change is riskier than planned, raise the level. The script adds the missing lanes and asks for the check again.
4. **Start only what the script allows.** It says why a step waits: another step has the files, memory or quota is low, 12 agents are at work, or the person paused. Tell nobody to work around it.
5. **Record as you go:** every changed file with its commit, who checked it and at which commit, and every case with its result and commit. A case you find on the way goes on the list too. The script compares the lists with git before anything finishes. When it names a change that nobody recorded, as after a builder that died, record it and have it checked.
6. **When a check or a case fails,** record it with what does not work. The step goes back to a builder by itself, also when the side quest was finished already. Never record a pass to get on. A step is fixed at most twice. After that the side quest stops with the reason: the ones that build on it wait, and the others go on. Only what the person finds or decides gives a step new fixes (open it again with a fix).
7. **Finish it** when nothing is missing. If one of its files changes or one of its cases fails later, it opens again by itself.
8. **Then ask for the next step once more.** When another side quest is ready and has no coordinator, or a one-step task is ready, the script tells you to start it. The same when your side quest stopped, or waits for one that has lost its coordinator.

An agent that is stuck asks you, and stays in your house. One that needs the person goes to the Council in the main hall.

## How coordinators talk

- Straight to each other by `@name` on the board, not through the orchestrator.
- Say it before you change a file another side quest has: what, why, and at which commit.
- To `@coordinator` (the orchestrator): when your side quest is finished, when it stops, and when you two cannot agree.
- A new idea is not work yet. Put it on the Ideas list. A new side quest or step needs the person's yes for that one, and the rest keeps running.

## Pause

Only the person pauses and resumes: the whole quest or one side quest. The quest also pauses itself at its quota limit, says when the quota comes back, and waits for the person.

- **You are in the middle of a step:** finish it, save it as a local commit, post your result, and rest.
- **You are a coordinator:** start nobody. Your posts are saved. Agents that rest get them after Resume.
- **After Resume,** ask the script for the next step. It goes on from the same place.

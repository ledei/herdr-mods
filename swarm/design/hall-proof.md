# Proof of "Quest Hall: one guild house, real planning"

**VERIFIED for `36ef216`, except for what stands under "NOT CHECKED".**

Checked on 23 December 2026 by @verifier, who built none of it. Everything below ran on a clean checkout of `36ef216` (tree `b7e0f10`) unless a line names another commit. Every script ran in a home, a Herdr and a terminal core of its own. This file changes no code.

- **What holds:** the Hall looks like the three approved boards, and the engine keeps approvals, posts and work in every case tried.
- **What nobody has checked:** the new quest with real agents. The three practice quests wait for you.
- **What failed:** one test that is known to be unstable, and the stress test the first time it ran. Both are explained below.

## NOT CHECKED

| What | What is there instead |
|---|---|
| Real agents in a quest: the three practice quests (Council with two side quests and a replaced coordinator, a small bug, a question) | A whole quest with a stand-in for claude, and one tiny real agent that read the new skill and saw a test quest |
| Whether a real agent really gets the planned model and effort | With the stand-in, the program that starts got both |
| Whether real agents follow the shorter `SKILL.md` | Nothing |
| A real quest over two repositories | The stand-in quest and the engine's tests |
| Which home the commands of an agent get in the practice window | The practice script prints STOP if it is the wrong one |
| Codex and Gemini as agents | Nothing: no quota here |
| Real mouse presses in the window, the opened step list of the pill, Linux and Windows | The same buttons, pressed by tests |

How to start the practice quests: `logs/proof/f-for-the-person.md` in this quest's folder. Start with the question; it is the smallest.

## What you will notice first

1. **A narrow chat (about 350 points):** the quest pill sticks out on both sides, and with 40 steps its count and arrow are cut off.
2. **A narrow Quest panel (380 points) and an agent with a very long name:** the Actions button is cut off. It was so before this quest.
3. **A crashed side quest:** its tab says "crashed" in red, but its castle on the map stays blue like a working one. The approved board has no castle for it.
4. **Long questions waiting for you:** the newest post can be below the screen after the jump.
5. **An older version put back:** it starts agents in a paused quest, and does not follow pause, side quests or the quota limit. A new quest says so in its posts. A quest approved before this version does not.
6. **Pause while an agent is being started:** the agent does not start, but its brief stays on the board. Start it again and there are two briefs.

## What was run

The scripts are in `logs/proof/` of this quest's folder, their output in `logs/proof/out/`.

| What | Command | Result |
|---|---|---|
| Full suite, chat included | `a-suite.mjs` | **1601 tests: 1590 passed, 1 failed, 10 skipped.** The failure is `herdr-chat/tests/host/pins.test.ts:164` ("7 !== 6"), known to be unstable before this proof. That file alone: failed 1 time, passed 5 times |
| Many processes change one quest at once | `b-lock.mjs` | **First run failed, second run passed.** Second run: 17 quests, 1,853 calls, 77 processes killed midway; every approval, post, decision and agent there exactly once (seed 919000143) |
| The same with the lock taken out | `b-lock.mjs 20 --no-lock` | Fails, as it must: approvals counted two and three times, posts out of order |
| One agent started by two calls at once | `b-twice.mjs` | Pass: started once |
| 16 important rules broken on purpose, one at a time | `c-break.mjs` | Pass: tests noticed 16 of 16 |
| The way back, from `5bd5e2a` and from `f3a1733` | `d-wayback.mjs` | Pass, 72 checks each: an old and a new quest both open in the old version with every post, plan and approval; the new one says in words what the old version cannot show; going forward again loses nothing |
| Install into an empty home | `d-wayback.mjs`, `f-practice.mjs --folders` | Pass |
| Commits of both base branches are in it | `d-base.mjs` | Pass |
| Compared with what is installed on this Mac | `d-installed.sh` | Pass: every installed file of the engine, Hall, pill, quest skill and handoff is a version that `36ef216` has in its history. `mods/swarm/office-data.js` is a leftover of the old office; no file loads it. The installed chat is built, not copied, so it is not compared |
| A whole quest with a stand-in for claude | `f-standin.mjs` | Pass: two repositories, one approval, each agent got the planned model and effort, a new coordinator took over a side quest and heard its next step |
| One tiny agent behind the practice wall | `f-wall.mjs` | Pass: claude starts and is signed in, only the test engine is connected, your home is unchanged. The tiny agent itself ran on `66aae86`, not on this commit |
| Pictures in a real Herdr window | `e-hall.mjs pics` | Pass: 26 pictures, all looked at |
| Herdr cuts the panel's script off, five times | `e-timers.mjs` | Pass: agents walk on (6.8 steps a second before, 6.7 after) and new states still show. On `f704ac2`, before the fix, everything stands still. 14 more pictures, all looked at |
| Movement with 40 rooms | `e-hall.mjs perf` | Pass, twice, at load 4 to 6. See the table below |
| Stop an agent that has work left | `e-force.mjs`, `e-stop.mjs` | Pass, 25 of 25: it says what would be lost and asks before it stops |
| When a quest may be ended | `e-end.mjs` | Pass, 240 of 240 cases |
| Crashed, stuck and finished told apart | `e750-more.mjs`, `e750-check.mjs` | Pass on 6,000 different boards |
| Verdicts of testers | `e-verdict.mjs` | Pass on 6,000 different boards |
| Timers and listeners after a cut | `e-cut.mjs`, `e-listen.mjs` | Pass: never two listeners |

**Movement with 40 rooms**, 650 wide, beside the old version (`5bd5e2a`) in the same runs. The limits were written down before the first measurement: 95 of 100 draws under 50 ms, none over 100 ms, at most 1 in 100 cut off by Herdr.

| | New, run 1 and 2 | Old, run 1 and 2 |
|---|---|---|
| Nobody walks: 95 of 100 draws under | 6.9 and 5.2 ms | 7.3 and 6.8 ms |
| Agents walk: 95 of 100 draws under | 14.1 and 12.7 ms | 8.3 and 12.4 ms |
| Agents walk: slowest draw | 15.4 and 13.0 ms | 9.9 and 28.3 ms |
| Draws cut off | 0 of 406 | 0 of 138 |
| CPU while agents walk | 23 and 22 % | 18 and 18 % |

These numbers are how long the Hall's script takes to draw. The pictures per second on the screen were not measured.

**The Mac was not fully quiet.** Tests of another checker (@check-side-quests, at most two files at once) ran from 03:02:30, inside the measurement from 03:02:13 to 03:04:07. The load beside the numbers was 4.0 to 5.9. It was not measured again, by decision of @coordinator: other work makes drawing slower, and the slowest draw was 15 ms against a limit of 100 ms. The limits hold. The comparison with the old version is less exact.

**The stress test failed the first time** (seed 447402306): "agent read-2 started and not saved once". The agent was started and saved once. What was there twice was its brief, because Pause had refused the first start after the brief was posted (`b-pausebrief.mjs` shows it alone). @coordinator decided to keep the commit and list it as a limit. The test's rule was then changed: it allows exactly one extra brief for each start that Pause refused, and nothing else. In the second run that happened twice, with two extra briefs.

**The 10 skipped tests:** 7 need a real agent, 1 needs `hc` and `herdr-app` beside it, 1 needs ImageMagick, 1 needs a live quest folder.

**Level: Strict**, because approvals are saved in a new way. Two Claude models challenged the engine on `5e941ec` with `c76928d` and found nothing new that blocks. After that, one more engine change came in (`6c32dbd`, 15 lines), checked by @check-side-quests. Automatic security reviews looked at single commits while the work went on, and what they found was fixed. At the end @security reviewed the whole change on `a81ff6c`, in two passes, and gave **VERIFIED under the accepted limit** (an agent with a shell can cheat): nothing has to be fixed before you install this. **One finding stays open:** a plan can hold text that you may not see. It is the first of the smaller limits below.

**What @security did not read:** `verdicts.mjs` and `side-quests.mjs` beyond the parts it named, `evidence.mjs` outside lines 360 to 480, the chat's `pins.ts` beyond the top and `pictures.ts`, and the code that draws the Hall beyond searches. It ran no two processes against each other; the stress test above does that.

Neither the lock nor the approval has a formal model; Warden can still ask for one before a pull request.

## The ten points you asked for

"Pictures" means the real Herdr window on this commit, in `shots/proof-36ef216/`. "Tests" means the full suite above.

| # | Point | Answer | Seen in |
|---|---|---|---|
| 1 | One guild house, like the approved board | **Yes** | Pictures beside `guildhouse.png` at 650, 900 and 1700: roof, pillars, one carpet, no stairs, Keep and Hearth first |
| 2 | Screens always visible, status beside the name, talk above the head | **Yes** | Pictures (screens, names); tests (talk). No picture caught a talk bubble |
| 3 | Agents walk to each other; finished ones gather at the Hearth | **Yes, with made-up quests** | Tests, window run, pictures of the Hearth |
| 4 | The house grows and no room changes place | **Yes** | Tests from 1 to 40 rooms, picture with 40 |
| 5 | Researchers question each other before the plan is handed over | **The rule: yes. How well real agents do it: NOT CHECKED** | Tests: a plan is refused until each has discussed |
| 6 | A stuck or crashed agent can be told from a working one | **Yes, except the castle** (see above) | Pictures: "stuck", "crashed" and "needs you" in words and colour, also after a restart |
| 7 | A small job is shorter; no formal proof by itself | **The rules: yes. The minutes: NOT CHECKED** | Tests, picture of a small job without a Council |
| 8 | A very big quest stays one quest; a new coordinator can take over | **The engine: yes. A real coordinator: NOT CHECKED** | Tests and the stand-in quest |
| 9 | Orchestrator's room and side quests like the boards; one Council, one Hearth | **Yes** | Pictures beside `orchestratorroom.png` and `sidequests.png` at 650, 900 and 1700; tests |
| 10 | Pause and resume lose nothing; a quest stops at its quota limit | **Yes, with stand-ins** | Stress test, tests, picture of a paused quest |

## The joined version: `12af501`

This is a verdict of its own. It says nothing about `36ef216`, and the verdict above says nothing about this one. The joined version is `36ef216` plus "agents that work alongside you" (`ae4d486`), plus two small commits on the reminders to silent agents (`6cbcad1`, `a81ff6c`) and one that refuses some hidden text in a plan (`12af501`).

**VERIFIED for `12af501`, for the checks below.** @coordinator ran the full suite; I read its log and ran the rest. On 23 December at 03:26 every installed file that was compared was also a version that `12af501` has in its history.

| What | Command | Result |
|---|---|---|
| Full suite, every test file of the repo (157) | `a-suite-joined.mjs` | **1968 tests: 1958 passed, 0 failed, 10 skipped. One more file did not finish:** `atelier/test/mark.test.mjs` was stopped after 15 minutes, so the run as a whole says FAIL. Alone, with the normal home, it passed in 2.6 s. See below |
| What differs from `36ef216` | `j-diff.mjs` | Pass: git makes the same merge by itself; every changed file comes from the other quest or those three commits; no file that draws the Hall differs |
| 17 important rules broken on purpose, one at a time | `c-break.mjs` | Pass: tests noticed 17 of 17. The 17th is new here: a plan with `<!`, `<?`, `<script` or `<style` is not proposed |
| The practice wall, without starting an agent | `f-wall.mjs` | Pass: claude starts and is signed in, only the test engine is connected, no live quest was added or lost |
| The way back for quests, from `5bd5e2a` and `f3a1733` | `d-wayback.mjs` | Pass, 72 checks each |
| The way back for all six mods | `j-mods.mjs` | Pass: all six back to `5bd5e2a` and forward again; a saved pause is kept, but the older version does not follow it |

**Why one file did not finish:** the suite gives every test an empty home, and `atelier/server/thumbs.mjs` then starts a Chrome that the test waits for without end. The other quest's own `ae4d486` hangs in the same way. With `--use-mock-keychain` added to that Chrome and nothing else changed, the test passed 3 of 3 in the same empty home, in under 2 s (`g-mark.mjs`). So Chrome most likely waits for the macOS keychain, which an empty home does not have. Your home has one. It is a matter of how the test is set up, not a fault found in `12af501`.

**If you put the older version back, put back all six together:** swarm, quest-pill, panel, atelier, ios-sim and browser. Every installer except the one for swarm also installs the panel of its own version. One older mod is therefore enough to leave the new Atelier asking for a pause check that the older panel does not have.

**Checked by others:** @check-side-quests gave VERIFIED for the two commits on reminders (`side-quests-watch` 39 of 39, `swarm.test` 31 of 31). It also gave VERIFIED for `12af501`: the four beginnings are refused in 16 variants, a quest approved earlier goes on, and 652 tests in 17 test files passed.

**Limits of the reminders, when you pause an agent in the Browser, the Simulator or Atelier.** 1 to 5 were run, 6 was only read in the code.
1. An agent paused as stuck that has used up its three alerts, and goes silent again soon after Continue, gives no new alert. It was so before the two commits.
2. A side coordinator that was already told its next step twice, and is then paused, hears nothing more after Continue. This too was so before.
3. Pause and Continue within the same three minutes can pass unseen. Alerts that were used up then stay used up.
4. Your own pause never ends by itself. The agent stays held, and nobody is told, until you press Continue.
5. If a tab was paused as stuck first and you pause it too, it still counts as stuck, so the coordinator is told.
6. The alert about a stuck agent says "stop it and start another". The tab stays paused, so the new agent is refused there until you press Continue.

After Continue, one alert can name an agent again that was already named, once for each pause.

**NOT CHECKED on the joined version:** a Herdr window, the stress test, the Swift and Rust helpers (the script uses empty stand-ins), and real agents. What stands under "NOT CHECKED" at the top holds here too.

## Smaller limits

**Work and messages**
- A decision answered while the quest closes is in no copy (3 in the first stress test).
- A commit made in the instant before a forced stop is lost.
- Reading one post marks all as read.
- Once, when ten builders started at the same moment, git refused one start. 136 later starts in groups of 3 and 8, on two earlier commits, had no failure. The cause is not known.
- A start that is killed after its terminal was made leaves the terminal behind.
- Worktrees outside the quest's folder stay on disk.

**Alerts**
- A builder that never moves after "go on" gives one alert each half hour to its side coordinator, and none to the orchestrator.
- A post to `@all` starts the silence count of every agent again.
- When git fails for a side quest, its coordinator gets no next step.

**Who may do what**
- A command that an agent starts detached counts as the person.
- With a damaged `members.json`, every chat is refused; the Quest panel still works. An agent without a registry entry still gets through.
- In a quest without side quests, a Codex agent without a terminal id can stop another quest's agents.
- **A plan can hold text that you may not see when you approve it: both `36ef216` and the joined version.** The engine reads the plan's text; the panel draws it and may leave parts out. A step, a setup command or a line of "Done when" can stand in such a part. In the joined version, a plan with `<!`, `<?`, `<script` or `<style` is refused, also inside code, and so is a placeholder that begins that way, such as `<script-name>`. Before `12af501`, a plan with a step hidden in a comment was approved. A plan that already waits for your approval when you install it is not checked again; it has to be proposed again. Two kinds of hidden text are still possible in both versions:
  1. **Other HTML:** a tag's attribute, even on one line, and a `<template>` or `<frameset>` block. A line of "Done when" was approved this way.
  2. **Markdown that carries text without showing it:** the title of a link definition, a footnote that nobody cites, a link's address, and text after the language of a code block. The first two were approved as the files a step owns.

  @check-side-quests ran the ones that are named here as approved. That the panel does not show it comes from a model of how the panel draws, not from a window. `<title>`, `<textarea>` and unknown tags are not settled either way. @coordinator suggests a view of the plan as raw text, for you to decide. Only that closes both kinds; showing HTML as text would close the first.
- **Approve in the quest pill does not show the plan.** It approves the newest version that was proposed, also when you read an older one before.
- Some kinds of keys are not removed from test output that is kept when a quest closes, for example `AccountKey=` and AWS keys that begin with `ASIA`. The text of board posts is not cleaned at all.
- Look-alike letters in message tags are not caught.
- `"cwd": 5` written by hand into one quest blocks Approve in the others.

**Installing** removes `~/.agents/skills/team` without asking, also a skill of your own with that name. It did so before this quest.

**Small jobs:** two calls at the same moment can give one two researchers.

## Mistakes in my own checks

- The stand-in quest did not start the first time: the script made a link that was already there. Repaired, then run.
- The run without the lock was reported the wrong way round. It had failed, as it must.
- An early count of 1082 tests on `66aae86` left out the chat. The count above has it.
- The first random boards repeated themselves. They were run again with different ones.

## Left on this Mac

The tiny agent left one folder, `~/.claude/projects/-private-tmp-hp-wall-p6YKVQ-code-pantry`, and cached values in `~/.claude.json`. Both are harmless and were not removed.

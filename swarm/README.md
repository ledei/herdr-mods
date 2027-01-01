# herdr-swarm

Cross-provider Swarm orchestrator (`herdr-swarm` MCP server + CLI + `/quest` skill) over Herdr Core (`hc`) and `herdr-chat-subagent`. Lets Claude Code, Antigravity (`agy`), and Codex coordinate mixed-model worker teams on a single disk-backed board (`board.jsonl`, `members.json`, `plan.json`).

## Install

```sh
./install.sh --connect-agents swarm
```

This installs:
- `~/.config/herdr-app/bin/herdr-swarm` (MCP server + CLI wrapper), every `lib/*.mjs` module it imports and the folder `lib/diagram/`
- `/quest` skill (`~/.agents/skills/quest/SKILL.md`, linked into `~/.claude/skills` and `~/.codex/skills`)
- `herdr-swarm` stdio MCP registration in Claude Code (`~/.claude.json`), Codex (`~/.codex/config.toml`), and Antigravity (`~/.gemini/config/mcp_config.json`) via `handoff/bin/setup-agents.mjs`

(Pass `--no-connect` to skip writing global CLI configs.)

## MCP Tools

1. `swarm_models`: probes installed CLIs (`claude`, `agy`, `codex`), reads live `agy models` when `agy` is installed (zero-`agy` setups work cleanly), and returns failover + role recommendations.
2. `swarm_list`: lists active or historical swarms in `$HERDR_APP_HOME/data/herdr-swarm/`.
3. `swarm_plan`: creates or updates `plan.json` and `members.json` (including optional `failover` chain and `auto_failover`). With `change`, `restore` or `no` it changes a plan the team knows, and nothing else (see Versions of the plan).
4. `swarm_add`: picks an installed provider automatically when `provider: "auto"` (or omitted), creates isolated git worktrees (when `workspace: "worktree"`), launches clickable `herdr-chat-subagent` terminals via `hc run --bg --json`, and posts the public brief. Optional `worktree_root`, `setup` (command run in the new worktree before the worker wakes; failure posts a blocked note and skips the wake) and `base` (fetches, then branches from that ref; `baseSha` goes in `members.json`) can be set on `swarm_plan` and overridden per worker. Each worktree gets a row in `~/.nova/worktrees.md` (override with `NOVA_WORKTREES_FILE`), marked `merged` or removed on `swarm_kill`.
   In a quest with side quests also `step` and `lane` (builder, checker, researcher, prover).
5. `swarm_post`: appends `#seq` posts to `board.jsonl` and wakes `@mentioned` workers or `@coordinator` via `hc send`. Before approval, a post that starts with `v3 fine` or `v3 change` is an answer to that version of the plan.
6. `swarm_read`: returns board messages (`since`/`seqs`), live `hc ls` worker states, worker `rateLimit` status + failover suggestions, and 0-token stall diagnostics. `versions` says who has not answered the plan and which changes are open.
7. `swarm_switch`: switches a worker, group, or `"all"` (with optional `only_provider`) onto another provider/model in-place via `herdr-chat-host op switch_provider`, preserving the terminal tab, git worktree, bypass permissions, and redacted conversation checkpoint. With `person_post` it carries out what the person chose (see Switching an agent).
8. `swarm_council`, `swarm_propose`, `swarm_decide`, `swarm_report`: the gate calls below.
9. `swarm_kill`: refuses to discard uncommitted edits or unmerged commits unless `force: true`, then closes `hc` terminals and removes merged worktrees. With `name: "all"` it first copies the quest to the project's notes (see Closing).
10. `swarm_side_quest`: for the coordinators of a quest with side quests: the next step from the saved lists, and what they record there.

## Approval gate

`plan.json` carries `stage` (`summons`, `archive`, `council`, `forge`, `keep`) and `council` (`{state: drafting | awaiting_approval | approved, proposedAt, approvedAt, round}`). A plan with no `stage` is a running quest and counts as `forge`: it is never gated. `swarm_plan` with `approval: false` on a new quest starts in `forge` too; on a quest that started gated it is refused (it stays gated until the person approves).

- `swarm_plan` starts in `summons`. Before approval `swarm_add` only takes `workspace: "reviewer"` (researchers, reviewers, verifiers); the first one moves the quest to `archive`. A researcher spawned at `council` moves it back to `archive` and the Council to `drafting`.
- `swarm_council` (coordinator only) opens the Council once every researcher has reported: `council` / `drafting`, with `council.round` (`{seq, members, without, back, cites, first, finished, out, gone}`). It wakes them all with each other's findings; they discuss by name and sign off with kind `done`. With two or more live researchers `swarm_propose` refuses until each has taken up a named finding of a teammate (`#<number> "<quoted words>"` plus 8 words of its own, `namesFinding` in `lib/gate.mjs`) and signed off. A sign-off before that is refused, and so is one without a line that starts with `Disputed:` (`disputesIn` in `lib/gate.mjs`; only a bare none, n/a or - means none). One that is accepted stays valid whatever is posted later. A dispute stays open across rounds and `without` until its author's latest sign-off drops it or the plan settles it. Before approval an agent may send 4 posts to teammates per round (`rules: 2`: 10, see The open Council chat), also before a round and when it joined later. `without` leaves out one that cannot take part; `swarm_switch` gives it its seat back, also in the middle of a round, and the next `swarm_council` wakes only that one (plus anyone who signed off while nobody was left to talk to). A changed plan file keeps the finished round. A researcher spawned later needs a new one. Only when the plan has a version, and the last round was held before that researcher joined, does it answer the version instead (`heldBefore` in `lib/gate.mjs`). Held by then: everyone of the round had discussed and signed off or was left out with `without`, two or more had signed off, and one of those is still alive. The round notes it when it happens, each with the number of its post: `finished` when a member has both discussed and signed off (with the post, by `noteFinished`), `out` when it is first left out, and `gone` when its name goes to a new agent, whose words and whose own `without` say nothing about the member. So finishing the round afterwards doesn't count, and neither does replacing somebody who never signed off. When a process dies between a sign-off and its note, the next post makes up for it, and whoever joined before that post is asked for a Council. While one researcher needs a new round, it seats everyone who is there. A new `topic` opens another round once this one is finished or its plan was proposed. A round without `cites` was opened by an older version and is finished by its rules (any post to a teammate counts, no section needed). In the Hall every read-only agent sits at the Council until the plan is approved.
- `swarm_propose` (coordinator only, like changing `plan_file` or `coordinator_terminal` with `swarm_plan`) runs the plan check on `plan_file` and, if it passes, moves to `council` / `awaiting_approval`. With `rules: 2` it also waits for the team's answers (see Versions of the plan). The file must be a real plan (not the generated `plan.md`) with steps written as `### Step N: name` and the lines `owner:`, `owns:` (comma separated paths), `done:` and optionally `after:` (a step number, owner or title). Steps whose `owns` overlap need an `after` between them. After a Council the plan also needs "What the Council settled" with `Disputed: none`, or each dispute with both sides and the choice. More than 5 independent steps is reported as a warning for the Council to ask about. Failures come back as `{ok: false, failures}` and change nothing.
- `herdr-swarm approve <swarm_id> [--sha <sha256>]` (CLI only, never an MCP tool; the Quest panel runs it) refuses unless the Council is `awaiting_approval`, then posts `@coordinator` and sets `approved`, `stage: forge`. `--sha` is the sha256 of the plan text on the person's screen: when another plan was proposed since, it refuses and changes nothing. A plan file edited after the proposal goes back to drafting, with or without it.
- Who is who is read from `HC_TERMINAL_ID`. A new session that replaced the coordinator takes its seat with `swarm_plan` and `coordinator_terminal` set to its own terminal; a member of the quest cannot. `approve` refuses in the terminal of any quest's coordinator or active member, unless the Herdr app itself started the command. Without `HC_TERMINAL_ID` nothing is refused, so this stops mistakes, not an agent that hides who it is.
- `swarm_report` (coordinator, only in `forge`) posts the report and moves to `keep`. What the person types in the Quest panel goes through `herdr-swarm post-person` (CLI only, not an MCP tool; refused in an agent's terminal, like `approve`): it is stored from `user` with `as_person`, always wakes the coordinator (plus the agents it names, or everyone; with `--to map,risk` before the text those receive it and the names in the text wake nobody, and `--to coordinator` reaches the coordinator alone; a receiver nobody has is refused and the text handed back), and at `keep` moves back to `forge`; the approval stays. Agents cannot post from `user` or `council`, use kind `approved`, `report`, `decision` or `switched`, or call `swarm_report` unless they are the coordinator.

## The open Council chat

Quests with `rules: 2` only. While a Council of two or more is open and the plan is not approved, the board works as a chat.

- **Who gets a post.** Everyone, challengers too, also when it names one agent: the named one is asked to answer (`to`), the others get it for information (`also`) and add to it or stay silent. A post to the coordinator alone reaches the others too. Not so for the person, the engine, a brief, an answer about a version, or a line of the coordinator that names no member.
- **Limits**, also before a Council opens: 10 posts to the others per round, of at most 80 words each. A longer one is refused and told how to shorten; long proof goes in the agent's log. A post to the coordinator is not counted (but the others get only its first 10).
- **Waiting.** A post to an agent that is working waits until its turn ends; several arrive together. The agent's own tool process hands them over (it writes `alive-<name>.json` every 3 s and looks at the queue in `run.json`). Where none runs, as on the command line, the post is sent at once. To an agent with a dialog open nothing is typed: the next post, tick or tool process sends it afterwards. A send that fails, or a process that dies on the way, loses nothing: the next post, the watchdog or any other member's process sends it. At Resume, what the pause held moves to the same queue in one step, also after the approval, where it is sent although its receiver works (never into a dialog). When in doubt it arrives twice. Nothing is typed into a terminal that another chat has by now.
- **Challengers.** While one still looks, what another found goes to the coordinator alone (`held`). Once every challenger has answered (findings, also none, or a sign-off) the others get it. `swarm_council` with `without` and `reason` excuses a silent one; the approval releases what is left. `swarm_read` leaves held posts out for other members, which is no wall: the board is a file.
- **Stall alarm**, in every stage of such a quest: a post needs an answer only from whom it names (from the coordinator when an agent names nobody, only killed agents, or itself), and only a `blocked` or `brief` post, or a message with a question mark, "please", "can you", "could you" or "needs you"; what the person writes is judged by the older, wider words ("fix", "check" and the like; thanks need none). A `change` to a version of the plan always needs one, a `fine` none. One that still waits or is held does not count, nor one its receiver has read past.
- **Brief.** A researcher is told that they are the expert on what they read and should correct others about it.

## Switching an agent

The person can switch the agent, model and effort of anyone in the plan except the coordinator, also of one that has not started. Their word is a message sent in the Quest panel. For one agent it is one line, `@coordinator switch @build: claude opus high.`, and nothing else: with anything before or after it, it is ordinary text. That is what the panel's box can send, and it sends such a line as typed, whatever agent is chosen there. For several: `@coordinator` alone on the first line, and right under it one line for each agent, `switch @build: claude opus high. Why: "it is hard"`, or `switch @build: anyone.` (`switchText` writes this form, `switchesIn` reads both, in `lib/decisions.mjs`).

- The coordinator calls `swarm_switch` with `name`, `provider`, `model`, `effort` and `person_post`, the number of that message. The engine compares all four itself. The newest message about an agent counts, and only once. With "anyone" the coordinator picks, and that stands as its decision. Without `person_post` a switch is the coordinator's own decision, as at a quota limit, and it cannot give an `effort`.
- What was approved stays in `agents`. The change is saved beside it, in `switches.lines` in `run.json`, and whoever starts for that line from then on gets it, `build-2` too.
- One at rest is switched at once. For one at work the switch waits (`switches.waiting`): any tool process carries it out within seconds after the turn ends, never the agent's own. It survives a restart, comes before the posts that wait and before a new brief, holds during Pause, waits when the new model has no quota, and gives way to a newer choice. Posts wait for a switch two minutes at most. The agent keeps its chat and its files, and goes on by itself only if it had stopped at a limit.
- A switch to another maker ends the agent's program, and with it any job that program started (a sub-agent, a long test). So it waits while the chat reports one that runs (`state.tasks` of the host's `inspect`), however long that takes, and the board says so once. Posts do not wait for it. Within one maker the job goes on, so nothing waits. A chat that gives no answer may have one too, so it holds the switch as well, for two minutes at most: then it is switched. The coordinator's own switch, without `person_post`, does not wait. Only a Claude chat reports its jobs today: one that runs Codex or Antigravity is switched when its turn ends, and a job it left running is not seen.
- What is sent to an agent in the moments its chat is being switched is kept, and typed right after: the chat refuses it until then.
- Each agent gets an answer of its own: switched (with the effort the chat really runs), waiting, or not switched and why. One whose work is done is not switched. A change that was refused at once is on the board too, with the reason, unless the coordinator's own call was wrong.
- A model without quota stops only that model. The others of the same maker can still be chosen.
- Before the approval the choice goes into the plan file, and becomes a version of the plan that asks nobody. When the plan waited for the person, they are asked again with the new text.
- "## Agents" can say who tests what, on a line with no dash in front: `tests: @test-a 2, 5; @test-b 1, 3`. The same model for who builds a step and who checks it gives a warning, at `swarm_propose` and after a switch.
- `swarm_decide` with kind `answered` and `in_chat` (their words) closes a question they answered in the coordinator's chat. It never answers a question that needs their own "#N yes".
- "#N yes" (or "ja") counts only on a line that holds nothing but @names and answers: "@all #2 yes", "#2: Yes.", "#2 no. #3 yes", each for its own question, with spaces and `:` `.` `,` `!` between them. With any other word on the line, as in "#2 yes, but ...", the post is unclear: nothing is approved, the coordinator hears it at once with the text and how a clear one looks, and the board says so. A "#N no" is found anywhere, and the newest post that mentions either is the one that counts. A line that is read as a whole switch is left out, with its reason; one that only looks like a switch counts like any other (`saysTo` in `lib/decisions.mjs`).

For the panel all of this is in `selected.planNow` of `herdr-swarm studio <id>`, or `{error}` when the plan or a list cannot be read:

```
version: null | { n, asks, asked: [name], read: [name] }
steps:   [{ id, after: [id], builders: [name], testers: [name] }]
lines:   { <name>: { role, provider, model, effort, by: plan | person | coordinator, post?, why? } }
waiting: [{ name, line, to: { provider, model, effort }, post, why?, at, reason: turn | paused | quota | job }]
designReady: null | { title, board, canvas, picture, question }
```

Beside it, `selected.whoDoesWhat` is the drawing below as a table: made from the same facts by the same function, with the drawing's own words. No rows means that the plan names nobody. `{error}` when the plan cannot be read, or when the table cannot be made; the rest of the answer is there all the same.

```
rows: [{ group } | { id, name, builds: [cell], checks: [cell] }]   the last group is who looks at everything, with id null
cell: { names: [name], maker, model, effort, waits: [sentence] }
```

## The drawing of who does what
`herdr-swarm diagram <swarm_id>` makes an Atelier canvas in `<quest folder>/drawing/` and prints where as JSON (`data.canvas`). Its one board plays when the canvas opens: a box for each line of the plan (side quests, steps, who builds, leads, checks and looks at all of it), what its agents run now (both, when two of one line run different things; what they ran last when all were ended; the plan's line when nobody of the line ever started), a switch that waits, and on a press how the agent stands and why it was chosen. It is something to read: nothing in it changes the quest.

Once it exists it is made again after every tool call that can change the quest, after the person's approval, pause and posts, and when the tool carries out a waiting switch or wake. There is no timer. So what an agent did by itself can be old until the next of these or the next `diagram` call: a turn that ended ("Working now"), a question it asks, a chat that stopped. The board's runtime loads React from the web. The explore controller in it is from diagram-design (MIT, `lib/diagram/LICENSE`).

## Who goes on after a test result

In a quest with side quests, made since this rule (`wakes: true` in `plan.json`), a test result goes straight to the agent who has to go on. In an older one the coordinator starts each of them, as before.

- A checker or prover that ends its lane with NOT VERIFIED wakes the builder of that step, with the fault and the runs that show it, quoted under the tester's name.
- The builder's next `done` wakes the checker who had the step last, once the fix is in the main working tree of every repository it is in. Git is asked, also about work with the same content under another commit. Until then the coordinator has one line that says what to merge and how to start the checker by hand. A prover that sent the step back comes after the checker has passed.
- The post only saves who is owed (`wakes` in `run.json`). A tool process wakes them in one of its looks, every 3 s, the same way as `swarm_add`, with its lane and its refusals. An agent never wakes itself. It happens once, also after a restart and with several tool processes: an entry is claimed first, and the lists decide. Somebody started by hand takes its place.
- It waits, with one line to the coordinator for each reason: during Pause, for a merge, for quota, for memory or room, and for a dialog in the agent's terminal. An agent still at work, or git that does not answer, is said after ten minutes. It is looked at again within 20 s.
- Nobody is woken, and the coordinator hears why: the step is out of rounds, the side quest has stopped, the agent's chat is gone, a result came after the step was finished, a case failed, or the builder's `done` changed nothing (the same code would only cost a fix round). The same when a brief could not be typed, or when the process ended while it sent one: then nobody knows whether it arrived.
- The first round of a step is always started by its coordinator, who also merges and stops as before.

## Pipeline rules

`swarm_plan` writes `rules: 2` into `plan.json` when it creates a gated quest. Only quests with `rules` follow the rules below, and only those with 2 or more have versions of the plan: one that started with 1 goes on without them. No tool call adds or removes it, and a quest without it finishes by the older rules. Everything new in `plan.json` is optional.

| Rule | Data | Checked by | File |
|---|---|---|---|
| Finish line | `finishLine.text`, frozen at approval from "## Done when" | `swarm_propose` (missing), `swarm_plan` and `swarm_report` (changed). `swarm_decide` with `finish_line` and the person's own "#N yes" changes it | `lib/pipeline.mjs` |
| Decisions | board posts of kind `decision` with a `decision` object (`made`, `ask`, `answered`, `stopped`) | `swarm_decide`; `swarm_report` lists them all; `swarm_read` returns them as `decisions` | `lib/decisions.mjs` |
| Test results | `verdict: {result, commit, step, repo}` on a tester's post; `building` (steps, frozen at approval) | `swarm_post` (form, commit known to git in a repository of that step), `swarm_report` (every building step VERIFIED in each repository its files lie in, those unchanged up to the final commit there, or stopped; files no step owns unchanged since a VERIFIED of the whole; nothing uncommitted or on a newer branch) | `lib/verdicts.mjs`, `lib/repos.mjs` |
| Proof and eval | `proof` (what "## Proof" and "## Eval" say) and `proofLevel`, frozen at approval, the level only ever raised (`proofRise` says from what and why); `evidence: {step, proofs, touches, gated, answers}` on a post | `swarm_propose` (form, level too low), `swarm_plan` and `swarm_report` (points changed), `swarm_post` (a VERIFIED needs command, output, exit 0, commit and `touches`; a model only for an approved rule; from the sender's own terminal), `swarm_report` (a check of the level, or a judge's point, with neither proof nor reason) | `lib/evidence.mjs` |
| Versions of the plan | `versions.json` (`{list: [{n, at, seq, sha, designs, why, first, typo}], noes, excused, kept}`) and `versions/v<n>.md`; `version: {n, verdict, brief}` on the post that answers | `swarm_propose` and `approve` (an answer owed, a change open, a text or design the team was not sent), `swarm_plan` (`change`, `restore`, `no`), `swarm_post` (the form, from the agent's own terminal), `swarm_council` (`without` with `reason`) | `lib/plan-versions.mjs` |
| Approved designs | `designs.json`; `design` on a question about one | `swarm_propose`; `herdr-swarm design <id> ask` and `add --person-post` (see below) | `lib/pipeline.mjs`, `lib/designs.mjs` |
| Small job | `smallJob: true` (`false` once taken back) | `swarm_plan`, `swarm_add` (one researcher), `swarm_propose` (one building step) | `lib/pipeline.mjs` |
| Model and effort | `agents` and `size`, frozen at approval; `agentFailures`; `effort` in `members.json` | `swarm_propose` (form), `swarm_add` (the plan's values; the effort is set and read back before the brief is sent), `swarm_switch` (another model needs a reason and becomes a decision) | `lib/agents.mjs` |
| Recipes | `recipe` from the start; `recipePlan` (what "## Recipe" says), frozen at approval; `failedStarts`; `findings: {by, found}` or `{answers}` on a post | `swarm_plan` (which one, and when it may change), `swarm_add` (nobody writes in a question; rivals and their judge on other models), `swarm_propose` (form; its answer says why a challenge is needed), `swarm_post` (findings), `swarm_switch` (the judge's model), `swarm_report` (a question's answer; findings that block; `challenge` when others depend on the work) | `lib/recipes.mjs` |
| Quota | `usage-limits.state` in `shared.json`, saved by the usage-limits panel | `swarm_add`; shown by `swarm_models` | `lib/quota.mjs` |

- `herdr-swarm design <id> ask --canvas <folder> --board <name>` (coordinator only, before the approval) freezes a board and its picture and asks the person about it. It saves no design and holds nothing up. A picture that is older than the board's file is refused: take a new one first. Their own "#N yes" in the panel approves it, and `design <id> add` with the same board and `--person-post <number of their yes>` saves exactly what they were shown. A board or picture that changed since is refused: ask again. The same board asked twice is one question, and a new version of it closes the old one. Once the plan is approved the question is over, and a later yes is refused: `add` without `--person-post` saves the design as one that came later.
- A new plan check is a function `(text, context) => [failure]` in `PLAN_CHECKS`; what approval freezes is in `frozenAtApproval`; what the report waits for is in `testedNow` in `bin/herdr-swarm.mjs`.
- The level comes from the plan, what testers say and the real change: `git diff` from the commit at the approval (`start`), or an older one a worker's branch began at, to the final commit. Lines git cannot show make it Strict. It reads the quest's repository and those the steps' `owns` lead to; one it cannot read makes that report Strict without raising the saved level. An empty list of changed files makes it Standard, and is not saved either. Nothing is searched below a folder: `readRepos` gives the one list that level, cover and age go by. `proofFacts` asks git before the lock, `levelNow` works out the level inside it and saves a higher one at once, also when the report is then refused, and `provenNow` decides whether it goes out. A quest approved without `proof` skips all of this.
- `install.sh swarm` installs every file under `skill/quest/` and removes one it installed before that is no longer there (listed in `.shipped`).
- What was approved is kept a second time in `approved.json`: `rules`, `smallJob` and `recipe` from the start, and every field `frozenAtApproval` returns (named in `approvedFields`). `updatePlan` writes both files. When an older session saved `plan.json` without them, `readPlan` puts them back and says so in `putBack`, which the panel gets and the report prints.
- The effort levels in `lib/agents.mjs` are copied from `herdr-chat/host/providers`; a test fails when they differ.
- Quota numbers older than an hour, failed or missing are "not shown" and stop nothing.
- A step is tested in the repositories its `owns` lead to, wherever the quest itself runs (`readRepos`): links and `..` followed, a worktree counted as its repository. The whole-quest result, the final run and the judge's answers cover each of those repositories, and the one the quest runs in when it changed since the approval (`cover`); a post names several commits as `VERIFIED <commit>, <commit> whole quest`, saved as `commit` and `repo` with the rest in `also`.
- Only a step whose paths lie in no repository needs no commit, and then the report says "no repository was found for these files, so this result was not checked". The plan check looks one level down only, so the report never claims that there is none. A commit git did not show is kept as the tester wrote it, with `repo: null`, and looked up again at the report.
- Git that does not answer is not "no git": the report is refused once, and goes out at the second try with that as the first line under "Needs you".
- A quest approved by an engine that saved no `building` is reported without these checks, and the report says so.
- Like the approval gate, this stops mistakes. It does not stop an agent that edits the files itself or hides which terminal it runs in.

## Versions of the plan

The team hears a changed plan before the person does. The first plan `swarm_propose` accepts is v1; it asks nobody who was there, as they have just agreed on it. A version never takes the place of a Council that was not finished. After that, or before it if the coordinator likes:

- **Send.** `swarm_plan(change: "<what and why, one line>", change_file: "<the whole plan, in a file of your own>", on: <the version it was copied from>)`. The engine writes the plan file, saves the version, puts the quest back to `drafting` and wakes every agent, each with the lines since the version it last answered. The same call without `change_file` sends designs that were added or changed. Sending the same again reminds those who have not answered, and heals a call that was cut off before they were told, a typo correction too.
- **Answer.** Everyone alive owes one, challengers and whoever joins later too: `v3 fine, <what you checked>` or `v3 change, <what is wrong>`, from its own terminal. "v3 fine?" and "v3 fine-print" are refused with the form. It goes to the coordinator only and is not one of the agent's Council posts. A `fine` wakes nobody until the last one is in. A `change` wakes the coordinator at once, also when the plan already waits for the person, which puts it back to `drafting`.
- **An open change** blocks the proposal until a new version, `swarm_plan(no: {post, why})`, or its author's `v3 fine`. Stopping the agent does not settle it.
- **A silent agent** is named to the coordinator once, 5 to 8 minutes after the version (`SILENT_MS`), also when its server was restarted meanwhile. `swarm_council(without: ["name"], reason: "...")` excuses it from that one version, and after a finished Council opens no new round (before one it opens the round without that agent, as always); the reason is needed for whoever owes an answer. A coordinator without a terminal of its own is not woken: it reads `versions` in `swarm_read`, or in what `swarm_propose` refuses.
- **A typo.** `typo: true` asks nobody. It closes no open change.
- **What the person sees.** With each accepted proposal `council` posts who was excused and why, who was stopped without an answer, each change that got a no with both texts, and typo corrections word for word.
- **Lines somebody else wrote in the plan file** are never written over. `change` and `swarm_propose` show them and stop, with a mark; `change` with that mark as `took` goes on and names what is left out (`left_out`). A first send stops for every line it would drop: whole lines count, with their indentation, and so does each copy. Lines that only moved are not shown. What does not fit in a message is in a file in `versions/` that the refusal names. `restore: true` puts the newest version back. The file as it was is kept, beside the plan or in the quest's `versions/`, and is looked at again: `written_to_later`, in `versions` and in the answer of `swarm_propose`, names one that an editor saved to afterwards. After a call that was killed in the middle, the next one says where the plan file went, and writes nothing over it unseen. When it was killed with the new text already in place, the coordinator's next `change`, `restore`, `swarm_propose` or `swarm_read` names the kept file once, as `cut_off` or in what it refuses; an agent's or the panel's reading does not use that up.
- With nobody alive to ask, `swarm_propose` takes the text as it is and saves it as the next version.
- Not for a question, a quest with approval switched off, or an approved plan: `change` says so and changes nothing.

What it does not do: an agent that sets another agent's `HC_TERMINAL_ID` can answer for it. An agent whose session started before this was installed has the older `swarm_post`, so its answer is not recorded: excuse it or start it again.

## Pause, limits and how many at once

- `herdr-swarm pause|resume <swarm_id> [side quest]` is the person's (CLI only, refused in an agent's terminal like `approve`). It is saved in `run.json`: nobody new starts, whoever is at work finishes, posts to agents at rest are held and sent at Resume.
- `swarm_kill` with `name: "all"` is refused while an agent is really being started (`starting` in `run.json`, and the process that starts it still runs); `force: true` closes all the same. A start that finds its quest closed ends the terminal it made, removes its worktree and says so.
- Closing counts every worktree the quest ever made (`leftWorktrees`): those in its folder and those git knows under a branch `swarm/<id>-…`, also when another agent took the name of who worked there. Something not committed, not merged or not readable for git: refused, with whose it was and, in `todo`, the folder. `force: true` throws it away. A new builder is told in its brief where work on its step lies that is not committed.
- An older version does not know Pause, side quests or the quota limit, and cannot be changed. It does show the board, so the first `paused` post of a quest and its `approved` post say in a sentence each what an older Herdr does not follow (`OLDER` in `bin/herdr-swarm.mjs`): once in a quest, in posts that are written anyway, for the same agents as before.
- One gate for every start (`takePlace` and `confirmPlace`): at most 12 at work, coordinators not counted; not below 25% free memory; not when the quota is used up. It says which one it was.
- "## Quota limit" in the plan (`- leave: 30%`, `- agent runs: 40`): the quest pauses itself there, says why and when the quota comes back, and waits for the person. `leave` counts where the provider shows its quota, `agent runs` where it does not.

## Side quests

Only for a plan with "## Side quests" (`skill/quest/side-quests.md`); every other quest skips all of this.

- `lib/side-quests.mjs` holds the rules and is pure: no clock, files, git or processes. The engine saves its lists in `side-quests.json` (steps with their lanes, files, cases, the journey) and asks git before the lock, never inside it. When the lists changed in between, it asks again.
- `swarm_propose` checks the section and `approve` saves the lists. `swarm_add` takes a step and a lane. `swarm_post` records what a builder changed and what a tester checked, only from a saved test result. `swarm_report` waits until every side quest is finished or stopped.
- No orchestrator is needed to go on: `sideTick` gives back the places of agents that are gone, wakes a coordinator whose next step changed, and pauses at the quota limit. One process does it: the orchestrator's, or the first side coordinator's when it is gone. It saves `watchedAt` in `run.json`; when that is 10 minutes old, whatever the reason, the next coordinator's process to notice takes over.
- An agent that is alive but not saved, because its start was cut off, gives its lane back after the time a start may take, and is stopped. When it says it is finished, the answer to its post says that the lists did not count it.
- Whether an agent is gone is hc's `state`, never its `reason` (`isLiveTerm`): after a restart of the Mac (`stopped_by_restart`) as after a crash or a kill. The stall alert names those as stopped, in `stall.stopped`, with how to start them again, and does not call them idle.
- Nothing is said without an end. For one and the same thing (`run.json`, `told`) a side quest's coordinator hears it at most twice, 30 minutes apart, then the orchestrator once, then nobody, also when a message does not arrive. It starts again only when something really changes: for an agent that rests for 3 minutes without having posted a result, its own next post, an answer, a new brief or another terminal; for a next step, the lists of that side quest. Short work in between changes nothing.
- An agent whose last post is `blocked`, `review` or a question is not silent: when that post did not arrive, its coordinator hears it once more, until somebody has written to the agent.
- The stall alert names each stopped agent and each unread post once, for every process that looks, and a second time only when it did not arrive.
- Git that does not answer never means "nothing changed" or "merged": the post, `finish`, `change` or the report is refused, and is tried again.
- The panel gets `selected.hallView` from `hallView`: `{ paused?, sideQuests, members }`, only `paused` in a quest without side quests, or `{ error, paused? }` when the lists cannot be read, with the error in words.

## Closing

`swarm_kill` with `name: "all"` and `archive-finished` first copy the plan, the last report, the decisions, the test results with their proofs and the side quests' lists, without secrets, logs or chats. The plan is `plan.md`, the text the person approved (kept as `approved-plan.md` in the quest's folder). That file is never replaced. What the person said yes to later is in `additions` in `side-quests.json`: the question's number, their post, the time, the question word for word, and only the text of the added side quests (with their coordinator's line), steps and cases. When the plan file changed since, there are two: `plan-approved.md` and `plan-at-close.md`, and with additions `plan-additions.md` too. A quest approved before that text was kept has only `plan-at-close.md` then. They go to `~/.nova/home/projects/<project>/quests/<swarm_id>/`: the project is the row in the table of `projects/README.md` that names the repository. Without one they go to `$HERDR_APP_HOME/data/quest-records/<swarm_id>/`. Another copy that is there already stays, and this one goes beside it. The answer has `record: { dir, note? }`. When no place takes it, nobody is stopped and the error has `noRecord: true`; `withoutRecord: true` closes all the same and gives `notSaved`. Tests set `NOVA_PROJECTS_DIR`. `lib/closing.mjs` decides what is copied.

When a command fails it prints `{ "ok": false, "error": "..." }` in words for the person. What an agent should do about it is in `todo`, with the paths of a copy that failed, and `noRecord: true` marks a copy that failed. An agent that calls the tool gets both texts.

## Saving: one lock per quest

Every agent runs its own server process, so several write to the same quest at once. All changes to `plan.json`, `members.json` and `board.jsonl` go through `lib/store.mjs`, which holds one lock per quest (`data/herdr-swarm/.locks/<swarm_id>`, there only while someone writes):

- `updatePlan(appHome, id, (plan) => { ... })` and `updateMembers(...)` change the file as it is on disk now. Set only your own fields; return `false` to write nothing. `appendPost` numbers and saves a post.
- `withSwarmLock(appHome, id, () => { ... })` puts a check and the writes that depend on it in one step (approve, propose and post do this). Calls inside it share the lock.
- Never keep a plan or members object across an `await` and write it back. Never run `hc`, `git` or anything slow inside the lock: the function is synchronous, and a returned promise is an error.
- `writePlan` and `writeMembers` replace a whole file and are only for a new quest (`swarm_plan`) and tests.
- A process that dies while holding the lock is noticed by its process id, and the next one takes over at once. A living one is never pushed out: after 10 seconds the others get an error that says who is busy, and nothing is saved.
- Sessions started before this version do not know the lock. It protects fully once they have restarted.

## Workflow

The `/quest` skill drives this order. The person writes a loose request; the coordinator restates it in one line (Keep). Read-only researchers (`workspace: "reviewer"`) read in the Archive, then discuss their findings with each other at the Council (`swarm_council`). The coordinator writes the plan as a real `.md` file (`### Step N: name`, then `owner`, `owns`, `done`, optional `after`), passes it as `plan_file` and calls `swarm_propose`. It then stops at the Council. The person approves in the Quest panel; agents never run `approve` and spawn no writer before it. Before approval, more research means spawning researchers again (back to `archive`) and proposing again.

After approval the coordinator runs to `swarm_report` without asking the person anything: it decides, unblocks workers through the team, and writes any step that needs the person into the report. At the Keep the quest pauses. What the person writes there sends it back to `forge`, to the next report. **Complete quest** ends it. A question (`recipe: "question"`, `skill/quest/recipes.md`) has no plan and no approval: it goes from the Archive or the Council straight to the Keep, back to the Archive when the person writes, and to before the approval when it is to be built. Push, pull request and merge into main are never automatic. The plan template and researcher brief are in `skill/quest/SKILL.md`.

## CLI Usage

```sh
herdr-swarm models
herdr-swarm list
herdr-swarm diagram <swarm_id>
herdr-swarm status <swarm_id>
herdr-swarm read <swarm_id> [since]
herdr-swarm switch <swarm_id> <name|all> [provider|auto] [model]
herdr-swarm pause <swarm_id> [side quest]
herdr-swarm resume <swarm_id> [side quest]
herdr-swarm logs [swarm_id] [--tail N] [--follow] [--json]
herdr-swarm call --list
herdr-swarm call swarm_plan '{"title":"Auth fix"}'
```

## Quest debug log

A local log of the whole quest, to find out what happened across processes. Off by default.

```sh
mkdir -p ~/.config/herdr-app/data/devlog && touch ~/.config/herdr-app/data/devlog/on   # the shared dev-log switch
# or, for one shell: HERDR_QUEST_LOG=1
herdr-swarm logs <swarm_id> --tail 100      # --follow to stream, --json for one object per line
```

- File: `~/.config/herdr-app/data/devlog/quest.log` (rotates at 5 MB to `quest.log.1`; folder 0700, file 0600). It lives outside the swarm folder, so it survives **Complete quest**, and it is never written into a repo, handoff, bundle or commit.
- One line per event: `ISO quest <event> {json}`, with `swarmId`, `pid` and the caller's terminal (`HC_TERMINAL_ID`), so one `grep` follows a quest across processes.
- Events: `tool.call` / `tool.result` / `tool.error` (arguments, result, ms), `exec` (every `hc` and `git` command: args, exit code, ms), `post` (every board post, watchdog alerts included; who was woken or skipped is in the `swarm_post` `tool.result`), and `plan`, `stage`, `propose`, `approve` (written by the gate code through `createServer().questLog`).
- Gate and worker events: `plan`, `stage` (from, to, by), `propose` (ok, plan-check failures and warnings), `approve`, `spawn` (provider, model, worktree, branch, setup result), `kill` (killed, failed, kept worktrees), `status` (the watchdog saw a worker change state, or rate limit, failover or stall with the reason), `design` (add or remove).
- The side panel's take, release, take_back, allow and deny events are in `data/panel/events.jsonl` (the panel writes it and does not depend on swarm); `herdr-swarm logs` merges them into the quest's lines as `panel.<type>`, ordered by time. That file is written by the panel, not by the quest logger, and only while the same dev log switch is on (`data/devlog/on` or `HERDR_QUEST_LOG=1`); it is 0600 and rotates at 5 MB to `events.jsonl.1`.
- Secrets and tokens are redacted with the worker handoff's patterns; any text over 1500 characters is cut and the cut size noted.
- With the switch off the cost is one cached `existsSync` per 2 s. The log never throws and never slows a call.
- The Quest panel's own events go into `swarm.log` (the mod's dev log, same switch): `stage` and `step` changes, `hall-rooms` (each agent's room), `press` (Approve, Hide chat, Show chat and every other button, with label only, never the text sent).

## Credits

The F1 car on the wall of Forge room 6 in the Quest Hall is pixel art by **pixelyourcar**, used with the artist's permission. See `mod/CREDITS.md` for all credits.

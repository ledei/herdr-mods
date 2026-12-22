# Recipes and rival models in a quest

Read this when a quest starts, to pick its recipe, and again when you write the plan. Rules marked (checked) are refused by the tools.

## Pick one at the start

| The person wants | Recipe | What is different |
|---|---|---|
| something built or changed | `build` | nothing: the normal quest, full or small |
| something fixed that goes wrong | `bug` | make it fail first, then find the cause, then fix it |
| to know how, why or whether | `question` | an answer, no plan, and nobody changes a file |

Pass it to `swarm_plan` as `recipe`, and say which one you picked in your first line to the person. They can change it. After the approval it stays. (checked) A quest without a recipe runs as a normal quest.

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

Each field starts at the beginning of a line. Longer text goes below it, indented or in a code block. Other text goes above the first field. A section of your own about recipes, in a cooking app for example, is fine as long as none of its lines starts with one of these field names.

## Bug

1. **Make it happen.** Before anything else, find the command or the steps that make it fail, and run them. A researcher does this without changing files.
2. **Find the cause.** Write down the possible explanations. Test each with something that can prove it wrong, and post what ruled it out. A fix for a guess is no fix.
3. **Say it in the plan.** (checked) `- fails:` has the command, or the steps on indented lines below it, and what goes wrong. Could you not make it happen? Then `- not reproduced:` says what was tried, and the person decides if the work is still worth it.
4. **The failing test first.** The builder commits the test that fails before the commit with the fix, and sends its run as a proof with `red: true`. Not reproduced? Then the test is for the cause you found, and fails before the fix in the same way.
5. **The same steps again.** The tester runs the steps from the plan on the fixed code, besides the tests. Not reproduced? Then the tester runs what was tried, and your report says that the fix is not proven against the original fault.

## Question

- Researchers read, `workspace: "reviewer"`, each from another angle. No other workspace is given out, at any stage. (checked) Tell them to change nothing: the tools refuse a place to write, but a reader's shell can still write.
- With two or more researchers the Council meets, as in a normal quest.
- There is no plan and no approval. End with `swarm_report`, in this form (checked):

```md
## Answer
<what you found, in a few sentences>

## Sources
- <file and line, page, commit or command>: <what it shows>

## Recommendation
<what you would do, and why. Say how sure you are and what you did not check>
```

If the person then wants it built, call `swarm_plan` with `recipe: "build"` or `"bug"`. It becomes a normal quest with its own plan and approval.

## Challenge

Two or three reviewers on different models get the same task: **find what is wrong.**

- **When:** the quest is Strict (see [evidence.md](evidence.md)), or others depend on the work. That covers saved data, sign-in, payments and privacy. A small job skips it unless it has one of these.
- **Twice:** on the plan, before you call `swarm_propose`, and on the finished code. The second one is the proof with `check: "challenge"`.
- **Give each** the plan or the diff, and what the person asked for. Do not give them each other's findings, or your own opinion.
- **Merge first.** The same finding from several reviewers becomes one, also when they word it differently, with everyone who found it in one `by` list: `[{ provider, model }]`. Two entries would count as two findings from one model each.
- **Weigh what comes back:**
  - What several models found comes first.
  - A finding from one model is read too. It holds the work back only when someone can show it failing. So try to.
  - A security problem is always checked, also from one model. It is dismissed only with what you ran or read that proves it wrong.
- **Answer every finding:** acted on, or dismissed with why. The person sees both lists in the report.

## Rivals

Two or three agents each make their own version, and a judge picks. It costs several times as much. Suggest it only for a choice that is hard to undo, such as a file format, a public API or a data model. It runs only when the approved plan has this line (checked):

`- rivals: <the choice>. Agents: red, blue. Judge: <name>. Why: <why it is hard to undo>. Cost: <extra quota>`

- Every name also has a line under **Agents**. Rivals build, so none of them has a role that checks: tester, verifier, reviewer or judge. (checked) The judge made none of the versions, and is on a model that none of the rivals has. (checked) This also holds after a switch to another model.
- The choice is **one step**, and its `owner` is one of the rivals. Start the others with that same `step`. A step for each is refused, since two steps cannot own the same files at once. (checked)
- Rivals work at the same time, each in its own worktree, on the same task, with the same finish line. They do not see each other's work.
- Write what the judge scores in the plan, before anyone starts. Give the judge the versions without names or models.
- Keep the best version whole. Then take over the good ideas from the others, one at a time, and test after each.

## Which models

For a challenge, for rivals and for a judge, use models that do not think alike:

1. Different makers first: Claude, Gemini, Codex, as far as quota lasts. The maker is who made the model, not the app that runs it: Claude in Antigravity is still Claude.
2. When only one maker is left, different models of that maker, such as Opus and Sonnet. The same model with another effort is not a second opinion.
3. Never fill a place with the same model twice. Say in the plan that one is missing, and why.

When two of them share a maker, the report says so, because models from one maker tend to miss the same things.

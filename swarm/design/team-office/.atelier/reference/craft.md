# Craft: how to change a board well

Before changing how a board looks, run the design pass in `design.md` beside this file, and read these:
- This canvas: `canvas.md` beside this file (design system, source repos, groups).
- N.O.V.A design patterns, when present: `~/.nova/home/docs/agent/design-patterns/README.md` (motion, gestures,
  components, flows).
- N.O.V.A practices, when present: `~/.nova/home/docs/agent/practices/`, at least `ai-patterns-design.md`, `buttons.md`,
  `colour.md`, `micro-interactions.md` and `corner-radius.md` when the change touches them.

## The user's taste
- Taps over drags. A step that needs a drag also gets a tap target.
- Motion explains what happened (where a sheet came from, what moved where). No motion for decoration.
- Never change parts nobody pointed at. A fix to one element leaves its neighbours, shared styles and other boards alone.
- Copy the real app. Read the repos in `.atelier/meta.json` `sourceRepos` and copy their components, spacing, copy
  and data shapes. Invent nothing nobody asked for; if something is missing, use a plain placeholder and say so.
- Use the canvas's design system tokens (`ds/<namespace>/tokens.css`), not new colours or sizes.

## Variants
- A variant goes beside its base with atelier_board op "variant", labelled B, C, … in a variants group.
- Never overwrite the base. Each variant explores one axis you can name; say what it changes and the tradeoff.

## Check your work
- Click through an interactive board the way the user would with atelier_play; it waits after each step until the
  board is still. Look at it with atelier_shot, which refuses a board that is still moving.
- Read atelier_logs for the board before saying it is done, and fix what it reports.
- A headless shot starts from the board's start state, not where the user clicked to. Say what you did not check live.
- The canvas layout: atelier_shot view: true (fit: true for the whole page) shows the panel as the user sees it, and
  atelier_canvas layoutIssues lists overlapping boards and spread variant groups. Report those; move boards only when asked.
- Report what you changed (file and line) and what you did not check.

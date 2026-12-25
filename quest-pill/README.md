# quest-pill

A small floating pill at the top centre of the chat window that shows the quest (swarm) running for the focused chat.

- **While the quest is built** the bar says which steps are worked on and how many of all steps are done. When something waits
  for you it says that instead, in red, with the button for it: **Answer** opens the chat of the agent that asks (or the
  Quest panel, for a question of the quest), **Resume** ends the pause. Tap the bar for the step list: each side quest with
  its steps, who has which part and since when, and what a step waits for. A side quest you paused while others go on has
  its **Resume** there, at its heading. It is the same list as under PLAN in the Quest
  panel, which makes it and sends it here.
- **While the Council waits for you** it reads **Council: plan awaiting approval**; in the coordinator's chat it has
  **Approve plan**, which runs `herdr-swarm approve <id>`.
- **When the work is in** it says so and offers **Complete quest**, which ends the swarm and removes its data.
- A chat with no quest shows nothing. With an older Quest panel, which sends no step list, it shows the plan's steps and `n/m`.

`mod/step-list.js` is an equal copy of `swarm/mod/step-list.js` (a mod can't load another mod's files); a test fails when
the two differ. Change one and copy it over the other.

Needs the swarm mod (`./install.sh swarm`), which publishes the quest state the pill reads.

```sh
./install.sh quest-pill [--home DIR]
```

This installs `<home>/mods/quest-pill` and adds the floating block
`{"id":"quest-pill","content":{"mod":"quest-pill"},"edge":"top","align":"center"}` to the chat tab block
(`{"tab":"active"}`) of **Herdr + mods** (`herdr-mods-main`) and of every personal layout that has a `panel` /
`panel-body` stack (`install-layout.mjs`). A second run changes nothing; changed layouts are backed up in
`<home>/backups/herdr-mods-<time>/`. Herdr's shipped layouts (`main`, ...) are never written. Any later
`./install.sh <mod>` rebuilds **Herdr + mods** and re-adds the pill.

Remove: `node quest-pill/install-layout.mjs <home> --remove`, then delete `<home>/mods/quest-pill`.

Tests: `node --test quest-pill/test/`.

# quest-pill

A small floating pill at the top centre of the chat window that shows the quest (swarm) running for the focused chat:
title, one progress segment per plan step (narrower when there are many, then one bar in parts by state), and `n/m`. Tap it to open the steps list below. When every step is done it
turns green and offers **Complete quest**, which ends the swarm and removes its data. While the Council waits for the person, the pill reads **Council: plan awaiting approval**; in the coordinator's chat it has **Approve plan**, which runs `herdr-swarm approve <id>`. A chat with no quest shows nothing.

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

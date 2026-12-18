# Guild hall bento cards

Each room is its own standalone Pixel Agents layout (user's Obsidian assets, 16 px tiles, baked dusk light with a per-room ambient). Folder per room: `layout.json` (source, rebuild with `scripts/gen-bento-layouts.mjs`), `render.json` (cols, rows, tile, wallTop, furniture with file/x/y/w/h/zY, blocked, seats, charDepth), `slots.json`, `base.png`, `furn-N.png`, `light.png`, `preview.png` (3x).
Slots are in the room's own tile coordinates. Walls are drawn two tiles high, so the row just above the bottom wall is hidden except in the door gap; the door gap is 2 tiles wide (`door` is its left tile, `enter` is the tile above it).

| room | tiles | art px | seats | standing | BFS from enter |
|---|---|---|---|---|---|
| summons | 8 x 9 | 128 x 144 | 1 | 3 | all reachable |
| archive | 14 x 9 | 224 x 144 | 8 | 0 | all reachable |
| council | 13 x 9 | 208 x 144 | 6 | 0 | all reachable |
| keep | 16 x 10 | 256 x 160 | 1 | 3 | all reachable |
| forge-row | 26 x 11 | 416 x 176 | 4 | 6 | all reachable |
| watch | 12 x 9 | 192 x 144 | 8 | 0 | all reachable |
| pods | 11 x 9 | 176 x 144 | 4 | 0 | all reachable |
| hearth | 12 x 13 | 192 x 208 | 12 | 12 | all reachable |

BFS: walkable tiles (not in `blocked`) flood-filled from `enter`; a seat counts as reached when a neighbouring tile is reached, every other slot when its own tile is reached.

## Slot names
- **summons**: summons-1, stand-1, stand-2, stand-3, door, enter, mailbox
- **archive**: archive-1, archive-2, archive-3, archive-4, archive-5, archive-6, archive-7, archive-8, door, enter
- **council**: council-1, council-2, council-3, council-4, council-5, council-6, door, enter
- **keep**: keep-1, stand-1, stand-2, stand-3, door, enter, parked
- **forge-row**: desk-1, desk-2, desk-3, desk-4, chip-1, chip-2, chip-3, chip-4, chip-5, chip-6, door, enter
- **watch**: watch-1, watch-2, watch-3, watch-4, watch-5, watch-6, watch-7, watch-8, door, enter
- **pods**: pod-1, pod-2, pod-3, pod-4, door, enter
- **hearth**: lounge-1, lounge-2, lounge-3, lounge-4, lounge-5, lounge-6, lounge-7, lounge-8, lounge-9, lounge-10, lounge-11, lounge-12, lounge-13, lounge-14, lounge-15, lounge-16, lounge-17, lounge-18, lounge-19, lounge-20, lounge-21, lounge-22, lounge-23, lounge-24, door, enter

Keep is the Guildmaster's office (dark home office after the user's reference image) with newly drawn sprites in `custom-assets/` (see its README): slatted wall panel with a warm LED strip, walnut desk with an ultrawide clock monitor, black swivel chair, mirror, two posters, shelf with plant and orange lamp. The window, floor plants and rug still come from the Obsidian assets (SUNSET_WINDOW, PLANT, PLANT_2, BASKET, a dark carpet). Custom sprites carry their own zY and blocked tiles in `render.json`; the chair seat is a layout `extraSeats` entry.

Forge-row: `desk-1..4` left to right; the board stacks up to 3 cards and numbers them itself. `chip-1..6` sit just inside the door. Summons and keep standing spots are `stand-N`; hearth standing spots continue the `lounge-N` numbering (13..24). `mailbox` is the floor tile under the wall shelf in summons, `parked` the floor tile under the wall shelf in keep.

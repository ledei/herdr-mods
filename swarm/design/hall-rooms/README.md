# Hall room art

The approved room art for the Quest Hall (Atelier canvas herdr-swarm, approved Dec 21): ForgeRooms (Keep), ForgeCharacters
(six smith rooms), LoungeCouncil (Council, Hearth), ArchiveRooms, WardenLab, QuotaCottage, HallSim (layout and life).
Pure Python (stdlib only); each script writes its PNGs next to itself, 1 art px per pixel.

| script | writes |
|---|---|
| `guild-office.py` | `guild-office.png` (Keep, 256 x 160) |
| `smith-rooms.py` | `smith-1..6.png` (128 x 144, as on the canvas) and `smith-1..6-160.png` (the Hall's 160 px rooms) |
| `f1-front-props.py` | `smith-6-front.png`, `smith-6-front-160.png` (room 6 props in front of the wall car) |
| `council-gothic.py` | `council-gothic.png`, `council-gothic-160.png`, `council-table.png`, `council-chairs.png` (front layers) |
| `pub-lounge-160.py` | `pub-lounge-160.png` (Hearth, 240 x 160) |
| `archive-rooms.py` | `archive-reader*.png`, `archive-reviewer*.png` (144 x 160, back and front) |
| `warden-lab.py` | `warden-lab.png`, `warden-lab-front.png` (144 x 160) |
| `quota-cottage.py` | `quota-cottage*.png` (112 x 128) and `quota-cottage-160.png`, `quota-cottage-front-160.png` |
| `sleep-sprites.py` | `mod/assets/sprites/c<n>-sleep.png` (the sleeper, eyes closed, on its side) |
| `street.py` | `street.png` (cobble streets, no longer drawn by the Hall) |
| `preview.py` | `design/guild-hall-bento/<room>/preview.png` (each room with its grid, blocked tiles and an agent on every slot) |

Every Hall room is 160 art px tall. Shorter art keeps its look: `pixlib.grow` keeps the rows above the front wall
pixel for pixel, moves the front wall down and draws the room's own floor in the new band (its own random seed, so the
canvas renders stay byte for byte the same).

`f1-car-px.png` is pixel art by **pixelyourcar**, used with the artist's permission on condition of credit (see
`mod/CREDITS.md`). `keep-furn-*.png` are the Keep's desk, chair and plants from `design/guild-hall-bento/custom-assets`.

Rebuild: run the scripts, then `node scripts/gen-hall-rooms.mjs && node scripts/export-hall.mts`, then `preview.py`.

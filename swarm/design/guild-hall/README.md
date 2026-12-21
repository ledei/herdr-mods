# Guild hall floorplan

> Superseded (Dec 21): the Hall now draws the approved rooms in `design/hall-rooms/` (generated into `design/guild-hall-bento/` by `scripts/gen-hall-rooms.mjs`). The Summons room is removed; the Keep plays the summon. This folder is kept for history and is not read by the mod.


44 x 28 tiles, 16 art px per tile (704 x 448), lofi dusk, built from the user's Obsidian Pixel Agents assets with the baked dusk light.
Source of truth: `layout.json` (Pixel Agents layout format, `"dusk": true`). Rebuild: `node scripts/gen-guild-layout.mjs`, export with `scripts/export-pa-office.mts` (ASSETS=<plugin assets>, DUSK=1, CHARS=none), then `gen-guild-slots.mjs`.

Files: `base.png`, `furn-N.png` (placement, size and zY per layer, plus the `blocked` tiles and `seats`, are in `render.json`, the same format as `mod/assets/office/layout.json`), `light.png` (alpha-over), `preview.png` (3x), `slots.json`, `shutter-<room>.png`, `glow-<room>.png`, `annex-forge-row2.png`, `annex-forge-row3.png`. All overlays are 704 x 448, transparent.

Walls are drawn two tiles high: a wall tile at row r also covers the row above it. So row 7 (north rooms) and row 11 (south rooms) are visually hidden under the wall faces, and the corridor shows as rows 9..10. Doors are 2-tile gaps in the wall rows 8 (north), 12 (south) and 18 (watch/pods), cols 24 and 34 (side doors).

## Rooms
- summons: rect 0,0,7,8, interior 1,2,6,7, door tile 3,8 (all gaps: 3,8 | 4,8)
- archive: rect 8,0,20,8, interior 8,2,19,7, door tile 13,8 (all gaps: 13,8 | 14,8)
- council: rect 21,0,32,8, interior 21,2,31,7, door tile 25,8 (all gaps: 25,8 | 26,8)
- keep: rect 33,0,43,8, interior 33,2,42,7, door tile 37,8 (all gaps: 37,8 | 38,8)
- forge: rect 0,11,24,27, interior 1,13,23,26, door tile 3,12 (all gaps: 3,12 | 4,12 | 14,12 | 15,12)
- watch: rect 25,11,34,18, interior 25,13,33,17, door tile 28,12 (all gaps: 28,12 | 29,12)
- pods: rect 25,19,34,27, interior 25,19,33,26, door tile 29,18 (all gaps: 29,18 | 30,18)
- hearth: rect 35,11,43,27, interior 35,13,42,26, door tile 41,12 (all gaps: 41,12 | 42,12)
- corridor: rows 9..10, x1..42 (row 11 is a hidden walkable strip). Side doors: forge|watch at 24,14 and 24,15; watch|hearth at 34,14 and 34,15; forge|pods at 24,21 and 24,22; pods|hearth at 34,21 and 34,22.

## Annex overlays (Forge)
Row 1 is y13..17 (chips on y13, desks 1..4), row 2 is y18..21 (desks 5..8), row 3 is y22..26 (desks 9..12), all x1..23.

## Tile map (# blocked, s seat, o standing spot, . walkable)
```
   01234567890123456789012345678901234567890123
 0 ############################################
 1 ############################################
 2 #......#...ss...ss..#....ss.....#..........#
 3 ##.....#.#..#......##..s####s.#.##.........#
 4 #.###..#...##.#.##..#...####....#...###...##
 5 #..s...##..ss...ss..#....ss.....#....s...#.#
 6 ##....##............##..........#.#........#
 7 #......#.##.........#...........#..........#
 8 ###..########..##########..##########..#####
 9 #..........................................#
10 ##........................................##
11 #......####.......####....##...#...######..#
12 ###..#########..############..###########..#
13 #oo...o.o.o.o.....o.o...#ss....ss.#........#
14 #..................................#soooos.#
15 ##....#....#....#.....#..##.##.##..........#
16 #.###..###..###..###....#ss.s..ss.#o..ss..o#
17 ##.s....s....s....s.....#........##........#
18 #.......................#####..####.s.##.s.#
19 #......................##.........#.s.##.s.#
20 #.###..###..###..###....#.........#...ss...#
21 #..s....s....s....s......#s.s..s.s.o......o#
22 #..........................#....#....oooo..#
23 #.......................#.........#.s.##.s.#
24 #.###..###..###..###....#.........#...##...#
25 #..s....s....s....s.....#.....#...###......#
26 #.......................#.........#........#
27 ############################################
```

## Slots (tile col,row and facing)
summons-1 (3,5 u), archive-1 (11,2 d), archive-2 (12,2 d), archive-3 (16,2 d), archive-4 (17,2 d), archive-5 (11,5 u), archive-6 (12,5 u), archive-7 (16,5 u), archive-8 (17,5 u), council-1 (25,2 d), council-2 (26,2 d), council-3 (23,3 r), council-4 (28,3 l), council-5 (25,5 u), council-6 (26,5 u), keep-1 (37,5 u), watch-1 (25,13 d), watch-2 (26,13 d), watch-3 (31,13 d), watch-4 (32,13 d), watch-5 (25,16 u), watch-6 (26,16 u), watch-7 (28,16 u), watch-8 (31,16 u), watch-9 (32,16 u), pod-1 (26,21 d), pod-2 (28,21 d), pod-3 (31,21 d), pod-4 (33,21 d), forge-desk-1 (3,17 u), forge-desk-2 (8,17 u), forge-desk-3 (13,17 u), forge-desk-4 (18,17 u), forge-desk-5 (3,21 u), forge-desk-6 (8,21 u), forge-desk-7 (13,21 u), forge-desk-8 (18,21 u), forge-desk-9 (3,25 u), forge-desk-10 (8,25 u), forge-desk-11 (13,25 u), forge-desk-12 (18,25 u), lounge-1 (36,14 d), lounge-2 (41,14 d), lounge-3 (38,16 d), lounge-4 (39,16 d), lounge-5 (36,18 r), lounge-6 (41,18 l), lounge-7 (36,19 r), lounge-8 (41,19 l), lounge-9 (38,20 u), lounge-10 (39,20 u), lounge-11 (36,23 u), lounge-12 (41,23 u), lounge-13 (37,14 d), lounge-14 (38,14 d), lounge-15 (39,14 d), lounge-16 (40,14 d), lounge-17 (37,22 u), lounge-18 (38,22 u), lounge-19 (39,22 u), lounge-20 (40,22 u), lounge-21 (35,16 r), lounge-22 (35,21 r), lounge-23 (42,16 l), lounge-24 (42,21 l), chip-1 (1,13 d), chip-2 (2,13 d), chip-3 (6,13 d), chip-4 (8,13 d), chip-5 (10,13 d), chip-6 (12,13 d), chip-7 (18,13 d), chip-8 (20,13 d)

## BFS
Every slot above is reachable from the corridor: 73/73.
Counts: summons 1, archive 8, council 6, keep 1, watch 9, pod 4, forge-desk 12, lounge 24, chip 8.

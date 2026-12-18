// Builds design/guild-hall/layout.json (Pixel Agents layout format, 44x28) for the Guild hall board.
// Run: node scripts/gen-guild-layout.mjs   then export with scripts/export-pa-office.mts (see design/guild-hall/README.md).
import fs from "node:fs";
const COLS = 44, ROWS = 28;
const tiles = new Array(COLS * ROWS).fill(7);
const tint = new Array(COLS * ROWS).fill(null);
const carpet = new Array(COLS * ROWS).fill(null);
const WALLC = { h: 18, s: 24, b: -90, c: 10 };
const FLOOR = {
  corridor: { h: 22, s: 30, b: -62, c: -60 },
  summons: { h: 24, s: 36, b: -54, c: -58 },
  archive: { h: 212, s: 34, b: -58, c: -52 },
  council: { h: 268, s: 30, b: -56, c: -54 },
  keep: { h: 26, s: 46, b: -48, c: -56 },
  forge: { h: 20, s: 34, b: -60, c: -62 },
  watch: { h: 170, s: 26, b: -60, c: -54 },
  pods: { h: 236, s: 28, b: -62, c: -52 },
  hearth: { h: 14, s: 52, b: -44, c: -50 },
};
const idx = (c, r) => r * COLS + c;
const rect = (x0, y0, x1, y1, f) => { for (let r = y0; r <= y1; r++) for (let c = x0; c <= x1; c++) f(c, r); };
const wall = (x0, y0, x1, y1) => rect(x0, y0, x1, y1, (c, r) => { tiles[idx(c, r)] = 0; tint[idx(c, r)] = WALLC; });
const floor = (x0, y0, x1, y1, t) => rect(x0, y0, x1, y1, (c, r) => { tiles[idx(c, r)] = 7; tint[idx(c, r)] = FLOOR[t]; });
const rug = (x0, y0, x1, y1, h, s, b, ah) => rect(x0, y0, x1, y1, (c, r) => { carpet[idx(c, r)] = { variant: 0, color: { h, s, b, c: 0, colorize: true }, accentColor: { h: ah ?? h, s: s - 8, b: b + 18, c: 0, colorize: true } }; });

// shell
wall(0, 0, COLS - 1, ROWS - 1);
floor(1, 9, 42, 11, "corridor"); // rows 9..10 are the corridor; row 11 is the wall foot strip, hidden under the south walls' 2-tile-high face
const ROOMS = {
  summons: { x0: 0, y0: 0, x1: 7, y1: 8, fx0: 1, fy0: 2, fx1: 6, fy1: 7, door: [3, 4, 8, 8] },
  archive: { x0: 8, y0: 0, x1: 20, y1: 8, fx0: 8, fy0: 2, fx1: 19, fy1: 7, door: [13, 14, 8, 8] },
  council: { x0: 21, y0: 0, x1: 32, y1: 8, fx0: 21, fy0: 2, fx1: 31, fy1: 7, door: [25, 26, 8, 8] },
  keep: { x0: 33, y0: 0, x1: 43, y1: 8, fx0: 33, fy0: 2, fx1: 42, fy1: 7, door: [37, 38, 8, 8] },
  forge: { x0: 0, y0: 11, x1: 24, y1: 27, fx0: 1, fy0: 13, fx1: 23, fy1: 26, door: [3, 4, 12, 12] },
  watch: { x0: 25, y0: 11, x1: 34, y1: 18, fx0: 25, fy0: 13, fx1: 33, fy1: 17, door: [28, 29, 12, 12] },
  pods: { x0: 25, y0: 19, x1: 34, y1: 27, fx0: 25, fy0: 19, fx1: 33, fy1: 26, door: [29, 30, 18, 18] },
  hearth: { x0: 35, y0: 11, x1: 43, y1: 27, fx0: 35, fy0: 13, fx1: 42, fy1: 26, door: [41, 42, 12, 12] },
};
for (const [k, R] of Object.entries(ROOMS)) floor(R.fx0, R.fy0, R.fx1, R.fy1, k);
// extra doors (x0,x1,y0,y1) cut through walls; floor type follows the room the door belongs to
const cut = (x0, x1, y0, y1, t) => floor(x0, y0, x1, y1, t);
cut(3, 4, 8, 8, "summons"); cut(13, 14, 8, 8, "archive"); cut(25, 26, 8, 8, "council"); cut(37, 38, 8, 8, "keep");
cut(3, 4, 12, 12, "forge"); cut(14, 15, 12, 12, "forge"); cut(28, 29, 12, 12, "watch"); cut(41, 42, 12, 12, "hearth");
cut(24, 24, 14, 15, "forge"); cut(24, 24, 21, 22, "forge"); cut(34, 34, 14, 15, "hearth"); cut(34, 34, 21, 22, "hearth");
cut(29, 30, 18, 18, "pods");
// north-room dividers (cols 7, 20, 32) and the 2-thick walls below the north rooms are the default wall fill

const F = [];
let n = 0;
const add = (type, col, row) => F.push({ uid: `g${++n}`, type, col, row });

// Summons
add("DESK_FRONT", 2, 3); add("PC_FRONT_OFF", 3, 3); add("DESK_LAMP", 4, 3); add("WOODEN_CHAIR_BACK", 3, 4);
add("PLANT", 6, 5); add("FLOOR_LAMP", 1, 2); add("WALL_SHELF", 1, 0); add("CLOCK", 4, 0); add("SMALL_PAINTING_2", 6, 0); add("BASKET", 1, 6);
// Archive
for (const x of [8, 10, 12, 14, 16, 18]) add("DOUBLE_BOOKSHELF", x, 0);
for (const x of [11, 16]) { add("SMALL_TABLE_FRONT", x, 3); add("ARMCHAIR_FRONT", x, 2); add("ARMCHAIR_FRONT", x + 1, 2); add("ARMCHAIR_BACK", x, 5); add("ARMCHAIR_BACK", x + 1, 5); }
add("GLOBE", 9, 2); add("LECTERN", 19, 2); add("FLOOR_LAMP", 8, 4); add("FLOOR_LAMP", 14, 3); add("FLOWER_VASE", 12, 3);
// Council
add("CONFERENCE_TABLE", 24, 3);
add("ARMCHAIR_FRONT", 25, 2); add("ARMCHAIR_FRONT", 26, 2); add("ARMCHAIR_BACK", 25, 5); add("ARMCHAIR_BACK", 26, 5);
add("ARMCHAIR_SIDE", 23, 3); add("ARMCHAIR_SIDE:left", 28, 3);
add("WHITEBOARD", 22, 0); add("FRESCO", 26, 0); add("FLOOR_LAMP", 30, 2); add("PLANT_2", 21, 5); add("TEA_SET", 25, 3);
// Keep
add("DESK_FRONT", 36, 3); add("PC_FRONT_OFF", 37, 3); add("DESK_LAMP", 38, 3); add("WOODEN_CHAIR_BACK", 37, 4);
add("GRAPH_BOARD", 35, 0); add("WALL_SHELF", 40, 0); add("FLOOR_LAMP", 33, 2); add("FLOOR_LAMP", 42, 3); add("PLANT", 34, 5); add("BASKET", 41, 5);
// Forge: 4 columns x 3 rows
const DESK_C = [2, 7, 12, 17], DESK_R = [15, 19, 23];
for (const r of DESK_R) for (const c of DESK_C) { add("DESK_FRONT", c, r); add("PC_FRONT_OFF", c + 1, r); add("DESK_LAMP", c + 2, r); add("WOODEN_CHAIR_BACK", c + 1, r + 1); }
for (const x of [6, 11, 16, 22]) add("FLOOR_LAMP", x, 14);
add("SUNSET_WINDOW", 7, 11); add("SUNSET_WINDOW", 18, 11); add("PLANT_2", 1, 14); add("CACTUS", 23, 18); add("BIN", 1, 17);
// Watch
add("WHITEBOARD", 26, 11); add("CLOCK", 31, 11);
add("SMALL_TABLE_FRONT", 25, 14); add("ARMCHAIR_FRONT", 25, 13); add("ARMCHAIR_FRONT", 26, 13); add("ARMCHAIR_BACK", 25, 16); add("ARMCHAIR_BACK", 26, 16);
add("SMALL_TABLE_FRONT", 31, 14); add("ARMCHAIR_FRONT", 31, 13); add("ARMCHAIR_FRONT", 32, 13); add("ARMCHAIR_BACK", 31, 16); add("ARMCHAIR_BACK", 32, 16);
add("SMALL_TABLE_FRONT", 28, 14); add("ARMCHAIR_BACK", 28, 16);
add("LAPTOP_FRONT_OFF", 28, 14); add("DESK_LAMP", 26, 14); add("DESK_LAMP", 32, 14);
// Pods
for (const x of [26, 28, 31, 33]) add("ARMCHAIR_FRONT", x, 21);
add("FLOOR_LAMP", 25, 20); add("BASKET", 27, 22); add("BASKET", 32, 22); add("PLANT", 30, 24); add("SMALL_PAINTING", 33, 17);
// Hearth
add("SUNSET_WINDOW", 35, 11); add("WALL_SHELF", 39, 11);
add("COFFEE_TABLE", 38, 18); add("TEA_SET", 38, 18);
add("SOFA_FRONT", 38, 16); add("SOFA_BACK", 38, 20); add("SOFA_SIDE", 36, 18); add("SOFA_SIDE:left", 41, 18);
add("ARMCHAIR_FRONT", 36, 14); add("ARMCHAIR_FRONT", 41, 14); add("ARMCHAIR_BACK", 36, 23); add("ARMCHAIR_BACK", 41, 23);
add("SMALL_TABLE_FRONT", 38, 23); add("RECORD_PLAYER", 38, 23);
add("FLOOR_LAMP", 35, 13); add("FLOOR_LAMP", 42, 15); add("LARGE_PLANT", 35, 23); add("FLOWER_VASE", 39, 23);
// Corridor decor
add("PLANT", 1, 9); add("PLANT_2", 42, 9); add("LARGE_PAINTING", 9, 7);

// floors: rugs
rug(9, 2, 18, 6, 214, 38, -44, 204);
rug(22, 2, 30, 6, 270, 34, -44, 262);
rug(34, 2, 41, 6, 28, 44, -46, 20);
rug(2, 4, 5, 6, 24, 30, -50);
rug(36, 15, 41, 22, 2, 48, -40, 8);
for (const [x, h] of [[26, 352], [28, 30], [31, 200], [33, 150]]) rug(x, 21, x, 22, h, 36, -42);

const layout = {
  version: 1, cols: COLS, rows: ROWS, layoutRevision: 1, dusk: true,
  tiles, tileColors: tint.map((t) => t ?? WALLC), carpetTiles: carpet,
  furniture: F,
  seatNames: {},
  unblock: [[4, 3], [38, 3], [26, 14], [32, 14], [28, 14]],
};
// unblock: desk-top lamps and the bench laptop sit on desk tiles agents never walk
for (const r of DESK_R) for (const c of DESK_C) layout.unblock.push([c + 2, r]);
const out = new URL("../design/guild-hall/layout.json", import.meta.url);
fs.mkdirSync(new URL("../design/guild-hall/", import.meta.url), { recursive: true });
fs.writeFileSync(out, JSON.stringify(layout));
fs.writeFileSync(new URL("../design/guild-hall/rooms.json", import.meta.url), JSON.stringify({ ROOMS, DESK_C, DESK_R }));
console.log("layout written", F.length, "furniture");

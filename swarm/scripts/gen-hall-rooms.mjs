// Guild hall rooms from the approved room art (design/hall-rooms, Atelier canvas herdr-swarm, approved Dec 21).
// Writes design/guild-hall-bento/<room>/{render.json, slots.json, *.png} and its README; then run export-hall.mts.
//   node swarm/design/hall-rooms/*.py first when the art changed (python3, stdlib only), then:
//   node swarm/scripts/gen-hall-rooms.mjs && node swarm/scripts/export-hall.mts
// Every room is 160 art px tall. Each room has its own 16 px tile grid starting at (ox, oy) in art px, chosen so the
// approved chair and door spots sit on tile centres. Footprints are rectangles in art px: a tile is blocked when a
// footprint covers 40% of it. Spots are art px (the feet of a standing agent, the tile centre of a seated one); a spot
// off the grid keeps the nearest tile and a small draw nudge. Layers are [file, x, y, w, h, zY]: drawn in zY order with
// the agents (an agent sorts at its tile centre + 8.5; a seated sprite is drawn 6 px lower than a standing one, as in
// Pixel Agents and HallSim), so a layer with zY just past a chair's bottom covers whoever sits there.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const art = path.join(root, "design", "hall-rooms");
const out = path.join(root, "design", "guild-hall-bento");
const TILE = 16;
const H = 160;
const DESK = ["keep-furn-9.png", 64, 44];
const CHAIR = ["keep-furn-10.png", 24, 31];

const smith = (n, extra = {}) => ({
  title: "Forge", base: `smith-${n}-160.png`, w: 128, ox: 8, oy: 10,
  // Same desk and chair as the Keep, at (32, 38): the chair's bottom is y 98.
  layers: [[DESK[0], 32, 38, DESK[1], DESK[2], 82], [CHAIR[0], 52, 67, CHAIR[1], CHAIR[2], 99], ...(extra.layers || [])],
  walls: [[0, 0, 128, 62], [0, 0, 6, H], [122, 0, 6, H], [32, 62, 64, 20], ...(extra.walls || [])],
  spots: { "desk-1": [64, 82, "u", "seat"] },
  door: [64, 146], enter: [64, 130],
  life: { screen: [39, 41, 50, 9, "#14110a"], glow: [74, 48, 30, 24, "#ffb84a"] },
});

export const ROOMS = {
  keep: {
    title: "Keep", base: "guild-office.png", w: 256, ox: 8, oy: 14,
    layers: [["keep-furn-0.png", 4, 104, 16, 32, 137], ["keep-furn-2.png", 236, 104, 16, 32, 137],
      [DESK[0], 96, 74, DESK[1], DESK[2], 118], [CHAIR[0], 116, 103, CHAIR[1], CHAIR[2], 135]],
    // Wall, the floor behind the desk (whoever stands there has their name over the screen), sofa corner, plants by the
    // window, desk, bar stools, floor plants.
    walls: [[0, 0, 256, 66], [72, 62, 112, 16], [0, 66, 46, 34], [56, 62, 20, 18], [184, 62, 18, 18], [96, 74, 64, 44], [212, 70, 44, 32], [0, 104, 24, 34], [232, 104, 24, 34]],
    spots: { "keep-1": [128, 118, "u", "seat"], "stand-1": [80, 102, "r", "stand"], "stand-2": [176, 102, "l", "stand"], "stand-3": [160, 134, "l", "stand"] },
    door: [104, 150], enter: [104, 134],
    // Monitor screen over the desk art, desk lamp glow, the summon ring around the chair.
    life: { screen: [103, 77, 50, 9, "#081620"], glow: [138, 84, 30, 24, "#ffb84a"], ring: [128, 104] },
  },
  "smith-1": smith(1, { walls: [[6, 64, 20, 28], [100, 72, 22, 22], [8, 96, 18, 16], [106, 96, 16, 34]] }),
  "smith-2": smith(2, { walls: [[8, 98, 18, 34], [102, 84, 20, 22]] }),
  "smith-3": smith(3, { walls: [[6, 46, 20, 50], [108, 98, 16, 32]] }),
  "smith-4": smith(4, { walls: [[6, 60, 22, 46], [106, 96, 16, 34]] }),
  "smith-5": smith(5, { walls: [[6, 62, 40, 42], [98, 0, 26, 98]] }),
  // Room 6, the F1 fan's study: the wall car is pixel art by pixelyourcar, used with permission (credit in the README).
  "smith-6": smith(6, {
    layers: [["f1-car-px.png", 15, 4.667, 101, 42, 0.1], ["smith-6-front-160.png", 0, 0, 128, 160, 0.2]],
    walls: [[106, 96, 16, 34]],
  }),
  "study-reader": {
    title: "Archive", base: "archive-reader.png", w: 144, ox: 0, oy: 2,
    layers: [["archive-reader-front.png", 0, 0, 144, 160, 115]],
    walls: [[0, 0, 144, 82], [26, 98, 106, 32], [104, 128, 24, 20]],
    spots: { "study-1": [72, 106, "d", "seat"] },
    door: [72, 138], enter: [88, 138],
    life: { glow: [60, 14, 24, 20, "#ffd98a"] },
  },
  "study-reviewer": {
    title: "Archive", base: "archive-reviewer.png", w: 144, ox: 0, oy: 2,
    layers: [["archive-reviewer-front.png", 0, 0, 144, 160, 115]],
    walls: [[0, 0, 144, 82], [26, 98, 106, 32], [8, 128, 34, 20]],
    spots: { "study-1": [72, 106, "d", "seat"] },
    door: [72, 138], enter: [88, 138],
    life: { glow: [60, 14, 24, 20, "#ffd98a"] },
  },
  lab: {
    title: "Warden lab", base: "warden-lab.png", w: 144, ox: 0, oy: 14,
    layers: [["warden-lab-front.png", 0, 0, 144, 160, 111]],
    walls: [[0, 0, 144, 78], [0, 78, 34, 46], [110, 78, 34, 46], [60, 104, 52, 34]],
    spots: { "lab-1": [72, 102, "d", "seat"] },
    door: [72, 150], enter: [88, 150],
    life: { scan: [20, 30, 20, 2, 84] },
  },
  cottage: {
    title: "Cottage", base: "quota-cottage-160.png", w: 112, ox: 0, oy: 2,
    layers: [["quota-cottage-front-160.png", 0, 0, 112, 160, 95]],
    walls: [[0, 0, 112, 60], [0, 44, 60, 48], [86, 26, 26, 38], [90, 80, 22, 16]],
    spots: { "bed-1": [40, 106, "l", "bed"] },
    door: [72, 138], enter: [72, 122],
    // The sleeper lies in the bed (its sprite turned on its side) under the duvet, z's drift up from the pillow.
    life: { sleep: [7, 52], zz: [30, 48] },
  },
  council: {
    title: "Council", base: "council-gothic-160.png", w: 208, ox: 0, oy: 6,
    layers: [["council-table.png", 0, 0, 208, 160, 107], ["council-chairs.png", 0, 0, 208, 160, 123]],
    walls: [[0, 0, 208, 58], [42, 74, 124, 32], [64, 100, 16, 22], [96, 100, 16, 22], [128, 100, 16, 22], [12, 92, 26, 34], [170, 92, 26, 34]],
    spots: {
      "council-1": [72, 78, "d", "seat"], "council-2": [104, 78, "d", "seat"], "council-3": [136, 78, "d", "seat"],
      "council-4": [72, 110, "u", "seat"], "council-5": [104, 110, "u", "seat"], "council-6": [136, 110, "u", "seat"],
      "stand-1": [40, 70, "r", "stand"], "stand-2": [168, 70, "l", "stand"], "stand-3": [56, 134, "u", "stand"], "stand-4": [152, 134, "u", "stand"],
      "stand-5": [12, 94, "r", "stand"], "stand-6": [196, 94, "l", "stand"],
    },
    door: [104, 142], enter: [104, 126],
    life: { candles: [[104, 44], [72, 80], [136, 80], [38, 98], [170, 98]], mist: [[28, 20, 24, 30], [92, 20, 24, 30], [156, 20, 24, 30]] },
  },
  hearth: {
    title: "Hearth", base: "pub-lounge-160.png", w: 240, ox: 8, oy: 14, doorX: 120,
    layers: [],
    walls: [[0, 0, 240, 64], [0, 0, 30, 150], [228, 0, 12, 150], [28, 70, 20, 22], [28, 110, 20, 22], [192, 78, 20, 22], [192, 114, 20, 22], [110, 106, 20, 18]],
    spots: {
      // Bar stools (approved art), facing the bar.
      "lounge-1": [66, 78, "u", "seat"], "lounge-2": [84, 78, "u", "seat"], "lounge-3": [102, 78, "u", "seat"], "lounge-4": [120, 78, "u", "seat"],
      "lounge-5": [138, 78, "u", "seat"], "lounge-6": [156, 78, "u", "seat"], "lounge-7": [174, 78, "u", "seat"],
      // Table stools.
      "lounge-8": [104, 116, "r", "seat"], "lounge-9": [136, 116, "l", "seat"], "lounge-10": [52, 80, "l", "seat"], "lounge-11": [52, 120, "l", "seat"],
      "lounge-12": [188, 88, "r", "seat"],
      // The approved hang spots (HallSim, Dec 21).
      "lounge-13": [64, 150, "r", "stand"], "lounge-14": [176, 150, "l", "stand"], "lounge-15": [90, 148, "u", "stand"],
      "lounge-16": [80, 100, "d", "stand"], "lounge-17": [160, 100, "d", "stand"],
    },
    door: [112, 150], enter: [128, 134],
    life: { lamps: [[84, 32], [120, 28], [156, 32]] },
  },
};

const tileOf = (R, x, y) => {
  const col = Math.round((x - R.ox - TILE / 2) / TILE), row = Math.round((y - R.oy - TILE / 2) / TILE);
  return { col, row, dx: x - (R.ox + col * TILE + TILE / 2), dy: y - (R.oy + row * TILE + TILE / 2) };
};

export function buildRoom(name, R) {
  const cols = Math.floor((R.w - R.ox) / TILE), rows = Math.floor((H - R.oy) / TILE);
  const blocked = [];
  const covered = (c, r) => {
    const x0 = R.ox + c * TILE, y0 = R.oy + r * TILE;
    return R.walls.some(([x, y, w, h]) => {
      const ix = Math.max(0, Math.min(x + w, x0 + TILE) - Math.max(x, x0)), iy = Math.max(0, Math.min(y + h, y0 + TILE) - Math.max(y, y0));
      return ix * iy >= 0.4 * TILE * TILE;
    });
  };
  const slots = {};
  const put = (slot, [x, y, facing, kind]) => {
    const t = tileOf(R, x, y);
    if (t.col < 0 || t.row < 0 || t.col >= cols || t.row >= rows) throw new Error(`${name}: ${slot} at ${x},${y} is off the grid`);
    slots[slot] = { tile: [t.col, t.row], facing, kind, ...(t.dx || t.dy ? { nudge: [t.dx, t.dy] } : {}) };
  };
  for (const [slot, s] of Object.entries(R.spots)) put(slot, s);
  put("door", [...R.door, "d", "door"]);
  put("enter", [...R.enter, "u", "enter"]);
  const seatTiles = new Set(Object.values(slots).filter((s) => s.kind === "seat" || s.kind === "bed").map((s) => s.tile.join(",")));
  const freeTiles = new Set(Object.values(slots).filter((s) => s.kind !== "seat" && s.kind !== "bed").map((s) => s.tile.join(",")));
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const k = `${c},${r}`;
    if (seatTiles.has(k) || (!freeTiles.has(k) && covered(c, r))) blocked.push([c, r]);
  }
  const render = {
    cols, rows, tile: TILE, ox: R.ox, oy: R.oy, doorX: R.doorX ?? R.ox + slots.door.tile[0] * TILE + TILE / 2,
    w: R.w, h: H, title: R.title, base: "base.png", life: R.life || {},
    furniture: R.layers.map(([file, x, y, w, h, zY]) => ({ file, x, y, w, h, zY })),
    blocked,
  };
  return { render, slots, files: [[R.base, "base.png"], ...R.layers.map(([f]) => [f, f])] };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // Rooms of the old Pixel Agents bento (and the Summons, removed Dec 21) are gone: start from an empty folder.
  for (const d of fs.readdirSync(out)) {
    if (fs.existsSync(path.join(out, d, "render.json"))) fs.rmSync(path.join(out, d), { recursive: true, force: true });
  }
  const lines = [];
  for (const [name, R] of Object.entries(ROOMS)) {
    const { render, slots, files } = buildRoom(name, R);
    const dir = path.join(out, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [from, to] of files) fs.copyFileSync(path.join(art, from), path.join(dir, to));
    fs.writeFileSync(path.join(dir, "render.json"), JSON.stringify(render));
    fs.writeFileSync(path.join(dir, "slots.json"), JSON.stringify({ room: name, slots }));
    lines.push(`| ${name} | ${render.w} x ${H} | ${render.cols} x ${render.rows} at (${R.ox}, ${R.oy}) | ${Object.keys(slots).join(", ")} |`);
    console.log(`${name}: ${render.cols}x${render.rows} tiles, ${render.blocked.length} blocked, ${Object.keys(slots).length} slots`);
  }
  fs.writeFileSync(path.join(out, "README.md"), `# Guild hall rooms

Generated by \`scripts/gen-hall-rooms.mjs\` from the approved room art in \`design/hall-rooms/\` (Atelier canvas
herdr-swarm: ForgeRooms, ForgeCharacters, LoungeCouncil, ArchiveRooms, WardenLab, QuotaCottage, HallSim; approved Dec 21).
Do not edit these folders by hand: change the art scripts or the room specs, regenerate, then run \`scripts/export-hall.mts\`.

Every room is 160 art px tall; its 16 px tile grid starts at (ox, oy) so the approved chair and door spots sit on tile
centres. \`render.json\`: cols, rows, ox, oy, doorX (where the door meets the street), the base and its layers
(file, x, y, w, h, zY), blocked tiles and the room life spots. \`slots.json\`: tile, facing, kind and an optional draw
nudge in art px.

| room | art px | grid | slots |
|---|---|---|---|
${lines.join("\n")}

Forge room 6 (the F1 study): the wall car is pixel art by pixelyourcar, used with the artist's permission.
`);
}

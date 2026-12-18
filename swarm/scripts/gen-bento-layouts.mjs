// Guild hall bento: one standalone Pixel Agents layout per room card.
// Usage: node scripts/gen-bento-layouts.mjs <out-dir>   (writes <room>.layout.json and <room>.spec.json)
// Then export each with scripts/export-pa-office.mts and run gen-bento-slots.mjs (see design/guild-hall-bento/README.md).
import fs from "node:fs";
const outDir = process.argv[2] ?? "/tmp/bento-src";
fs.mkdirSync(outDir, { recursive: true });
// Wall and floor colours come from the user's Obsidian layout (walls h28 s22 b-84 c-55, floors h30 s42 b2 c-55).
const WALLC = { h: 28, s: 22, b: -84, c: -55 };
const FLOOR = {
  summons: { h: 30, s: 40, b: 0, c: -55 }, archive: { h: 212, s: 30, b: -6, c: -52 }, council: { h: 268, s: 28, b: -6, c: -52 },
  keep: { h: 24, s: 14, b: -62, c: -40 }, forge: { h: 30, s: 42, b: 2, c: -55 }, watch: { h: 172, s: 24, b: -6, c: -52 },
  pods: { h: 236, s: 26, b: -8, c: -50 }, hearth: { h: 16, s: 52, b: 6, c: -52 },
};
// ambient per room (the plugin default is [0.42, 0.36, 0.52]); tuned so each card has its mood
const AMBIENT = {
  summons: [0.44, 0.37, 0.50], archive: [0.34, 0.40, 0.62], council: [0.44, 0.30, 0.62], keep: [0.44, 0.35, 0.40],
  forge: [0.46, 0.36, 0.48], watch: [0.34, 0.46, 0.52], pods: [0.34, 0.32, 0.62], hearth: [0.58, 0.40, 0.38],
};
const CARPET_ACC = (h, s, b) => ({ variant: 0, color: { h, s, b, c: 0, colorize: true }, accentColor: { h: h + 20, s: s + 6, b: b + 68, c: 0, colorize: true } });

function room(name, cols, rows, build) {
  const wc = name === "keep" ? { h: 24, s: 10, b: -96, c: -40 } : WALLC; // keep: charcoal wall
  const tiles = new Array(cols * rows).fill(0), tint = new Array(cols * rows).fill(wc), carpet = new Array(cols * rows).fill(null);
  const idx = (c, r) => r * cols + c;
  for (let r = 2; r <= rows - 2; r++) for (let c = 1; c <= cols - 2; c++) { tiles[idx(c, r)] = 7; tint[idx(c, r)] = FLOOR[name === "forge-row" ? "forge" : name]; }
  const F = []; let n = 0;
  const add = (type, col, row) => { F.push({ uid: `${name}${++n}`, type, col, row }); return F[F.length - 1]; };
  const rug = (x0, y0, x1, y1, color) => { for (let r = y0; r <= y1; r++) for (let c = x0; c <= x1; c++) carpet[idx(c, r)] = color; };
  const spec = { stands: [], door: null, extra: [] };
  const door = (x) => { spec.door = [x, rows - 1]; spec.enter = [x, rows - 2]; for (const dx of [0, 1]) { tiles[idx(x + dx, rows - 1)] = 7; tint[idx(x + dx, rows - 1)] = FLOOR[name === "forge-row" ? "forge" : name]; } };
  const stand = (c, r, d = "d") => spec.stands.push([c, r, d]);
  build({ add, rug, door, stand, spec, cols, rows });
  const furniture = F;
  fs.writeFileSync(`${outDir}/${name}.layout.json`, JSON.stringify({ version: 1, cols, rows, layoutRevision: 1, dusk: true, ambient: AMBIENT[name === "forge-row" ? "forge" : name], tiles, tileColors: tint, carpetTiles: carpet, furniture, unblock: spec.unblock ?? [], ...(spec.custom ? { custom: spec.custom } : {}), ...(spec.extraSeats ? { extraSeats: spec.extraSeats } : {}), ...(spec.extraLights ? { extraLights: spec.extraLights } : {}) }));
  fs.writeFileSync(`${outDir}/${name}.spec.json`, JSON.stringify({ name, cols, rows, ...spec }));
}

room("summons", 8, 9, (b) => {
  b.add("DESK_FRONT", 2, 3); b.add("PC_FRONT_OFF", 3, 3); b.add("DESK_LAMP", 4, 3); b.add("WOODEN_CHAIR_BACK", 3, 4);
  b.add("WALL_SHELF", 1, 0); b.add("CLOCK", 4, 0); b.add("SMALL_PAINTING_2", 6, 0);
  b.add("PLANT", 6, 5); b.add("FLOOR_LAMP", 6, 2); b.add("BASKET", 1, 6);
  b.rug(2, 5, 5, 6, CARPET_ACC(24, 40, -40));
  b.door(3); b.stand(2, 6); b.stand(4, 6); b.stand(5, 4);
  b.spec.mailbox = [1, 2]; b.spec.unblock = [[4, 3]];
});
room("archive", 14, 9, (b) => {
  for (const x of [1, 3, 5, 7, 9, 11]) b.add("DOUBLE_BOOKSHELF", x, 0);
  for (const x of [3, 8]) { b.add("SMALL_TABLE_FRONT", x, 3); b.add("ARMCHAIR_FRONT", x, 2); b.add("ARMCHAIR_FRONT", x + 1, 2); b.add("ARMCHAIR_BACK", x, 5); b.add("ARMCHAIR_BACK", x + 1, 5); }
  b.add("GLOBE", 1, 2); b.add("LECTERN", 12, 2); b.add("FLOOR_LAMP", 6, 2); b.add("FLOOR_LAMP", 12, 5); b.add("FLOWER_VASE", 4, 3); b.add("TEA_SET", 9, 4);
  b.rug(2, 2, 11, 6, CARPET_ACC(214, 40, -40));
  b.door(6);
});
room("council", 13, 9, (b) => {
  b.add("CONFERENCE_TABLE", 4, 3);
  b.add("ARMCHAIR_FRONT", 5, 2); b.add("ARMCHAIR_FRONT", 6, 2); b.add("ARMCHAIR_BACK", 5, 5); b.add("ARMCHAIR_BACK", 6, 5);
  b.add("ARMCHAIR_SIDE", 3, 3); b.add("ARMCHAIR_SIDE:left", 8, 3);
  b.add("WHITEBOARD", 1, 0); b.add("FRESCO", 6, 0); b.add("FLOOR_LAMP", 10, 2); b.add("PLANT_2", 1, 5); b.add("TEA_SET", 5, 3); b.add("BASKET", 11, 5);
  b.rug(2, 2, 10, 6, CARPET_ACC(270, 36, -40));
  b.door(6);
});
room("keep", 16, 10, (b) => {
  // Guildmaster's office after the user's reference: slatted wall with an LED strip, walnut desk with an ultrawide monitor,
  // black swivel chair, charcoal rug. The slats, desk, chair, mirror, posters and shelf are hand-drawn (custom-assets/).
  const A = (f) => new URL(`../design/guild-hall-bento/custom-assets/${f}.png`, import.meta.url).pathname;
  b.add("SUNSET_WINDOW", 1, 0); b.add("PLANT_2", 1, 5); b.add("PLANT", 14, 2); b.add("PLANT", 14, 5); b.add("BASKET", 13, 7);
  b.rug(4, 3, 12, 7, { variant: 0, color: { h: 220, s: 5, b: -40, c: 0, colorize: true }, accentColor: { h: 220, s: 6, b: -24, c: 0, colorize: true } });
  b.door(6); b.stand(5, 5); b.stand(11, 5); b.stand(10, 6);
  b.spec.parked = [13, 2];
  const png = (f, x, y, w, h, zY, blocked) => ({ kind: "png", file: A(f), x, y, w, h, zY, ...(blocked ? { blocked } : {}) });
  const deskBlocked = []; for (const c of [6, 7, 8, 9, 10]) for (const r of [3, 4]) deskBlocked.push([c, r]);
  b.spec.custom = [
    png("slat-panel", 88, 0, 96, 32, 0.1), png("shelf", 92, 14, 44, 16, 0.2), png("mirror", 150, 10, 16, 16, 0.2),
    png("poster-a", 190, 6, 16, 24, 0.2), png("poster-b", 210, 6, 16, 24, 0.2),
    png("desk", 104, 36, 64, 44, 80, deskBlocked), png("chair", 124, 65, 24, 31, 97, [[8, 5]]),
  ];
  b.spec.extraSeats = [{ col: 8, row: 5, dir: "u" }];
  const W = [1, 0.62, 0.3];
  b.spec.extraLights = [
    { x: 6, y: 0.7, radius: 2.4, intensity: 0.5, color: W, sx: 1.4, sy: 0.7 }, { x: 8.5, y: 0.7, radius: 2.4, intensity: 0.5, color: W, sx: 1.4, sy: 0.7 }, { x: 11, y: 0.7, radius: 2.4, intensity: 0.5, color: W, sx: 1.4, sy: 0.7 },
    { x: 6.35, y: 1.3, radius: 1.8, intensity: 0.85, color: [1, 0.55, 0.2] }, { x: 10, y: 3.6, radius: 2.1, intensity: 0.9, color: [1, 0.6, 0.25] },
    { x: 8.5, y: 2.8, radius: 2.4, intensity: 0.55, color: [0.4, 0.85, 1], sx: 1.5, sy: 0.9 },
  ];
});
room("forge-row", 26, 11, (b) => {
  // the user's cubicle pod (Obsidian layout): BOOTH 3x3, PC_FRONT_OFF at (+1,+1), DESK_LAMP at (+2,+2), CUSHIONED_CHAIR_BACK at (+1,+3), chair hue shift h-125 s-5 b-4
  const X = [4, 9, 14, 19];
  X.forEach((x) => {
    b.add("BOOTH", x, 3); b.add("PC_FRONT_OFF", x + 1, 4); b.add("DESK_LAMP", x + 2, 5);
    const ch = b.add("CUSHIONED_CHAIR_BACK", x + 1, 6); ch.color = { h: -125, s: -5, b: -4, c: 0 };
  });
  for (const x of [7, 12, 17]) b.rug(x, 2, x + 1, 8, { variant: 0, color: { h: 14, s: 48, b: 6, c: 0, colorize: true }, accentColor: { h: 38, s: 55, b: 74, c: 0, colorize: true } });
  b.add("FLOOR_LAMP", 8, 5); b.add("FLOOR_LAMP", 18, 5); b.add("PLANT_2", 22, 6); b.add("BASKET", 1, 8); b.add("PLANT", 2, 2); b.add("FLOOR_LAMP", 23, 3);
  b.add("SUNSET_WINDOW", 9, 0); b.add("SUNSET_WINDOW", 15, 0); b.add("BOTANICAL_FERN", 4, 0); b.add("BOTANICAL_PRINT", 21, 0);
  b.door(12);
  [9, 10, 11, 14, 15, 16].forEach((x) => b.stand(x, 8, "d"));
  b.spec.unblock = [[6, 5], [11, 5], [16, 5], [21, 5]];
});
room("watch", 12, 9, (b) => {
  b.add("WHITEBOARD", 1, 0); b.add("CLOCK", 6, 0); b.add("GRAPH_BOARD", 8, 0);
  for (const x of [1, 5]) { b.add("SMALL_TABLE_FRONT", x, 3); b.add("ARMCHAIR_FRONT", x, 2); b.add("ARMCHAIR_FRONT", x + 1, 2); b.add("ARMCHAIR_BACK", x, 5); b.add("ARMCHAIR_BACK", x + 1, 5); b.add("DESK_LAMP", x, 3); }
  b.add("SMALL_TABLE_FRONT", 9, 3); b.add("LAPTOP_FRONT_OFF", 9, 3); b.add("DESK_LAMP", 10, 3);
  b.add("FLOOR_LAMP", 8, 2); b.add("PLANT", 10, 5);
  b.rug(1, 2, 10, 6, CARPET_ACC(172, 30, -42));
  b.door(5);
  b.spec.unblock = [[1, 3], [5, 3], [9, 3], [10, 3]];
});
room("pods", 11, 9, (b) => {
  b.add("SUNSET_WINDOW", 3, 0);
  [2, 4, 6, 8].forEach((x, i) => { b.add("ARMCHAIR_FRONT", x, 3); b.rug(x, 3, x, 4, CARPET_ACC([352, 30, 200, 150][i], 40, -42)); });
  b.add("FLOOR_LAMP", 1, 2); b.add("BASKET", 3, 6); b.add("BASKET", 7, 6); b.add("PLANT", 9, 5); b.add("SMALL_PAINTING", 9, 0);
  b.door(5);
});
room("hearth", 12, 13, (b) => {
  b.add("SUNSET_WINDOW", 1, 0); b.add("WALL_SHELF", 6, 0); b.add("CLOCK", 9, 0);
  b.add("COFFEE_TABLE", 5, 6); b.add("TEA_SET", 5, 6);
  b.add("SOFA_FRONT", 5, 4); b.add("SOFA_BACK", 5, 8); b.add("SOFA_SIDE", 3, 6); b.add("SOFA_SIDE:left", 7, 6);
  b.add("ARMCHAIR_FRONT", 2, 2); b.add("ARMCHAIR_FRONT", 9, 2); b.add("ARMCHAIR_BACK", 2, 9); b.add("ARMCHAIR_BACK", 9, 9);
  b.add("SMALL_TABLE_FRONT", 9, 4); b.add("RECORD_PLAYER", 9, 4);
  b.add("FLOOR_LAMP", 1, 5); b.add("FLOOR_LAMP", 10, 8); b.add("PLANT", 1, 9); b.add("FLOWER_VASE", 10, 4);
  b.rug(2, 3, 9, 9, CARPET_ACC(2, 52, -38));
  b.door(5);
  [[4, 3], [5, 3], [6, 3], [7, 3], [4, 10], [5, 10], [6, 10], [7, 10], [2, 5], [2, 7], [10, 6], [10, 7]].forEach(([c, r], i) => b.stand(c, r, i < 4 ? "d" : i < 8 ? "u" : c < 5 ? "r" : "l"));
});
console.log("layouts written to", outDir);

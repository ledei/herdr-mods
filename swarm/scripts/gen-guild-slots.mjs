// Guild hall: slots.json, overlay PNGs and README.md from the exporter output.
// Superseded (Dec 21) by gen-hall-rooms.mjs: this builds the old single-room design/guild-hall, which the mod no longer reads
// (it still has the Summons room, removed from the Hall). Usage (from a dir that has pngjs, e.g. /tmp/pa-export): node gen-guild-slots.mjs <exported-dir> <design/guild-hall dir>
import fs from "node:fs";
import { PNG } from "pngjs";
const [, , expDir, outDir] = process.argv;
const L = JSON.parse(fs.readFileSync(`${expDir}/layout.json`, "utf8"));
const { ROOMS, DESK_C, DESK_R } = JSON.parse(fs.readFileSync(`${outDir}/rooms.json`, "utf8"));
const T = 16, W = L.cols * T, H = L.rows * T;
const blocked = new Set(L.blocked.map((b) => b.join(",")));
const inRect = (c, r, R) => c >= R.x0 && c <= R.x1 && r >= R.y0 && r <= R.y1;
const roomOf = (c, r) => Object.keys(ROOMS).find((k) => inRect(c, r, ROOMS[k]) && inRect(c, r, { x0: ROOMS[k].fx0, y0: ROOMS[k].fy0, x1: ROOMS[k].fx1, y1: ROOMS[k].fy1 }));
const byPos = (a, b) => a.row - b.row || a.col - b.col;
const slots = {};
const put = (name, o) => { slots[name] = o; };
const seatsIn = (room) => L.seats.filter((s) => roomOf(s.col, s.row) === room).sort(byPos);
const seatSlot = (s, extra = {}) => ({ tile: [s.col, s.row], facing: s.dir, kind: "seat", ...extra });
seatsIn("summons").forEach((s, i) => put(`summons-${i + 1}`, seatSlot(s, { room: "summons" })));
for (const room of ["archive", "council", "keep", "watch", "pods"]) {
  const name = room === "pods" ? "pod" : room;
  seatsIn(room).forEach((s, i) => put(`${name}-${i + 1}`, seatSlot(s, { room })));
}
// forge: desk slot index = row * 4 + col + 1
DESK_R.forEach((r, ri) => DESK_C.forEach((c, ci) => {
  const seat = L.seats.find((s) => s.col === c + 1 && s.row === r + 2);
  put(`forge-desk-${ri * 4 + ci + 1}`, { kind: "seat", room: "forge", tile: [c + 1, r + 2], facing: seat?.dir ?? "u", desk: [c, r, c + 2, r + 1], row: ri + 1, col: ci + 1 });
}));
// lounge: 12 seats (sofas, armchairs) then 12 standing spots on the rug
const lounge = seatsIn("hearth");
lounge.forEach((s, i) => put(`lounge-${i + 1}`, seatSlot(s, { room: "hearth" })));
const stand = [[37, 14, "d"], [38, 14, "d"], [39, 14, "d"], [40, 14, "d"], [37, 22, "u"], [38, 22, "u"], [39, 22, "u"], [40, 22, "u"], [35, 16, "r"], [35, 21, "r"], [42, 16, "l"], [42, 21, "l"]];
stand.forEach(([c, r, d], i) => put(`lounge-${lounge.length + i + 1}`, { kind: "stand", room: "hearth", tile: [c, r], facing: d }));
// door chips: overflow standing spots just below the forge top wall
[1, 2, 6, 8, 10, 12, 18, 20].forEach((c, i) => put(`chip-${i + 1}`, { kind: "stand", room: "forge", tile: [c, 13], facing: "d" }));

// doors: the wall gap tiles of each room that open to the corridor, plus the tile just inside and just outside
const doorGaps = { summons: [[3, 8], [4, 8]], archive: [[13, 8], [14, 8]], council: [[25, 8], [26, 8]], keep: [[37, 8], [38, 8]], forge: [[3, 12], [4, 12], [14, 12], [15, 12]], watch: [[28, 12], [29, 12]], hearth: [[41, 12], [42, 12]], pods: [[29, 18], [30, 18]] };
const northRooms = ["summons", "archive", "council", "keep"];
const rooms = {};
for (const [k, R] of Object.entries(ROOMS)) {
  const gaps = doorGaps[k];
  const north = northRooms.includes(k);
  const entries = gaps.map(([c, r]) => ({ door: [c, r], outside: [c, north ? 9 : (k === "pods" ? 18 : 10)], inside: [c, north ? 7 : (k === "pods" ? 19 : 13)] }));
  rooms[k] = { rect: [R.x0, R.y0, R.x1, R.y1], interior: [R.fx0, R.fy0, R.fx1, R.fy1], doorTile: gaps[0], doors: gaps, entries };
}
rooms.pods.reachedVia = "watch door (29..30,18), forge side door (24,21..22), hearth side door (34,21..22)";
const sideDoors = [{ between: "forge|watch", tiles: [[24, 14], [24, 15]] }, { between: "watch|hearth", tiles: [[34, 14], [34, 15]] }, { between: "forge|pods", tiles: [[24, 21], [24, 22]] }, { between: "pods|hearth", tiles: [[34, 21], [34, 22]] }];

const waypoints = {
  spine: [[1, 9], [3, 9], [13, 9], [25, 9], [37, 9], [42, 9]],
  spineSouth: [[1, 10], [4, 10], [15, 10], [28, 10], [41, 10], [42, 10]],
  note: "Corridor rows 9..10 are walkable x1..42. Row 11 is walkable but sits under the south walls' face (not visible). North doors open onto row 9, south doors onto row 10 then row 11.",
};
const corridor = { rect: [1, 9, 42, 10], waypoints };

// BFS from the corridor
const free = (c, r) => c >= 0 && r >= 0 && c < L.cols && r < L.rows && !blocked.has(`${c},${r}`);
const seen = new Set(), q = [];
for (let c = 1; c <= 42; c++) for (const r of [9, 10]) { seen.add(`${c},${r}`); q.push([c, r]); }
while (q.length) { const [c, r] = q.shift(); for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const k = `${c + dc},${r + dr}`; if (!seen.has(k) && free(c + dc, r + dr)) { seen.add(k); q.push([c + dc, r + dr]); } } }
const reach = (t) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => seen.has(`${t[0] + a},${t[1] + b}`)) && (free(t[0], t[1]) ? seen.has(`${t[0]},${t[1]}`) : true);
const failed = Object.entries(slots).filter(([, s]) => !reach(s.tile)).map(([n]) => n);
const counts = {};
for (const [n, s] of Object.entries(slots)) { const k = n.replace(/-\d+$/, ""); counts[k] = (counts[k] ?? 0) + 1; }

fs.writeFileSync(`${outDir}/slots.json`, JSON.stringify({
  tile: T, cols: L.cols, rows: L.rows, artSize: [W, H], facing: "u d l r = the way the agent looks while there",
  rooms, sideDoors, corridor, slots, blocked: L.blocked,
  annex: { "forge-row1": [1, 13, 23, 17], "forge-row2": [1, 18, 23, 21], "forge-row3": [1, 22, 23, 26], note: "tile rects x0,y0,x1,y1; row2 and row3 are covered by the annex overlays" },
  overlays: { shutter: Object.keys(ROOMS).map((k) => `shutter-${k}.png`), glow: Object.keys(ROOMS).map((k) => `glow-${k}.png`), annex: ["annex-forge-row2.png", "annex-forge-row3.png"] },
  bfs: { reachableFromCorridor: Object.keys(slots).length - failed.length, total: Object.keys(slots).length, failed },
}));

// ---- overlays ----
const mk = () => new PNG({ width: W, height: H });
const px = (p, x, y, c, a) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; const sa = a / 255, da = p.data[i + 3] / 255, oa = sa + da * (1 - sa); if (oa <= 0) return; for (let k = 0; k < 3; k++) p.data[i + k] = Math.round((c[k] * sa + p.data[i + k] * da * (1 - sa)) / oa); p.data[i + 3] = Math.round(oa * 255); };
const FONT = { C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"], L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"], O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"], S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"], E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"], D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"], A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"], N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"], X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"], " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"] };
const textW = (t, s) => t.length * 6 * s - s;
function text(p, t, x, y, s, col) { let cx = x; for (const ch of t) { FONT[ch].forEach((row, ry) => [...row].forEach((v, rx) => { if (v === "1") for (let a = 0; a < s; a++) for (let b = 0; b < s; b++) px(p, cx + rx * s + a, y + ry * s + b, col, 255); })); cx += 6 * s; } }
function plate(p, cx, cy, label, s) {
  const w = textW(label, s) + 14, h = 7 * s + 10, x0 = Math.round(cx - w / 2), y0 = Math.round(cy - h / 2);
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) px(p, x, y, (x === x0 || y === y0 || x === x0 + w - 1 || y === y0 + h - 1) ? [34, 20, 14] : [196, 150, 96], 255);
  for (const [nx, ny] of [[x0 + 3, y0 + 3], [x0 + w - 4, y0 + 3], [x0 + 3, y0 + h - 4], [x0 + w - 4, y0 + h - 4]]) px(p, nx, ny, [70, 44, 28], 255);
  text(p, label, x0 + 7, y0 + 5, s, [120, 28, 24]);
}
function closed(rectPx, label, fn) {
  const p = mk(); const [x0, y0, x1, y1] = rectPx;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const plank = Math.floor((x - x0 + (y - y0)) / 6) % 2 === 0;
    const edge = (x + y - x0 - y0) % 6 === 0;
    px(p, x, y, edge ? [18, 12, 10] : plank ? [74, 50, 34] : [54, 36, 26], 238);
  }
  for (let x = x0; x < x1; x++) for (const y of [y0, y1 - 1, y0 + 1, y1 - 2]) px(p, x, y, [24, 16, 12], 255);
  for (let y = y0; y < y1; y++) for (const x of [x0, x1 - 1, x0 + 1, x1 - 2]) px(p, x, y, [24, 16, 12], 255);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = x1 - x0;
  plate(p, cx, cy, label, w > 150 ? 2 : 1);
  return p;
}
const save = (name, p) => fs.writeFileSync(`${outDir}/${name}`, PNG.sync.write(p));
for (const [k, R] of Object.entries(ROOMS)) save(`shutter-${k}.png`, closed([R.x0 * T, R.y0 * T, (R.x1 + 1) * T, (R.y1 + 1) * T], "CLOSED", null));
const ann = (rowTiles, label) => closed([1 * T, rowTiles[0] * T, 24 * T, (rowTiles[1] + 1) * T], label, null);
save("annex-forge-row2.png", ann([18, 21], "ANNEX CLOSED"));
save("annex-forge-row3.png", ann([22, 26], "ANNEX CLOSED"));
const GLOW = { summons: [255, 214, 150], archive: [130, 175, 255], council: [176, 130, 255], keep: [255, 196, 110], forge: [255, 170, 90], watch: [110, 220, 200], pods: [130, 130, 255], hearth: [255, 150, 80] };
for (const [k, R] of Object.entries(ROOMS)) {
  const p = mk(); const x0 = R.x0 * T, y0 = R.y0 * T, x1 = (R.x1 + 1) * T, y1 = (R.y1 + 1) * T, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const d = Math.hypot((x - cx) / rx, (y - cy) / ry); if (d >= 1) continue; px(p, x, y, GLOW[k], Math.round(255 * 0.42 * (1 - d) ** 1.6)); }
  save(`glow-${k}.png`, p);
}

// ---- README ----
const g = Array.from({ length: L.rows }, () => Array(L.cols).fill("."));
for (const k of blocked) { const [c, r] = k.split(",").map(Number); g[r][c] = "#"; }
for (const [n, s] of Object.entries(slots)) g[s.tile[1]][s.tile[0]] = s.kind === "stand" ? "o" : "s";
const map = g.map((r, i) => String(i).padStart(2) + " " + r.join("")).join("\n");
const list = Object.entries(rooms).map(([k, r]) => `- ${k}: rect ${r.rect.join(",")}, interior ${r.interior.join(",")}, door tile ${r.doorTile.join(",")} (all gaps: ${r.doors.map((d) => d.join(",")).join(" | ")})`).join("\n");
const names = Object.entries(slots).map(([n, s]) => `${n} (${s.tile.join(",")} ${s.facing})`).join(", ");
fs.writeFileSync(`${outDir}/README.md`, `# Guild hall floorplan

44 x 28 tiles, 16 art px per tile (704 x 448), lofi dusk, built from the user's Obsidian Pixel Agents assets with the baked dusk light.
Source of truth: \`layout.json\` (Pixel Agents layout format, \`"dusk": true\`). Rebuild: \`node scripts/gen-guild-layout.mjs\`, export with \`scripts/export-pa-office.mts\` (ASSETS=<plugin assets>, DUSK=1, CHARS=none), then \`gen-guild-slots.mjs\`.

Files: \`base.png\`, \`furn-N.png\` (placement, size and zY per layer, plus the \`blocked\` tiles and \`seats\`, are in \`render.json\`, the same format as \`mod/assets/office/layout.json\`), \`light.png\` (alpha-over), \`preview.png\` (3x), \`slots.json\`, \`shutter-<room>.png\`, \`glow-<room>.png\`, \`annex-forge-row2.png\`, \`annex-forge-row3.png\`. All overlays are 704 x 448, transparent.

Walls are drawn two tiles high: a wall tile at row r also covers the row above it. So row 7 (north rooms) and row 11 (south rooms) are visually hidden under the wall faces, and the corridor shows as rows 9..10. Doors are 2-tile gaps in the wall rows 8 (north), 12 (south) and 18 (watch/pods), cols 24 and 34 (side doors).

## Rooms
${list}
- corridor: rows 9..10, x1..42 (row 11 is a hidden walkable strip). Side doors: ${sideDoors.map((d) => `${d.between} at ${d.tiles.map((t) => t.join(",")).join(" and ")}`).join("; ")}.

## Annex overlays (Forge)
Row 1 is y13..17 (chips on y13, desks 1..4), row 2 is y18..21 (desks 5..8), row 3 is y22..26 (desks 9..12), all x1..23.

## Tile map (# blocked, s seat, o standing spot, . walkable)
\`\`\`
   ${"0123456789".repeat(5).slice(0, L.cols)}
${map}
\`\`\`

## Slots (tile col,row and facing)
${names}

## BFS
Every slot above is reachable from the corridor: ${Object.keys(slots).length - failed.length}/${Object.keys(slots).length}${failed.length ? `. Failed: ${failed.join(", ")}` : ""}.
Counts: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}.
`);
console.log(JSON.stringify({ counts, failed, seats: L.seats.length, total: Object.keys(slots).length }));

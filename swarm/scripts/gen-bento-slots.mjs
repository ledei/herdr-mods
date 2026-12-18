// Guild hall bento: slots.json per room (names, BFS from "enter") and the top-level README.
// Usage: node scripts/gen-bento-slots.mjs <src-dir with *.spec.json> <exported-root with <room>/layout.json> <design/guild-hall-bento>
import fs from "node:fs";
const [, , srcDir, expRoot, outRoot] = process.argv;
const ROOMS = ["summons", "archive", "council", "keep", "forge-row", "watch", "pods", "hearth"];
const WANT = { summons: 1, archive: 8, council: 6, keep: 1, "forge-row": 4, watch: 8, pods: 4, hearth: 12 };
const byPos = (a, b) => a.row - b.row || a.col - b.col;
const report = [];
for (const name of ROOMS) {
  const spec = JSON.parse(fs.readFileSync(`${srcDir}/${name}.spec.json`, "utf8"));
  const R = JSON.parse(fs.readFileSync(`${expRoot}/${name}/layout.json`, "utf8"));
  const blocked = new Set(R.blocked.map((b) => b.join(",")));
  const slots = {};
  const seats = [...R.seats].sort(byPos);
  const prefix = { summons: "summons", archive: "archive", council: "council", keep: "keep", "forge-row": "desk", watch: "watch", pods: "pod", hearth: "lounge" }[name];
  (name === "forge-row" ? [...R.seats].sort((a, b) => a.col - b.col) : seats).forEach((s, i) => { slots[`${prefix}-${i + 1}`] = { tile: [s.col, s.row], facing: s.dir, kind: "seat" }; });
  const nSeats = Object.keys(slots).length;
  spec.stands.forEach(([c, r, d], i) => {
    const key = name === "forge-row" ? `chip-${i + 1}` : name === "hearth" ? `lounge-${nSeats + i + 1}` : `stand-${i + 1}`;
    slots[key] = { tile: [c, r], facing: d, kind: "stand" };
  });
  slots.door = { tile: spec.door, facing: "d", kind: "door", gap: [spec.door, [spec.door[0] + 1, spec.door[1]]] };
  slots.enter = { tile: spec.enter, facing: "u", kind: "enter" };
  if (spec.mailbox) slots.mailbox = { tile: spec.mailbox, facing: "u", kind: "mailbox" };
  if (spec.parked) slots.parked = { tile: spec.parked, facing: "u", kind: "parked" };
  // BFS from enter
  const free = (c, r) => c >= 0 && r >= 0 && c < R.cols && r < R.rows && !blocked.has(`${c},${r}`);
  const seen = new Set([spec.enter.join(",")]), q = [spec.enter];
  while (q.length) { const [c, r] = q.shift(); for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const k = `${c + dc},${r + dr}`; if (!seen.has(k) && free(c + dc, r + dr)) { seen.add(k); q.push([c + dc, r + dr]); } } }
  const ok = (s) => s.kind === "seat" ? [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => seen.has(`${s.tile[0] + a},${s.tile[1] + b}`)) : seen.has(s.tile.join(","));
  const failed = Object.entries(slots).filter(([, s]) => !ok(s)).map(([n]) => n);
  const seatCount = Object.values(slots).filter((s) => s.kind === "seat").length;
  fs.writeFileSync(`${outRoot}/${name}/slots.json`, JSON.stringify({ room: name, cols: R.cols, rows: R.rows, tile: 16, artSize: [R.cols * 16, R.rows * 16], slots, bfs: { from: "enter", checked: Object.keys(slots).length, failed } }));
  report.push({ name, cols: R.cols, rows: R.rows, seatCount, want: WANT[name], stands: spec.stands.length, failed, names: Object.keys(slots), blocked: R.blocked.length });
}
const rows = report.map((r) => `| ${r.name} | ${r.cols} x ${r.rows} | ${r.cols * 16} x ${r.rows * 16} | ${r.seatCount} | ${r.stands} | ${r.failed.length ? r.failed.join(", ") : "all reachable"} |`).join("\n");
const slotLines = report.map((r) => `- **${r.name}**: ${r.names.join(", ")}`).join("\n");
fs.writeFileSync(`${outRoot}/README.md`, `# Guild hall bento cards

Each room is its own standalone Pixel Agents layout (user's Obsidian assets, 16 px tiles, baked dusk light with a per-room ambient). Folder per room: \`layout.json\` (source, rebuild with \`scripts/gen-bento-layouts.mjs\`), \`render.json\` (cols, rows, tile, wallTop, furniture with file/x/y/w/h/zY, blocked, seats, charDepth), \`slots.json\`, \`base.png\`, \`furn-N.png\`, \`light.png\`, \`preview.png\` (3x).
Slots are in the room's own tile coordinates. Walls are drawn two tiles high, so the row just above the bottom wall is hidden except in the door gap; the door gap is 2 tiles wide (\`door\` is its left tile, \`enter\` is the tile above it).

| room | tiles | art px | seats | standing | BFS from enter |
|---|---|---|---|---|---|
${rows}

BFS: walkable tiles (not in \`blocked\`) flood-filled from \`enter\`; a seat counts as reached when a neighbouring tile is reached, every other slot when its own tile is reached.

## Slot names
${slotLines}

Keep is the Guildmaster's office (dark home office after the user's reference image) with newly drawn sprites in \`custom-assets/\` (see its README): slatted wall panel with a warm LED strip, walnut desk with an ultrawide clock monitor, black swivel chair, mirror, two posters, shelf with plant and orange lamp. The window, floor plants and rug still come from the Obsidian assets (SUNSET_WINDOW, PLANT, PLANT_2, BASKET, a dark carpet). Custom sprites carry their own zY and blocked tiles in \`render.json\`; the chair seat is a layout \`extraSeats\` entry.\n\nForge-row: \`desk-1..4\` left to right; the board stacks up to 3 cards and numbers them itself. \`chip-1..6\` sit just inside the door. Summons and keep standing spots are \`stand-N\`; hearth standing spots continue the \`lounge-N\` numbering (13..24). \`mailbox\` is the floor tile under the wall shelf in summons, \`parked\` the floor tile under the wall shelf in keep.
`);
console.log(JSON.stringify(report.map(({ names, ...r }) => r)));

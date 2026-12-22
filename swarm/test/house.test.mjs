// The guild house's pieces: which picture goes where, and that nothing slides, stretches or leaves a gap when a room is added.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { HALL } from "../mod/hall-data.js";
import { fitStage, ownerOf, roomData, roomOf, HEAD_PT } from "../mod/hall.js";
import { housePieces, frontOf, signOf, signWidth } from "../mod/house.js";

const FIRST = ["keep", "hearth", "study-reader:r1", "study-reader:r2", "study-reader:r3", "council", "smith-1:a", "smith-2:b", "smith-3:c", "smith-4:d", "smith-5:e", "smith-6:f", "lab:v", "cottage:g", "study-reviewer:h"];
const CYCLE = ["smith-1", "smith-2", "smith-3", "study-reviewer", "lab", "smith-4", "smith-5", "smith-6"];
export const rooms = (n) => Array.from({ length: n }, (_, i) => FIRST[i] ?? `${CYCLE[i % 8]}:x${i}`);
const PANELS = [[650, 960], [900, 960], [1700, 2100]];
const ART = new URL("../mod/assets/house/", import.meta.url);
const sizeOf = (file) => { const b = fs.readFileSync(new URL(`${file}.png`, ART)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

test("every piece has its own id, and no picture is stretched", () => {
  for (const [w, h] of PANELS) for (const n of [1, 3, 15, 40]) {
    const L = fitStage(rooms(n), w, h).layout, pieces = housePieces(L);
    assert.equal(new Set(pieces.map((p) => p.id)).size, pieces.length, `ids at ${n} rooms, ${w}`);
    for (const p of pieces) for (const i of p.imgs) {
      const [pw, ph] = sizeOf(i.file);
      assert.ok(Math.abs(i.width / i.height / (pw / ph) - 1) < 1e-6, `${p.id}: ${i.file} keeps its proportions`);
    }
  }
});

test("the pictures cover their piece from edge to edge", () => {
  for (const [w, h] of PANELS) for (const n of [1, 3, 15, 40]) {
    for (const p of housePieces(fitStage(rooms(n), w, h).layout)) {
      const x1 = Math.max(...p.imgs.map((i) => i.left + i.width)), y1 = Math.max(...p.imgs.map((i) => i.top + i.height));
      assert.ok(Math.min(...p.imgs.map((i) => i.left)) <= 0 && Math.min(...p.imgs.map((i) => i.top)) <= 0 && x1 >= p.width - 1e-6 && y1 >= p.height - 1e-6, `${p.id} at ${n} rooms, ${w}`);
    }
  }
});

test("when a room is added, a wall, pillar or carpet piece keeps its row and its place", () => {
  for (const [w, h] of PANELS) {
    let prev = null;
    for (let n = 1; n <= 40; n++) {
      const L = fitStage(rooms(n), w, h).layout, now = new Map(housePieces(L).map((p) => [p.id, p]));
      if (prev && prev.scale === L.scale) for (const [id, p] of prev.pieces) {
        if (id === "house-base" || id.startsWith("wall-") || id.startsWith("space-")) continue; // the bottom wall moves down with a new row; walls get longer; unused space gets shorter
        const q = now.get(id);
        assert.ok(q && q.left === p.left && q.top === p.top && q.width === p.width && q.height === p.height, `${id} at ${n} rooms, ${w}`);
      }
      prev = { scale: L.scale, pieces: now };
    }
  }
});

test("tens of pictures for the still house at 40 rooms", () => {
  const count = housePieces(fitStage(rooms(40), 650, 960).layout).reduce((m, p) => m + p.imgs.length, 0);
  assert.ok(count < 100, `${count} pictures`);
});

test("a passage never cuts a gold mark in half, at any size", () => {
  // The marks sit every 16 px (8, 24, ... in passage.png), about 5 px across.
  for (let pct = 55; pct <= 200; pct++) {
    const L = fitStage(["keep", "hearth", "council", "lab:a", "lab:b", "lab:c", "lab:d", "lab:e", "lab:f"], 400, 960).layout;
    const fake = { ...L, scale: pct / 100, head: HEAD_PT / (pct / 100) };
    const p = housePieces(fake).find((x) => x.id === "passage-1"), unit = p.width / 32, from = -p.imgs[0].top / unit, to = from + (fake.head + 160);
    for (const end of [from, to]) assert.ok(Math.abs((((end - 8) % 16) + 16 + 8) % 16 - 8) >= 2.6, `at ${pct}%: ${end}`);
  }
});

test("frontOf: only the furniture in front of somebody, where it meets them", () => {
  const seat = roomData("keep").slots["keep-1"];
  assert.ok(seat);
  for (const [room, d] of Object.entries(HALL)) for (const [file, x, y, w, h, z] of d.furn) {
    const hit = { x: x + w / 2 - 8, y: y + h / 2 - 16, w: 16, h: 32 };
    assert.ok(frontOf(room, z - 1, hit).some((f) => f[0] === file), `${room}/${file} covers who stands behind it`);
    assert.ok(!frontOf(room, z + 1, hit).some((f) => f[0] === file), `${room}/${file} is behind who stands in front`);
    assert.ok(!frontOf(room, z - 1, { x: x + w, y, w: 16, h: 32 }).some((f) => f[0] === file), "beside it: not redrawn");
  }
});

test("a sign in trouble always fits its beam: first the room's name gives way, then the long words", () => {
  for (const id of ["keep", "council", "smith-1:perf", "lab:perf", "study-reader:perf"]) for (const s of [0.55, 0.6, 0.72, 0.9, 1, 1.41]) for (const need of ["stuck", "crashed", "needs you", "plan ready, needs you"]) {
    // (Out of quota is not trouble, so a Cottage never shows a pill.)
    if (need.startsWith("plan") && ownerOf(id)) continue; // the plan waits in the Council, or in the Keep
    const widthPt = Math.round(roomData(id).w * s), sign = signOf(id, { widthPt, here: 1, ownerHome: true, need });
    assert.ok(signWidth(sign, widthPt) <= widthPt, `${id} ${widthPt} pt: ${JSON.stringify(sign)} takes ${signWidth(sign, widthPt)}`);
    assert.ok(need.endsWith(sign.need), "the words stay");
  }
  assert.equal(signOf("smith-1:perf", { widthPt: 128, ownerHome: true, need: "crashed" }).title, "Forge");
  assert.equal(signOf("council", { widthPt: 208, need: "plan ready, needs you" }).need, "plan ready, needs you");
});

test("signOf: the room type when its worker's name is under the chair, else whose room it is; trouble always in words", () => {
  const forge = (o) => signOf("smith-1:perf", { widthPt: 70, ...o });
  assert.deepEqual(forge({ ownerHome: true }), { title: "Forge", who: "", need: null });
  assert.deepEqual(forge({ done: true, widthPt: 90 }), { title: "", who: "perf · done", need: null });
  assert.deepEqual(forge({ widthPt: 200, ownerHome: true }), { title: "Forge", who: "perf", need: null });
  assert.deepEqual(forge({ ownerHome: true, need: "stuck" }), { title: "", who: "", need: "stuck" });
  assert.deepEqual(forge({ need: "crashed" }), { title: "", who: "", need: "crashed" });
  assert.deepEqual(forge({ widthPt: 200, need: "crashed" }), { title: "Forge", who: "perf", need: "crashed" });
  assert.deepEqual(signOf("council", { widthPt: 114, here: 3, need: "needs you" }), { title: "Council", who: "", need: "needs you" });
  assert.deepEqual(signOf("keep", { widthPt: 160, here: 1 }), { title: "Keep", who: "1", need: null });
  // A sleeper has no name tag, so a narrow Cottage says who sleeps there.
  assert.deepEqual(signOf("cottage:fe-dev", { widthPt: 62, ownerHome: true, asleep: true, wakes: "14:20" }), { title: "", who: "fe-dev", need: null }, "no half words after the name");
  assert.equal(signOf("cottage:fe-dev", { widthPt: 140, ownerHome: true, asleep: true, wakes: "14:20" }).who, "fe-dev · wakes 14:20");
  assert.equal(roomOf("cottage:fe-dev"), "cottage");
});

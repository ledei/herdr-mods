// Names in the guild house: never over a Keep or Forge screen, never over each other, readable, and there whenever they fit.
// Uses the code the panel itself draws with (labels.js), so what is checked here is what is shown.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { HALL } from "../mod/hall-data.js";
import { fitStage, layoutHall, isWalkable, roomOf, routeBetween, pointAlong, routeLength, slotOf, tileXY } from "../mod/hall.js";
import { labelRects, screenRect, doing, textWidth, sayRects, TAG } from "../mod/labels.js";
import { SIGN, NEED } from "../mod/house.js";
import { talkSpot } from "../mod/motion.js";

const KINDS = Object.keys(HALL).map((k) => (["keep", "council", "hearth"].includes(k) ? k : `${k}:agent-with-a-name`));
const at = (s) => { // every kind of room in one long row, at exactly this scale
  const L = layoutHall(KINDS, 2400 * s, (8 + 20 / s + 160 + 24 + 6) * s + 0.01);
  assert.equal(L.scale, s);
  return L;
};
const hit = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
const screens = (L) => Object.keys(L.cards).map((c) => screenRect(L, c)).filter(Boolean);
function clean(L, people, note) {
  const rects = labelRects(L, people), mon = screens(L);
  for (const [i, r] of rects.entries()) {
    assert.ok(!mon.some((m) => hit(r, m)), `${note}: ${r.name} is over a screen`);
    assert.ok(!rects.some((o, j) => j < i && hit(r, o)), `${note}: ${r.name} is over another name`);
    assert.ok(r.left >= 0 && r.left + r.width <= Math.round(L.width * L.scale), `${note}: ${r.name} is inside the house`);
  }
  return rects;
}
const feet = (L, card, x, y, seated) => ({ hx: L.cards[card].x + x, hy: L.cards[card].y + L.cards[card].head + y + (seated ? 6 : 0) });
const on = (L, card, slot, more = {}) => {
  const p = slotOf(card, slot), t = tileXY(card, p.col, p.row);
  return { name: "agent-with-a-name", status: "working", card, dir: p.dir, settled: true, ...feet(L, card, t.x + p.nx, t.y + p.ny, p.kind === "seat"), ...more };
};
const tiles = (card) => { const d = HALL[roomOf(card)], out = []; for (let c = 0; c < d.cols; c++) for (let r = 0; r < d.rows; r++) if (isWalkable(card, c, r)) out.push([c, r]); return out; };
const seatOf = (card) => Object.keys(HALL[roomOf(card)].slots).find((q) => /^(keep|desk|study|lab)-1$/.test(q));

test("from every walkable tile, at 0.55, 1 and 2: no name over a screen or over the name of whoever sits there", () => {
  let checked = 0, shown = 0;
  for (const s of [0.55, 1, 2]) {
    const L = at(s);
    for (const card of KINDS) for (const [c, r] of tiles(card)) for (const settled of [false, true]) for (const visitor of [false, true]) {
      const t = tileXY(card, c, r), who = { name: "someone-else", status: visitor ? "" : "working", card, dir: "d", visitor, settled, ...feet(L, card, t.x, t.y, false) };
      shown += clean(L, [who], `${card} ${c},${r} at ${s}`).length;
      if (seatOf(card)) clean(L, [on(L, card, seatOf(card)), who], `${card} ${c},${r} at ${s}, with its owner`);
      checked++;
    }
  }
  assert.ok(checked > 2000, `${checked} places`);
  assert.ok(shown > checked * 0.9, `${shown} of ${checked} names shown: they hide only where a screen is in the way`);
});

test("whoever sits at their own desk always has their name under the chair, clear of the screen", () => {
  for (const s of [0.55, 0.57, 0.7, 1, 1.41, 2]) {
    const L = at(s);
    for (const card of KINDS.filter(seatOf)) {
      const p = on(L, card, seatOf(card)), [r] = clean(L, [p], `${card} at ${s}`);
      assert.ok(r, `${card} at ${s} shows a name`);
      assert.ok(r.top >= Math.round(p.hy * s), `${card} at ${s}: under the chair`);
      assert.ok(r.width <= L.cards[card].w * s + 2, "no wider than the room");
    }
  }
});

test("the far side of the Council table and visitors in the Keep have their name above the head", () => {
  for (const s of [0.55, 1, 2]) {
    const L = at(s);
    const table = ["council-1", "council-3", "council-4", "council-6"].map((slot, i) => on(L, "council", slot, { name: ["Coordinator", "code-map", "risks", "tests"][i], status: "talking" }));
    const rects = clean(L, table, `table at ${s}`), by = new Map(rects.map((r) => [r.name, r]));
    assert.equal(rects.length, 4, `all four names at ${s}`);
    for (const p of table) assert.equal(by.get(p.name).top + by.get(p.name).height <= Math.round((p.hy - 32) * s) + 1, p.dir === "d", `${p.name} at ${s}`);
    const guest = on(L, "keep", "stand-1", { name: "code-map", status: "", visitor: true });
    const [r] = clean(L, [guest], "visitor");
    assert.ok(r.top + r.height <= Math.round((guest.hy - 32) * s) + 1 && !r.status, "a visitor: the name only, above the head");
  }
});

test("a whole quest at once: 40 rooms, everybody in, half of them walking", () => {
  const rooms = Array.from({ length: 40 }, (_, i) => ["keep", "hearth", "council"][i] ?? `${["smith-1", "study-reader", "smith-2", "lab", "smith-5"][i % 5]}:agent-number-${i}`);
  for (const [w, h] of [[650, 960], [900, 960], [1700, 2100]]) {
    const L = fitStage(rooms, w, h).layout;
    for (let step = 0; step < 40; step++) {
      const people = rooms.filter(seatOf).map((card, i) => {
        const name = card === "keep" ? "Coordinator" : card.split(":")[1];
        if (i % 2 === 0) return on(L, card, seatOf(card), { name });
        const route = routeBetween(L, card, rooms[(i * 7) % rooms.length]) || routeBetween(L, card, "keep"), p = pointAlong(route, (routeLength(route) * ((step * 3 + i) % 40)) / 40);
        return { name, status: "", card: null, dir: p.dir, settled: false, hx: p.x, hy: p.y };
      });
      const rects = clean(L, people, `${w}, step ${step}`);
      for (const p of people.filter((x) => x.settled)) assert.ok(rects.some((r) => r.name === p.name), `${p.name} at their desk keeps their name at ${w}`);
    }
  }
});

test("who comes first: the one you picked, then who needs you or is in trouble, then who sits, then who walks", () => {
  const L = at(1), spot = on(L, "council", "council-5"), p = (name, more) => ({ ...spot, name, ...more });
  const first = (...list) => labelRects(L, list)[0].name;
  assert.equal(first(p("walks", { settled: false }), p("sits")), "sits");
  assert.equal(first(p("sits"), p("asks", { status: "needs you" })), "asks");
  assert.equal(first(p("sits"), p("asks", { status: "crashed" })), "asks");
  assert.equal(first(p("asks", { status: "needs you" }), p("picked", { focused: true, settled: false })), "picked");
  // The same crowd always gives the same answer, whatever the order they come in.
  const crowd = ["council-1", "council-2", "council-3", "council-4", "council-5", "council-6"].map((q, i) => on(L, "council", q, { name: `n${i}` }));
  assert.deepEqual(labelRects(L, crowd).map((r) => r.name).sort(), labelRects(L, [...crowd].reverse()).map((r) => r.name).sort());
});

test("doing: one word for what an agent does", () => {
  const n = (o) => ({ name: "a", status: "working", ...o });
  assert.equal(doing(n(), "smith-1:a"), "working");
  assert.equal(doing(n(), "lab:a"), "checking");
  assert.equal(doing(n(), "study-reader:a"), "reading");
  assert.equal(doing(n({ isCoordinator: true }), "keep"), "coordinating");
  assert.equal(doing(n(), "council"), "talking");
  assert.equal(doing(n({ status: "waiting" }), "smith-1:a"), "waiting");
  assert.equal(doing(n({ status: "waiting" }), "smith-1:a", { ring: true }), "needs you");
  assert.equal(doing(n({ trouble: "stuck" }), "smith-1:a"), "stuck");
  assert.equal(doing(n({ trouble: "crashed" }), "study-reader:a"), "crashed");
  assert.equal(doing(n({ status: "done" }), "hearth"), "done");
});

const LONG = "The gate is green, ready to check when you have time. I ran the full suite twice and it passed both times.";
test("what somebody says: to whom and the words on one line, above the head, clear of every name and screen, from every visiting place; two at once stay apart at the house's own size", () => {
  let talks = 0, words = 0;
  for (const s of [0.55, 0.57, 0.7, 1, 1.41, 2]) {
    const L = at(s), W = Math.round(L.width * s);
    for (const card of KINDS.filter(seatOf)) for (const from of ["qa", "windows-player", "migrate-legacy-approval-columns"]) for (const listener of ["ui", "windows-player", "migrate-legacy-approval-columns"]) for (const text of ["ready", LONG]) {
      const seat = slotOf(card, seatOf(card)), host = on(L, card, seatOf(card), { name: listener });
      const taken = new Set([`${card}:${seat.col},${seat.row}`]);
      // Up to three visitors at once, each at the next free place; and the owner at the desk answers.
      const people = [host];
      for (let i = 0; i < 3; i++) {
        const v = talkSpot(card, seat, taken);
        if (!v) break;
        taken.add(`${card}:${v.col},${v.row}`);
        const t = tileXY(card, v.col, v.row);
        people.push({ name: `${from}${i || ""}`, status: "", card, dir: v.dir, visitor: true, settled: true, ...feet(L, card, t.x, t.y, false) });
      }
      const names = labelRects(L, people), said = sayRects(L, people.map((p) => ({ p, to: p === host ? `@${from}` : `@${listener}`, text })), names);
      assert.equal(said.length, people.length);
      for (const [i, r] of said.entries()) {
        const note = `${people[i].name} to ${r.to} in ${card} at ${s}: ${JSON.stringify(r)}`;
        assert.ok(r.height === 24 && r.width <= 190 && r.left >= 0 && r.left + r.width <= W && r.top >= 0, `one line, inside the house: ${note}`);
        assert.ok(textWidth(r.to, 10.5) + textWidth(` ${r.text}`, 10.5) + 18 <= r.width, `it fits: ${note}`);
        assert.ok(r.top + r.height <= Math.max(40, Math.round((people[i].hy - 30) * s)), `above the head: ${note}`);
        assert.ok(!screens(L).some((m) => hit(r, m)), `over a screen: ${note}`);
        for (const n of names) assert.ok(!hit(r, n), `over the name ${n.name}: ${note}`);
        if (s >= 1 && i < 2) for (const o of said.slice(0, i)) assert.ok(!hit(r, o), `over what somebody else says: ${note}`);
        talks++;
        if (r.text.replace("…", "").length >= 3) words++;
      }
    }
  }
  assert.ok(talks > 1000, `${talks} talks`);
  assert.equal(words, talks, "always the start of what they say");
});

test("with room around, a talk hangs centred over the speaker, as wide as its words", () => {
  const L = at(1), p = on(L, "council", "council-2"), [r] = sayRects(L, [{ p, to: "@ui", text: "ready to check" }], []);
  assert.equal(r.text, "ready to check");
  assert.equal(r.width, textWidth("@ui", 10.5) + textWidth(" ready to check", 10.5) + 18);
  assert.ok(Math.abs(r.left + r.width / 2 - p.hx) <= 1);
  assert.equal(r.top + r.height, Math.round(p.hy - 30));
});

test("a long name is cut to its room, a short one is not", () => {
  const L = at(0.55), rect = (name) => labelRects(L, [on(L, "smith-1:agent-with-a-name", "desk-1", { name })])[0];
  assert.equal(rect("perf").text, "perf");
  assert.match(rect("migrate-legacy-approval-columns").text, /^migr.*…$/);
  assert.ok(textWidth(rect("migrate-legacy-approval-columns").text) <= rect("migrate-legacy-approval-columns").width);
});

// ---- contrast ----
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const over = (hex, under) => { const a = hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1; return rgb(hex).map((v, i) => v * a + under[i] * (1 - a)); };
const lum = (c) => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** The lightest colour in rows from..to of a baked picture (8-bit RGBA PNG). */
function lightest(file, from, to) {
  const b = fs.readFileSync(new URL(`../mod/assets/house/${file}.png`, import.meta.url)), w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  assert.deepEqual([b[24], b[25]], [8, 6], "8-bit RGBA");
  const parts = [];
  for (let o = 8; o < b.length;) { const n = b.readUInt32BE(o); if (b.toString("latin1", o + 4, o + 8) === "IDAT") parts.push(b.subarray(o + 8, o + 8 + n)); o += n + 12; }
  const raw = zlib.inflateSync(Buffer.concat(parts)), row = w * 4, prev = new Uint8Array(row);
  let best = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)], line = raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1));
    for (let i = 0; i < row; i++) {
      const a = i > 3 ? line[i - 4] : 0, u = prev[i], c = i > 3 ? prev[i - 4] : 0, p = a + u - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - u) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - u) <= Math.abs(p - c) ? u : c;
      line[i] = (line[i] + [0, a, u, (a + u) >> 1, paeth][f]) & 255;
    }
    prev.set(line);
    for (let i = 0; i < row; i += 4) { const px = [line[i], line[i + 1], line[i + 2]]; if (y >= from && y <= to && lum(px) > lum(best)) best = px; }
  }
  return best;
}

test("every word in the house reads at 4.5:1 or better, on the lightest thing behind it", () => {
  // The letters stand in the middle of the 20 pt beam: 10.5 pt of text reaches art rows 3 to 12 (two pixels each in the
  // picture). The beam's lit top edge, row 0, is never behind them.
  const beam = lightest("beam", 4, 27), pill = over(TAG.bg, [255, 255, 255]);
  const pairs = [["sign title", SIGN.title, beam], ["sign who", SIGN.who, beam], ["tag name", TAG.name, pill], ["tag status", TAG.status, pill], ["say", TAG.say.text, rgb(TAG.say.bg)], ["say, to whom", TAG.say.to, rgb(TAG.say.bg)]];
  for (const [word, c] of Object.entries(NEED)) pairs.push([`tag ${word}`, c, pill], [`sign ${word}`, c, over(`${c}24`, beam)]);
  for (const [what, fg, bg] of pairs) assert.ok(contrast(rgb(fg), bg) >= 4.5, `${what}: ${contrast(rgb(fg), bg).toFixed(2)}`);
});

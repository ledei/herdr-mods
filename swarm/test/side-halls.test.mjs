// Side halls, part A: the orchestrator's room as data and baked pictures, and what the Hall shows for 0 to 5 side quests.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HALL } from "../mod/hall-data.js";
import { findPath, isWalkable, slotOf } from "../mod/hall.js";
import {
  MAP_KEEP, VISITOR_SLOTS, TAB_COLORS, sideView, screens, pauseControl, orchestratorSlot,
} from "../mod/side-view.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const DESIGN = path.join(here, "../design/orchestrator"), ASSETS = path.join(here, "../mod/assets/orchestrator");
HALL.orchestrator = MAP_KEEP; // only in this test, so hall.js's own walking rules judge the room

const quest = (over = {}) => ({ id: "s1", name: "The house", state: "working", working: 2, steps: { done: 4, total: 6 }, ...over });
const many = (n) => ({ sideQuests: ["working", "needs", "waiting", "done", "stopped"].slice(0, n).map((state, i) => quest({ id: `s${i + 1}`, name: `Quest ${i + 1}`, state })) });
const words = (q, extra) => sideView({ sideQuests: [q], ...extra }).tabs[0].words;
const WHO = { seated: true, reduced: false };

// ---- the room ----

test("the orchestrator's room has the Keep's size and door", () => {
  for (const k of ["w", "h", "cols", "rows", "ox", "oy", "doorX"]) assert.equal(MAP_KEEP[k], HALL.keep[k], k);
  for (const k of ["door", "enter"]) assert.deepEqual(MAP_KEEP.slots[k], HALL.keep.slots[k], k);
});

test("every slot can be walked to from the door and back, never through furniture", () => {
  const door = slotOf("orchestrator", "door");
  for (const name of Object.keys(MAP_KEEP.slots)) {
    const s = slotOf("orchestrator", name);
    if (name === "door") continue;
    for (const [a, b] of [[door, s], [s, door]]) {
      const steps = findPath("orchestrator", a.col, a.row, b.col, b.row, s);
      assert.ok(steps.length, `${name}: no way`);
      for (const p of steps) {
        const [c, r] = Array.isArray(p) ? p : [p.col, p.row];
        assert.ok(isWalkable("orchestrator", c, r) || (c === s.col && r === s.row), `${name}: walks through ${c},${r}`);
      }
    }
  }
});

test("the desk and the map table block the floor they stand on", () => {
  for (const file of ["desk.png", "table.png"]) {
    const [, x, y, w, h] = MAP_KEEP.furn.find((f) => f[0] === file);
    for (let c = 0; c < MAP_KEEP.cols; c++) for (let r = 0; r < MAP_KEEP.rows; r++) {
      const cx = MAP_KEEP.ox + 16 * c + 8, cy = MAP_KEEP.oy + 16 * r + 8;
      if (cx > x && cx < x + w && cy > y && cy < y + h) assert.equal(isWalkable("orchestrator", c, r), false, `${file} ${c},${r}`);
    }
  }
});

test("the orchestrator walks to the map when a coordinator reports, and visitors have their own places", () => {
  assert.equal(orchestratorSlot(false), "keep-1");
  assert.equal(orchestratorSlot(true), "map-1");
  const taken = [orchestratorSlot(true), ...VISITOR_SLOTS].map((n) => MAP_KEEP.slots[n].slice(0, 2).join());
  assert.equal(new Set(taken).size, taken.length);
  assert.equal(VISITOR_SLOTS.length, 4);
});

// ---- the pictures ----

const png = (file) => {
  const b = fs.readFileSync(file), w = b.readUInt32BE(16), h = b.readUInt32BE(20), idat = [];
  for (let p = 8; p < b.length; p += 12 + b.readUInt32BE(p)) if (b.toString("latin1", p + 4, p + 8) === "IDAT") idat.push(b.subarray(p + 8, p + 8 + b.readUInt32BE(p)));
  return { w, h, raw: zlib.inflateSync(Buffer.concat(idat)) };
};

test("baking again gives the committed pictures, byte for byte", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "orch-"));
  try {
    const run = spawnSync("python3", [path.join(DESIGN, "bake.py"), out], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(fs.readdirSync(out).sort(), fs.readdirSync(ASSETS).sort());
    for (const f of fs.readdirSync(out)) assert.ok(png(path.join(out, f)).raw.equals(png(path.join(ASSETS, f)).raw), f);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test("every picture the room and the castles name is there, three pixels to the art pixel", () => {
  for (const [file, , , w, h] of MAP_KEEP.furn) assert.deepEqual([png(path.join(ASSETS, file)).w, png(path.join(ASSETS, file)).h], [3 * w, 3 * h], file);
  for (let n = 1; n <= 5; n++) for (const c of sideView(many(n)).castles) if (c) assert.deepEqual([png(path.join(ASSETS, c.file)).w, c.w, c.h], [72, 24, 32], c.file);
  const room = png(path.join(ASSETS, "room-orchestrator.png"));
  assert.deepEqual([room.w, room.h], [3 * (12 + 256 + 16), 3 * 160]); // the Keep's baked picture: room, pillars, shadow
});

// ---- 0 to 5 side quests ----

test("no side quests shows nothing at all", () => {
  for (const input of [undefined, null, {}, { sideQuests: [] }, { sideQuests: "three" }]) {
    const v = sideView(input);
    assert.equal(v.show, false);
    assert.deepEqual([v.tabs, v.castles, v.main], [[], [], null]);
    assert.deepEqual(screens(input, WHO), { code: { moves: false }, graph: [], bars: [] });
  }
});

test("1 to 5 side quests: a tab, a castle on the table and a row each, inside the screens", () => {
  for (let n = 1; n <= 5; n++) {
    const v = sideView(many(n)), s = screens(many(n), WHO);
    assert.equal(v.show, true);
    assert.equal(v.tabs.length, n);
    assert.equal(v.castles.length, n);
    assert.equal(v.main.words, n === 1 ? "1 side quest" : "Quest 2 needs you"); // the second one asks, and the board's main tab says so
    assert.equal(s.bars.filter((b) => b.w === 2).length, n);
    for (const c of v.castles) assert.ok(c.x >= 126 && c.x + c.w <= 238, `castle at ${c.x}`);
    for (let i = 1; i < n; i++) assert.ok(v.castles[i].x >= v.castles[i - 1].x + 18, "castles apart");
    for (const b of s.graph) assert.ok(b.x >= 24 && b.x + b.w <= 104 && b.y >= 20 && b.y + b.h <= 50, `graph ${n}: ${JSON.stringify(b)}`);
    for (const b of s.bars) assert.ok(b.x >= 68 && b.x + b.w <= 100 && b.y >= 56 && b.y + b.h <= 68, `bars ${n}: ${JSON.stringify(b)}`);
  }
});

test("the castles and the rows are where the approved board puts them", () => {
  assert.deepEqual(sideView(many(3)).castles.map((c) => [c.file, c.x, c.y]), [["working-1.png", 133, 38], ["needs.png", 170, 38], ["waiting.png", 207, 38]]);
  assert.equal(sideView(many(1)).castles[0].x, 170);
  assert.deepEqual(screens(many(3), WHO).bars.filter((b) => b.w === 2).map((b) => [b.y, b.h]), [[58, 2], [61, 2], [64, 2]]);
  assert.deepEqual(screens(many(5), WHO).bars.filter((b) => b.w === 2).map((b) => [b.y, b.h]), [[57, 1], [59, 1], [61, 1], [63, 1], [65, 1]]);
});

test("more than 5 side quests: the first 5, and how many are left over in the main tab", () => {
  const input = { sideQuests: Array.from({ length: 7 }, (_, i) => quest({ id: `s${i}` })) };
  const v = sideView(input);
  assert.equal(v.tabs.length, 5);
  assert.equal(v.main.words, "7 side quests, 2 not shown");
});

test("a side quest that is added or finished leaves the room's size, door and places alone", () => {
  const before = JSON.stringify(MAP_KEEP);
  for (let n = 0; n <= 5; n++) sideView(many(n));
  assert.equal(JSON.stringify(MAP_KEEP), before);
});

// ---- what the data says, and nothing else ----

test("each state has its words", () => {
  assert.equal(words(quest()), "2 working");
  assert.equal(words(quest({ working: undefined })), "working");
  assert.equal(words(quest({ state: "needs" })), "needs you");
  assert.equal(words(quest({ state: "needs", needs: ["engine", "look"] })), "needs you: engine, look");
  assert.equal(words(quest({ state: "done" })), "done");
  assert.equal(words(quest({ state: "waiting" })), "waiting");
  assert.equal(words(quest({ state: "stopped" })), "stopped");
  assert.equal(words(quest({ state: "stopped", reason: "Tests failed twice." })), "stopped: Tests failed twice.");
  const waits = sideView({ sideQuests: [quest({ id: "s1", name: "Trust" }), quest({ id: "s2", state: "waiting", waitsFor: "s1" })] });
  assert.equal(waits.tabs[1].words, "waits for Trust");
  assert.equal(words(quest({ state: "waiting", waitsFor: "nobody" })), "waiting");
});

test("a tab that needs you says so in words, and only it is marked", () => {
  const v = sideView(many(3));
  assert.deepEqual(v.tabs.map((t) => t.ask), [false, true, false]);
  assert.match(v.tabs[1].words, /needs you/);
});

test("a stopped side quest gets the waiting castle and no fifth one", () => {
  assert.equal(sideView({ sideQuests: [quest({ state: "stopped" })] }).castles[0].file, "waiting.png");
});

test("missing or odd data is unknown, with no castle, branch or progress made up", () => {
  for (const q of [{}, null, 7, { name: 5, state: "exploding" }, quest({ state: undefined })]) {
    const input = { sideQuests: [q] };
    const v = sideView(input), s = screens(input, WHO);
    assert.equal(v.tabs[0].state, "unknown");
    assert.equal(v.tabs[0].words, "unknown");
    assert.deepEqual(v.castles, [null]);
    assert.equal(s.graph.filter((b) => b.quest !== undefined).length, 0);
  }
  assert.equal(sideView({ sideQuests: [{ state: "done" }] }).tabs[0].name, "unknown");
  for (const steps of [undefined, {}, { done: 2 }, { done: "2", total: 6 }, { done: 9, total: 6 }, { done: -1, total: 6 }, { done: 0, total: 0 }]) {
    const s = screens({ sideQuests: [quest({ steps })] }, WHO);
    assert.equal(s.bars.length, 1, `no blocks for ${JSON.stringify(steps)}`); // the row's marker only
    assert.equal(s.graph.filter((b) => b.w === 3 && b.quest === 0).length, 0, "no dots");
  }
  for (const working of [-1, 1.5, "2", null]) assert.equal(words(quest({ working })), "working");
});

test("one dot and one block for each finished step, scaled when there are more than seven", () => {
  const count = (steps, state = "waiting") => {
    const s = screens({ sideQuests: [quest({ state, steps })] }, WHO);
    return [s.graph.filter((b) => b.w === 3 && b.quest === 0).length, s.bars.filter((b) => b.w === 3 && b.bg === "#d9a850").length];
  };
  assert.deepEqual(count({ done: 4, total: 6 }), [4, 4]);
  assert.deepEqual(count({ done: 7, total: 14 }), [3, 3]);
  assert.deepEqual(count({ done: 14, total: 14 }), [7, 7]);
  assert.deepEqual(count({ done: 13, total: 14 }), [6, 6]); // never full before the last step
  assert.deepEqual(count({ done: 4, total: 6 }, "working"), [5, 5]); // and the step in progress
});

test("the branch and the castle have the side quest's colour; a finished branch joins the line again", () => {
  const v = screens(many(5), WHO);
  const hues = [0, 1, 2, 3, 4].map((i) => [...new Set(v.graph.filter((b) => b.quest === i).map((b) => b.bg))]);
  assert.deepEqual(hues, [["#5a9df5"], ["#f5b04a"], ["#5d6675"], ["#3fbf80"], ["#5d6675"]]);
  const down = (i) => v.graph.filter((b) => b.quest === i && b.w === 1 && b.h > 1).length;
  assert.deepEqual([0, 3].map(down), [1, 2]);
});

test("long names are cut for the tab and kept whole beside it", () => {
  const name = "Side quests with their own coordinators and a very long name indeed";
  const t = sideView({ sideQuests: [quest({ name })] }).tabs[0];
  assert.equal(t.name, name);
  assert.ok([...t.label].length <= 24 && t.label.endsWith("…"));
  const w = sideView({ sideQuests: [quest({ id: "a", name }), quest({ state: "waiting", waitsFor: "a" })] }).tabs[1].words;
  assert.equal(w, `waits for ${t.label}`);
});

// ---- the screens move only while somebody sits there ----

const moving = (s) => (s.code.moves ? 1 : 0) + [...s.graph, ...s.bars].filter((b) => b.blink).length;

test("nothing moves when nobody sits there, or with reduced motion, or when nothing is said", () => {
  assert.ok(moving(screens(many(3), WHO)) > 1);
  for (const who of [{ seated: false, reduced: false }, { seated: true, reduced: true }, {}, undefined]) assert.equal(moving(screens(many(3), who)), 0, JSON.stringify(who));
});

test("only a working side quest that is not paused out has a step that blinks", () => {
  const blinks = (q, extra) => screens({ sideQuests: [quest(q)], ...extra }, WHO).bars.filter((b) => b.blink).length;
  assert.equal(blinks({}), 1);
  for (const state of ["needs", "waiting", "done", "stopped", "odd"]) assert.equal(blinks({ state }), 0, state);
  assert.equal(blinks({ steps: { done: 6, total: 6 } }), 0);
  assert.equal(blinks({ paused: { by: "you", finishing: [] } }), 0);
  assert.equal(blinks({ paused: { by: "you", finishing: ["engine"] } }), 1);
});

// ---- pause and resume ----

const now = new Date(2026, 11, 22, 9, 0).getTime(), at = (day, h, m) => new Date(2026, 11, day, h, m).getTime();

test("Pause and Resume say why, and what is still finishing", () => {
  assert.deepEqual(pauseControl(undefined, { now }), { state: "running", button: "Pause", words: "" });
  assert.deepEqual(pauseControl({ by: "you", finishing: ["engine", "checker"] }, { now }),
    { state: "paused", button: "Resume", words: "Paused by you. Still finishing: engine, checker." });
  assert.equal(pauseControl({ by: "you", finishing: [] }, { now }).words, "Paused by you. Nothing is still running.");
  assert.equal(pauseControl({ by: "you" }, { now }).words, "Paused by you. What is still finishing is unknown.");
  assert.equal(pauseControl({ by: "you", finishing: ["a", "b", "c", "d", "e"] }, { now }).words, "Paused by you. Still finishing: a, b, c and 2 more.");
});

test("a quota pause says when the quota comes back, with the day when it is not today", () => {
  const say = (until) => pauseControl({ by: "quota", until, finishing: [] }, { now }).words;
  assert.equal(say(at(22, 14, 20)), "Paused at your quota limit. Quota comes back at 14:20. Nothing is still running.");
  assert.equal(say(at(23, 8, 5)), "Paused at your quota limit. Quota comes back tomorrow at 08:05. Nothing is still running.");
  assert.equal(say(at(29, 14, 20)), "Paused at your quota limit. Quota comes back Tue 29 Dec at 14:20. Nothing is still running.");
  assert.equal(say(new Date(2027, 0, 12, 0, 0).getTime()), "Paused at your quota limit. Quota comes back Tue 12 Jan at 00:00. Nothing is still running.");
  for (const until of [undefined, "14:20", NaN, -5, 1e20]) assert.equal(say(until), "Paused at your quota limit. When the quota comes back is unknown. Nothing is still running.", String(until));
});

test("an odd pause is unknown and offers no button", () => {
  for (const p of [true, "yes", {}, { by: "someone" }]) assert.deepEqual(pauseControl(p, { now }), { state: "unknown", button: null, words: "Pause state unknown." }, JSON.stringify(p));
});

test("the whole quest and each side quest pause on their own; a finished or stopped one has no button", () => {
  const input = { paused: { by: "you", finishing: ["engine"] }, sideQuests: [quest(), quest({ id: "s2", paused: { by: "quota", finishing: [] } }), quest({ id: "s3", state: "done" }), quest({ id: "s4", state: "stopped" })] };
  const v = sideView(input, { now });
  assert.equal(v.main.pause.button, "Resume");
  assert.deepEqual(v.tabs[0].pause, { state: "paused", button: null, words: "Paused with the whole quest." });
  assert.equal(v.tabs[1].pause.button, "Resume");
  assert.equal(v.tabs[2].pause.button, null);
  assert.equal(v.tabs[3].pause.button, null);
  assert.equal(sideView({ sideQuests: [quest()] }, { now }).tabs[0].pause.button, "Pause");
});

test("a paused side quest keeps working until its agents finish, then stands still and says so", () => {
  const one = (finishing, extra = {}) => sideView({ sideQuests: [quest({ paused: { by: "you", finishing }, ...extra })] }, { now });
  assert.equal(one(["engine"]).castles[0].file, "working-1.png");
  assert.equal(one(["engine"]).tabs[0].words, "pausing");
  assert.equal(one([]).castles[0].file, "waiting.png");
  assert.equal(one([]).tabs[0].words, "paused");
  assert.equal(one([], { state: "needs" }).castles[0].file, "needs.png");
  assert.equal(one([], { state: "needs" }).tabs[0].words, "needs you");
  assert.equal(sideView({ paused: { by: "you", finishing: [] }, sideQuests: [quest()] }, { now }).main.words, "paused");
});

// ---- readable ----

test("tab text, which the pause words use too, is at least 4.5:1 on every background it can be on", () => {
  const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const bg of [TAB_COLORS.bg, TAB_COLORS.hover, TAB_COLORS.picked])
    for (const fg of [TAB_COLORS.name, TAB_COLORS.pickedName, TAB_COLORS.words, TAB_COLORS.ask]) assert.ok(ratio(fg, bg) >= 4.5, `${fg} on ${bg}: ${ratio(fg, bg).toFixed(2)}`);
});

test("no text has an em dash", () => {
  assert.doesNotMatch(fs.readFileSync(path.join(here, "../mod/side-view.js"), "utf8"), /—/);
});

test("an odd pause of the whole quest changes nothing about a side quest and is unknown everywhere", () => {
  const v = sideView({ paused: { by: "someone" }, sideQuests: [quest()] }, { now });
  assert.equal(v.tabs[0].words, "2 working");
  assert.equal(v.castles[0].file, "working-1.png");
  assert.equal(v.tabs[0].pause.state, "unknown");
  assert.equal(v.tabs[0].pause.button, null);
  assert.equal(v.main.words, "1 side quest");
});

test("a side quest is never said to wait for itself", () => {
  assert.equal(words(quest({ state: "waiting", waitsFor: "s1" })), "waiting");
});

test("a side quest with fewer than seven steps is full when its steps are", () => {
  const s = screens({ sideQuests: [quest({ state: "done", steps: { done: 4, total: 4 } })] }, WHO);
  const blocks = s.bars.filter((b) => b.w === 3);
  assert.equal(blocks.length, 4);
  assert.ok(blocks.every((b) => b.bg === "#d9a850"));
  const dots = s.graph.filter((b) => b.w === 3 && b.quest === 0), joins = s.graph.filter((b) => b.w === 1 && b.quest === 0);
  assert.equal(joins[1].x, Math.max(...dots.map((d) => d.x)) + 1 + 5 - 0, "the line joins right after the last dot");
  assert.equal(screens({ sideQuests: [quest({ state: "done", steps: undefined })] }, WHO).graph.filter((b) => b.w === 1 && b.quest === 0)[1].x, 34 + 5 + 7 * 6);
});

test("a pause stands a side quest still only when the data says nobody is at work", () => {
  const of = (q, paused) => sideView({ paused, sideQuests: [quest(q)] }, { now });
  for (const v of [of({ working: undefined, paused: { by: "you" } }), of({ working: undefined }, { by: "you" }), of({ working: undefined }, { by: "you", finishing: ["engine"] })])
    assert.equal(v.castles[0].file, "working-1.png");
  for (const v of [of({ working: 0, paused: { by: "you" } }), of({ paused: { by: "you", finishing: [] } }), of({ working: 0 }, { by: "you", finishing: ["engine"] }), of({}, { by: "you", finishing: [] })]) {
    assert.equal(v.castles[0].file, "waiting.png");
    assert.equal(v.tabs[0].words, "paused");
  }
  assert.equal(of({ working: undefined, paused: { by: "you" } }).tabs[0].words, "paused");
  assert.equal(of({ paused: { by: "you" } }).tabs[0].words, "pausing");
  assert.equal(of({ paused: { by: "you", finishing: ["engine"] } }).main.words, "1 side quest");
  assert.equal(of({ working: undefined }, { by: "you" }).main.words, "paused");
});

test("a quota time that has passed is said in the past", () => {
  const say = (until) => pauseControl({ by: "quota", until, finishing: [] }, { now }).words;
  assert.equal(say(at(22, 8, 0)), "Paused at your quota limit. Quota came back at 08:00. Nothing is still running.");
  assert.equal(say(at(21, 14, 20)), "Paused at your quota limit. Quota came back yesterday at 14:20. Nothing is still running.");
  assert.equal(say(at(15, 14, 20)), "Paused at your quota limit. Quota came back Tue 15 Dec at 14:20. Nothing is still running.");
});

test("someone waiting for you turns a working or waiting side quest into one that needs you, not a finished one", () => {
  for (const state of ["working", "waiting"]) {
    const v = sideView({ sideQuests: [quest({ state, needs: ["engine"] })] });
    assert.equal(v.tabs[0].state, "needs");
    assert.equal(v.castles[0].file, "needs.png");
  }
  assert.equal(sideView({ sideQuests: [quest({ state: "done", needs: ["engine"] })] }).tabs[0].state, "done");
});

test("the main tab says who needs you, as the board does", () => {
  const v = sideView({ sideQuests: [quest({ name: "Trust", state: "needs" }), quest({ id: "s2" })] });
  assert.deepEqual([v.main.words, v.main.ask, v.main.dot], ["Trust needs you", true, "#f5b86a"]);
  assert.equal(v.tabs[0].dot, "#f5b86a");
  assert.equal(sideView(many(1)).main.ask, false);
  assert.equal(sideView(many(1)).main.dot, "#34d399");
  assert.equal(sideView({ sideQuests: [quest({ state: "needs" }), quest({ id: "s2", state: "needs" })] }).main.words, "2 side quests need you");
  assert.equal(sideView({ sideQuests: [quest({ state: "done" })] }).tabs[0].dot, "#34d399");
});

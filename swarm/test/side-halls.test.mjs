// Side halls: the orchestrator's room, what the Hall shows for 0 to 5 side quests, and who is in which house.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { HALL } from "../mod/hall-data.js";
import { findPath, isWalkable, slotOf, roomData, assignRooms, newHallMemo, mergeMemo, fitStage } from "../mod/hall.js";
import { frontOf } from "../mod/house.js";
import { doing, labelRects } from "../mod/labels.js";
import {
  MAP_KEEP, VISITOR_SLOTS, TAB_COLORS, sideView, screens, pauseControl, orchestratorSlot, houses,
} from "../mod/side-view.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const DESIGN = path.join(here, "../design/orchestrator"), MOD_ASSETS = path.join(here, "../mod/assets");
// The room's pictures lie where the house looks for every room: its picture with the house's, its furniture with the hall's.
const ROOM_PNG = path.join(MOD_ASSETS, "house/room-orchestrator.png"), ASSETS = path.join(MOD_ASSETS, "hall/orchestrator");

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
    assert.deepEqual(fs.readdirSync(path.join(out, "hall/orchestrator")).sort(), fs.readdirSync(ASSETS).sort());
    assert.deepEqual(fs.readdirSync(path.join(out, "house")), ["room-orchestrator.png"]);
    for (const f of fs.readdirSync(ASSETS)) assert.ok(png(path.join(out, "hall/orchestrator", f)).raw.equals(png(path.join(ASSETS, f)).raw), f);
    assert.ok(png(path.join(out, "house/room-orchestrator.png")).raw.equals(png(ROOM_PNG).raw), "the room");
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test("every picture the room and the castles name is there, three pixels to the art pixel", () => {
  for (const [file, , , w, h] of MAP_KEEP.furn) assert.deepEqual([png(path.join(ASSETS, file)).w, png(path.join(ASSETS, file)).h], [3 * w, 3 * h], file);
  for (let n = 1; n <= 5; n++) for (const c of sideView(many(n)).castles) if (c) assert.deepEqual([png(path.join(ASSETS, c.file)).w, c.w, c.h], [72, 24, 32], c.file);
  const room = png(ROOM_PNG);
  assert.deepEqual([room.w, room.h], [3 * (12 + 256 + 16), 3 * 160]); // the Keep's baked picture: room, pillars, shadow
});

// ---- 0 to 5 side quests ----

test("no side quests shows nothing at all", () => {
  for (const input of [undefined, null, {}, { sideQuests: [] }, { sideQuests: "three" }]) {
    const v = sideView(input);
    assert.equal(v.show, false);
    assert.deepEqual([v.tabs, v.castles, v.main], [[], [], null]);
    assert.deepEqual(screens(input, WHO), { graph: [], bars: [] });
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
  assert.equal(words(quest({ state: "waiting", reason: "Trust changes the same files." })), "waiting: Trust changes the same files.");
  assert.equal(sideView({ sideQuests: [quest({ reason: "No open steps: case 2 is not passed." })] }).tabs[0].reason, "No open steps: case 2 is not passed.");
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

const moving = (s) => [...s.graph, ...s.bars].filter((b) => b.blink).length;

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
  assert.equal(sideView({ sideQuests: [quest({ state: "needs" }), quest({ id: "s2", state: "needs" })] }).main.words, "2 need you");
  assert.equal(sideView({ sideQuests: [quest({ state: "done" })] }).tabs[0].dot, "#34d399");
});

// ---- who is in which house ----

const node = (name, over = {}) => ({ name, status: "working", isCoordinator: name === "coordinator", role: "worker", workspace: "worktree", trouble: null, ...over });
const lead = (name, over) => node(name, { role: "coordinator", ...over });
const CREW = () => [node("coordinator"), node("scout", { role: "researcher" }), lead("trust"), node("t1"), lead("tools"), node("o1")];
const VIEW = (over = {}) => ({
  sideQuests: [{ id: "s1", name: "Trust", state: "working" }, { id: "s2", name: "Toolbox", state: "working" }],
  members: { trust: "s1", t1: "s1", tools: "s2", o1: "s2" }, ...over,
});
const inMain = (h) => h.main.map((n) => n.name).sort();
const inSide = (h, id) => h.sides[id].map((n) => n.name).sort();
const set = (crew, name, over) => crew.map((n) => (n.name === name ? { ...n, ...over } : n));

test("without side quests everybody is in the one house, exactly as given", () => {
  const crew = CREW();
  for (const view of [undefined, null, {}, { sideQuests: [], members: {} }, { error: "cannot be read" }]) {
    const h = houses(crew, view);
    assert.equal(h.main, crew, JSON.stringify(view));
    assert.deepEqual(h.sides, {});
  }
});

test("each side quest has its house with its coordinator at the desk; the orchestrator and the others stay in the main hall", () => {
  const h = houses(CREW(), VIEW());
  assert.deepEqual(inMain(h), ["coordinator", "scout"]);
  assert.deepEqual([inSide(h, "s1"), inSide(h, "s2")], [["t1", "trust"], ["o1", "tools"]]);
  assert.deepEqual(h.sides.s1.filter((n) => n.desk).map((n) => n.name), ["trust"]);
  assert.equal(h.main.find((n) => n.name === "coordinator").title, "Orchestrator");
});

test("done and needing you sit in the main hall, whichever side quest; stuck, crashed and out of quota stay at home", () => {
  let crew = set(set(CREW(), "t1", { status: "done" }), "o1", { status: "blocked" });
  assert.deepEqual(inMain(houses(crew, VIEW())), ["coordinator", "o1", "scout", "t1"]);
  crew = set(set(CREW(), "t1", { status: "blocked", trouble: "stuck" }), "o1", { status: "rate_limited" });
  assert.deepEqual(inMain(houses(crew, VIEW())), ["coordinator", "scout"]);
  // Named by the engine as waiting for you, though its chat only looks idle.
  const view = VIEW();
  view.sideQuests[0] = { ...view.sideQuests[0], state: "needs", needs: ["t1"] };
  const h = houses(CREW(), view);
  assert.ok(inMain(h).includes("t1"));
  assert.equal(h.main.find((n) => n.name === "t1").status, "blocked");
});

test("a paused side quest's agents rest at the main Hearth once they have finished their step", () => {
  const paused = (finishing) => {
    const view = VIEW();
    view.sideQuests[0].paused = { by: "you", ...(finishing ? { finishing } : {}) };
    return houses(CREW(), view);
  };
  assert.deepEqual(inMain(paused([])), ["coordinator", "scout", "t1", "trust"]);
  assert.deepEqual(paused([]).main.filter((n) => n.resting).map((n) => n.name).sort(), ["t1", "trust"]);
  assert.deepEqual(inSide(paused(["t1"]), "s1"), ["t1", "trust"], "a coordinator stays while somebody of its side quest is at work");
  assert.deepEqual(inSide(paused(), "s1"), ["t1", "trust"], "not known who is finishing: nobody is moved");
  assert.deepEqual(inSide(paused([]), "s2"), ["o1", "tools"]);
});

test("a whole quest pause rests everybody but the orchestrator; who waits for you stays at the Council", () => {
  const h = houses(set(CREW(), "o1", { status: "blocked" }), VIEW({ paused: { by: "you", finishing: ["t1"] } }));
  assert.deepEqual(h.main.filter((n) => n.resting).map((n) => n.name).sort(), ["scout", "tools"]);
  assert.ok(inMain(h).includes("o1"));
  assert.deepEqual(inSide(h, "s1"), ["t1", "trust"]);
  const alone = houses(CREW(), { paused: { by: "you", finishing: [] } });
  assert.deepEqual(alone.main.filter((n) => n.resting).map((n) => n.name).sort(), ["o1", "scout", "t1", "tools", "trust"]);
});

// ---- the rooms ----

const SIZES = [[650, 960], [900, 960], [1700, 2100]];
const MAP = { keep: "orchestrator" };
const spot = (r, name) => { const p = r.placements.get(name); return p && [p.card, p.slot]; };

test("the orchestrator's room takes the Keep's place, and no other room moves when it comes or goes", () => {
  const crew = [node("coordinator"), node("a"), node("b", { role: "researcher" }), node("c", { status: "done" })];
  const memo = newHallMemo("q");
  const before = [...assignRooms(crew, memo).built];
  const withMap = assignRooms(crew, memo, MAP);
  assert.deepEqual(withMap.built, before.map((c) => (c === "keep" ? "orchestrator" : c)));
  assert.deepEqual(spot(withMap, "coordinator"), ["orchestrator", "keep-1"]);
  for (const [w, h] of SIZES) {
    const a = fitStage(before, w, h).layout.cards, b = fitStage(withMap.built, w, h).layout.cards;
    for (const id of before) if (id !== "keep") assert.deepEqual([b[id].x, b[id].y], [a[id].x, a[id].y], `${id} at ${w}`);
  }
  assert.deepEqual(assignRooms(crew, memo).built, before);
});

test("a saved hall with a Keep never gets the orchestrator's room beside it", () => {
  const memo = newHallMemo("q");
  assert.ok(mergeMemo(memo, { v: 1, built: ["keep", "hearth"], seats: [] }));
  assert.deepEqual(assignRooms([node("coordinator")], memo, MAP).built, ["orchestrator", "hearth"]);
  const again = newHallMemo("q");
  assert.ok(mergeMemo(again, { v: 1, built: ["orchestrator", "hearth"], seats: [] }));
  assert.deepEqual(assignRooms([node("coordinator")], again).built, ["keep", "hearth"]);
});

test("while a coordinator reports, the orchestrator stands at the map and the visitor before it, then both go back", () => {
  const memo = newHallMemo("q"), crew = [node("coordinator"), lead("trust", { visiting: true })];
  const r = assignRooms(crew, memo, { ...MAP, reporting: true });
  assert.deepEqual(spot(r, "coordinator"), ["orchestrator", "map-1"]);
  assert.deepEqual(spot(r, "trust"), ["orchestrator", "stand-1"]);
  assert.equal(r.placements.get("coordinator").mode, "stand");
  assert.deepEqual(spot(assignRooms([node("coordinator")], memo, MAP), "coordinator"), ["orchestrator", "keep-1"]);
});

test("paused agents rest at the Hearth", () => {
  const r = assignRooms([node("coordinator"), node("a", { resting: true }), node("b", { resting: true, status: "waiting", role: "researcher" })], newHallMemo("q"));
  for (const n of ["a", "b"]) assert.equal(r.placements.get(n).card, "hearth");
  assert.equal(doing(node("a", { resting: true, status: "waiting" }), "hearth"), "paused");
});

test("a side quest's house never has a Council or a Hearth, whatever its agents do", () => {
  const all = [];
  for (const status of ["working", "waiting", "blocked", "done", "rate_limited", "idle"]) {
    for (const trouble of [null, "stuck", "crashed"]) {
      for (const role of ["worker", "researcher", "verifier"]) all.push(node(`${status}-${trouble}-${role}`, { status, trouble, role }));
    }
  }
  for (const stage of ["council", "forge", "keep"]) {
    for (const desk of [{}, { status: "blocked" }, { status: "done" }]) {
      const r = assignRooms([lead("trust", { desk: true, ...desk }), ...all], newHallMemo("q"), { side: true, stage, awaitingApproval: true, stuck: all.filter((n) => n.trouble).map((n) => n.name) });
      assert.equal(r.built[0], "keep");
      assert.ok(!r.built.includes("council") && !r.built.includes("hearth"), `${stage}: ${r.built.join()}`);
      for (const p of r.placements.values()) assert.ok(p.card !== "council" && p.card !== "hearth", p.card);
      assert.deepEqual(spot(r, "trust"), ["keep", "keep-1"]);
    }
  }
  const none = assignRooms([], newHallMemo("q"), { side: true });
  assert.deepEqual(none.built, ["keep"]);
});

test("the orchestrator's room's furniture stands in front of who is behind it", () => {
  const d = roomData("orchestrator");
  assert.equal(d.title, "Keep");
  for (const [file, x, y, w, h, z] of d.furn) assert.ok(frontOf("orchestrator", z - 1, { x: x + w / 2 - 8, y: y + h / 2 - 16, w: 16, h: 32 }).some((f) => f[0] === file), file);
});

test("the words under each desk", () => {
  assert.equal(doing(node("coordinator"), "orchestrator"), "overseeing");
  assert.equal(doing(node("trust", { role: "coordinator", desk: true }), "keep"), "coordinating");
  assert.equal(doing(node("coordinator"), "keep"), "coordinating");
});

test("under its desk the orchestrator's name keeps to the desk's side of the room, in two lines when that is narrow", () => {
  const { layout: L } = fitStage(["orchestrator", "hearth"], 650, 500), card = L.cards.orchestrator, wide = card.w * L.scale;
  const [hx, hy] = [card.x + card.w / 4, card.y + card.h / 2];
  const tag = (slot) => labelRects(L, [{ name: "Orchestrator", key: "coordinator", card: "orchestrator", slot, status: "overseeing", settled: true, hx, hy }])[0];
  const desk = tag("keep-1");
  assert.ok(desk.two && desk.width <= wide * 0.42 + 2, `${desk.width} of ${wide}`);
  assert.deepEqual([desk.text, desk.status], ["Orchestrator", "overseeing"], "both still said in full");
  assert.equal(tag("map-1").two, false, "at the map it has the whole room");
});

// ---- the panel ----

function element(kind, arg) {
  const node = { kind, arg, id: null, children: [], handlers: {}, calls: [] };
  const proxy = new Proxy(node, {
    get(t, prop) {
      if (prop === "__node") return t;
      if (prop === "then") return undefined; // an element an async function returns is not a promise
      if (prop === "id") return (v) => { t.id = v; return proxy; };
      if (prop === "child") return (c) => { t.children.push(c); return proxy; };
      if (prop === "children") return (a) => { t.children.push(...(a || [])); return proxy; };
      if (prop === "on_click") return (fn) => { t.handlers.click = fn; return proxy; };
      if (prop === "when") return (c, fn) => (c ? fn(proxy) : proxy);
      return (...args) => { t.calls.push([prop, ...args]); return proxy; };
    },
  });
  return proxy;
}
const each = (el, fn) => { const n = el?.__node ?? el; if (!n?.children) return; fn(n); n.children.forEach((c) => each(c, fn)); };
const all = (tree) => { const out = []; each(tree, (n) => out.push(n)); return out; };
const byId = (tree, id) => all(tree).find((n) => n.id === id) ?? null;
const ids = (tree) => all(tree).map((n) => n.id).filter(Boolean);
const textOf = (node) => { const out = []; const go = (n) => { if (typeof n === "string") out.push(n); else (n?.__node ?? n)?.children?.forEach(go); }; go(node); return out.join(" "); };

const MOCKS = {
  "gpui-kit": `export class View {} export const div = () => globalThis.__el("div"); export const image = (p) => globalThis.__el("image", p); export const svg = (p) => globalThis.__el("svg", p);`,
  "gpui-base": `const x = (k) => () => globalThis.__el(k); export const h_flex = x("h_flex"); export const v_flex = x("v_flex");
    export const ScrollHandle = { new: () => ({}) }; export const TextView = { markdown: (id) => globalThis.__el("textview").id(id) };
    export const Button = { new: (id) => globalThis.__el("button").id(id) }; export const Popover = { new: (id) => globalThis.__el("popover").id(id) };
    export const InputState = { new: () => ({ value: () => "", set_value() {}, on() {} }) }; export const Input = { new: x("input") };`,
  herdr: `const no = () => {}; export const appHome = () => "/h"; export const home = () => "/h"; export const window = () => ({ visible: true }); export const settings = () => ({ zoom: 1 });
    export const checking = () => false; export const closeOverlay = no; export const exec = async (cmd, args) => { if (globalThis.__exec) return globalThis.__exec(cmd, args); globalThis.__ran.push(args); return globalThis.__answer; };
    export const focused = () => ({ terminal: "t1" }); export const agents = () => []; export const nextCommand = () => globalThis.__command?.() ?? new Promise(no);
    export const notify = (n) => { globalThis.__toasts.push(n); }; export const openOverlay = no; export const run = no; export const readTextFile = async (f) => globalThis.__files?.[f] ?? null; export const writeTextFile = async (f, t) => { (globalThis.__wrote ||= []).push([f, t]); };
    export const shared = (k) => globalThis.__shared[k] ?? null; export const setShared = (k, v) => { globalThis.__shared[k] = v; return null; };
    export const spaces = () => []; export const terminals = () => []; export const theme = () => ({}); export const watchFolder = () => globalThis.__watch?.() ?? new Promise(no);`,
};
const OK = { code: 0, stdout: '{"ok":true,"data":{}}', stderr: "" };
const answer = (data) => ({ code: data.ok === false ? 1 : 0, stdout: JSON.stringify(data), stderr: "" });

const member = (name, role, status = "working") => ({ name, role, provider: "claude", workspace: role === "researcher" ? "reviewer" : "worktree", terminal: `t-${name}`, status });
const TEAM = () => ({ scout: member("scout", "researcher"), trust: member("trust", "coordinator"), t1: member("t1", "worker"), tools: member("tools", "coordinator"), o1: member("o1", "worker") });
const HALL_VIEW = (over = {}) => ({
  sideQuests: [{ id: "s1", name: "Trust", state: "working", working: 1, steps: { done: 1, total: 3 } }, { id: "s2", name: "Toolbox", state: "waiting", waitsFor: "s1", reason: "Trust changes the same files." }],
  members: { trust: "s1", t1: "s1", tools: "s2", o1: "s2" }, ...over,
});
const snap = (hallView, { posts = [], members = TEAM(), plan = {} } = {}) => ({
  ok: true, swarms: [], availableProviders: ["claude"],
  selected: { swarmId: "q1", source: "herdr-swarm", readOnly: false, plan: { title: "Big", stage: "forge", coordinator: { provider: "claude", terminal: "t1" }, ...plan }, members, posts, ...(hallView ? { hallView } : {}) },
});

async function panel(fn) {
  const module = (await import("node:module")).default;
  globalThis.__el = element;
  globalThis.__shared = {};
  globalThis.__ran = [];
  globalThis.__toasts = [];
  globalThis.__answer = OK;
  const hooks = module.registerHooks({
    resolve: (s, c, next) => (s in MOCKS ? { url: `side-mock:${s}`, shortCircuit: true } : next(s, c)),
    load: (u, c, next) => (u.startsWith("side-mock:") ? { format: "module", source: MOCKS[u.slice(10)], shortCircuit: true } : next(u, c)),
  });
  try {
    const { default: Studio } = await import("../mod/main.js");
    const open = () => {
      const view = new Studio(), pending = [];
      const cx = { notify() {}, spawn: (f) => pending.push(f), timer: { every: () => ({ cancel() {} }), after: () => ({ cancel() {} }) } };
      view.init({}, cx);
      pending.length = 0;
      view.widthPt = 900;
      view.heightPt = 960;
      const press = async (tree, id) => {
        const node = byId(tree, id);
        assert.ok(node, `no ${id}`);
        pending.length = 0; // only what this press starts is run
        node.handlers.click({}, cx);
        const job = pending.shift();
        if (job) await job(cx);
        pending.length = 0;
        return view.render(cx);
      };
      const step = (times = 1) => { for (let i = 0; i < times; i++) { view.lastWalk = Date.now() - 500; view.walk(cx); } return view.render(cx); };
      return { view, cx, press, step, show: (s) => { view.snapshot = s; return view.render(cx); } };
    };
    await fn(open);
  } finally { hooks.deregister(); }
}
const label = (node) => node?.calls.find((c) => c[0] === "accessibility_label")?.[1];
const sprites = (tree) => ids(tree).filter((id) => id.startsWith("spr-")).map((id) => id.slice(4)).sort();
const rooms = (tree) => ids(tree).filter((id) => id.startsWith("hall-card-")).map((id) => id.slice(10));
const loops = (tree, prefix) => all(tree).filter((n) => n.id?.startsWith(prefix) && n.calls.some((c) => c[0] === "loop")).length;

test("panel: a quest without side quests has no tab, no line and the plain Keep, and one Pause button", () => panel(async (open) => {
  for (const view of [undefined, {}]) {
    const tree = open().show(snap(view));
    assert.deepEqual(ids(tree).filter((id) => /side-|map-|pause-/.test(id)), []);
    assert.ok(rooms(tree).includes("keep") && !rooms(tree).includes("orchestrator"));
    assert.equal(label(byId(tree, "hall-pause")), "Pause");
    assert.equal(byId(tree, "hall-pause").kind, "button");
    assert.ok(byId(tree, "hall-pause").calls.some((c) => c[0] === "tab_index"));
  }
}));

test("panel: with side quests the main hall has the orchestrator's room and the tabs; a side quest's house has neither Council nor Hearth", () => panel(async (open) => {
  const p = open();
  let tree = p.show(snap(HALL_VIEW()));
  assert.ok(rooms(tree).includes("orchestrator") && !rooms(tree).includes("keep"), rooms(tree).join());
  assert.deepEqual(sprites(tree), ["coordinator", "scout"]);
  assert.match(textOf(tree), /Orchestrator/);
  assert.equal(label(byId(tree, "side-tab-main")), "Main hall, 2 side quests");
  assert.equal(label(byId(tree, "side-tab-s2")), "Toolbox, waits for Trust");
  assert.equal(byId(tree, "side-tab-s1").kind, "button");
  assert.equal(all(tree).filter((n) => n.kind === "image" && /hall\/orchestrator\/(working|waiting)/.test(n.arg)).length, 2, "a castle each");
  assert.ok(byId(tree, "map-bar-0") && byId(tree, "map-graph-0"));
  tree = await p.press(tree, "side-tab-s1");
  assert.deepEqual(sprites(tree), ["t1", "trust"]);
  assert.equal(rooms(tree)[0], "keep");
  assert.ok(!rooms(tree).includes("council") && !rooms(tree).includes("hearth") && !rooms(tree).includes("orchestrator"), rooms(tree).join());
  assert.match(textOf(tree), /Coordinator/);
  assert.equal(byId(tree, "map-bar-0"), null);
  tree = await p.press(tree, "side-tab-main");
  assert.deepEqual(sprites(tree), ["coordinator", "scout"]);
  // Someone from a side quest who waits for you sits at the main Council.
  tree = p.show(snap(HALL_VIEW(), { members: { ...TEAM(), o1: member("o1", "worker", "blocked") } }));
  assert.ok(rooms(tree).includes("council"));
  assert.deepEqual(sprites(tree), ["coordinator", "o1", "scout"]);
}));

test("panel: Pause and Resume run the person's commands, for the whole quest and for each side quest", () => panel(async (open) => {
  const p = open();
  let tree = p.show(snap(undefined));
  await p.press(tree, "hall-pause");
  assert.deepEqual(globalThis.__ran.at(-1), ["pause", "q1"]);
  tree = p.show(snap({ paused: { by: "quota", finishing: ["t1"] } }));
  assert.equal(label(byId(tree, "hall-pause")), "Resume");
  assert.match(textOf(byId(tree, "pause-line")), /Paused at your quota limit\. .* Still finishing: t1\./);
  await p.press(tree, "hall-pause");
  assert.deepEqual(globalThis.__ran.at(-1), ["resume", "q1", "--seen", "quota"]);

  tree = p.show(snap(HALL_VIEW()));
  assert.equal(label(byId(tree, "hall-pause")), "Pause all");
  tree = await p.press(tree, "side-tab-s1");
  assert.equal(label(byId(tree, "side-pause")), "Pause Trust");
  await p.press(tree, "side-pause");
  assert.deepEqual(globalThis.__ran.at(-1), ["pause", "q1", "s1"]);

  const view = HALL_VIEW();
  view.sideQuests[0].paused = { by: "you", finishing: ["t1"] };
  tree = p.show(snap(view));
  assert.equal(label(byId(tree, "side-pause")), "Resume Trust");
  assert.match(textOf(byId(tree, "pause-line")), /Paused by you\. Still finishing: t1\./);
  await p.press(tree, "side-pause");
  assert.deepEqual(globalThis.__ran.at(-1), ["resume", "q1", "s1"]);

  tree = await p.press(tree, "side-tab-s2");
  assert.match(textOf(byId(tree, "pause-line")), /Trust changes the same files\./, "why it waits");
  tree = p.show(snap(HALL_VIEW({ paused: { by: "you", finishing: [] } })));
  assert.equal(byId(tree, "side-pause"), null, "no button of its own while the whole quest is paused");
  assert.match(textOf(byId(tree, "pause-line")), /Paused by you\. Nothing is still running\./);
}));

test("panel: a refused Pause shows the command's own words, and unreadable side quest lists show theirs", () => panel(async (open) => {
  const p = open();
  const words = "Only the person pauses and resumes, in the Quest panel. This terminal (t9) belongs to @trust.";
  globalThis.__answer = answer({ ok: false, error: words });
  let tree = p.show(snap(undefined));
  tree = await p.press(tree, "hall-pause");
  assert.equal(label(byId(tree, "pause-error")), words);
  assert.equal(byId(tree, "pause-words"), null, "no empty row above the words");
  globalThis.__answer = OK;
  tree = await p.press(tree, "hall-pause");
  assert.equal(byId(tree, "pause-error"), null, "the next press clears it");
  tree = p.show(snap({ error: "The saved lists of the side quests cannot be read." }));
  assert.match(textOf(byId(tree, "pause-line")), /saved lists of the side quests cannot be read/);
  assert.equal(label(byId(tree, "hall-pause")), "Pause");
  assert.ok(rooms(tree).includes("keep") && !byId(tree, "side-tabs"));
}));

test("panel: what an older session dropped and was put back is said in one line", () => panel(async (open) => {
  const text = "An older session saved this quest without what was approved. The approved values were put back.";
  const tree = open().show(snap(undefined, { plan: { putBack: { at: 1, fields: ["rules"], text } } }));
  assert.equal(textOf(byId(tree, "plan-put-back")), text);
  assert.equal(byId(open().show(snap(undefined)), "plan-put-back"), null);
}));

test("panel: Close without saving shows only when the copy failed, is never first, and sends withoutRecord, never force", () => panel((open) => clock(async (later) => {
  const done = Object.fromEntries(Object.entries(TEAM()).map(([n, m]) => [n, { ...m, status: "killed" }]));
  const posts = Object.keys(done).map((n, i) => ({ seq: i + 1, from: n, kind: "done", text: "in", ts: 1 }));
  const p = open(), quest = snap(undefined, { members: done, posts, plan: { stage: "keep" } });
  const sent = () => JSON.parse(globalThis.__ran.at(-1)[2]);
  let tree = p.show(quest);
  assert.equal(byId(tree, "close-without-saving"), null);
  globalThis.__answer = answer({ ok: false, error: "Refusing to kill @t1: uncommitted changes." });
  later(1);
  tree = await p.press(tree, "wrapup-stop");
  assert.equal(byId(tree, "close-without-saving"), null, "refused for another reason: the words and no such button");
  globalThis.__answer = answer({ ok: false, error: "Not closed: report.md could not be saved.", noRecord: true });
  later(1);
  tree = await p.press(tree, "wrapup-stop");
  assert.match(textOf(byId(tree, "not-closed")), /Not closed: report\.md could not be saved\./);
  const buttons = ids(byId(tree, "not-closed")).filter((id) => id.startsWith("close-"));
  assert.deepEqual(buttons, ["close-again", "close-without-saving"]);
  globalThis.__answer = answer({ ok: true, data: { removed: true, notSaved: "report.md could not be saved" } });
  later(1);
  await p.press(tree, "close-without-saving");
  assert.deepEqual(sent(), { swarm_id: "q1", name: "all", withoutRecord: true });
  assert.equal(globalThis.__toasts.at(-1).body, "Not saved: report.md could not be saved");
  globalThis.__answer = answer({ ok: true, data: { removed: true, record: { dir: "/notes/quests/q1" } } });
  tree = p.show(quest);
  later(1);
  await p.press(tree, "wrapup-stop");
  assert.deepEqual(sent(), { swarm_id: "q1", name: "all" });
  assert.equal(globalThis.__toasts.at(-1).body, "Records saved in /notes/quests/q1");
  // The quest pill's failed copy arrives through shared state, also when not everyone is done.
  globalThis.__shared["swarm.notclosed"] = { swarmId: "q1", text: "Not closed: no folder takes the copy." };
  assert.ok(byId(open().show(snap(undefined)), "close-without-saving"));
})));

test("panel: a coordinator that reports comes to the map, the orchestrator walks to it, and both go back", () => panel(async (open) => {
  const p = open();
  p.show(snap(HALL_VIEW()));
  p.step(2);
  const boss = () => p.view.actors.get("coordinator"), desk = slotOf("orchestrator", "keep-1"), map = slotOf("orchestrator", "map-1");
  assert.deepEqual([boss().col, boss().row], [desk.col, desk.row]);
  p.view.queueErrands();
  p.show(snap(HALL_VIEW(), { posts: [{ seq: 1, ts: Date.now(), from: "trust", to: ["coordinator"], text: "Trust is done" }] }));
  const seen = { atMap: false, said: false, visitor: false }, tags = new Set();
  let spoke = null;
  for (let i = 0; i < 200; i++) {
    p.step();
    const a = p.view.actors.get("trust");
    seen.visitor ||= Boolean(a);
    seen.atMap ||= boss().col === map.col && boss().row === map.row;
    seen.said ||= Boolean(a?.say);
    if (a?.say && !spoke) spoke = [a.col, a.row, boss().col, boss().row];
    const tag = a && byId(p.view.renderPeople(), "tag-trust");
    if (tag) tags.add(textOf(tag));
    // Standing or on the way: a tile is free floor, or the desk's chair.
    for (const x of p.view.actors.values()) if (x.card === "orchestrator" && !x.street) assert.ok(isWalkable("orchestrator", x.col, x.row) || (x.col === desk.col && x.row === desk.row), `${x.name} is in furniture at ${x.col},${x.row}`);
  }
  assert.deepEqual(seen, { atMap: true, said: true, visitor: true });
  const stand = slotOf("orchestrator", "stand-1");
  assert.deepEqual(spoke, [stand.col, stand.row, map.col, map.row], "it speaks once both stand at the map, not on the way");
  assert.deepEqual([...tags], ["Trust"], "a visitor is named after its side quest, with no status (board SideQuests)");
  assert.equal(p.view.actors.get("trust"), undefined, "gone back to its house");
  assert.deepEqual([boss().col, boss().row], [desk.col, desk.row], "back at the desk");
}));

test("panel: the screens move only while the orchestrator sits at its desk, and never with reduced motion", () => panel(async (open) => {
  const p = open();
  let tree = p.show(snap(HALL_VIEW()));
  assert.equal(loops(tree, "map-"), 0, "nobody has sat down yet");
  tree = p.step(2);
  assert.ok(loops(tree, "map-") > 0);
  p.view.reduceMotion = true;
  tree = p.step(2);
  assert.equal(loops(tree, "map-"), 0);
}));

test("panel: side quests arriving, growing and finishing move no other room, and the orchestrator does not leave by the gate", () => panel(async (open) => {
  const p = open();
  const places = (tree) => Object.fromEntries(rooms(tree).map((id) => [id, byId(tree, `hall-card-${id}`).calls.filter((c) => c[0] === "left" || c[0] === "top").map((c) => c.join(" ")).join(", ")]));
  p.show(snap(undefined));
  const before = places(p.step(2));
  assert.ok(before.keep && Object.keys(before).length > 3 && Object.values(before).every(Boolean), JSON.stringify(before));
  const same = (now, what) => { for (const [id, at] of Object.entries(before)) assert.equal(now[id === "keep" ? "orchestrator" : id], at, `${what}: ${id} moved`); };
  p.show(snap(HALL_VIEW()));
  const tree = p.step();
  const boss = p.view.actors.get("coordinator"), desk = slotOf("orchestrator", "keep-1");
  assert.deepEqual([boss.card, boss.col, boss.row, boss.street, boss.state !== "walk"], ["orchestrator", desk.col, desk.row, null, true], "it is simply at its desk");
  same(places(tree), "with side quests");
  const more = HALL_VIEW();
  more.sideQuests = [{ ...more.sideQuests[0], state: "done", working: 0 }, more.sideQuests[1], { id: "s3", name: "Late", state: "working", working: 1 }];
  p.show(snap(more));
  same(places(p.step(3)), "one finished, one added");
  p.show(snap(undefined));
  const back = places(p.step(2)), keep = slotOf("keep", "keep-1"), home = p.view.actors.get("coordinator");
  for (const [id, at] of Object.entries(before)) assert.equal(back[id], at, `side quests gone: ${id} moved`);
  assert.deepEqual([home.card, home.col, home.row, home.street], ["keep", keep.col, keep.row, null], "back at the Keep's desk");
}));

// ---- fix round 1 (check-side-halls, post 195) ----

const gone = (name, role) => ({ ...member(name, role), live: { state: "finished", reason: "exited" } });
const view1 = (s1 = {}, over = {}) => { const v = HALL_VIEW(over); Object.assign(v.sideQuests[0], s1); return v; };
const tabSays = (tree, id) => label(byId(tree, `side-tab-${id}`));
const cardOf = (p, name) => p.view.actors.get(name)?.card ?? null;
const redDot = (tree, id) => all(byId(tree, `side-tab-${id}`)).some((n) => n.calls.some((c) => c[0] === "bg" && c[1] === "#f87171"));
/** Runs the panel with a clock the test can push forward. */
const clock = async (fn) => {
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  try { await fn((sec) => { ahead += sec * 1000; }); } finally { Date.now = real; }
};
const post = (seq, from, to, text = "hello") => ({ seq, ts: Date.now(), from, to, text });
/** A panel that has seen the board once, then gets these posts. */
const posted = (p, posts, members = TEAM(), view = HALL_VIEW()) => {
  p.show(snap(view, { members }));
  p.step(2);
  p.view.queueErrands();
  p.show(snap(view, { members, posts }));
};

test("panel: the tabs say who needs you, from the same list that seats them at the Council", () => panel(async (open) => {
  const cases = [
    ["a finished side quest's agent", view1({ state: "done", working: 0 }), { ...TEAM(), t1: member("t1", "worker", "blocked") }, "t1", ["s1", "Trust, needs you: t1"], "Main hall, Trust needs you"],
    ["an agent of no side quest", view1(), { ...TEAM(), scout: member("scout", "researcher", "blocked") }, "scout", null, "Main hall, scout needs you"],
    ["live status error", view1(), { ...TEAM(), t1: { ...member("t1", "worker"), live: { state: "live", status: "error" } } }, "t1", ["s1", "Trust, needs you: t1"], "Main hall, Trust needs you"],
    ["one of each", view1(), { ...TEAM(), scout: member("scout", "researcher", "blocked"), t1: member("t1", "worker", "blocked") }, "scout", ["s1", "Trust, needs you: t1"], "Main hall, 2 need you"],
  ];
  for (const [what, view, members, who, side, main] of cases) {
    const p = open();
    p.show(snap(view, { members }));
    const tree = p.step(3);
    assert.equal(cardOf(p, who), "council", `${what}: sits at the Council`);
    if (side) assert.equal(tabSays(tree, side[0]), side[1], what);
    assert.equal(tabSays(tree, "main"), main, what);
  }
}));

test("panel: a crashed agent or side coordinator shows on its side quest's tab, in words", () => panel(async (open) => {
  for (const [name, role] of [["t1", "worker"], ["trust", "coordinator"]]) {
    const tree = open().show(snap(view1(), { members: { ...TEAM(), [name]: gone(name, role) } }));
    assert.equal(tabSays(tree, "s1"), `Trust, crashed: ${name}`);
    assert.ok(redDot(tree, "s1") && !redDot(tree, "s2"), "red on that tab only");
  }
}));

test("a paused tab has no blue dot, and the reason and the pause words are two sentences", () => {
  const v = sideView({ sideQuests: [quest({ paused: { by: "you", finishing: [] } })] });
  assert.equal(v.tabs[0].dot, "#6b7488");
});

test("panel: the reason and the pause words are two sentences, and a hole in the list breaks nothing", () => panel(async (open) => {
  const p = open();
  const view = view1({ reason: "The last step has not been tested", paused: { by: "you", finishing: [] } });
  let tree = p.show(snap(view));
  tree = await p.press(tree, "side-tab-s1");
  assert.match(textOf(byId(tree, "pause-line")), /has not been tested\. Paused by you\./);
  const holed = HALL_VIEW();
  holed.sideQuests = [null, ...holed.sideQuests];
  const q = open();
  posted(q, [post(1, "trust", ["coordinator"], "Trust is done")], TEAM(), holed);
  q.step(5);
  assert.ok(q.view.actors.get("trust"));
}));

test("panel: needs you is never cut off on the main tab, the name is", () => panel(async (open) => {
  const long = "A side quest whose name goes on and on";
  const tree = open().show(snap(view1({ name: long, state: "needs" }), { members: { ...TEAM(), t1: member("t1", "worker", "blocked") } }));
  const parts = all(byId(tree, "side-tab-main"));
  const tail = parts.find((n) => textOf(n) === "needs you" && n.calls.some((c) => c[0] === "flex_none"));
  assert.ok(tail, "needs you stands alone and never shrinks");
  assert.ok(parts.some((n) => textOf(n).endsWith("…") && n.calls.some((c) => c[0] === "truncate")), "the name is what gets cut");
}));

test("panel: the orchestrator goes back when the reporting coordinator closes or waits for you", () => panel(async (open) => {
  for (const [what, members] of [["closed", { ...TEAM(), trust: gone("trust", "coordinator") }], ["waits for you", { ...TEAM(), trust: member("trust", "coordinator", "blocked") }]]) {
    const p = open();
    posted(p, [post(1, "trust", ["coordinator"], "Trust is done")]);
    p.step(2);
    const slot = () => p.view.hallRooms.placements.get("coordinator").slot;
    assert.equal(slot(), "map-1", `${what}: first on the way to the map`);
    p.show(snap(HALL_VIEW(), { members, posts: [post(1, "trust", ["coordinator"], "Trust is done")] }));
    p.step();
    assert.equal(slot(), "keep-1", what);
  }
}));

test("panel: side coordinators who write to each other plan at the Council, then each goes back", () => panel((open) => clock(async (ahead) => {
  const p = open();
  posted(p, [post(1, "trust", ["tools"], "Can the Hall show it?")]);
  let talked = false;
  for (let i = 0; i < 300; i++) {
    p.step();
    const a = p.view.actors.get("trust");
    talked ||= a?.card === "council" && Boolean(a.say || a.errand);
  }
  assert.deepEqual([cardOf(p, "trust"), cardOf(p, "tools")], ["council", "council"]);
  assert.ok(talked, "it is said at the Council");
  const tree = p.view.renderPeople();
  assert.match(textOf(byId(tree, "tag-trust")), /Trust.*talking/, "by its side quest's name (board SideQuests)");
  ahead(60);
  p.step(3);
  assert.equal(cardOf(p, "trust"), "council", "still within the exchange");
  ahead(40);
  p.step(5);
  assert.deepEqual([cardOf(p, "trust"), cardOf(p, "tools")], [null, null], "90 s after the last post between them they are home");
  p.show(snap(HALL_VIEW(), { posts: [post(1, "trust", ["tools"])] }));
  const side = await p.press(p.view.render(p.cx), "side-tab-s1");
  assert.ok(sprites(side).includes("trust"), "back in its own house");
})));

test("panel: during the planning its coordinator is not in its own house, and needing you wins", () => panel((open) => clock(async (ahead) => {
  const p = open();
  posted(p, [post(1, "trust", ["tools"])]);
  p.step(3);
  let tree = await p.press(p.view.render(p.cx), "side-tab-s1");
  assert.ok(!sprites(tree).includes("trust") && sprites(tree).includes("t1"), sprites(tree).join(" "));
  tree = await p.press(tree, "side-tab-main");
  p.step(2);
  assert.equal(cardOf(p, "trust"), "council", "still there after a look at its house");
  p.show(snap(HALL_VIEW(), { members: { ...TEAM(), tools: member("tools", "coordinator", "blocked") }, posts: [post(1, "trust", ["tools"])] }));
  ahead(120);
  p.step(300);
  assert.deepEqual([cardOf(p, "trust"), cardOf(p, "tools")], [null, "council"], "who needs you stays");
  assert.match(textOf(byId(p.view.renderPeople(), "tag-tools")), /needs you/);
})));

test("panel: nothing but a post between side coordinators calls the planning", () => panel(async (open) => {
  for (const [what, extra] of [
    ["to a worker", post(1, "trust", ["t1"])],
    ["from the orchestrator", post(1, "coordinator", ["trust"])],
    ["a report", post(1, "trust", ["coordinator"])],
    ["to all", post(1, "trust", ["all"])],
    ["typed by the person", { ...post(1, "trust", ["tools"]), as_person: true }],
    ["a worker to a coordinator", post(1, "t1", ["tools"])],
  ]) {
    const p = open();
    posted(p, [extra]);
    p.step(3);
    assert.equal(cardOf(p, "tools"), null, what);
  }
}));

test("panel: a paused quest with damaged lists shows both, and offers Resume", () => panel(async (open) => {
  const p = open();
  const tree = p.show(snap({ error: "The saved lists of the side quests cannot be read.", paused: { by: "you" } }));
  assert.match(textOf(byId(tree, "pause-line")), /cannot be read\. Paused by you\./);
  assert.equal(label(byId(tree, "hall-pause")), "Resume");
  await p.press(tree, "hall-pause");
  assert.deepEqual(globalThis.__ran.at(-1), ["resume", "q1", "--seen", "you"]);
}));

test("panel: a refused Close without saving keeps the card and shows the reason on it", () => panel((open) => clock(async (later) => {
  for (const from of ["panel", "pill"]) {
    globalThis.__shared = {};
    const p = open(), quest = snap(undefined);
    if (from === "pill") globalThis.__shared["swarm.notclosed"] = { swarmId: "q1", text: "Not closed: no folder takes the copy." };
    let tree = p.show(quest);
    if (from === "panel") {
      globalThis.__answer = answer({ ok: false, error: "Not closed: no folder takes the copy.", noRecord: true });
      p.view.closeQuest("q1", {}, p.cx);
      p.view.notClosed = { swarmId: "q1", text: "Not closed: no folder takes the copy." };
      p.view.busyAction = null;
      tree = p.view.render(p.cx);
    }
    globalThis.__answer = answer({ ok: false, error: "@t1 was not stopped: it has uncommitted changes." });
    later(1);
    tree = await p.press(tree, "close-without-saving");
    assert.match(textOf(byId(tree, "not-closed")), /uncommitted changes/, `${from}: the reason stays on the card`);
    assert.equal(byId(tree, "close-without-saving"), null, "without the mark there is no such button");
    assert.ok(byId(tree, "close-again"));
    globalThis.__answer = OK;
    tree = p.show(quest);
    assert.match(textOf(byId(tree, "not-closed")), /uncommitted changes/, "the next poll leaves it");
    later(1);
    tree = await p.press(tree, "close-again");
    assert.equal(byId(tree, "not-closed"), null, `${from}: gone once it closed`);
  }
})));

test("no step blinks while nobody in that side quest works", () => {
  assert.equal(screens({ sideQuests: [quest({ working: 0 })] }, WHO).bars.filter((b) => b.blink).length, 0);
  assert.equal(screens({ sideQuests: [quest({ working: 0 })] }, WHO).graph.filter((b) => b.blink).length, 0);
});

test("panel: a newcomer to the main hall of a quest with side quests starts no summon nobody draws", () => panel(async (open) => {
  const p = open();
  p.show(snap(HALL_VIEW()));
  p.step(2);
  p.show(snap(HALL_VIEW(), { members: { ...TEAM(), late: member("late", "researcher") } }));
  p.step();
  assert.ok(p.view.actors.get("late"));
  assert.equal(p.view.summon, null);
}));

test("a challenger counts as a tester: its no keeps its step open", async () => {
  const { buildStudioViewState } = await import("../mod/view-state.js");
  const steps = (role) => {
    const s = snap(undefined, { members: { ch: member("ch", role, "waiting") }, posts: [{ seq: 1, from: "ch", kind: "review", text: "NOT VERIFIED step 1", ts: 1 }, { seq: 2, from: "ch", kind: "done", text: "done", ts: 2 }] });
    s.selected.tasks = [{ id: "1", title: "Challenge", owner: "ch" }];
    return buildStudioViewState(s, {}).progress.doneCount;
  };
  assert.deepEqual([steps("challenger"), steps("verifier"), steps("builder")], [0, 0, 1]);
});

// The six breaks the checker made that no test noticed.

test("panel: a finished side quest has no Pause button, and a house whose side quest went away is left", () => panel(async (open) => {
  const p = open();
  let tree = p.show(snap(view1({ state: "done", working: 0 })));
  tree = await p.press(tree, "side-tab-s1");
  assert.equal(byId(tree, "side-pause"), null);
  const view = HALL_VIEW();
  view.sideQuests = view.sideQuests.slice(1);
  tree = p.show(snap(view));
  assert.equal(p.view.house, "main");
  assert.ok(rooms(tree).includes("orchestrator"));
}));

test("panel: somebody who comes from another house is not summoned as new", () => panel(async (open) => {
  const p = open(), waits = { ...TEAM(), t1: member("t1", "worker", "blocked") };
  let tree = p.show(snap(HALL_VIEW(), { members: waits }));
  p.step(2);
  tree = await p.press(tree, "side-tab-s1");
  p.step(2);
  p.show(snap(HALL_VIEW()));
  p.step(2);
  assert.ok(p.view.actors.get("t1"), "it came home");
  assert.equal(p.view.summon, null);
}));

test("panel: the hall is saved only when it changed, with each side house's rooms and seats", () => panel(async (open) => {
  const p = open();
  globalThis.__wrote = [];
  let tree = p.show(snap(HALL_VIEW()));
  p.view.hallFileFor = p.view.hallLoaded = "q1";
  tree = await p.press(tree, "side-tab-s1");
  p.view.enterHouse("main");
  p.view.render(p.cx);
  p.view.syncHallFile("q1", p.cx);
  p.view.syncHallFile("q1", p.cx);
  assert.equal(globalThis.__wrote.length, 1, "nothing changed, nothing written");
  const saved = JSON.parse(globalThis.__wrote[0][1]);
  assert.ok(saved.sides?.s1?.built?.includes("keep") && Object.keys(saved.sides.s1.seats ?? {}).length, globalThis.__wrote[0][1]);
}));

test("panel: a report nobody can give is dropped after 45 s", () => panel((open) => clock(async (ahead) => {
  const p = open();
  posted(p, [post(1, "trust", ["coordinator"])]);
  p.view.queueErrands();
  assert.equal(p.view.reports.length, 1);
  p.view.actors.clear();
  ahead(46);
  assert.equal(p.view.runReport(), true);
  assert.equal(p.view.reports.length, 0);
})));

test("tabs: a side coordinator still typing keeps its side quest pausing under a whole pause", () => {
  // The engine counts workers in `working`; a typing side coordinator is only named in the pause's `finishing`.
  const view = (finishing) => HALL_VIEW({ paused: { by: "you", finishing }, sideQuests: [{ id: "s1", name: "Trust", state: "working", working: 0 }, { id: "s2", name: "Toolbox", state: "waiting", working: 0 }] });
  assert.deepEqual(sideView(view(["tools"])).tabs.map((t) => t.words), ["paused", "pausing"]);
  assert.deepEqual(sideView(view([])).tabs.map((t) => t.words), ["paused", "paused"]);
});

test("panel: an exchange already going on when the panel opens seats the side coordinators at the Council", () => panel((open) => {
  const p = open();
  p.show(snap(HALL_VIEW(), { members: TEAM(), posts: [post(1, "trust", ["tools"])] }));
  p.step(30);
  assert.deepEqual([cardOf(p, "trust"), cardOf(p, "tools")], ["council", "council"]);
  assert.equal(p.view.errandQueue.length, 0); // said before the panel looked: not said again
}));

test("panel: an old exchange seats nobody when the panel opens", () => panel((open) => {
  const p = open();
  p.show(snap(HALL_VIEW(), { members: TEAM(), posts: [{ ...post(1, "trust", ["tools"]), ts: Date.now() - 100000 }] }));
  p.step(30);
  assert.equal(cardOf(p, "trust"), null);
  assert.equal(p.view.meet.size, 0);
}));

// ---- fix round 2 ----

const ended = (name, role, reason) => ({ ...member(name, role), live: { state: "finished", reason, status: null } });
// The engine judges by the state, whatever the reason; only "killed" (somebody closed it) is no crash.
const DIED = ["exited", "stopped_by_restart", "holder_lost", "spawn_failed", "a_reason_hc_adds_later"];
const troubleIn = (p, name) => p.view.viewState().hallNodes.find((n) => n.name === name)?.trouble ?? null;

test("panel: every ended terminal but a closed one counts as a crash, with and without side quests", () => panel((open) => {
  for (const reason of [...DIED, "killed"]) {
    const died = DIED.includes(reason), members = { ...TEAM(), t1: ended("t1", "worker", reason) };
    const p = open();
    assert.equal(tabSays(p.show(snap(view1(), { members })), "s1") === "Trust, crashed: t1", died, reason);
    const plain = open();
    plain.show(snap(null, { members }));
    assert.equal(troubleIn(plain, "t1"), died ? "crashed" : null, `${reason} without side quests`);
  }
}));

test("panel: Nudge @all is not offered when nobody it would reach is there", () => panel((open) => {
  const stall = { stalled: true, reason: "All workers idle with unread mentions." };
  const offered = (members, stopped) => {
    const p = open(), s = snap(null, { members });
    s.selected.stall = { ...stall, ...(stopped ? { stopped } : {}) };
    p.show(s);
    return p.view.viewState().alert.actionLabel;
  };
  const down = () => Object.fromEntries(Object.entries(TEAM()).map(([n, m]) => [n, ended(n, m.role, "stopped_by_restart")]));
  assert.equal(offered(down()), null);
  assert.equal(offered({ ...down(), t1: { ...TEAM().t1, status: "killed" } }), null);
  assert.equal(offered({ ...down(), t1: TEAM().t1 }), "Nudge @all");
  assert.equal(offered({ ...down(), t1: TEAM().t1 }, ["t1"]), null, "the engine says its terminal is gone");
}));

test("panel: a report that also names another side coordinator still goes to the map", () => panel((open) => {
  const p = open();
  posted(p, [post(1, "trust", ["coordinator", "tools"], "Trust is done")]);
  p.step(2);
  assert.equal(p.view.hallRooms.placements.get("coordinator").slot, "map-1");
  assert.equal(p.view.meet.size, 0);
}));

/** Trust and Toolbox planning at the table, then the board as `after` says. Who of the two still sits there. */
const planningThen = (open, after = {}, view = HALL_VIEW(), to = ["tools"]) => {
  const p = open();
  posted(p, [post(1, "trust", to)]);
  p.step(30);
  assert.deepEqual([cardOf(p, "trust"), cardOf(p, "tools")], ["council", "council"]);
  p.show(snap(view, { members: { ...TEAM(), ...after }, posts: [post(1, "trust", to)] }));
  p.step(30);
  return ["trust", "tools"].filter((n) => cardOf(p, n) === "council");
};

test("panel: a side coordinator goes back when the one it plans with can't", () => panel((open) => {
  const paused = () => { const v = HALL_VIEW(); v.sideQuests[1].paused = { by: "you", finishing: [] }; return v; };
  const out = { ...member("tools", "coordinator"), rateLimit: { limited: true } };
  for (const [what, after, view] of [["crashed", { tools: gone("tools", "coordinator") }], ["closed", { tools: { ...member("tools", "coordinator"), status: "killed" } }], ["out of quota", { tools: out }], ["paused", {}, paused()]]) {
    assert.deepEqual(planningThen(open, after, view), [], what);
  }
  assert.deepEqual(planningThen(open, { tools: member("tools", "coordinator", "blocked") }), ["trust", "tools"], "needing you, it sits there too");
  const owed = () => { const v = HALL_VIEW(); v.sideQuests[1].state = "needs"; v.sideQuests[1].needs = ["tools"]; return v; };
  assert.deepEqual(planningThen(open, { tools: out }, owed()), ["trust", "tools"], "out of quota but waiting for you, it sits there too");
}));

test("panel: two of three go on planning when the third can't", () => panel((open) => {
  const view = () => { const v = HALL_VIEW(); v.sideQuests.push({ id: "s3", name: "Proof", state: "working", working: 1 }); v.members.proofs = "s3"; return v; };
  const members = { ...TEAM(), proofs: member("proofs", "coordinator") };
  const p = open();
  const posts = [post(1, "trust", ["tools", "proofs"])];
  posted(p, posts, members, view());
  p.step(30);
  p.show(snap(view(), { members: { ...members, proofs: gone("proofs", "coordinator") }, posts }));
  p.step(30);
  assert.deepEqual(["trust", "tools", "proofs"].map((n) => cardOf(p, n)).filter((c) => c === "council").length, 2);
}));

test("panel: one poll without an answer from hc keeps needs you and crashed, the second shows what it knows", () => panel(async (open) => {
  const p = open(), jobs = [], cx = { ...p.cx, spawn: (f) => jobs.push(f) };
  const poll = async (data) => { globalThis.__answer = answer(data); p.view.spawnRefresh(cx, [], "t1|/x"); await jobs.pop()(cx); return p.view.render(cx); };
  const live = (status) => ({ state: "live", status });
  const heard = { ...TEAM(), t1: { ...member("t1", "worker"), live: live("blocked") }, o1: gone("o1", "worker") };
  const silent = Object.fromEntries(Object.entries(heard).map(([n, { live: _, ...m }]) => [n, m]));
  const says = (tree) => [tabSays(tree, "s1"), tabSays(tree, "s2")];
  const known = ["Trust, needs you: t1", "Toolbox, crashed: o1"];
  assert.deepEqual(says(await poll(snap(view1(), { members: heard }))), known);
  assert.deepEqual(says(await poll(snap(view1(), { members: structuredClone(silent) }))), known, "first silent poll");
  assert.doesNotMatch(says(await poll(snap(view1(), { members: structuredClone(silent) }))).join(), /needs you|crashed/, "second");
  assert.deepEqual(says(await poll(snap(view1(), { members: heard }))), known);
}));

test("panel: the main tab counts people, as many as need you", () => panel((open) => {
  const blocked = (name, role = "worker") => member(name, role, "blocked");
  const view = () => { const v = view1(); v.members.t2 = "s1"; return v; };
  const p = open();
  p.show(snap(view(), { members: { ...TEAM(), t1: blocked("t1"), t2: blocked("t2"), scout: blocked("scout", "researcher") } }));
  const tree = p.step(5);
  assert.equal(tabSays(tree, "main"), "Main hall, 3 need you");
  assert.equal(["t1", "t2", "scout"].filter((n) => cardOf(p, n) === "council").length, 3);
}));

test("panel: the main tab takes the room it needs before it shortens a name", () => panel((open) => {
  const width = (members) => byId(open().show(snap(view1(), { members })), "side-tab-main").calls.filter((c) => c[0] === "min_w").at(-1)[1];
  assert.equal(width({ ...TEAM(), t1: member("t1", "worker", "blocked") }), 150);
  assert.equal(width(TEAM()), 0);
}));

test("panel: a coordinator finishes what it is saying before it leaves the table", () => panel((open) => clock(async (ahead) => {
  const p = open();
  posted(p, [post(1, "trust", ["tools"])]);
  const speaking = () => { const a = p.view.actors.get("trust"); return Boolean(a?.errand || a?.say); };
  for (let i = 0; i < 60 && !speaking(); i++) p.step();
  assert.ok(speaking(), "speaking");
  ahead(91);
  p.step();
  assert.ok(p.view.meet.has("trust"));
  assert.equal(cardOf(p, "trust"), "council");
})));

test("panel: a planning post to somebody who never comes does not wait for ever", () => panel((open) => clock(async (ahead) => {
  const p = open();
  posted(p, [post(1, "trust", ["tools"])], { ...TEAM(), tools: gone("tools", "coordinator") });
  p.step(2);
  assert.equal(p.view.errandQueue.length, 1);
  ahead(36);
  p.step();
  assert.equal(p.view.errandQueue.length, 0);
})));

test("panel: the orchestrator goes back when the reporting coordinator runs out of quota", () => panel((open) => {
  const p = open(), posts = [post(1, "trust", ["coordinator"], "Trust is done")];
  posted(p, posts);
  p.step(2);
  p.show(snap(HALL_VIEW(), { members: { ...TEAM(), trust: { ...member("trust", "coordinator"), rateLimit: { limited: true } } }, posts }));
  p.step();
  assert.equal(p.view.hallRooms.placements.get("coordinator").slot, "keep-1");
}));

test("a tab does not say needs you when nobody of its side quest sits at the Council", () => {
  const v = sideView({ sideQuests: [quest({ state: "needs" })] }, { asking: [], crashed: [] });
  assert.equal(v.tabs[0].ask, false);
  assert.equal(v.main.ask, false);
});

test("whoever plans at the table says talking, also while waiting", () => {
  assert.equal(doing({ meeting: true, status: "waiting" }, "council"), "talking");
});

test("panel: however an agent's terminal ended, its unfinished part is not done and it does not count as running", async () => {
  const { buildStudioViewState, questSummary, assignBays } = await import("../mod/view-state.js");
  const at = (name, role, reason) => ({ ...member(name, role), status: "working", live: { state: "finished", reason, status: null } });
  const members = (reason) => ({ a: at("a", "builder", reason), b: { ...member("b", "builder"), live: { state: "live", status: "idle" } }, c: at("c", "builder", reason) });
  for (const reason of DIED) {
    const selected = { swarmId: "q", plan: { title: "Q", stage: "forge" }, members: members(reason), planSteps: [{ id: 1, title: "Build it", workers: ["a", "b"] }], posts: [{ seq: 1, from: "b", kind: "done", text: "Done." }] };
    const view = buildStudioViewState({ selected }, {}, Date.now()), pill = questSummary(selected, assignBays(selected).workers, []);
    assert.deepEqual([view.progress.steps[0].status, pill.steps[0].status, view.now], ["blocked", "blocked", "Crashed: Build it"], `${reason}: it died at work`);
    assert.deepEqual([view.stats.working, view.progress.extra.running, pill.extra.running], [0, 0, 0], `${reason}: nobody dead is running`);
  }
});

// ---- after the last check (post 229) ----

test("panel: a tester whose terminal ended after its review has not crashed, a builder without a post has", async () => {
  const { buildStudioViewState, questSummary, assignBays } = await import("../mod/view-state.js");
  const at = (name, role) => ({ ...member(name, role), status: "working", live: { state: "finished", reason: "stopped_by_restart", status: null } });
  const read = (roles, posts, more = {}) => {
    const members = Object.fromEntries(Object.entries(roles).map(([n, r]) => [n, at(n, r)]));
    const selected = { swarmId: "q", plan: { title: "Q", stage: "forge" }, members, planSteps: [{ id: 1, title: "Build it", workers: Object.keys(roles) }], posts, ...more };
    const view = buildStudioViewState({ selected }, {}, Date.now()), pill = questSummary(selected, assignBays(selected).workers, []);
    return [view.progress.steps[0].status, pill.steps[0].status, view.hallNodes.filter((n) => n.trouble === "crashed").map((n) => n.name).join(" ")];
  };
  const no = { seq: 1, from: "first", kind: "review", text: "NOT VERIFIED: the save is lost." }, yes = { seq: 2, from: "second", kind: "review", text: "VERIFIED." };
  const testers = { first: "verifier", second: "verifier" };
  assert.deepEqual(read(testers, [no, yes]), ["done", "done", ""]);
  // Older than the posts the panel gets: a step's workers in earlierPosts, anybody else's verdict in earlierDone.
  assert.deepEqual(read(testers, [], { earlierPosts: [no, yes] })[2], "");
  assert.deepEqual(read(testers, [], { earlierDone: [no, yes] })[2], "");
  assert.deepEqual(read({ a: "builder" }, []), ["blocked", "blocked", "a"]);
  assert.deepEqual(read({ a: "builder", first: "verifier" }, [no])[2], "a", "somebody else's review is not its own");
  assert.deepEqual(read({ a: "builder", b: "builder" }, [{ seq: 1, from: "b", kind: "done", text: "Done." }]), ["blocked", "blocked", "a"], "beside a finished colleague");
});

test("panel: a silent poll of another quest takes nothing from the last one", () => panel(async (open) => {
  const p = open(), jobs = [], cx = { ...p.cx, spawn: (f) => jobs.push(f) };
  const poll = async (data) => { globalThis.__answer = answer(data); p.view.spawnRefresh(cx, [], "t1|/x"); await jobs.pop()(cx); return p.view.render(cx); };
  const heard = { ...TEAM(), t1: { ...member("t1", "worker"), live: { state: "live", status: "blocked" } } };
  const other = snap(view1(), { members: Object.fromEntries(Object.entries(TEAM()).map(([n, { live: _, ...m }]) => [n, m])) });
  other.selected.swarmId = "another-quest";
  assert.equal(tabSays(await poll(snap(view1(), { members: heard })), "s1"), "Trust, needs you: t1");
  assert.equal(tabSays(await poll(other), "s1"), "Trust, 1 working");
}));

// ---- fault 3 of the final proof (post 241): a result counts only when it is newer than the agent's last brief ----

/** What step, plan task, roster line, Hall, top line and pill say about agent `a`, whose terminal ended. */
async function after(a, posts, more = {}) {
  const { buildStudioViewState, questSummary, assignBays } = await import("../mod/view-state.js");
  const m = { ...member("a", "builder"), status: "working", briefSeq: 9, live: { state: "finished", reason: "exited", status: null }, ...a };
  const read = (extra) => {
    const selected = { swarmId: "q", plan: { title: "Q", stage: "forge" }, members: { a: m }, posts, ...extra, ...more };
    const view = buildStudioViewState({ selected }, {}, Date.now()), pill = questSummary(selected, assignBays(selected).workers, []), n = view.hallNodes.find((x) => x.name === "a");
    assert.deepEqual(pill.steps.map((s) => s.status), view.progress.steps.map((s) => s.status), "the pill says the same");
    return [n.trouble ?? "-", n.status === "done" ? "done" : "not done", view.progress.steps[0].status];
  };
  return { step: read({ planSteps: [{ id: 1, title: "Build it", workers: ["a"] }] }), task: read({ plan: { stage: "forge", tasks: [{ title: "Build it", owner: "a" }] } }), bare: read({}) };
}
const result = (kind, seq) => ({ ...(seq ? { seq } : {}), from: "a", kind, text: "That is all of it." });
const note = (seq) => ({ seq, from: "coordinator", to: ["a"], kind: "message", text: "Again." });
const lost = ["crashed", "not done", "blocked"];

test("panel: an agent that died in its second round has not finished, one that died after its last result has", async () => {
  for (const reason of ["exited", "stopped_by_restart"]) {
    const live = { state: "finished", reason, status: null };
    for (const kind of ["done", "review"]) {
      const role = kind === "review" ? "verifier" : "builder";
      const again = await after({ live, role }, [result(kind, 5), note(9)]);
      assert.deepEqual([again.step, again.task, again.bare], [lost, lost, lost], `${kind}, ${reason}: briefed again, then gone`);
      const last = await after({ live, role, briefSeq: 1 }, [result(kind, 5)]);
      // A verifier with no plan at all is finished by the engine's proof, not by the review alone: as before.
      assert.deepEqual([last.step, last.task], [["-", kind === "done" ? "done" : "not done", "done"], ["-", kind === "done" ? "done" : "not done", "done"]], `${kind}, ${reason}: finished, then gone`);
      assert.equal(last.bare[0], "-");
    }
  }
});

test("panel: a member file that says waiting finishes nothing either, and a living agent is left as it was", async () => {
  for (const [kind, role] of [["done", "builder"], ["review", "verifier"]]) {
    assert.deepEqual((await after({ role, status: "waiting" }, [result(kind, 5), note(9)])).step, lost, `${kind}: no work in hand on file`);
    assert.deepEqual((await after({ role, status: "waiting", live: { state: "live", status: "idle" } }, [result(kind, 5), note(9)])).step, ["-", kind === "done" ? "done" : "not done", "done"], `${kind}: alive`);
  }
});

test("panel: without a brief, or closed by the coordinator, every result still counts", async () => {
  assert.deepEqual((await after({ briefSeq: undefined }, [result("done", 5), note(9)])).step, ["-", "done", "done"], "an older engine");
  assert.deepEqual((await after({ status: "killed" }, [result("done", 5), note(9)])).step.slice(0, 1), ["-"], "retired");
  assert.equal((await after({ status: "killed" }, [result("done", 5), note(9)])).step[2], "done", "retired: its part stays done");
});

test("panel: a result older than the posts the panel gets is weighed against the brief too", async () => {
  const posts = [note(100)], old = (seq) => ({ earlierPosts: [result("done", seq)], earlierDone: [result("done")] });
  assert.deepEqual((await after({}, posts, old(5))).step, lost, "a step's worker: its older posts have their number");
  assert.deepEqual((await after({}, posts, old(20))).step, ["-", "done", "done"]);
  // Anybody else's is only in earlierDone, which has no number: all of it is older than the window.
  assert.deepEqual((await after({ briefSeq: 150 }, posts, { earlierDone: [result("done")] })).bare, lost, "briefed inside the window");
  assert.deepEqual((await after({}, posts, { earlierDone: [result("done")] })).bare[0], "-", "both older: not known, so as before");
});

// Herdr stops a script after about 50 ms, and neither a catch nor a finally runs (probed with herdr-app check). A node
// vm timeout cuts the same way. `cut` makes obj[name] the place where the time runs out, once, while run() runs.
function cut(obj, name, run) {
  const own = Object.getOwnPropertyDescriptor(obj, name), real = obj[name];
  let hit = false;
  const restore = () => { if (own) Object.defineProperty(obj, name, own); else delete obj[name]; };
  const spin = () => { hit = true; restore(); for (;;); };
  if (typeof real === "function") obj[name] = spin;
  else Object.defineProperty(obj, name, { configurable: true, get: () => real, set: spin }); // a field: cut as it is written
  try { vm.runInNewContext("run()", { run }, { timeout: 50 }); }
  catch (e) { if (e.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw e; }
  finally { if (!hit) restore(); }
  assert.ok(hit, `nothing reached ${name}`);
}
/** A panel width that runs out of time where fitStage lays the house out. */
function cutFit(view, run) {
  const width = view.widthPt;
  let hit = false;
  view.widthPt = { valueOf() { if (!hit && new Error().stack.includes("layoutHall")) { hit = true; for (;;); } return width; } };
  try { vm.runInNewContext("run()", { run }, { timeout: 50 }); }
  catch (e) { if (e.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw e; }
  finally { view.widthPt = width; }
  assert.ok(hit, "fitStage was not reached");
}
const solo = () => ({ scout: member("scout", "researcher") });
const house = (tree) => rooms(tree).sort();

test("a cut layout is done again: the first one, and the one for agents who join", async () => {
  await panel(async (open) => {
    const whole = open();
    whole.show(snap(null, { members: solo() }));
    const before = house(whole.step(3));
    whole.show(snap(null));
    const after = house(whole.step(3));
    assert.ok(after.length > before.length, "the joiners get rooms");

    const first = open();
    first.view.snapshot = snap(null, { members: solo() });
    cutFit(first.view, () => first.view.render(first.cx));
    assert.deepEqual(house(first.step(3)), before, "the first layout");

    const joined = open();
    joined.show(snap(null, { members: solo() }));
    joined.step(3);
    joined.view.snapshot = snap(null);
    cutFit(joined.view, () => joined.view.render(joined.cx));
    assert.deepEqual(house(joined.step(3)), after, "the layout for the joiners");
  });
});

test("rooms half assigned at a cut are assigned again", async () => {
  await panel(async (open) => {
    const whole = open();
    whole.show(snap(null, { members: solo() }));
    whole.step(3);
    whole.show(snap(null));
    const after = house(whole.step(3));

    const p = open();
    p.show(snap(null, { members: solo() }));
    p.step(3);
    p.view.snapshot = snap(null);
    let seats = 0;
    const set = p.view.hallMemo.seats.set;
    p.view.hallMemo.seats.set = function (...a) { if (++seats === 3) for (;;); return set.apply(this, a); };
    try { vm.runInNewContext("run()", { run: () => p.view.render(p.cx) }, { timeout: 50 }); }
    catch (e) { if (e.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw e; }
    assert.ok(seats >= 3, "the cut was inside assignRooms");
    assert.deepEqual(house(p.step(3)), after);
  });
});

test("what is saved for a new quest, a new view or a first read is saved after the work", async () => {
  await panel(async (open) => {
    const p = open();
    p.show(snap(null));
    p.step(3);
    p.view.chip = "t1";
    const next = snap(null);
    next.selected.swarmId = "q2";
    p.view.snapshot = next;
    cut(p.view.actors, "clear", () => p.view.render(p.cx));
    p.view.render(p.cx);
    assert.equal(p.view.chip, null, "the other quest's chip is dropped");

    p.view.snapshot = snap(null);
    cut(p.view, "uiOpts", () => p.view.viewState());
    assert.equal(p.view.viewState().swarmId, "q1", "the view follows the snapshot");

    const q = open();
    const talk = [{ seq: 1, from: "trust", to: ["tools"], kind: "message", text: "same files?", ts: Date.now() }];
    q.view.snapshot = snap(HALL_VIEW(), { posts: talk });
    cut(q.view, "leadsSideQuest", () => q.view.queueErrands());
    q.view.queueErrands();
    assert.deepEqual([...q.view.meet.keys()].sort(), ["tools", "trust"], "the planning under way still gathers");
  });
});

test("a walk step that is cut off still has a next one", async () => {
  await panel(async (open) => {
    const p = open(), armed = [];
    p.cx.timer = { every: () => ({ cancel() {} }), after: (ms, fn) => { const t = { ms, fn, live: true, cancel() { t.live = false; } }; armed.push(t); return t; } };
    p.view.scheduleWalk(p.cx, 50);
    cut(p.view, "walk", () => armed[0].fn(p.cx));
    assert.equal(armed.slice(1).filter((t) => t.live).length, 1, "one next step");

    armed.length = 0;
    p.view.walk = () => 50;
    p.view.scheduleWalk(p.cx, 250);
    armed[0].fn(p.cx);
    assert.deepEqual(armed.slice(1).filter((t) => t.live).map((t) => t.ms), [50], "one next step, at the pace the walk asks for");

    // One that keeps being cut off is not tried again at the fast step for ever.
    armed.length = 0;
    p.view.walk = () => { for (;;); };
    p.view.scheduleWalk(p.cx, 50);
    for (let i = 0; i < 3; i++) assert.throws(() => vm.runInNewContext("run()", { run: () => armed.filter((t) => t.live).at(-1).fn(p.cx) }, { timeout: 20 }));
    assert.equal(armed.at(-1).ms, 1000);
    delete p.view.walk;
  });
});

test("a key command cut off while it is handled does not end the listening", async () => {
  await panel(async (open) => {
    let asked = 0, say;
    globalThis.__command = () => { asked += 1; return new Promise((resolve) => { say = resolve; }); };
    try {
      const p = open(), jobs = [], cx = { ...p.cx, spawn: (f) => jobs.push(f) };
      p.view.listenForCommands(cx);
      void jobs.shift()(cx);
      let during;
      p.view.pinSwarm = () => { during = jobs.length; };
      say("select:q9");
      await new Promise((r) => setImmediate(r));
      assert.equal(during, 1, "the next command is waited for before this one is handled");
      void jobs.shift()(cx);
      assert.equal(asked, 2);
    } finally { delete globalThis.__command; }
  });
});

test("a poll or a button whose task was cut off does not stay busy", async () => {
  await panel(async (open) => {
    await clock(async (later) => {
      // The task is gone without its finally: here its answer never comes.
      const p = open(), jobs = [], cx = { ...p.cx, spawn: (f) => jobs.push(f) };
      globalThis.__answer = new Promise(() => {});
      p.view.polling = false; // init's own poll is not run here
      p.view.refresh(cx);
      void jobs.shift()(cx);
      later(5);
      p.view.refresh(cx);
      assert.equal(jobs.length, 0, "one poll at a time");
      later(30);
      p.view.tick(cx);
      assert.equal(jobs.length, 1, "it polls again");
      p.view.dirty = false;
      p.view.lastRefreshAt -= 1000;
      p.view.polling = true;
      p.view.lastRefreshAt -= 30000;
      p.view.kick(cx);
      assert.equal(jobs.length, 2, "a board change refreshes too");
    });

    // And the flag is down before the work on the answer starts, so a cut there leaves nothing up.
    const p = open(), jobs = [], cx = { ...p.cx, spawn: (f) => jobs.push(f) };
    globalThis.__answer = answer(snap(null));
    let during;
    p.view.keepLive = () => { during = p.view.polling; };
    p.view.polling = false;
    p.view.refresh(cx);
    await jobs.shift()(cx);
    assert.equal(during, false, "polling");
    jobs.length = 0; // the board watch the poll started waits for ever
    p.view.runSwarmArgs(["archive-finished"], "Clear", cx, () => { during = p.view.busyAction; });
    await jobs.shift()(cx);
    assert.equal(during, null, "busyAction");
  });
});

test("a board watch cut off while it works is started again", async () => {
  await panel(async (open) => {
    let change;
    globalThis.__watch = () => new Promise((resolve) => { change = resolve; });
    try {
      const p = open(), jobs = [], cx = { ...p.cx, spawn: (f) => jobs.push(f) };
      p.view.watchSwarm("q1", cx);
      void jobs.shift()(cx);
      assert.equal(p.view.watchLive, true, "waiting");
      let during;
      p.view.kick = () => { during = p.view.watchLive; };
      change(["/h/data/herdr-swarm/q1/board.jsonl"]);
      await new Promise((r) => setImmediate(r));
      assert.equal(during, false, "a cut here leaves a watch the tick starts again");
      assert.equal(p.view.watchLive, true, "waiting again");
    } finally { delete globalThis.__watch; }
  });
});

test("keys and marks of the poll are saved after what they stand for", async () => {
  await panel(async (open) => {
    const p = open(), jobs = [], cx = { ...p.cx, spawn: (f) => jobs.push(f) };
    p.view.snapshot = snap(null);

    cut(p.view, "planText", () => p.view.showPlan("/p/plan.md", "the plan", cx));
    p.view.showPlan("/p/plan.md", "the plan", cx);
    assert.equal(p.view.planText, "the plan", "plan text");

    cut(p.view, "designSel", () => p.view.syncDesigns("q1", cx));
    p.view.designs = ["another quest's"];
    p.view.syncDesigns("q1", cx);
    assert.deepEqual(p.view.designs, [], "designs");

    cut(p.view, "hallSaved", () => p.view.syncHallFile("q1", cx));
    p.view.syncHallFile("q1", cx);
    await new Promise((r) => setImmediate(r));
    assert.equal(p.view.hallLoaded, "q1", "the saved hall is read");

    cut(p.view, "questPublished", () => p.view.publishQuest("t1|/x", p.view.snapshot.selected, ["q1"]));
    assert.equal(globalThis.__shared["swarm.quest"]?.["t1|/x"]?.swarmId, "q1", "published before it is marked published");

    p.view.feedKey = "";
    let scrolled = 0;
    p.view.feedScroll = { scroll_to_item() { scrolled++; } };
    p.view.snapshot = snap(null, { posts: [{ seq: 4, from: "t1", to: ["all"], kind: "message", text: "hi", ts: 1 }] });
    cut(p.view.feedScroll, "scroll_to_item", () => p.view.followFeed());
    p.view.followFeed();
    assert.equal(scrolled, 1, "the feed scrolls");

    globalThis.__shared["swarm.focus"] = { swarmId: "q7", terminal: "t1", at: 1 };
    p.view.context = () => ({ terminal: "t1", cwd: "/x" });
    cut(p.view, "pinSwarm", () => p.view.tick(cx));
    p.view.tick(cx);
    assert.equal(p.view.selectedSwarmId, "q7", "the quest asked for is shown");

    p.view.polling = false;
    p.view.pinned = { id: "q9", key: "t2|/y" };
    p.view.context = () => ({ terminal: "t2", cwd: "/y" });
    cut(p.view, "knownSwarmFor", () => { p.view.pinned = null; p.view.refresh(cx); });
    assert.notEqual(p.view.ctxKey, "t2|/y", "the chat switch is not marked done");
  });
});

// Fault 6: a step whose check failed showed as done, also while its builder repaired it.
test("a step is done by its newest test result, and not while somebody is at it", async () => {
  const { buildStudioViewState, questSummary, assignBays } = await import("../mod/view-state.js");
  const who = (name, role, over = {}) => ({ name, role, provider: "claude", workspace: role === "worker" ? "worktree" : "reviewer", terminal: `t-${name}`, status: "working", briefSeq: 1, live: { state: "live", status: "idle" }, ...over });
  const at = (seq, from, kind, text = "It is in.", over = {}) => ({ seq, ts: seq, from, to: ["coordinator"], kind, text, ...over });
  const read = (posts, { rules = 1, members = {}, workers = ["b1", "t1", "t2"], more = {} } = {}) => {
    const selected = { swarmId: "q1", plan: { title: "Q", stage: "forge", coordinator: { terminal: "c" }, ...(rules ? { rules } : {}) }, coordinatorTerminal: "c",
      members: { b1: who("b1", "worker"), t1: who("t1", "verifier"), t2: who("t2", "tester"), ...members }, posts, planSteps: [{ id: 1, title: "Part 1", workers }], ...more };
    const view = buildStudioViewState({ selected }, {}, 1), pill = questSummary(selected, assignBays(selected).workers, ["c"]);
    assert.equal(pill.steps[0].status, view.progress.steps[0].status, "panel and pill agree");
    assert.equal(pill.doneCount, view.progress.doneCount);
    return { status: view.progress.steps[0].status, now: view.now, complete: pill.complete };
  };
  const built = at(2, "b1", "done"), no = at(3, "t1", "review", "NOT VERIFIED abc1234 step 1"), yes = (seq, from = "t2", text = "VERIFIED abc1234 step 1") => at(seq, from, "review", text);

  const failed = read([built, no]);
  assert.deepEqual([failed.status, failed.now, failed.complete], ["pending", "Next: Part 1", false], "a failed check with nobody at work");
  assert.equal(read([built, no], { rules: 0 }).status, "pending", "on an older quest too");
  assert.deepEqual(read([built, no, yes(4)]).status, "done", "another tester's later pass");
  assert.equal(read([built, yes(3), at(4, "t1", "review", "NOT VERIFIED def5678 step 1")]).status, "pending", "a later no");

  // Briefed again and at work: what was handed in before is not this work.
  const fixing = { b1: who("b1", "worker", { briefSeq: 5, live: { state: "live", status: "working" } }) };
  assert.equal(read([built, yes(4)], { members: fixing }).status, "working");
  assert.equal(read([built, yes(4), at(6, "b1", "done")], { members: fixing }).status, "done", "handed in again");

  // A fix round is often sent as a plain message: at work after the failed check, with nothing handed in since.
  const busy = (briefSeq) => ({ b1: who("b1", "worker", { briefSeq, live: { state: "live", status: "working" } }) });
  assert.equal(read([built, no], { members: busy(1) }).status, "working", "repairing");
  assert.equal(read([built, no], { rules: 0, members: busy(undefined) }).status, "working", "without briefSeq too");
  assert.equal(read([built, no, at(4, "b1", "done")], { members: busy(1) }).status, "pending", "handed in, waits for the check");

  // Under the new rules a step with a tester waits for a result; a stopped tester that said nothing gives none.
  assert.equal(read([built]).status, "pending");
  assert.equal(read([built], { members: { t1: who("t1", "verifier", { status: "killed" }) } }).status, "pending");
  assert.equal(read([built], { rules: 0 }).status, "done", "an older quest as before");
  assert.equal(read([built], { workers: ["b1"] }).status, "done", "a step without a tester as before");
  assert.equal(read([at(2, "t1", "review", "Looked at it all.")], { workers: ["t1"] }).status, "done", "a step that only tests builds nothing to check");

  // A result belongs to the step it names; one for the whole quest only takes a pass back.
  assert.equal(read([built, yes(3, "t1", "VERIFIED abc1234 step 2")]).status, "pending");
  assert.equal(read([built, yes(3, "t1", "VERIFIED abc1234 whole quest")]).status, "pending");
  assert.equal(read([built, yes(3), at(4, "t1", "review", "NOT VERIFIED abc1234 whole quest")]).status, "pending");
  assert.equal(read([built, at(4, "b1", "done")], { workers: ["b1"], members: { t9: who("t9", "verifier") }, more: { earlierDone: [yes(3, "t9")] } }).status, "done");
  assert.equal(read([built, at(3, "t9", "review", "NOT VERIFIED abc1234 step 1")], { workers: ["b1"], members: { t9: who("t9", "verifier") } }).status, "pending", "a tester without a step");
  const saved = (seq, result, commit = "abc1234") => at(seq, "t1", "review", `${result} ${commit} step 1`, { verdict: { result, commit, step: "1" } });
  assert.equal(read([built, saved(3, "VERIFIED"), saved(4, "INCONCLUSIVE")]).status, "done", "a passed commit stays passed");
  assert.equal(read([built, saved(3, "NOT VERIFIED"), yes(4, "t1")]).status, "pending", "from somebody whose results are saved only a saved pass counts");
});

test("a step stopped by swarm_decide reads as stopped and holds nothing, until it is taken up again", async () => {
  const { buildStudioViewState, questSummary, assignBays } = await import("../mod/view-state.js");
  const who = (name, role, over = {}) => ({ name, role, provider: "claude", workspace: role === "worker" ? "worktree" : "reviewer", terminal: `t-${name}`, status: "working", briefSeq: 1, live: { state: "live", status: "done" }, ...over });
  const at = (seq, from, kind, text = "It is in.", over = {}) => ({ seq, ts: seq, from, to: ["coordinator"], kind, text, ...over });
  const stop = (seq, step = 1) => at(seq, "coordinator", "decision", `Stopped step ${step}: left out.`, { decision: { kind: "stopped", step, what: "your word", why: "left out" } });
  const one = [{ id: 1, title: "Part 1", workers: ["b1", "t1"] }], two = [...one, { id: 2, title: "Part 2", workers: ["b2", "t2"] }];
  const read = (posts, { rules = 1, members = {}, planSteps = one, stage = "keep" } = {}) => {
    const selected = { swarmId: "q1", plan: { title: "Q", stage, coordinator: { terminal: "c" }, ...(rules ? { rules } : {}) }, coordinatorTerminal: "c",
      members: { b1: who("b1", "worker"), t1: who("t1", "verifier"), ...(planSteps.length > 1 ? { b2: who("b2", "worker"), t2: who("t2", "verifier") } : {}), ...members }, posts, planSteps };
    const view = buildStudioViewState({ selected }, {}, 1), pill = questSummary(selected, assignBays(selected).workers, ["c"]);
    assert.deepEqual(pill.steps.map((s) => s.status), view.progress.steps.map((s) => s.status), "panel and pill agree");
    return { steps: view.progress.steps.map((s) => s.status), done: view.progress.doneCount, now: view.now, complete: pill.complete };
  };
  const built = at(2, "b1", "done"), no = at(3, "t1", "review", "NOT VERIFIED abc1234 step 1");

  for (const rules of [1, 0]) for (const posts of [[built, no, stop(4)], [built, stop(4)], [stop(4)]]) {
    assert.deepEqual(read(posts, { rules }), { steps: ["stopped"], done: 0, now: "Stopped: Part 1", complete: true }, `rules ${rules}, ${posts.length} posts`);
  }
  const beside = read([built, no, stop(4)], { planSteps: two, stage: "forge" }); // with the report in, no step holds
  assert.deepEqual([beside.steps, beside.now, beside.complete], [["stopped", "pending"], "Next: Part 2", false], "an open step beside it still holds");

  // Only swarm_decide: not words that say so, and not an agent that was merely ended.
  assert.deepEqual(read([built, no, at(4, "coordinator", "decision", "Stopped step 1: left out.")]).steps, ["pending"]);
  assert.deepEqual(read([built, no], { members: { b1: who("b1", "worker", { status: "killed" }) } }).steps, ["pending"]);

  // Taken up again: briefed, at work, or a new result. An answer to the stop alone is not that.
  const again = (over) => ({ members: { b1: who("b1", "worker", over) } });
  const briefed = read([built, no, stop(4)], { ...again({ briefSeq: 6 }), stage: "forge" });
  assert.deepEqual([briefed.steps, briefed.complete], [["pending"], false], "a new brief");
  assert.deepEqual(read([built, no, stop(4)], again({ live: { state: "live", status: "working" } })).steps, ["working"], "at work");
  assert.deepEqual(read([built, no, stop(4), at(5, "t1", "review", "VERIFIED def5678 step 1")]).steps, ["done"], "a later pass");
  assert.deepEqual(read([built, no, stop(4), at(5, "t1", "review", "NOT VERIFIED def5678 step 1")]).steps, ["pending"], "a later no");
  assert.deepEqual(read([built, no, stop(4), at(5, "b1", "done", "I stopped there.")]).steps, ["stopped"], "handing over what there was");
  assert.deepEqual(read([built, no, stop(4), at(6, "coordinator", "brief", "Step 1 again.", { to: ["b1"] }), stop(7)], again({ briefSeq: 6 })).steps, ["stopped"], "stopped a second time");

  // One builder with several steps: a brief or work for another step leaves this one stopped.
  const shared = [{ id: 1, title: "Part 1", workers: ["b1", "t1"] }, { id: 2, title: "Part 2", workers: ["b1", "t2"] }];
  const next = (text) => read([built, no, stop(4), at(6, "coordinator", "brief", text, { to: ["b1"] })], { planSteps: shared, members: { t2: who("t2", "verifier"), b1: who("b1", "worker", { briefSeq: 6, live: { state: "live", status: "working" } }) } }).steps;
  assert.deepEqual(next("Now step 2."), ["stopped", "working"]);
  assert.equal(next("Take step 1 up again.")[0], "working");

  // The whole quest stopped: what had passed stays done.
  const whole = read([built, at(3, "t1", "review", "VERIFIED abc1234 step 1"), stop(4, "whole")], { planSteps: two });
  assert.deepEqual([whole.steps, whole.done, whole.complete], [["done", "stopped"], 1, true]);
});

/** The step list as the PLAN button opens it. A popover's content is an argument, not a child. */
const stepList = (view, tree) => all(tree).find((n) => n.id === "plan-popover").calls.find((c) => c[0] === "content")[1];
const LANE = (state, agent = null) => ({ state, agent, at: null });
const RECORD = () => ({ quests: [{ id: "s1", name: "The house", after: [] }], tasks: [
  { id: "1", name: "Walls", quest: "s1", after: [], rounds: 0, lanes: { builder: LANE("running", "bo"), checker: LANE("todo") } },
  { id: "2", name: "Roof", quest: "s1", after: ["1"], rounds: 0, lanes: { builder: LANE("todo"), checker: LANE("todo") } }] });
const STEPS = (over = {}, bo = {}) => ({ ok: true, swarms: [], availableProviders: ["claude"], selected: { swarmId: "q1", source: "herdr-swarm", readOnly: false, plan: { title: "Big", stage: "forge", rules: 1, sideQuests: true },
  members: { bo: { ...member("bo", "worker"), live: { state: "live", status: "working" }, ...bo } }, posts: [], planSteps: [{ id: "1", title: "Walls", workers: ["bo"] }, { id: "2", title: "Roof", workers: [] }], record: RECORD(), recordRead: true, ...over } });

test("the panel's step list says Stopped for a stopped step, with no tick, and counts it nowhere", () => panel(async (open) => {
  const { view, show } = open();
  view.stepsOpen = true;
  const stop = { seq: 4, ts: 4, from: "coordinator", to: [], kind: "decision", text: "", decision: { kind: "stopped", step: 1, what: "x", why: "left out" } };
  const selected = { ...STEPS().selected, posts: [stop], members: { bo: { ...member("bo", "worker", "waiting"), briefSeq: 1 } } };
  selected.record.tasks[0].lanes = { builder: LANE("done"), checker: LANE("done") };
  const tree = show({ ...STEPS(), selected }), list = stepList(view, tree), said = textOf(list.__node);
  assert.match(said, /Stopped: left out/);
  assert.ok(!said.includes("✓") && !/\bDone\b/.test(said), said);
  assert.match(said, /0 of 2 done/);
  assert.ok(all(list).some((n) => label(n) === "Stopped"), "its mark says so too");
  // The PLAN button: the same count, and its part of the bar is the stopped grey, not the waiting one.
  const trigger = all(tree).find((n) => n.id === "plan-popover").calls.find((c) => c[0] === "trigger")[1];
  assert.match(textOf(trigger.__node), /0\/2/);
  assert.deepEqual(byId(trigger, "seg-0").calls.find((c) => c[0] === "bg"), ["bg", "#71717a"]);
  assert.match(textOf(byId(tree, "toggle-steps")), /Plan 0\/2 steps/);
}));

test("the step list is made only while it is open, and a group folds and opens", () => panel(async (open) => {
  const { view, show, cx } = open();
  assert.equal(all(stepList(view, show(STEPS()))).length, 1, "closed: nothing in it");
  view.stepsOpen = true;
  const list = () => stepList(view, view.render(cx));
  assert.match(textOf(list().__node), /Walls.*Read|Walls.*Build.*Test.*@bo builds it.*Roof.*Waits for step 1/);
  assert.equal(label(byId(list(), "steps-g-s1")), "The house, 0 of 2, open");
  byId(list(), "steps-g-s1").handlers.click({}, cx);
  assert.equal(label(byId(list(), "steps-g-s1")), "The house, 0 of 2, closed");
  assert.ok(!textOf(list().__node).includes("Walls"));
}));

test("Answer and Resume in the step list", () => panel(async (open) => {
  const { view, show, cx, press } = open();
  view.stepsOpen = true;
  const opened = [];
  view.openMemberChat = (who) => opened.push(who);
  let list = stepList(view, show(STEPS({}, { dialog: { title: "Run a command?" } })));
  assert.match(textOf(byId(list, "steps-ask")), /bo asks you: Run a command\?/);
  byId(list, "steps-act").handlers.click({}, cx);
  assert.deepEqual([opened.map((w) => [w.name, w.terminal, w.provider]), view.stepsOpen], [[["bo", "t-bo", "claude"]], false]);
  // A question of the quest: its post in the feed, opened, whatever the feed was filtered on.
  view.stepsOpen = true;
  view.filter = "bo";
  const ask = { seq: 6, ts: 6, from: "coordinator", to: [], kind: "decision", text: "", decision: { kind: "ask", what: "Two more rounds?", reopens: { quest: "s1" } } };
  list = stepList(view, show(STEPS({ posts: [ask] })));
  byId(list, "steps-act").handlers.click({}, cx);
  assert.deepEqual([view.filter, view.expandedPosts.has(6), opened.length], ["all", true, 1]);
  // Resume says whose pause it saw, and a refusal stands beside it in full.
  view.stepsOpen = true;
  list = stepList(view, show(STEPS({ hallView: { sideQuests: [], paused: { by: "quota", finishing: [] } } })));
  globalThis.__answer = answer({ ok: false, error: "The limit is still reached." });
  globalThis.__ran.length = 0;
  await press(list, "steps-act");
  assert.deepEqual(globalThis.__ran[0], ["resume", "q1", "--seen", "quota"]);
  assert.equal(textOf(byId(stepList(view, view.render(cx)), "steps-error")), "The limit is still reached.");
}));

test("Answer to a question of the quest brings it into view, also in a folded feed", () => panel(async (open) => {
  const { view, show, cx } = open(), to = [];
  view.feedScroll = { scroll_to_item: (i) => to.push(i), offset: () => ({ y: 0 }), content_size: () => ({ height: 900 }), viewport_size: () => ({ height: 100 }) };
  const at = (seq, over = {}) => ({ seq, ts: seq, from: "bo", to: [], kind: "message", text: `Post ${seq}`, ...over });
  const ask = at(6, { from: "coordinator", kind: "decision", decision: { kind: "ask", what: "Two more rounds?", reopens: { quest: "s1" } } });
  const snapshot = STEPS({ posts: [at(4), at(5), ask, ...Array.from({ length: 12 }, (_, i) => at(7 + i))] });
  for (const folded of [false, true]) {
    view.stepsOpen = true;
    show(snapshot);
    if (folded) view.toggleChat(view.viewState(), cx);
    const list = stepList(view, view.render(cx));
    to.length = 0;
    byId(list, "steps-act").handlers.click({}, cx);
    const drawn = byId(view.render(cx), "swarm-board-feed").children.map((c) => c.__node.id);
    assert.equal(drawn[to.at(-1)], "post-6", `folded ${folded}: the row it is drawn on, and nothing scrolls past it`);
  }
}));

test("in a narrow panel a button goes below its words, never beside a squeezed line", () => panel(async (open) => {
  const { view, show } = open(), record = RECORD();
  record.quests.push({ id: "s2", name: "The garden", after: [] });
  record.tasks.push({ id: "3", name: "Path", quest: "s2", after: [], rounds: 0, lanes: { builder: LANE("todo"), checker: LANE("todo") } }, { id: "4", name: "Tree", quest: "s2", after: [], rounds: 0, lanes: { builder: LANE("todo"), checker: LANE("todo") } });
  view.stepsOpen = true;
  const list = stepList(view, show(STEPS({ record, planSteps: null, hallView: { sideQuests: ["s1", "s2"].map((id) => ({ id, paused: { by: "you", finishing: [] } })) }, members: { bo: { ...member("bo", "worker"), live: { state: "live", status: "idle" } } } })));
  for (const id of ["steps-ask", "steps-head-s2"]) {
    const line = byId(list, id), words = line.children[0].__node;
    assert.ok(line.calls.some((c) => c[0] === "flex_wrap"), id);
    assert.ok(words.calls.find((c) => c[0] === "min_w")[1] >= 130, `${id}: its words keep room`);
  }
}));

test("a paused side quest under PLAN: Resume at its heading or in the bar names it and resumes only that one", () => panel(async (open) => {
  const { view, show, cx, press } = open();
  const record = RECORD();
  record.quests.push({ id: "s2", name: "The garden", after: [] });
  record.tasks.push({ id: "3", name: "Path", quest: "s2", after: [], rounds: 0, lanes: { builder: LANE("running", "cy"), checker: LANE("todo") } }, { id: "4", name: "Tree", quest: "s2", after: [], rounds: 0, lanes: { builder: LANE("todo"), checker: LANE("todo") } });
  const at = (cy) => STEPS({ record, planSteps: null, hallView: { sideQuests: [{ id: "s1", name: "The house", state: "working", paused: { by: "you", finishing: [] } }] }, members: { bo: { ...member("bo", "worker"), live: { state: "live", status: "idle" } }, cy: { ...member("cy", "worker"), live: { state: "live", status: cy } } } });
  view.stepsOpen = true;
  for (const [cy, id] of [["working", "steps-resume-s1"], ["idle", "steps-act"]]) {
    const list = stepList(view, show(at(cy)));
    assert.equal(label(byId(list, id)), "Resume The house");
    globalThis.__ran.length = 0;
    await press(list, id);
    assert.deepEqual(globalThis.__ran[0], ["resume", "q1", "s1", "--seen", "you"], cy);
  }
  // A refusal of the one at the heading is said too.
  globalThis.__answer = answer({ ok: false, error: "It is not paused." });
  await press(stepList(view, show(at("working"))), "steps-resume-s1");
  assert.equal(textOf(byId(stepList(view, view.render(cx)), "steps-error")), "It is not paused.");
}));

test("under PLAN: a pause beside something red, and why a side quest stopped", () => panel(async (open) => {
  const { view, show, press } = open();
  view.stepsOpen = true;
  const record = RECORD();
  record.quests[0].stopped = { why: "there is no phone" };
  record.tasks[0].rounds = 3;
  const list = stepList(view, show(STEPS({ record, posts: [{ seq: 6, ts: 6, from: "coordinator", to: [], kind: "decision", text: "x", decision: { kind: "ask", what: "New fix rounds?", reopens: { quest: "s1" } } }], hallView: { sideQuests: [], paused: { by: "you", finishing: [] } } })));
  assert.match(textOf(list.__node), /A question for you: New fix rounds\?.*Paused.*there is no phone/);
  await press(list, "steps-pause");
  assert.deepEqual(globalThis.__ran.at(-1), ["resume", "q1", "--seen", "you"]);
}));

test("steps that nobody has read yet are not called unreadable", () => panel(async (open) => {
  const { view, show } = open();
  view.stepsOpen = true;
  const next = STEPS();
  delete next.selected.record; delete next.selected.recordRead;
  view.addStepFacts(next.selected);
  assert.match(textOf(stepList(view, show(next)).__node), /^Reading the steps/);
}));

test("when the plan file can't be read, the panel still reads the record and shows its steps, here and over the chat", () => panel(async (open) => {
  const { view, cx } = open(), jobs = [], key = "t1|/x";
  // Without a plan it can read, the engine sends no steps.
  const poll = async () => {
    const { selected } = STEPS();
    for (const k of ["planSteps", "record", "recordRead"]) delete selected[k];
    globalThis.__answer = answer({ ok: true, swarms: [{ swarmId: "q1" }], availableProviders: ["claude"], selected: { ...selected, coordinatorTerminal: "t1" } });
    jobs.length = 0;
    view.spawnRefresh({ ...cx, spawn: (f) => jobs.push(f) }, [], key);
    await jobs.shift()(cx);
    await new Promise((r) => setImmediate(r));
    const { list } = view.viewState();
    assert.deepEqual(globalThis.__shared["swarm.quest"][key].list, JSON.parse(JSON.stringify(list)));
    return [list.is, list.total, list.groups.flatMap((g) => g.rows).map((r) => `${r.no} ${r.name}`)];
  };
  try {
    globalThis.__files = { "/h/data/herdr-swarm/q1/side-quests.json": JSON.stringify(RECORD()) };
    assert.deepEqual(await poll(), ["ok", 2, ["1 Walls", "2 Roof"]]);
    globalThis.__files = null;
    assert.deepEqual(await poll(), ["bad", null, []], "the record is gone too: it says so, and is not reading for good");
  } finally { delete globalThis.__files; }
}));

test("a step taken up again reads as open also when the stop and the new start are older than the posts window", async () => {
  const { buildStudioViewState } = await import("../mod/view-state.js");
  const who = (name, role, over = {}) => ({ name, role, provider: "claude", workspace: role === "worker" ? "worktree" : "reviewer", terminal: `t-${name}`, status: "working", briefSeq: 1, live: { state: "live", status: "done" }, ...over });
  const at = (seq, from, kind, text = "It is in.", over = {}) => ({ seq, ts: seq, from, to: ["coordinator"], kind, text, ...over });
  const stop = at(4, "coordinator", "decision", "Stopped step 1: left out.", { decision: { kind: "stopped", step: 1 } });
  const built = at(2, "b1", "done"), no = at(3, "t1", "review", "NOT VERIFIED abc1234 step 1");
  const later = at(200, "coordinator", "message", "Something else.");
  // What the engine sends: the last 120 posts, and before them the step workers' posts and the stops. Never an old brief.
  const read = (b1, { old = [], shared = false, earlierDone } = {}) => {
    const planSteps = [{ id: 1, title: "Part 1", workers: ["b1", "t1"] }, ...(shared ? [{ id: 2, title: "Part 2", workers: ["b1", "t2"] }] : [])];
    const selected = { swarmId: "q1", plan: { title: "Q", stage: "forge", rules: 1 }, members: { b1: who("b1", "worker", b1), t1: who("t1", "verifier"), ...(shared ? { t2: who("t2", "verifier") } : {}) },
      planSteps, earlierPosts: [built, no, stop, ...old], posts: [later], ...(earlierDone ? { earlierDone } : {}) };
    return buildStudioViewState({ selected }, {}, 1).progress.steps.map((s) => s.status);
  };
  const busy = { state: "live", status: "working" };
  assert.deepEqual(read({}), ["stopped"], "not taken up");
  assert.deepEqual(read({ briefSeq: 6 }), ["pending"], "briefed again, the brief not sent along");
  assert.deepEqual(read({ briefSeq: 6, live: busy }), ["working"]);
  assert.deepEqual(read({}, { old: [at(8, "t1", "review", "VERIFIED def5678 step 1")] }), ["done"], "a result of its own tester");
  assert.equal(read({ briefSeq: 6, live: busy }, { shared: true })[0], "working", "several steps, at work under a brief that cannot be read: held");
  // Limits. An idle agent with several steps: nothing says which step the old brief was for. A result from a tester
  // outside the step comes without its number.
  assert.equal(read({ briefSeq: 6 }, { shared: true })[0], "stopped");
  assert.deepEqual(read({}, { earlierDone: [{ from: "t9", kind: "review", text: "VERIFIED def5678 step 1" }] }), ["stopped"]);
});

test("when a quest can be ended: one rule for Complete quest in the pill and the Everyone is done card", async () => {
  const { buildStudioViewState, questSummary, assignBays, wrapUpLines } = await import("../mod/view-state.js");
  const IDLE = { state: "live", status: "idle" };
  const who = (name, role, over = {}) => ({ name, role, provider: "claude", workspace: role === "worker" ? "worktree" : "reviewer", terminal: `t-${name}`, status: "working", briefSeq: 1, live: IDLE, ...over });
  const at = (seq, from, kind, text = "It is in.", over = {}) => ({ seq, ts: seq, from, to: ["coordinator"], kind, text, ...over });
  const read = (posts, { rules, stage = "forge", members = {}, plan = {}, planSteps = [{ id: 1, title: "Part 1", workers: ["b1", "t1"] }] } = {}) => {
    const selected = { swarmId: "q1", plan: { title: "Q", stage, coordinator: { terminal: "c" }, ...(rules ? { rules } : {}), ...plan }, coordinatorTerminal: "c",
      members: { b1: who("b1", "worker"), t1: who("t1", "verifier"), ...members }, posts, planSteps };
    const view = buildStudioViewState({ selected }, {}, 1), pill = questSummary(selected, assignBays(selected).workers, ["c"]);
    assert.equal(Boolean(wrapUpLines(selected, view.workers)), Boolean(pill?.complete), "the card and the pill agree");
    return { offers: Boolean(pill?.complete), steps: view.progress.steps.map((s) => s.status), failed: pill.steps.filter((s) => s.failed).length };
  };
  const built = at(2, "b1", "done"), no = at(3, "t1", "review", "NOT VERIFIED abc1234 step 1");

  // An agent that waits for the person, or is held by a limit, is at work; one whose terminal closed is not.
  for (const over of [{ live: { state: "live", status: "blocked" } }, { rateLimit: { provider: "claude" } }, { live: { state: "live", status: "working" }, briefSeq: 9 }]) {
    assert.equal(read([built, no], { stage: "keep", members: { fixer: who("fixer", "worker", over) } }).offers, false, JSON.stringify(over));
  }
  assert.deepEqual(read([built, no], { stage: "keep" }), { offers: true, steps: ["pending"], failed: 1 });
  assert.equal(read([built, no]).offers, false, "before the report");
  // A quest from before the stages has no report to wait for: its steps decide.
  assert.equal(read([built, no], { stage: null }).offers, true, "older quest, failed check");
  assert.equal(read([built, no], { rules: 1, stage: null }).offers, false, "new rules: a failed check holds");
  // A builder that never handed in is not a failed check.
  assert.equal(read([], { stage: null, members: { b1: who("b1", "worker", { live: { state: "finished", status: null } }) } }).offers, false);
  // A stopped step: the way out under the new rules.
  const stop = at(4, "coordinator", "decision", "Stopped step 1.", { decision: { kind: "stopped", step: 1 } });
  assert.deepEqual(read([built, no, stop], { rules: 1, stage: null }), { offers: true, steps: ["stopped"], failed: 0 });
  // No step list in the plan: the steps are the agents', and the same rule holds.
  assert.equal(read([built], { planSteps: [], stage: null }).offers, false, "the tester's own step has nothing handed in");
  assert.equal(read([built, no], { planSteps: [], stage: null }).offers, true, "older quest, failed check");
  assert.equal(read([built, no], { planSteps: [], stage: "keep" }).offers, true);
  assert.equal(read([built, at(3, "t1", "done")], { planSteps: [], stage: null }).offers, true);
  // A question is accepted at the Keep, not before.
  assert.equal(read([built, at(3, "t1", "done")], { plan: { recipe: "question" }, stage: null }).offers, false);
  assert.equal(read([built, at(3, "t1", "done")], { plan: { recipe: "question" }, stage: "keep" }).offers, true);
});

test("a board watch that fails at once is not counted as listening", () => panel(async (open) => {
  const p = open();
  try {
    globalThis.__watch = () => { throw new Error("no watcher"); };
    p.view.stopWatch();
    p.view.watchFor = "q1";
    let ran;
    p.view.startWatch({ ...p.cx, spawn: (f) => { ran = f(p.cx); } });
    await ran.catch(() => {});
    assert.equal(p.view.watchLive, false, "so the refresh starts it again");
  } finally { delete globalThis.__watch; }
}));

// Post 294: "Yes, stop it" sent force and threw work away without a word. The panel's own stop, against a real engine
// (ENGINE=<checkout> picks which) and real git.
async function stopQuest() {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const engine = process.env.ENGINE ?? new URL("../..", import.meta.url).pathname;
  const { createServer } = await import(path.join(engine, "swarm/bin/herdr-swarm.mjs"));
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "swarm-stop-"))), repo = path.join(tmp, "repo");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const run = (file, args) => {
    try { return { code: 0, stdout: execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), stderr: "" }; } catch (e) { return { code: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e) }; }
  };
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-qm", "start");
  let n = 10, q = null;
  const live = new Map();
  const exec = async (file, args) => {
    if (file === "git") return q?.engineGit === "silent" ? { code: 128, stdout: "", stderr: "fatal: git does not answer" } : run(file, args);
    if (file === "which") return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: "" };
    if (file === "memory_pressure") return { code: 0, stdout: "System-wide memory free percentage: 65%\n", stderr: "" };
    if (file === "hc" && args[0] === "run") { const a = `t${++n}`; live.set(a, { address: a, state: "live", status: "idle", labels: { "herdr-chat.chat": `c-${a}` } }); return { code: 0, stdout: JSON.stringify({ address: a }), stderr: "" }; }
    if (file === "hc" && args[0] === "get") { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: "" } : { code: 1, stdout: "", stderr: "" }; }
    if (file === "hc" && args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [...live.values()] }), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const srv = createServer({ appHome: path.join(tmp, "app"), exec, platform: "darwin", watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: "t1", HERDR_SWARM_NO_PANEL: "1" } });
  const { swarmId } = await srv.callTool("swarm_plan", { title: "Q", cwd: repo, coordinator_terminal: "t1", approval: false });
  for (const [name, workspace] of [["dirty", "worktree"], ["ahead", "worktree"], ["both", "worktree"], ["merged", "worktree"], ["clean", "worktree"], ["reader", "reviewer"]]) await srv.callTool("swarm_add", { swarm_id: swarmId, name, provider: "claude", workspace, allow: ["x"], brief: "do", task: "do" });
  const members = async () => (await srv.runStudioSnapshot({ swarm_id: swarmId })).selected.members;
  const at = await members();
  q = { fs, path, git, repo, swarmId, at, members, sent: [], engineGit: null, broken: false };
  q.answer = async (cmd, args) => {
    if (args[0] === "studio") return { code: 0, stdout: JSON.stringify(await srv.runStudioSnapshot({ swarm_id: swarmId })), stderr: "" };
    if (args[0] !== "call" || args[1] !== "swarm_kill") return { code: 0, stdout: '{"ok":true,"data":{}}', stderr: "" };
    const payload = JSON.parse(args[2]);
    q.sent.push(payload);
    if (q.broken) return { code: 1, stdout: "Segmentation fault", stderr: "" };
    try { return { code: 0, stdout: JSON.stringify({ ok: true, data: await srv.callTool(args[1], payload) }), stderr: "" }; } catch (e) { return { code: 1, stdout: JSON.stringify({ ok: false, error: e.message }), stderr: "" }; }
  };
  q.commit = (name, file, subject) => { const wt = q.at[name].worktreePath; fs.writeFileSync(path.join(wt, file), `${subject}\n`); git(wt, "add", file); git(wt, "commit", "-qm", subject); };
  q.gone = async (name) => (await members())[name].status === "killed";
  q.forced = () => q.sent.filter((s) => s.force).map((s) => s.name);
  q.done = () => fs.rmSync(tmp, { recursive: true, force: true });
  return q;
}

// The Actions menu as drawn. A press gets its own cx that dies with the handler, and each task a fresh one, as in Herdr.
function stopMenu(view, swarmId, drawn = null) {
  const jobs = [];
  const task = () => ({ notify() {}, spawn: (f) => jobs.push(f) });
  const inside = (node) => [...node.children, ...node.calls.flatMap((c) => c.slice(1))];
  const find = (x, hit) => (x?.__node ? (hit(x.__node) ? x.__node : inside(x.__node).reduce((found, c) => found ?? find(c, hit), null)) : null);
  const said = (x, out = []) => { if (typeof x === "string") out.push(x); else if (x?.__node) inside(x.__node).forEach((c) => said(c, out)); return out; };
  const colors = new Proxy({}, { get: () => "#000000" });
  const draw = (name = view.filter) => drawn ? drawn() : view.renderFilterBar({ swarmId, swarms: [], availableProviders: [], members: [], allNodes: [], workers: [], posts: [], progress: { steps: [], doneCount: 0, totalCount: 0 }, list: { total: null },
    focused: { name, displayName: `@${name}`, canKill: true, canSwitch: false, status: "idle", statusColor: "#000", providerMeta: { id: "claude", label: "Claude", color: "#000" }, provider: "claude" } }, colors);
  const settle = async () => { while (jobs.length) await jobs.shift()(task()); };
  const has = (id) => Boolean(find(draw(), (n) => n.id === id));
  const click = (id) => {
    const node = find(draw(), (n) => n.id === id);
    assert.ok(node, `no ${id}: ${said(draw()).join(" | ")}`);
    let dead = false;
    const use = (f) => (...a) => { assert.equal(dead, false, "the press's cx was kept and used later"); return f(...a); };
    const cx = task();
    node.handlers.click({}, { notify: use(cx.notify), spawn: use(cx.spawn) });
    dead = true;
  };
  const press = async (id) => { click(id); await settle(); };
  // The menu opens and closes by its own handler; the quest picker is a popover too.
  const toggle = (shown) => find(draw(), (n) => n.id === "actions-popover").calls.find((c) => c[0] === "on_open_change")[1](shown, task());
  const open = async (name) => { view.filter = name; toggle(true); };
  const close = () => toggle(false);
  const stop = async (name) => { await open(name); close(); await open(name); await press("act-kill"); await press("act-kill-confirm"); };
  return { has, click, press, settle, open, close, stop, words: () => said(draw()).join(" | ") };
}

test("Stop agent never throws work away without saying so, and only the second choice forces", () => panel(async (make) => {
  const q = await stopQuest();
  globalThis.__exec = q.answer;
  try {
    const { view } = make(), menu = stopMenu(view, q.swarmId);
    view.refresh = () => { view.snapshot = { selected: { swarmId: q.swarmId, members: q.at } }; };
    view.refresh();
    assert.ok(q.at.dirty.worktreePath, "a builder has a worktree");
    assert.equal(q.at.reader.worktreePath ?? null, null, "a reader has none");

    // Nothing to lose: stopped as before, with no second question.
    q.commit("merged", "m.txt", "merged work");
    q.git(q.repo, "merge", "-q", "--no-ff", "-m", "take it", q.at.merged.branch);
    for (const name of ["clean", "reader", "merged"]) {
      await menu.stop(name);
      assert.equal(await q.gone(name), true, `${name} is stopped: ${menu.words()}`);
      assert.equal(view.actionsMenuOpen, false, `${name}: the menu closes`);
    }
    assert.deepEqual(q.forced(), []);

    // What the person is told before they can say yes to losing it.
    const ALL = /If you stop it, all its uncommitted changes and every commit that is not merged are lost\./;

    // A file that was never committed.
    const note = q.path.join(q.at.dirty.worktreePath, "note with space.txt");
    q.fs.writeFileSync(note, "mine\n");
    await menu.stop("dirty");
    assert.equal(await q.gone("dirty"), false, "nothing is stopped");
    assert.equal(q.fs.existsSync(note), true);
    assert.match(menu.words(), /@dirty was not stopped: it has uncommitted changes/);
    assert.match(menu.words(), ALL);
    await menu.press("act-kill-keep");
    assert.deepEqual([await q.gone("dirty"), q.forced(), menu.has("act-kill-lose")], [false, [], false], "kept");

    // One more file after the question: the engine's words are the same, and the yes was for all of them.
    await menu.stop("dirty");
    q.fs.writeFileSync(q.path.join(q.at.dirty.worktreePath, "later.txt"), "later\n");
    let from = q.sent.length;
    await menu.press("act-kill-lose");
    assert.deepEqual([await q.gone("dirty"), q.fs.existsSync(note)], [true, false]);
    assert.deepEqual(q.sent.slice(from).map((s) => [s.name, Boolean(s.force)]), [["dirty", false], ["dirty", true]], "looks once more, then forces");
    assert.equal(view.actionsMenuOpen, false);

    // A commit nobody merged. Closing the menu, or picking another agent, takes the question back.
    q.commit("ahead", "b.txt", "the second thing");
    await menu.stop("ahead");
    assert.match(menu.words(), /@ahead was not stopped: it has 1 unmerged commit /);
    assert.match(menu.words(), ALL);
    menu.close();
    await menu.open("ahead");
    assert.equal(menu.has("act-kill-lose"), false, "closed: asked no more");
    await menu.stop("ahead");
    assert.equal(menu.has("act-kill-lose"), true);
    view.setFilter("both");
    assert.equal(menu.has("act-kill-lose"), false, "another agent: not their question");
    // Said yes, then another agent picked before the engine answered: nobody is forced.
    await menu.stop("ahead");
    from = q.sent.length;
    menu.click("act-kill-lose");
    view.setFilter("both");
    await menu.settle();
    assert.deepEqual(q.sent.slice(from).map((s) => [s.name, Boolean(s.force)]), [["ahead", false]]);
    assert.deepEqual([await q.gone("ahead"), await q.gone("both")], [false, false]);

    // A file and a commit: the engine names only the file, and the words cover both. Its words change: it asks again.
    q.commit("both", "c.txt", "kept commit");
    q.fs.writeFileSync(q.path.join(q.at.both.worktreePath, "d.txt"), "draft\n");
    await menu.stop("both");
    assert.match(menu.words(), /@both was not stopped: it has uncommitted changes/);
    assert.match(menu.words(), ALL);
    q.commit("both", "d.txt", "draft done");
    await menu.press("act-kill-lose");
    assert.match(menu.words(), /2 unmerged commits/, "another reason");
    q.commit("both", "e.txt", "one more");
    await menu.press("act-kill-lose");
    assert.match(menu.words(), /3 unmerged commits/, "another number and hash");
    assert.deepEqual([await q.gone("both"), q.forced()], [false, ["dirty"]]);
    await menu.press("act-kill-lose");
    assert.deepEqual([await q.gone("both"), q.forced()], [true, ["dirty", "both"]]);

    // The answer comes after the person closed the menu: nothing is asked, the words are said.
    await menu.open("ahead");
    await menu.press("act-kill");
    view.lastError = null;
    menu.click("act-kill-confirm");
    menu.close();
    await menu.settle();
    await menu.open("ahead");
    assert.equal(menu.has("act-kill-lose"), false);
    assert.match(view.lastError, /unmerged commit/);

    // An answer that cannot be read: its own words, and no way to force.
    q.broken = true;
    await menu.stop("ahead");
    assert.equal(menu.has("act-kill-lose"), false);
    assert.equal(view.lastError, "exit 1");
    assert.equal(await q.gone("ahead"), false);
    q.broken = false;

    // A git that does not answer: the engine stops the agent and keeps its worktree and branch. No force, nothing lost.
    q.engineGit = "silent";
    await menu.stop("ahead");
    q.engineGit = null;
    assert.equal(menu.has("act-kill-lose"), false);
    assert.equal(q.fs.existsSync(q.path.join(q.at.ahead.worktreePath, "b.txt")), true);
    assert.match(q.git(q.repo, "branch", "--list", q.at.ahead.branch), /ahead/);
    assert.deepEqual(q.forced(), ["dirty", "both"]);
  } finally { delete globalThis.__exec; q.done(); }
}));

test("a stop refused for another reason shows those words and offers no way to lose work", () => panel(async (make) => {
  const { view } = make(), menu = stopMenu(view, "q1");
  view.refresh = () => {};
  const stops = () => globalThis.__ran.filter((a) => a[0] === "call" && a[1] === "swarm_kill").map((a) => JSON.parse(a[2]));
  for (const words of ["Not closed: @x is being started.", "Could not lock the quest. Try again.", "members.json of this quest cannot be read."]) {
    globalThis.__answer = answer({ ok: false, error: words });
    await menu.stop("b1");
    assert.equal(menu.has("act-kill-lose"), false, words);
    assert.equal(view.lastError, words);
  }
  assert.equal(stops().length, 3);
  assert.ok(stops().every((s) => !s.force));
}));

test("the question is in the drawn panel, from the engine's own snapshot, and a refresh leaves it up", () => panel(async (make) => {
  const q = await stopQuest();
  globalThis.__exec = q.answer;
  try {
    const { view, cx } = make(), jobs = [];
    const menu = stopMenu(view, q.swarmId, () => view.render(cx));
    // Only the poll itself is run: what it starts in turn (the folder watch) never ends.
    const refresh = async () => { view.polling = false; view.refresh({ ...cx, spawn: (f) => jobs.push(f) }); await jobs.shift()({ ...cx, spawn() {} }); jobs.length = 0; };
    await refresh();
    assert.equal(view.snapshot?.selected?.swarmId, q.swarmId);
    q.fs.writeFileSync(q.path.join(q.at.dirty.worktreePath, "x.txt"), "x\n");
    for (const name of ["dirty", "reader"]) {
      await menu.open(name);
      assert.equal(menu.has("act-kill"), true, `${name} has Stop agent: ${menu.words()}`);
    }
    await menu.open("dirty");
    await menu.press("act-kill");
    await menu.press("act-kill-confirm");
    await refresh();
    assert.equal(menu.has("act-kill-lose"), true, menu.words());
    assert.match(menu.words(), /If you stop it, all its uncommitted changes and every commit that is not merged are lost\./);
    assert.deepEqual(q.forced(), []);
  } finally { delete globalThis.__exec; q.done(); }
}));

// Fault 1 of step 7: a yes approved text the panel had cut off.
test("a question to the person is never cut, keeps its lines, and one still waiting does not scroll out", async () => {
  const { filterBoardPosts } = await import("../mod/view-state.js");
  const long = `Question for you: Add to the quest: step 4?\ndone: ${"a row in order, ".repeat(80)}\n\n  then the old list is deleted\nTo answer, write #1 yes`;
  const ask = (seq, extra = {}) => ({ seq, from: "coordinator", kind: "decision", text: long, decision: { kind: "ask", ...extra } });
  const said = (seq) => ({ seq, from: "build", text: `post ${seq}\n${"x ".repeat(600)}` });
  const [q, plain] = filterBoardPosts([ask(1), said(2)]);
  assert.ok(q.summary.length > 900);
  assert.equal(q.summary, long.replace("\n\n  then", "\n\n then"), "whole, with its lines");
  assert.equal(plain.summary.length <= 900 && !plain.summary.includes("\n"), true, "anything else is as before");

  // 70 posts later: the open questions are still there, ahead of the 60 newest rows; answered and replaced ones are not.
  const posts = [ask(1), ask(2), ask(3, { adds: "a" }), ask(4, { adds: "b" }), { seq: 5, from: "coordinator", kind: "decision", text: "You answered #2.", decision: { kind: "answered", answers: 2 } },
    ...Array.from({ length: 70 }, (_, i) => said(10 + i))];
  const rows = filterBoardPosts(posts);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.seq), [1, 4, 20]);
  assert.equal(rows.length, 62);
  assert.deepEqual(filterBoardPosts(posts, "build").map((r) => r.seq).slice(0, 2), [20, 21], "another agent's view is not theirs");
});

test("Show more on a question opens all of it", () => panel(async (make) => {
  const { view } = make();
  const long = `Question for you: add?\n${"a row in order, ".repeat(80)}\nthe last words`;
  const { filterBoardPosts } = await import("../mod/view-state.js");
  const posts = filterBoardPosts([{ seq: 1, from: "coordinator", kind: "decision", text: long, decision: { kind: "ask" } }]);
  const colors = new Proxy({}, { get: () => "#000000" });
  const drawn = () => textOf(view.renderBoardFeed({ swarmId: "q1", posts, allNodes: [] }, colors));
  assert.equal(drawn().includes("the last words"), false);
  view.expandedPosts.add(1);
  assert.equal(drawn().includes(long), true);
}));

// The snapshot carries the newest 120 posts; an older question still waiting comes beside them as openQuestions.
test("an open question older than the snapshot's posts is among the feed's rows, first in post order, by the same rules", async () => {
  const { buildStudioViewState } = await import("../mod/view-state.js");
  const ask = (seq, extra = {}) => ({ seq, from: "coordinator", kind: "decision", text: `Question for you: ${seq}?\n${"a row in order, ".repeat(80)}\nthe last words`, decision: { kind: "ask", ...extra } });
  const all = [ask(1), ...Array.from({ length: 130 }, (_, i) => ({ seq: 2 + i, from: "build", text: `post ${2 + i}` }))];
  const selected = { swarmId: "q1", members: { coordinator: {}, build: {} }, posts: all.slice(-120), openQuestions: [all[0]] };
  const feed = (more = {}, filter = "all") => buildStudioViewState({ selected: { ...selected, ...more } }, { filter }).posts;
  const rows = feed();
  assert.deepEqual([rows[0].seq, rows[1].seq, rows.length], [1, 72, 61], "before the 60 newest rows");
  assert.equal(rows[0].summary, all[0].text, "whole, with its lines");
  assert.equal(feed({}, "build").some((r) => r.seq === 1), false, "not on another agent's view");
  assert.equal(feed({}, "coordinator")[0].seq, 1);
  // The yes is among the newest posts: the question is no longer waiting.
  const answered = { seq: 132, from: "coordinator", kind: "decision", text: "You answered #1.", decision: { kind: "answered", answers: 1 } };
  assert.equal(feed({ posts: [...selected.posts, answered] })[0].seq === 1, false);
  // An older engine sends no field: as before.
  assert.deepEqual(feed({ openQuestions: undefined }).map((r) => r.seq), all.slice(-60).map((p) => p.seq));
});

// The engine counts only the newer of two reopen questions for one side quest; the older one approves nothing.
test("a replaced reopen question no longer waits; another side quest's still does", async () => {
  const { filterBoardPosts } = await import("../mod/view-state.js");
  const ask = (seq, quest) => ({ seq, from: "coordinator", kind: "decision", text: `Question for you: open ${quest} again?`, decision: { kind: "ask", reopens: { quest } } });
  const posts = [ask(1, "s1"), ask(2, "s2"), ask(3, "s1"), ...Array.from({ length: 70 }, (_, i) => ({ seq: 10 + i, from: "build", text: "note" }))];
  assert.deepEqual(filterBoardPosts(posts).slice(0, 3).map((r) => r.seq), [2, 3, 20]);
});

// The feed opens at its bottom, so what waits for the person is drawn there; the newest post stays the newest post.
test("questions that still wait are drawn at the end of the feed, once each, and leave it when answered", () => panel(async (make) => {
  const { view } = make();
  const ask = (seq) => ({ seq, from: "coordinator", kind: "decision", text: `Question for you: ${seq}?`, decision: { kind: "ask" } });
  const note = (seq, text = "note") => ({ seq, from: "build", text });
  const answered = (seq, of) => ({ seq, from: "coordinator", kind: "decision", text: `You answered #${of}.`, decision: { kind: "answered", answers: of } });
  let posts = [...Array.from({ length: 62 }, (_, i) => note(10 + i)), ask(80), note(81, "done")];
  const selected = () => ({ swarmId: "q1", members: { coordinator: {}, build: {} }, posts, openQuestions: [ask(1)] });
  const scrolled = [];
  view.feedScroll = { scroll_to_item: (i) => scrolled.push(i) };
  const colors = new Proxy({}, { get: () => "#000000" });
  const draw = () => {
    view.snapshot = { selected: selected() };
    const st = buildStudioViewState(view.snapshot);
    const items = byId(view.renderBoardFeed(st, colors), "swarm-board-feed").children.map((c) => c.__node);
    return { st, items, drawn: items.map((n) => Number(n.id.slice(5))) };
  };
  const { buildStudioViewState } = await import("../mod/view-state.js");
  let { st, items, drawn } = draw();
  assert.deepEqual(drawn.slice(-4), [71, 81, 1, 80], "after the newest row, oldest first");
  assert.equal(new Set(drawn).size, drawn.length, "each once");
  assert.equal(drawn.length, st.posts.length);
  // What reads the last row as the newest post (the preview under a hidden chat, the jump) is handed the posts in order.
  assert.equal(st.posts.at(-1).seq, 81);
  const painted = (seq) => String(all(items.find((n) => n.id === `post-${seq}`)).flatMap((n) => n.calls.filter((c) => c[0] === "bg").map((c) => c[1])));
  assert.notEqual(painted(81), painted(71), "the newest post that says done still stands out");
  view.followFeed();
  view.followFeed();
  assert.deepEqual(scrolled, [st.posts.length - 1], "jumps to the end once");
  posts = [...posts, note(82)];
  ({ st, drawn } = draw());
  view.followFeed();
  assert.deepEqual([scrolled.length, scrolled.at(-1), drawn.slice(-3)], [2, st.posts.length - 1, [82, 1, 80]], "a new post jumps there again");
  // Answered: the recent one goes back to its place, the old one is gone.
  posts = [...posts, answered(83, 80), answered(84, 1)];
  ({ drawn } = draw());
  assert.deepEqual([drawn.slice(-5), drawn.includes(1)], [[80, 81, 82, 83, 84], false]);
}));

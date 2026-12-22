// Guild house: rooms from the approved art, rows joined by hallways and one passage, room assignment from a
// live-shaped snapshot, build order (a room per agent), stages, and the stage fit.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { buildStudioViewState } from "../mod/view-state.js";
import { HALL } from "../mod/hall-data.js";
import {
  layoutHall, fitStage, stageMaxH, routeBetween, pointAlong, doorPoint, assignRooms, newHallMemo, homeRoom,
  isWalkable, findPath, slotOf, kindOf, roomOf, ownerOf, charOf, summonAt, SUMMON_SEC, memoToJson,
  mergeMemo, wakesAt, MIN_SCALE, BAR_PT, HEAD_PT, TILE, WALL, PASSAGE, HALLWAY, ROOF,
} from "../mod/hall.js";
import { talkSpot } from "../mod/motion.js";

/** allNodes of a snapshot with these members (name -> partial member), as the panel builds them. */
function nodesOf(members) {
  const st = buildStudioViewState({
    ok: true,
    availableProviders: ["claude", "codex"],
    swarms: [{ swarmId: "s1", title: "T" }],
    selected: {
      swarmId: "s1", source: "herdr-swarm", readOnly: false,
      plan: { title: "T", coordinator: { provider: "claude", terminal: "t1" } },
      members: Object.fromEntries(Object.entries(members).map(([name, m]) => [name, { name, provider: "codex", workspace: "worktree", status: "working", ...m }])),
      posts: [],
    },
  });
  return st.allNodes;
}

const rectOf = (L, id) => { const c = L.cards[id]; return { x: c.x, y: c.y, w: c.w, h: c.h }; };
/** Rooms, walls and hallways touch, so a rounding error in the last decimals is no overlap. */
const E = 1e-6;
const overlaps = (a, b) => a.x + E < b.x + b.w && b.x + E < a.x + a.w && a.y + E < b.y + b.h && b.y + E < a.y + a.h;

const within = (p, r) => p[0] >= r.x - E && p[0] <= r.x + r.w + E && p[1] >= r.y - E && p[1] <= r.y + r.h + E;

/** Every leg is axis-aligned and stays on a floor: a hallway, the passage, or the door column of the two rooms. */
function assertRouteClear(L, from, to) {
  const pts = routeBetween(L, from, to);
  assert.ok(pts && pts.length >= 2, `route ${from} -> ${to}`);
  assert.deepEqual(pts.at(-1), doorPoint(L, to), "ends in the target door");
  assert.deepEqual(pts[0], from ? doorPoint(L, from) : [L.gateX, L.gateY], "starts in the source door, or at the front door");
  const floors = [...L.rows.map((r) => r.hallway), ...(L.passage ? [L.passage] : [])];
  const doors = [from, to].filter(Boolean).map((id) => {
    const c = L.cards[id], y = doorPoint(L, id)[1], hall = L.rows[c.row].hallway;
    return { x: c.x + HALL[roomOf(id)].doorX - TILE, y, w: 2 * TILE, h: hall.y + hall.h - y };
  });
  for (let i = 1; i < pts.length; i++) {
    const [p, q] = [pts[i - 1], pts[i]];
    assert.ok(p[0] === q[0] || p[1] === q[1], "axis-aligned leg");
    assert.ok([...floors, ...doors].some((r) => within(p, r) && within(q, r)), `${from} -> ${to}: ${p} to ${q} leaves the floor`);
  }
}

/** What holds for every house: rooms inside the walls, no overlaps, hallways and passage free of rooms and pillars. */
function assertSound(L, W, what) {
  const ids = Object.keys(L.cards), rooms = ids.map((id) => rectOf(L, id));
  assert.ok(L.width * L.scale <= W + E, `${what}: the house is as wide as the panel`);
  for (let i = 0; i < rooms.length; i++) {
    assert.ok(rooms[i].x >= 2 * WALL && rooms[i].x + rooms[i].w <= L.width - WALL + E, `${what}: ${ids[i]} is between the walls`);
    for (let j = 0; j < i; j++) assert.ok(!overlaps(rooms[i], rooms[j]), `${what}: ${ids[i]} overlaps ${ids[j]}`);
  }
  const floors = [...L.rows.map((r) => r.hallway), ...(L.passage ? [L.passage] : [])];
  for (const f of floors) for (const r of [...rooms, ...L.pillars]) assert.ok(!overlaps(f, r), `${what}: a hallway or the passage is free`);
}

/** Room lists that grow one at a time: the approved board's mix, one kind only, and random ones (seeded). */
const KINDS = ["study-reader", "study-reviewer", "lab", "cottage", ...Array.from({ length: 6 }, (_, i) => `smith-${i + 1}`)];
function mixes(random) {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const list = (f) => Array.from({ length: 37 }, (_, i) => `${f(i)}:a${i}`);
  const out = {
    board: ["keep", "hearth", "study-reader:r1", "study-reader:r2", "study-reader:r3", "council", ...list((i) => KINDS[(i * 3 + 4) % KINDS.length]).slice(3)],
    studies: ["keep", "hearth", "council", ...list(() => "study-reader")],
    forges: ["keep", "hearth", "council", ...list((i) => `smith-${(i % 6) + 1}`)],
    cottages: ["keep", "hearth", "council", ...list(() => "cottage")],
  };
  for (let r = 0; r < random; r++) {
    // Saved quests may hold the shared rooms anywhere, so the Council and the Hearth land in any place.
    const rest = [...list(() => KINDS[Math.floor(rnd() * KINDS.length)]), "council", "hearth"];
    for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
    out[`random ${r}`] = ["keep", ...rest];
  }
  return out;
}
/** Panels as wide as the four widths, with a height each; 260 is a very narrow panel, where the scale goes under MIN_SCALE. */
const PANELS = [[500, 960], [650, 960], [900, 960], [1700, 2100], [260, 700]];

/** The approved simulation's quest (HallSim EVENTS), as snapshots: who exists with what role and status. */
const QUEST = [
  { stage: "summons", m: {} },
  { stage: "archive", m: { "reader-1": { role: "reader", workspace: "reviewer" } } },
  { stage: "archive", m: { "reader-1": { role: "reader", workspace: "reviewer" }, "reviewer-1": { role: "reviewer", workspace: "reviewer" } } },
  { stage: "council", awaitingApproval: true, m: { "reader-1": { role: "reader", workspace: "reviewer" }, "reviewer-1": { role: "reviewer", workspace: "reviewer" } } },
];
const later = (extra) => ({ stage: "forge", m: { "reader-1": { role: "reader", workspace: "reviewer" }, "reviewer-1": { role: "reviewer", workspace: "reviewer" }, ...extra } });
QUEST.push(later({ "be-api": { role: "builder" } }));
QUEST.push(later({ "be-api": { role: "builder" }, "fe-dev": { role: "builder" }, "db-mig": { role: "builder" } }));
QUEST.push(later({ "be-api": { role: "builder" }, "fe-dev": { role: "builder", rateLimit: { message: "quota" } }, "db-mig": { role: "builder" }, "verifier-1": { role: "verifier", workspace: "reviewer" } }));
QUEST.push(later({ "be-api": { role: "builder" }, "fe-dev": { role: "builder" }, "db-mig": { role: "builder" }, "verifier-1": { role: "verifier", workspace: "reviewer" }, docs: { role: "builder" }, tests: { role: "builder" }, perf: { role: "builder" } }));
QUEST.push(later({ "be-api": { role: "builder", status: "done" }, "fe-dev": { role: "builder" }, "db-mig": { role: "builder", status: "blocked" }, "verifier-1": { role: "verifier", workspace: "reviewer" }, docs: { role: "builder" }, tests: { role: "builder" }, perf: { role: "builder" } }));

test("rooms: every room is 160 art px tall at its approved width, the Summons and the old bento rooms are gone", () => {
  const widths = { keep: 256, council: 208, hearth: 240, "study-reader": 144, "study-reviewer": 144, lab: 144, cottage: 112 };
  for (let i = 1; i <= 6; i++) widths[`smith-${i}`] = 128;
  assert.deepEqual(Object.keys(HALL).sort(), Object.keys(widths).sort());
  for (const [room, w] of Object.entries(widths)) {
    assert.equal(HALL[room].h, 160, room);
    assert.equal(HALL[room].w, w, room);
    assert.ok(fs.existsSync(new URL(`../mod/assets/house/room-${room}.png`, import.meta.url)), `${room}: the picture the Hall draws`);
    for (const [file] of HALL[room].furn) assert.ok(fs.existsSync(new URL(`../mod/assets/hall/${room}/${file}`, import.meta.url)), `${room} ${file}`);
  }
  assert.equal(HALL.hearth.doorX, 120, "the Hearth door is at x 120 (approved)");
});

test("every slot lies on a free tile (a seat on its own chair), reachable from the door", () => {
  for (const room of Object.keys(HALL)) {
    const d = HALL[room];
    const door = slotOf(room, "door");
    assert.ok(isWalkable(room, door.col, door.row), `${room} door walkable`);
    assert.equal(door.row, d.rows - 1, `${room} door on the bottom row`);
    for (const [name, [c, r, , kind]] of Object.entries(d.slots)) {
      assert.ok(c >= 0 && r >= 0 && c < d.cols && r < d.rows, `${room}: ${name} on the grid`);
      if (kind === "seat" || kind === "bed") assert.ok(!isWalkable(room, c, r), `${room}: ${name} is a chair (blocked)`);
      else assert.ok(isWalkable(room, c, r), `${room}: ${name} on a free tile`);
      if (name === "door") continue;
      assert.ok(findPath(room, door.col, door.row, c, r, { col: c, row: r }).length > 0, `${room}: door -> ${name}`);
    }
  }
});

test("nobody stands or walks in front of the Keep's screen", () => {
  for (let c = 4; c <= 10; c++) assert.equal(isWalkable("keep", c, 3), false, `column ${c}`);
  const a = slotOf("keep", "stand-1"), b = slotOf("keep", "stand-2");
  const path = findPath("keep", a.col, a.row, b.col, b.row);
  assert.ok(path.length > 0 && path.every((p) => p.row > 3), "from one side of the desk to the other goes below it");
});

test("the spot to talk to anyone from, next to every seat and standing place, is reachable from the door", () => {
  for (const room of Object.keys(HALL)) for (const [name, [col, row]] of Object.entries(HALL[room].slots)) {
    if (name === "door" || name === "enter") continue;
    const door = slotOf(room, "door"), spot = talkSpot(room, { col, row });
    assert.ok(spot && (findPath(room, door.col, door.row, spot.col, spot.row).length > 0 || (spot.col === door.col && spot.row === door.row)), `${room}: ${name}`);
  }
});

test("the Council has 12 places, all free of each other, the table and the way in from the door", () => {
  const spots = Object.entries(HALL.council.slots).filter(([k]) => /^(council|stand)-/.test(k)).map(([, s]) => `${s[0]},${s[1]}`);
  assert.equal(spots.length, 12);
  assert.equal(new Set(spots).size, 12, "no shared tile");
  for (const name of ["door", "enter"]) { const s = slotOf("council", name); assert.ok(!spots.includes(`${s.col},${s.row}`), `${name} is free`); }
});

test("growing from 1 to 40 rooms: no room ever changes row or x, nothing overlaps, the scale only shrinks", (t) => {
  const all = mixes(60);
  for (const [W, H] of PANELS) {
    const maxH = stageMaxH(H) - BAR_PT;
    let checked = 0, scales = 0;
    for (const [name, ids] of Object.entries(all)) {
      let prev = null;
      for (let n = 1; n <= ids.length; n++) {
        const L = layoutHall(ids.slice(0, n), W, maxH), what = `${name}, ${n} rooms at ${W}`;
        assert.deepEqual(Object.keys(L.cards), ids.slice(0, n), "every built room is laid out, in build order");
        assertSound(L, W, what);
        if (prev) {
          assert.ok(L.scale <= prev.scale, `${what}: the scale only shrinks`);
          if (L.scale < prev.scale) scales++;
          for (const [id, c] of Object.entries(prev.cards)) {
            assert.equal(L.cards[id].row, c.row, `${what}: ${id} keeps its row`);
            assert.equal(L.cards[id].x, c.x, `${what}: ${id} keeps its x`);
          }
        }
        if (L.scroll && W >= 500) assert.equal(L.scale, MIN_SCALE, `${what}: scrolls only at the smallest scale`);
        prev = L;
        checked++;
      }
    }
    t.diagnostic(`${W}pt: ${checked} houses, 0 rooms moved, ${(scales / Object.keys(all).length).toFixed(1)} scale changes per quest`);
  }
});

test("growing through the snapshots of a live quest moves no room either", () => {
  const roles = ["researcher", "reviewer", "builder", "builder", "verifier"], states = ["working", "working", "done", "blocked", "rate"];
  for (const [W, H] of PANELS) {
    const memo = newHallMemo("q"), members = {};
    let prev = null;
    for (let n = 0; n < 40; n++) {
      const role = roles[(n * 7) % 5], state = states[(n * 3) % 5];
      members[`a${n}`] = { role, workspace: role.startsWith("build") ? "worktree" : "reviewer", ...(state === "rate" ? { rateLimit: { message: "quota" } } : { status: state }) };
      assignRooms(nodesOf(members), memo, { stage: n < 4 ? "archive" : n < 8 ? "council" : "forge" });
      const L = fitStage(memo.built, W, H).layout;
      assertSound(L, W, `${n} agents at ${W}`);
      if (prev) for (const [id, c] of Object.entries(prev.cards)) assert.deepEqual([L.cards[id].row, L.cards[id].x], [c.row, c.x], `${id} at ${W}`);
      prev = L;
    }
  }
});

test("every door reaches the front door and every other door along the hallways and the passage, at 3, 15 and 40 rooms", () => {
  const all = mixes(4);
  for (const [W, H] of PANELS) for (const ids of Object.values(all)) for (const n of [3, 15, 40]) {
    const L = layoutHall(ids.slice(0, n), W, stageMaxH(H) - BAR_PT);
    for (const a of [null, ...ids.slice(0, n)]) for (const b of ids.slice(0, n)) if (a !== b) assertRouteClear(L, a, b);
  }
});

test("folding the chat moves no room and only shows more of the house", () => {
  for (const ids of Object.values(mixes(10))) for (const [W, H] of PANELS) for (const n of [3, 15, 40]) {
    const open = fitStage(ids.slice(0, n), W, H), folded = fitStage(ids.slice(0, n), W, H, { folded: true });
    assert.deepEqual(folded.layout.cards, open.layout.cards, "same rooms in the same places");
    assert.equal(folded.layout.scale, open.layout.scale);
    assert.ok(folded.viewH >= open.viewH && folded.viewH <= folded.hallH);
    for (const f of [open, folded]) assert.equal(f.layout.scroll, f.hallH > f.viewH, "scrolls exactly when something is hidden");
    if (open.layout.scroll) assert.ok(folded.viewH > open.viewH, "more rows show");
  }
});

test("the house: row 1 starts after the wall and its pillar, later rows after the passage; the parts fit the approved board", () => {
  const ids = mixes(0).board;
  const one = layoutHall(ids.slice(0, 2), 900, 381);
  assert.equal(one.rows.length, 1);
  assert.equal(one.passage, null, "one row needs no passage");
  const L = layoutHall(ids.slice(0, 15), 1700, 860);
  assert.equal(L.rows.length, 3, "as on the board");
  assert.equal(L.scale, 1.41, "as on the board");
  assert.deepEqual([WALL, PASSAGE, HALLWAY, ROOF], [8, 32, 24, 8]);
  assert.deepEqual(L.rows.map((r) => r.x), [16, 48, 48]);
  L.rows.forEach((r, f) => {
    assert.ok(Math.abs(L.scale * r.beam.h - HEAD_PT) < E, "the beam carries the room names");
    assert.equal(r.hallway.h, HALLWAY);
    assert.ok(Math.abs(r.hallway.y - (r.beam.y + r.beam.h + 160)) < E);
    const last = Object.values(L.cards).filter((c) => c.row === f).at(-1);
    assert.equal(r.unused.x, last.x + last.w + WALL, "unused space starts after the last pillar");
    assert.ok(Math.abs(r.unused.x + r.unused.w + WALL - L.width) < E, "and ends at the outer wall");
  });
  assert.equal(L.passage.y, L.rows[0].hallway.y, "from the first hallway");
  assert.ok(Math.abs(L.passage.y + L.passage.h - (L.rows[2].hallway.y + HALLWAY)) < E, "to the last");
  assert.equal(L.pillars.length, 15 + 3, "one on each side of every room, shared between neighbours");
  assert.ok(Math.abs(L.gateX - (L.width - WALL)) < E && L.gateY > L.rows[0].hallway.y && L.gateY < L.rows[1].beam.y, "the front door ends the top hallway");
});

test("the hallway is as deep for 1 room as for 40, at every width", () => {
  const ids = mixes(0).board;
  for (const [W, H] of PANELS) for (const n of [1, 15, 40]) for (const r of layoutHall(ids.slice(0, n), W, stageMaxH(H)).rows) assert.equal(r.hallway.h, HALLWAY);
});

test("assignment: every role lands in its own room; the coordinator at the Keep desk; smiths skip the Guildmaster's sprite", () => {
  const nodes = nodesOf({
    api: { role: "builder" },
    ui: { role: "builder", rateLimit: { message: "quota reached" } },
    qa: { role: "verifier", workspace: "reviewer" },
    rev: { role: "reviewer", workspace: "reviewer" },
    read: { role: "researcher", workspace: "reviewer" },
    docs: { role: "builder", status: "done" },
    stuck: { role: "builder", status: "blocked" },
  });
  const r = assignRooms(nodes, newHallMemo("s1"));
  const at = (n) => { const p = r.placements.get(n); return `${p.card}/${p.slot}`; };
  assert.equal(at("coordinator"), "keep/keep-1");
  assert.equal(at("api"), "smith-1:api/desk-1");
  assert.equal(at("ui"), "cottage:ui/bed-1");
  assert.equal(r.placements.get("ui").mode, "sleep");
  assert.equal(at("qa"), "lab:qa/lab-1");
  assert.equal(at("rev"), "study-reviewer:rev/study-1");
  assert.equal(at("read"), "study-reader:read/study-1");
  assert.equal(at("docs"), "hearth/lounge-1");
  assert.equal(at("stuck"), "council/council-1");
  assert.equal(r.placements.get("stuck").ring, true, "blocked sits in the Council with an amber ring");
  assert.ok(r.needs.has("council"));
  assert.equal(r.placements.get("api").mode, "type");
  assert.equal(r.placements.get("docs").mode, "sit");
  assert.equal(r.freeDesk, null, "every smith has its own room");
  assert.equal(r.placements.get("coordinator").char, 2);
  for (let i = 0; i < 200; i++) assert.notEqual(charOf(`worker-${i}`), 2, "no worker wears c2");
  assert.equal(homeRoom({ role: "verifier", workspace: "reviewer" }), "watch", "a verifier wins over the reviewer workspace");
  assert.equal(homeRoom({ role: "latest-usage-message", workspace: "worktree" }), "forge", "word starts only");
  assert.equal(homeRoom({ role: "test runner", workspace: "worktree" }), "watch");
  assert.equal(homeRoom({ role: "worker", name: "tests", workspace: "worktree" }), "forge", "a writer named tests stays in the Forge");
  assert.equal(homeRoom({ role: "builder", name: "reviewer-ui", workspace: "worktree" }), "forge", "the name is not read when a role is set");
  assert.equal(homeRoom({ role: "worker", name: "qa-fixes", workspace: "reviewer" }), "archive", "the reviewer workspace decides before the name");
  assert.equal(homeRoom({ name: "tests" }), "watch", "no role: the name decides");
  assert.equal(homeRoom({ name: "scout" }), "archive");
  assert.equal(homeRoom({ role: "qa", workspace: "worktree" }), "watch");
  assert.equal(kindOf("smith-4:x"), "forge");
  assert.equal(kindOf("study-reviewer:x"), "archive");
  assert.equal(roomOf("lab:v-1"), "lab");
  assert.equal(ownerOf("cottage:fe-dev"), "fe-dev");
  assert.equal(ownerOf("keep"), null);
});

test("build order: a new quest starts with the Keep and the Hearth; a card per agent appears when it spawns and stays", () => {
  const memo = newHallMemo("s1");
  let r = assignRooms(nodesOf({}), memo, { boardEmpty: true });
  assert.deepEqual(r.built, ["keep", "hearth"], "a new quest starts with the Keep and the Hearth");
  assert.equal(r.placements.get("coordinator").card, "keep", "the coordinator waits at the Keep desk, no Summons");
  r = assignRooms(nodesOf({}), newHallMemo("s0"));
  assert.deepEqual(r.built, ["keep", "hearth"], "also without a stage or posts");
  r = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer" } }), memo);
  assert.deepEqual(r.built, ["keep", "hearth", "study-reviewer:rev"], "spawning a reviewer adds an Archive card");
  r = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer" }, a: { role: "builder" }, b: { role: "builder" } }), memo);
  assert.deepEqual(r.built, ["keep", "hearth", "study-reviewer:rev", "smith-1:a", "smith-2:b"], "one Forge room per smith, themes in spawn order");
  r = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer", status: "done" }, a: { role: "builder", status: "done" } }), memo);
  assert.deepEqual(r.built, ["keep", "hearth", "study-reviewer:rev", "smith-1:a", "smith-2:b"], "nothing removed");
  r = assignRooms(nodesOf({ a: { role: "builder" } }), memo);
  assert.equal(r.placements.get("a").card, "smith-1:a", "back to work: the same room");
  assert.deepEqual(assignRooms(nodesOf({}), newHallMemo("s2")).built, ["keep", "hearth"], "a new swarm starts over");
});

test("smith rooms: six themes, then they repeat; a cottage per sleeper", () => {
  const smiths = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`w${i}`, { role: "builder" }]));
  const r = assignRooms(nodesOf(smiths), newHallMemo("s1"));
  const rooms = [...r.placements.values()].filter((p) => kindOf(p.card) === "forge").map((p) => roomOf(p.card));
  assert.deepEqual(rooms, ["smith-1", "smith-2", "smith-3", "smith-4", "smith-5", "smith-6", "smith-1", "smith-2"]);
  assert.equal(r.overflow.length, 0);
  const z = assignRooms(nodesOf({ a: { role: "builder", rateLimit: { message: "quota" } }, b: { role: "builder", rateLimit: { message: "quota" } } }), newHallMemo("s1"));
  assert.deepEqual([z.placements.get("a").card, z.placements.get("b").card], ["cottage:a", "cottage:b"]);
});

test("routes: cached per layout, null for rooms not built", () => {
  const memo = newHallMemo("q");
  for (const step of QUEST) assignRooms(nodesOf(step.m), memo, step);
  const L = layoutHall(memo.built, 650, 400);
  const a = routeBetween(L, "keep", "hearth");
  assert.equal(routeBetween(L, "keep", "hearth"), a, "same layout, same route object");
  assert.equal(routeBetween(L, "keep", "cottage:nobody"), null);
  assert.equal(pointAlong(a, 1e9).end, true);
});

test("stage fit at 650x900, 500x700, 900x1000 with every room built", () => {
  const memo = newHallMemo("q");
  for (const step of QUEST) assignRooms(nodesOf(step.m), memo, step);
  for (const [w, h] of [[650, 900], [500, 700], [900, 1000]]) {
    const fit = fitStage(memo.built, w, h);
    const L = fit.layout;
    assert.ok(BAR_PT + fit.viewH <= fit.maxH);
    assert.equal(L.scroll, fit.hallH > fit.maxH - BAR_PT, "scrolls exactly when taller");
    assert.ok(L.scale >= MIN_SCALE);
    assert.ok(L.width * L.scale <= w + 0.5);
  }
  assert.ok(TILE === 16);
});

test("the built rooms and seats survive a reload; an old hall.json's Summons and row cards are dropped", () => {
  const memo = newHallMemo("s1");
  assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer" }, api: { role: "builder" } }), memo);
  const saved = JSON.parse(JSON.stringify(memoToJson(memo)));
  const fresh = newHallMemo("s1");
  assert.equal(mergeMemo(fresh, saved), true);
  const after = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer", status: "done" }, api: { role: "builder", status: "done" } }), fresh);
  assert.deepEqual(after.built.slice(0, 3), saved.built.slice(0, 3), "the old rooms keep their order");
  assert.ok(after.built.includes("hearth"));
  assert.equal(mergeMemo(newHallMemo("s1"), { v: 2 }), false);
  const old = newHallMemo("s1");
  assert.equal(mergeMemo(old, { v: 1, built: ["keep", "summons", "forge1", "archive", "watch", "pods", "hearth", "smith-9:x"], seats: [["a", { card: "forge1", slot: "desk-1" }]] }), true);
  assert.deepEqual(old.built, ["keep", "hearth"]);
  assert.equal(old.seats.size, 0);
  const r = assignRooms(nodesOf({ a: { role: "builder" } }), old);
  assert.deepEqual(r.built, ["keep", "hearth", "smith-1:a"]);
  fitStage(r.built, 650, 900);
});

test("stages place the coordinator and researchers: Keep desk while researching, Council table at the council, back after approval", () => {
  const nodes = nodesOf({ read1: { role: "researcher", workspace: "reviewer" }, read2: { role: "researcher", workspace: "reviewer" }, ver: { role: "verifier", workspace: "reviewer" }, smith: { role: "builder" } });
  const cardOf = (r, name) => r.placements.get(name).card;
  for (const stage of ["summons", "archive"]) {
    const r = assignRooms(nodes, newHallMemo("a"), { stage, boardEmpty: true });
    assert.equal(cardOf(r, "coordinator"), "keep", `${stage}: coordinator at the Keep desk, even with an empty board`);
    assert.equal(cardOf(r, "read1"), "study-reader:read1");
    assert.equal(r.planReady, false);
  }
  const memo = newHallMemo("a");
  assignRooms(nodes, memo, { stage: "archive" });
  const c = assignRooms(nodes, memo, { stage: "council", awaitingApproval: true });
  assert.equal(cardOf(c, "coordinator"), "council");
  assert.equal(cardOf(c, "read1"), "council");
  assert.equal(cardOf(c, "read2"), "council");
  assert.equal(cardOf(c, "ver"), "council", "a verifier that helps plan sits with the others");
  assert.equal(cardOf(c, "smith"), "smith-1:smith");
  assert.equal(c.planReady, true);
  assert.equal(c.placements.get("coordinator").ring, true, "the ring marks who waits on the person");
  assert.ok(c.needs.has("council"));
  assert.ok(memo.built.includes("council"));
  const d = assignRooms(nodes, memo, { stage: "council" });
  assert.equal(d.planReady, false, "drafting: gathered, but nothing to approve yet");
  const f = assignRooms(nodes, memo, { stage: "forge" });
  assert.equal(cardOf(f, "coordinator"), "keep");
  assert.equal(cardOf(f, "read1"), "study-reader:read1", "researchers go back to their studies after approval");
  assert.ok(memo.built.includes("council"), "a built card stays");
});

test("a researcher that has reported stays at the Council table until the plan is approved, then rests at the Hearth", () => {
  const nodes = nodesOf({ map: { role: "researcher", workspace: "reviewer" }, risk: { role: "verifier", workspace: "reviewer" }, left: { role: "researcher", workspace: "reviewer" } })
    .map((n) => (n.isCoordinator ? n : { ...n, status: "done", gone: n.name === "left" }));
  const memo = newHallMemo("a");
  const cards = (opts) => { const r = assignRooms(nodes, memo, opts); return ["coordinator", "map", "risk", "left"].map((n) => r.placements.get(n).card); };
  assert.deepEqual(cards({ stage: "council" }), ["council", "council", "council", "hearth"], "discussing; a closed chat does not sit at the table");
  assert.deepEqual(cards({ stage: "council", awaitingApproval: true }), ["council", "council", "council", "hearth"]);
  assert.deepEqual(cards({ stage: "forge" }), ["keep", "hearth", "hearth", "hearth"]);
});

const researchers = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, { role: "researcher", workspace: "reviewer" }]));
const count = (r, kind) => [...r.placements.values()].filter((p) => kindOf(p.card) === kind).length;

test("every read-only agent has a place in the Council until the plan is approved: chairs first, then standing, 12 in all", () => {
  const r = assignRooms(nodesOf(researchers(11)), newHallMemo("a"), { stage: "council", awaitingApproval: true });
  assert.equal(count(r, "council"), 12, "the coordinator and 11 researchers");
  const slots = [...r.placements.values()].map((p) => p.slot);
  assert.deepEqual(slots.slice(0, 7), ["council-1", "council-3", "council-4", "council-6", "council-2", "council-5", "stand-1"]);
  assert.equal(new Set(slots).size, 12, "nobody shares a place");
  const many = assignRooms(nodesOf(researchers(14)), newHallMemo("a"), { stage: "council" });
  assert.deepEqual([count(many, "council"), count(many, "archive")], [12, 3], "past 12 they keep their own study");
});

test("a full Council sends reported researchers to the Hearth, not to an empty study", () => {
  const nodes = nodesOf(researchers(14)).map((n) => (n.isCoordinator ? n : { ...n, status: "done" }));
  const r = assignRooms(nodes, newHallMemo("a"), { stage: "council" });
  assert.deepEqual([count(r, "council"), count(r, "hearth"), count(r, "archive")], [12, 3, 0]);
});

test("a blocked agent with a full Council still has a place, and goes before read-only agents that are only discussing", () => {
  const memo = newHallMemo("a"), crowd = researchers(11);
  assert.equal(count(assignRooms(nodesOf(crowd), memo, { stage: "council" }), "council"), 12);
  const r = assignRooms(nodesOf({ ...crowd, r3: { ...crowd.r3, status: "blocked" }, smith: { role: "builder", status: "blocked" } }), memo, { stage: "council" });
  assert.equal(r.placements.size, 13, "everyone is somewhere");
  assert.equal(r.placements.get("smith").card, "council");
  assert.equal(r.placements.get("r3").card, "council");
  assert.equal(r.placements.get("r10").card, "study-reader:r10", "the last researcher gives up its place");
  // More waiting than places: they wait in their own rooms, still ringed.
  const all = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`b${i}`, i % 2 ? { role: "builder", status: "blocked" } : { role: "researcher", workspace: "reviewer", status: "blocked" }]));
  for (const stage of ["council", "forge"]) {
    const f = assignRooms(nodesOf(all), newHallMemo("b"), { stage });
    assert.equal(f.placements.size, 15, `${stage}: nobody vanishes`);
    assert.deepEqual(f.overflow, []);
    const p = f.placements.get("b13");
    assert.deepEqual([kindOf(p.card), p.ring, f.needs.has(p.card)], ["forge", true, true], `${stage}: it still shows that it needs you`);
  }
});

test("a small job builds no Council: the plan waits in the Keep and everyone keeps their own room", () => {
  const nodes = nodesOf({ map: { role: "researcher", workspace: "reviewer" }, fix: { role: "builder", status: "blocked" } });
  const memo = newHallMemo("a");
  const r = assignRooms(nodes, memo, { stage: "council", awaitingApproval: true, smallJob: true });
  assert.deepEqual(r.built, ["keep", "hearth", "study-reader:map", "smith-1:fix"]);
  assert.deepEqual([r.placements.get("coordinator").card, r.placements.get("coordinator").ring], ["keep", true]);
  assert.ok(r.needs.has("keep") && r.planReady, "the Keep shows that the plan waits for you");
  assert.deepEqual([r.placements.get("fix").ring, r.needs.has("smith-1:fix")], [true, true]);
  const drafting = assignRooms(nodes, newHallMemo("a"), { stage: "council", smallJob: true });
  assert.deepEqual([drafting.planReady, drafting.placements.get("coordinator").ring], [false, false]);
  const grown = assignRooms(nodes, memo, { stage: "council", awaitingApproval: true });
  assert.equal(grown.placements.get("map").card, "council", "without the signal: the Council, as before");
});

test("a stuck agent keeps its own room; only one waiting for the person goes to the Council", () => {
  const nodes = nodesOf({ a: { role: "builder", status: "blocked" }, b: { role: "builder", status: "blocked" }, c: { role: "researcher", workspace: "reviewer" }, d: { role: "builder" } })
    .map((n) => (n.name === "d" ? { ...n, status: "done", gone: true } : n));
  const r = assignRooms(nodes, newHallMemo("a"), { stage: "council", stuck: ["a", "c", "d"] });
  const at = (n) => r.placements.get(n).card;
  assert.equal(at("a"), "smith-1:a");
  assert.equal(r.placements.get("a").ring, false, "it asks the team, not the person");
  assert.equal(r.needs.has("smith-1:a"), false);
  assert.equal(at("b"), "council");
  assert.equal(at("c"), "study-reader:c", "also while the Council meets");
  assert.equal(kindOf(at("d")), "forge", "a crashed agent's chat is closed: it is not resting at the Hearth");
  const today = assignRooms(nodes, newHallMemo("a"), { stage: "forge" });
  assert.deepEqual([today.placements.get("a").card, today.placements.get("d").card], ["council", "hearth"], "without the signal: as before");
});

/** The built list of a real saved quest (Dec 2026) where reloads gave agents up to three Forges. */
const SAVED = ["keep", "study-reviewer:research-phone", "study-reviewer:research-desktop", "study-reviewer:research-car-ci", "hearth", "council", "smith-1:phone-lab", "smith-2:car-art", "smith-3:windows-player", "smith-4:https-relay", "smith-5:local-gate", "smith-1:windows-player", "smith-2:https-relay", "smith-3:local-gate", "cottage:review-car-art", "study-reviewer:review-car-art", "study-reviewer:review-windows", "smith-6:phone-check", "smith-1:car-art", "smith-4:phone-check", "smith-6:comment-sweep", "smith-1:https-relay", "smith-2:local-gate", "smith-3:comment-sweep", "smith-4:installer", "smith-3:phone-check", "smith-4:comment-sweep", "smith-5:installer", "study-reviewer:review-relay", "smith-1:local-gate", "smith-2:phone-check", "smith-5:finale-flag", "study-reviewer:review-comments"];

test("one Forge per agent, also in a saved quest: the first one stays, and a second load changes nothing", () => {
  const memo = newHallMemo("s1");
  assert.equal(mergeMemo(memo, { v: 1, built: SAVED, seats: [["car-art", { card: "smith-1:car-art", slot: "desk-1" }]] }), true);
  const rooms = memo.built.map((c) => `${kindOf(c)}:${ownerOf(c)}`);
  assert.equal(new Set(rooms).size, rooms.length, "no agent has two rooms of a kind");
  assert.equal(memo.built.length, 20);
  assert.ok(memo.built.includes("smith-2:car-art") && !memo.built.includes("smith-1:car-art"), "the first one stays");
  assert.ok(memo.built.includes("cottage:review-car-art") && memo.built.includes("study-reviewer:review-car-art"), "a cottage and a study are two different rooms");
  assert.equal(memo.seats.size, 0, "a seat in a room that is gone is forgotten");
  const again = newHallMemo("s1");
  mergeMemo(again, JSON.parse(JSON.stringify(memoToJson(memo))));
  assert.deepEqual(again.built, memo.built);
});

test("a saved room wins over one built before the file was read", () => {
  const nodes = nodesOf({ b: { role: "builder" }, a: { role: "builder" }, r: { role: "reviewer", workspace: "reviewer" } });
  const memo = newHallMemo("s1");
  assignRooms(nodes, memo);
  assert.ok(memo.built.includes("smith-2:a"));
  mergeMemo(memo, { v: 1, built: ["keep", "smith-1:a", "study-reader:r", "smith-2:b"], seats: [] });
  const r = assignRooms(nodes, memo);
  assert.deepEqual(r.built, ["keep", "smith-1:a", "study-reader:r", "smith-2:b", "hearth"]);
  assert.deepEqual(["a", "b", "r"].map((n) => r.placements.get(n).card), ["smith-1:a", "smith-2:b", "study-reader:r"]);
});

/** Runs code on hall.js in its own process, so a layout that never ends fails the test instead of hanging it. */
function runApart(code) {
  const at = (f) => JSON.stringify(new URL(`../mod/${f}`, import.meta.url).href);
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import * as hall from ${at("hall.js")}; import { HALL } from ${at("hall-data.js")}; ${code}`], { timeout: 5000, encoding: "utf8" });
  assert.equal(r.error?.code, undefined, "it ends");
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("a saved room named like a built-in property is no room, and the layout still ends", () => {
  const bad = ["toString:x", "constructor:x", "__proto__:x", "hasOwnProperty:x", "valueOf"];
  const out = runApart(`const memo = hall.newHallMemo("s1");
    hall.mergeMemo(memo, { v: 1, built: ["keep", ...${JSON.stringify(bad)}, "smith-1:a"], seats: [["a", { card: "toString:x", slot: "desk-1" }]] });
    hall.fitStage(memo.built, 650, 900);
    console.log(JSON.stringify([memo.built, memo.seats.size]));`);
  assert.deepEqual(out, [["keep", "smith-1:a"], 0]);
});

test("the layout ends for any room width, and other rooms keep a real place", () => {
  const out = runApart(`const out = [];
    for (const w of [0, -50, 1e4, 1e9, Infinity, NaN, undefined, "wide"]) for (const W of [0, 120, 650, 1700, NaN]) {
      HALL.odd = { ...HALL.keep, w };
      const L = hall.layoutHall(["keep", "odd:x", "smith-1:a"], W, 381);
      out.push(L.scale > 0 && L.cards.keep.x === 16 && L.cards["odd:x"] !== undefined);
    }
    console.log(JSON.stringify(out));`);
  assert.equal(out.length, 40);
  assert.ok(out.every(Boolean));
});

test("a damaged hall.json never throws: bad entries are skipped, good ones kept", () => {
  for (const data of [null, undefined, 5, "x", true, [], {}, { v: 1 }, { v: 1, built: "keep" }, { v: 1, built: { 0: "keep" } }, { v: 1, built: null, seats: [] }, { v: "1", built: ["keep"] }]) {
    const memo = newHallMemo("s1");
    assert.equal(mergeMemo(memo, data), false, JSON.stringify(data));
    assert.deepEqual([memo.built, memo.seats.size], [[], 0]);
  }
  const good = ["a", { card: "smith-1:a", slot: "desk-1" }];
  const built = [null, 5, "keep", {}, ["keep"], true, "", ":", "smith-1:", "keep:x", "nowhere:x", "smith-1:a"];
  for (const seats of [undefined, null, 5, "ab", {}, { a: 1 }]) {
    const memo = newHallMemo("s1");
    assert.equal(mergeMemo(memo, { v: 1, built, seats }), true);
    assert.deepEqual([memo.built, memo.seats.size], [["keep", "smith-1:a"], 0], JSON.stringify(seats));
  }
  const bad = [null, 5, "ab", true, {}, [], ["b"], ["b", null], ["b", 5], [null, { card: "keep", slot: "keep-1" }], ["b", { card: null, slot: "x" }], ["b", { card: "keep" }], ["b", { card: "keep", slot: { toString: 1 } }], ["b", { card: ["keep"], slot: "keep-1" }]];
  for (const seats of [...bad.map((x) => [x, good]), [...bad, good]]) {
    const memo = newHallMemo("s1");
    assert.equal(mergeMemo(memo, { v: 1, built, seats }), true);
    assert.deepEqual([...memo.seats], [good], JSON.stringify(seats));
    assert.equal(assignRooms(nodesOf({ a: { role: "builder" } }), memo).placements.get("a").card, "smith-1:a");
  }
});

test("a saved quest without a Hearth gets one, and no room it has moves", () => {
  const saved = ["keep", "study-reader:x", "smith-1:a", "smith-2:b", "lab:v", "smith-3:c", "council"];
  for (const early of [false, true]) for (const [W, H] of PANELS) {
    const memo = newHallMemo("s1"), nodes = nodesOf({ a: { role: "builder" } });
    if (early) assignRooms(nodes, memo);
    mergeMemo(memo, { v: 1, built: saved, seats: [] });
    assignRooms(nodes, memo);
    assert.deepEqual(memo.built, [...saved, "hearth"]);
    const before = fitStage(saved, W, H).layout, after = fitStage(memo.built, W, H).layout;
    for (const id of saved) assert.deepEqual([after.cards[id].row, after.cards[id].x], [before.cards[id].row, before.cards[id].x], `${id} at ${W}`);
  }
});

test("the Keep's summon plays once; reduced motion shows only its end state", () => {
  const s0 = summonAt(0);
  assert.equal(s0.ring.opacity, 1);
  assert.equal(s0.bar, 0);
  const s1 = summonAt(0.6);
  assert.ok(s1.ring.scale > 1.2 && s1.bar > 0.9 && s1.glow > 0 && s1.sparks.length > 0, "ring opens, bar fills, sparks rise");
  assert.ok(summonAt(1).messenger > 0, "the messenger leaves toward the Forge");
  assert.equal(summonAt(1).ring, null, "the ring is over after 0.7 s");
  assert.equal(summonAt(SUMMON_SEC + 0.1), null, "the summon plays once");
  assert.equal(summonAt(Infinity), null);
  for (const t of [0, 0.4, 1.7]) assert.deepEqual(summonAt(t, { reduced: true }), { bar: 1, card: 1, glow: null, ring: null, sparks: [], messenger: null }, "reduced motion: its end state only");
});

test("a sleeper's badge says when it wakes, from the quota reset", () => {
  assert.equal(wakesAt({ message: "You've hit your usage limit. Try again at Jan 16th, 2027 2:38 PM." }), "14:38");
  assert.equal(wakesAt({ message: "limit resets 9:05 am" }), "09:05");
  assert.equal(wakesAt({ message: "resets at 12:10 AM" }), "00:10");
  assert.equal(wakesAt({ resetAt: new Date(2027, 0, 1, 14, 20).getTime() }), "14:20");
  assert.equal(wakesAt({ message: "quota reached" }), null);
  assert.equal(wakesAt(null), null);
});

test("credit: the pixelyourcar wall car is credited in the README and the mod's credits", () => {
  for (const f of ["../README.md", "../mod/CREDITS.md"]) {
    const text = fs.readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(text, /pixelyourcar/, f);
  }
});

test("the first people at the Council table sit apart, as on the board; a saved seat stays", () => {
  const readers = (n) => nodesOf(Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, { role: "reader", workspace: "reviewer" }])));
  const seats = (r) => [...r.placements.values()].map((p) => p.slot);
  assert.deepEqual(seats(assignRooms(readers(3), newHallMemo("a"), { stage: "council" })), ["council-1", "council-3", "council-4", "council-6"], "the coordinator and three readers");
  assert.deepEqual(seats(assignRooms(readers(6), newHallMemo("b"), { stage: "council" })).slice(4), ["council-2", "council-5", "stand-1"], "then the places between them, then standing");
  const memo = newHallMemo("c");
  memo.seats.set("r1", { card: "council", slot: "council-2" });
  assert.equal(assignRooms(readers(2), memo, { stage: "council" }).placements.get("r1").slot, "council-2");
});

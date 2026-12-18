import test from "node:test";
import assert from "node:assert/strict";
import {
  BLOCKED, SEATS, COLS, ROWS, findPath, isWalkable, walkableTiles, stepActors, poseOf, tileCenter, spritePath,
} from "../mod/motion.js";

const node = (status, slot = "bay-1", name = "w") => [{ name, status, bay: { slot } }];
const run = (actors, nodes, seconds, dt = 0.05) => {
  for (let t = 0; t < seconds; t += dt) stepActors(actors, nodes, dt);
};

test("BFS never steps on a blocked tile and ends at the target", () => {
  const tiles = walkableTiles();
  for (let i = 0; i < 60; i++) {
    const a = tiles[(i * 37) % tiles.length], b = tiles[(i * 91 + 5) % tiles.length];
    const path = findPath(a.col, a.row, b.col, b.row);
    if (a.col === b.col && a.row === b.row) { assert.deepEqual(path, []); continue; }
    assert.ok(path.length > 0, `reachable ${a.col},${a.row} -> ${b.col},${b.row}`);
    assert.deepEqual(path.at(-1), b);
    let prev = a;
    for (const s of path) {
      assert.ok(isWalkable(s.col, s.row), `walkable ${s.col},${s.row}`);
      assert.equal(Math.abs(s.col - prev.col) + Math.abs(s.row - prev.row), 1, "4-connected");
      prev = s;
    }
  }
});

test("blocked tiles are unreachable targets, but an own chair is allowed", () => {
  assert.deepEqual(findPath(8, 7, 9, 4), []); // war-table
  const seat = SEATS["bay-2"];
  assert.ok(BLOCKED.has(`${seat.col},${seat.row}`));
  assert.deepEqual(findPath(8, 7, seat.col, seat.row), []);
  assert.deepEqual(findPath(8, 7, seat.col, seat.row, BLOCKED, seat).at(-1), { col: seat.col, row: seat.row });
});

test("every seat can reach every walkable tile and back", () => {
  for (const seat of Object.values(SEATS)) {
    for (const t of walkableTiles()) {
      assert.ok(findPath(seat.col, seat.row, t.col, t.row, BLOCKED, seat).length > 0, `${seat.col},${seat.row} -> ${t.col},${t.row}`);
    }
  }
  assert.ok(walkableTiles().length > 100 && COLS === 20 && ROWS === 12);
});

test("working agent starts seated and types with alternating frames", () => {
  const actors = new Map();
  const nodes = node("working");
  stepActors(actors, nodes, 0.05);
  const a = actors.get("w");
  assert.equal(a.state, "type");
  assert.deepEqual([a.col, a.row], [SEATS["bay-1"].col, SEATS["bay-1"].row]);
  const frames = new Set();
  for (let i = 0; i < 40; i++) { stepActors(actors, nodes, 0.05); frames.add(poseOf(a).frame); }
  assert.deepEqual([...frames].sort(), [3, 4]);
});

test("idle agent leaves its seat, never touches a blocked tile, and walks 4-connected", () => {
  const actors = new Map();
  const nodes = node("idle");
  const a0 = () => actors.get("w");
  let left = false, walked = 0;
  for (let i = 0; i < 20 * 120; i++) {
    stepActors(actors, nodes, 0.05);
    const a = a0();
    if (a.state === "walk") {
      walked++;
      assert.ok(isWalkable(a.col, a.row) || (a.col === a.seat.col && a.row === a.seat.row), `on ${a.col},${a.row}`);
      // the tile being entered is walkable (or the own chair)
      const n = a.path[0];
      if (n) assert.ok(isWalkable(n.col, n.row) || (n.col === a.seat.col && n.row === a.seat.row));
    }
    if (a.col !== SEATS["bay-1"].col || a.row !== SEATS["bay-1"].row) left = true;
  }
  assert.ok(left && walked > 100);
});

test("working agent walks back to its seat and types", () => {
  const actors = new Map();
  run(actors, node("idle"), 40);
  run(actors, node("working"), 30);
  const a = actors.get("w");
  assert.equal(a.state, "type");
  assert.deepEqual([a.col, a.row], [SEATS["bay-1"].col, SEATS["bay-1"].row]);
  assert.ok([3, 4].includes(poseOf(a).frame));
  const c = tileCenter(a.col, a.row);
  assert.deepEqual([a.x, a.y], [c.x, c.y]);
});

test("seated resting agent shows the seated frame, walking uses 0,1,2,1", () => {
  const actors = new Map();
  stepActors(actors, node("idle"), 0.05);
  assert.equal(poseOf(actors.get("w")).frame, 7);
  const seen = [];
  for (let i = 0; i < 4000 && seen.length < 8; i++) {
    stepActors(actors, node("idle"), 0.05);
    const a = actors.get("w");
    if (a.state === "walk") { const f = poseOf(a).frame; if (seen.at(-1) !== f) seen.push(f); }
  }
  assert.deepEqual(seen.slice(0, 5), [0, 1, 2, 1, 0]);
});

test("rng is deterministic per name and left uses its own flipped frames", () => {
  const trace = (name) => {
    const actors = new Map(); const out = [];
    for (let i = 0; i < 1500; i++) { stepActors(actors, node("idle", "bay-3", name), 0.05); const a = actors.get(name); out.push(`${a.col},${a.row}`); }
    return out.join("|");
  };
  assert.equal(trace("x"), trace("x"));
  assert.notEqual(trace("x"), trace("y"));
  assert.equal(spritePath(2, "l", 1), "mods/swarm/assets/sprites/c2-l-1.png");
});

test("departed agents are dropped and unknown slots ignored", () => {
  const actors = new Map();
  stepActors(actors, node("idle"), 0.05);
  stepActors(actors, [], 0.05);
  assert.equal(actors.size, 0);
  stepActors(actors, node("idle", "nope"), 0.05);
  assert.equal(actors.size, 0);
});

import { startErrand, lookAtViewer, talkSpot, LOUNGE, TABLE_SPOT } from "../mod/motion.js";

test("a post to a teammate sends the author over to them, they talk, then walk back to the chair", () => {
  const actors = new Map();
  const nodes = [
    { name: "a", status: "working", bay: { slot: "bay-1" } },
    { name: "b", status: "working", bay: { slot: "bay-2" } },
  ];
  run(actors, nodes, 0.2);
  assert.equal(startErrand(actors, "a", "b"), true);
  assert.equal(startErrand(actors, "a", "b"), false, "one errand at a time");
  const spot = talkSpot(actors.get("b").seat);
  assert.ok(isWalkable(spot.col, spot.row));
  let sawTalk = false;
  for (let t = 0; t < 30 && actors.get("a").errand; t += 0.05) {
    stepActors(actors, nodes, 0.05);
    if (actors.get("a").errand?.phase === "talk") {
      sawTalk = true;
      assert.equal(actors.get("a").col, spot.col);
      assert.equal(actors.get("a").row, spot.row);
    }
  }
  assert.ok(sawTalk, "stood next to b and talked");
  assert.equal(actors.get("a").errand, null);
  run(actors, nodes, 3);
  assert.equal(actors.get("a").col, actors.get("a").seat.col, "back at the chair");
  assert.equal(actors.get("a").row, actors.get("a").seat.row);
});

test("a broadcast walks the author to the war-table spot", () => {
  const actors = new Map();
  const nodes = [{ name: "c", status: "working", bay: { slot: "coordinator" } }];
  run(actors, nodes, 0.2);
  assert.equal(startErrand(actors, "c", "all"), true);
  let reached = false;
  for (let t = 0; t < 20; t += 0.05) {
    stepActors(actors, nodes, 0.05);
    const a = actors.get("c");
    if (a.errand?.phase === "talk") { reached = a.col === TABLE_SPOT.col && a.row === TABLE_SPOT.row; break; }
  }
  assert.ok(reached);
});

test("an errand to someone who is not in the office does nothing", () => {
  const actors = new Map();
  run(actors, [{ name: "a", status: "working", bay: { slot: "bay-1" } }], 0.2);
  assert.equal(startErrand(actors, "a", "ghost"), false);
  assert.equal(startErrand(actors, "ghost", "a"), false);
});

test("a finished agent leaves the desk for a lounge spot, and two do not share one", () => {
  const actors = new Map();
  const mk = (s1, s2) => [
    { name: "a", status: s1, bay: { slot: "bay-1" } },
    { name: "b", status: s2, bay: { slot: "bay-2" } },
  ];
  run(actors, mk("working", "working"), 0.5);
  const done = mk("done", "done");
  run(actors, done, 15);
  const [a, b] = [actors.get("a"), actors.get("b")];
  assert.ok(LOUNGE.some((l) => l.col === a.col && l.row === a.row), "a is in the lounge");
  assert.ok(LOUNGE.some((l) => l.col === b.col && l.row === b.row), "b is in the lounge");
  assert.notDeepEqual([a.col, a.row], [b.col, b.row]);
  const spotA = LOUNGE.find((l) => l.col === a.col && l.row === a.row);
  assert.equal(poseOf(a).dir, spotA.dir, "sits facing the war-table");
  assert.equal(a.state, "type", "seated, not standing");
  // New work: back to the desk.
  run(actors, mk("working", "working"), 15);
  assert.deepEqual([actors.get("a").col, actors.get("a").row], [SEATS["bay-1"].col, SEATS["bay-1"].row]);
});

test("a click makes an agent face the viewer for a moment", () => {
  const actors = new Map();
  const nodes = [{ name: "a", status: "working", bay: { slot: "bay-1" } }];
  run(actors, nodes, 0.2);
  assert.equal(lookAtViewer(actors, "a", 1), true);
  assert.equal(poseOf(actors.get("a")).dir, "d");
  run(actors, nodes, 1.3);
  assert.equal(poseOf(actors.get("a")).dir, SEATS["bay-1"].dir);
});

// Guild hall motion: agents walk tile by tile inside a room card and along the streets between room doors.
import test from "node:test";
import assert from "node:assert/strict";
import {
  stepActors, poseOf, startErrand, lookAtViewer, talkSpot, spritePath, tileCenter, isSeated, spriteRect,
} from "../mod/motion.js";
import { layoutHall, slotOf, isWalkable, roomData } from "../mod/hall.js";

const at = (card, slot) => { const x = slotOf(card, slot); return [x.col, x.row]; };
const LAYOUT = layoutHall(["keep", "smith-1:a", "smith-2:b", "study-reader:r", "hearth", "cottage:z"], 650, 400);
const place = (card, slot, mode = "type", char = 0) => {
  const s = slotOf(card, slot);
  return { card, slot, col: s.col, row: s.row, dir: s.dir, mode, char };
};
const run = (actors, placements, seconds, dt = 0.05, onStep = null) => {
  for (let t = 0; t < seconds; t += dt) { stepActors(actors, placements, dt, { layout: LAYOUT }); onStep?.(); }
};

test("a working agent starts on its desk and types with frames 3 and 4", () => {
  const actors = new Map();
  const pl = new Map([["w", place("smith-1:a", "desk-1")]]);
  stepActors(actors, pl, 0.05, { layout: LAYOUT });
  const a = actors.get("w");
  assert.equal(a.card, "smith-1:a");
  assert.equal(a.state, "type");
  assert.ok(isSeated(a));
  assert.deepEqual([a.col, a.row], at("smith-1:a", "desk-1"));
  const frames = new Set();
  for (let i = 0; i < 40; i++) { stepActors(actors, pl, 0.05, { layout: LAYOUT }); frames.add(poseOf(a).frame); }
  assert.deepEqual([...frames].sort(), [3, 4]);
});

test("moving to another room: out by the door, along the street, in by the target door, then to the seat", () => {
  const actors = new Map();
  run(actors, new Map([["w", place("smith-1:a", "desk-1")]]), 0.1);
  const pl = new Map([["w", place("hearth", "lounge-1", "sit")]]);
  const a = actors.get("w");
  let onStreet = false, arrived = null, walkFrames = [];
  run(actors, pl, 40, 0.05, () => {
    if (a.state === "walk" && a.card) {
      const here = `${a.card}:${a.col},${a.row}`;
      const ownChair = here === `smith-1:a:${at("smith-1:a", "desk-1")}` || here === `hearth:${at("hearth", "lounge-1")}`;
      assert.ok(ownChair || isWalkable(a.card, a.col, a.row), `walkable ${a.card} ${a.col},${a.row}`);
      const f = poseOf(a).frame; if (walkFrames.at(-1) !== f) walkFrames.push(f);
    }
    if (a.street) onStreet = true;
    // The first frame back inside a card after the street is the target room's door tile.
    if (onStreet && !a.street && !arrived) arrived = { card: a.card, col: a.col, row: a.row };
  });
  assert.ok(onStreet, "walked the street");
  const door = slotOf("hearth", "door");
  assert.deepEqual(arrived, { card: "hearth", col: door.col, row: door.row }, "street walk ends at the target door");
  assert.deepEqual([a.card, a.col, a.row, a.state], ["hearth", ...at("hearth", "lounge-1"), "sit"]);
  assert.equal(poseOf(a).frame, 7);
  const c = tileCenter(...at("hearth", "lounge-1"));
  assert.deepEqual([a.x, a.y], [c.x, c.y]);
  assert.deepEqual(walkFrames.slice(0, 4), [0, 1, 2, 1]);
});

test("agents that join later walk in at the gate and are announced once; the first snapshot places them", () => {
  const actors = new Map();
  stepActors(actors, new Map([["a", place("smith-1:a", "desk-1")]]), 0.05, { layout: LAYOUT, walkIn: false });
  assert.equal(actors.get("a").card, "smith-1:a");
  const joined = [];
  stepActors(actors, new Map([["a", place("smith-1:a", "desk-1")], ["b", place("smith-2:b", "desk-1")]]), 0.05, { layout: LAYOUT, walkIn: true, onJoin: (n) => joined.push(n) });
  assert.deepEqual(joined, ["b"], "only the newcomer is announced (the Keep plays its summon)");
  const b = actors.get("b");
  assert.equal(b.card, null);
  assert.equal(b.street.from, null);
  run(actors, new Map([["a", place("smith-1:a", "desk-1")], ["b", place("smith-2:b", "desk-1")]]), 20);
  assert.deepEqual([b.card, b.col, b.row, b.state], ["smith-2:b", ...at("smith-2:b", "desk-1"), "type"]);
});

test("a post to someone in another room: the author walks over, talks beside them, and walks back", () => {
  const actors = new Map();
  const pl = new Map([["coordinator", place("keep", "keep-1")], ["b", place("study-reader:r", "study-1")]]);
  run(actors, pl, 0.2);
  assert.equal(startErrand(actors, "coordinator", "b"), true);
  assert.equal(startErrand(actors, "coordinator", "b"), false, "one errand at a time");
  const spot = talkSpot("study-reader:r", actors.get("b"));
  assert.ok(isWalkable("study-reader:r", spot.col, spot.row));
  const c = actors.get("coordinator");
  let talked = false, street = false;
  run(actors, pl, 60, 0.05, () => {
    if (c.street) street = true;
    if (c.errand?.phase === "talk") { talked = true; assert.deepEqual([c.card, c.col, c.row], ["study-reader:r", spot.col, spot.row]); }
  });
  assert.ok(street && talked);
  assert.equal(c.errand, null);
  assert.deepEqual([c.card, c.col, c.row], ["keep", ...at("keep", "keep-1")], "back at the desk");
});

test("an errand to someone not in the hall does nothing; departed agents are dropped", () => {
  const actors = new Map();
  run(actors, new Map([["a", place("smith-1:a", "desk-1")]]), 0.2);
  assert.equal(startErrand(actors, "a", "ghost"), false);
  assert.equal(startErrand(actors, "ghost", "a"), false);
  stepActors(actors, new Map(), 0.05, { layout: LAYOUT });
  assert.equal(actors.size, 0);
});

test("a click makes an agent face the viewer for a moment", () => {
  const actors = new Map();
  const pl = new Map([["a", place("smith-1:a", "desk-1")]]);
  run(actors, pl, 0.2);
  assert.equal(lookAtViewer(actors, "a", 1), true);
  assert.equal(poseOf(actors.get("a")).dir, "d");
  run(actors, pl, 1.3);
  assert.equal(poseOf(actors.get("a")).dir, "u");
  assert.equal(spritePath(2, "l", 1), "mods/swarm/assets/sprites/c2-l-1.png");
});

test("a broadcast: the coordinator walks to the busiest other room, anyone else walks to the coordinator", () => {
  const actors = new Map();
  const pl = new Map([
    ["coordinator", place("keep", "keep-1")], ["a", place("smith-1:a", "desk-1")], ["b", place("smith-2:b", "desk-1")], ["r", place("study-reader:r", "study-1")],
  ]);
  run(actors, pl, 0.2);
  assert.equal(startErrand(actors, "coordinator", "all"), true);
  const c = actors.get("coordinator");
  let spot = null;
  run(actors, pl, 40, 0.05, () => { if (!spot && c.errand?.phase === "talk") spot = [c.card, c.col, c.row]; });
  assert.ok(spot && spot[0].startsWith("smith-"), "stood inside a Forge door");
  assert.deepEqual(spot.slice(1), at(spot[0], "enter"));
  assert.equal(startErrand(actors, "r", "all"), true);
  const r = actors.get("r");
  let to = null;
  run(actors, pl, 40, 0.05, () => { if (!to && r.errand?.phase === "talk") to = r.card; });
  assert.equal(to, "keep", "walked over to the coordinator");
});

test("sprite boxes (the click targets) of agents on different slots never cover another agent's middle", () => {
  for (const card of ["keep", "council", "hearth"]) {
    const spots = Object.entries(roomData(card).slots).filter(([, v]) => v[3] === "seat" || v[3] === "stand")
      .map(([k, [c, r, , kind, nx = 0, ny = 0]]) => { const t = tileCenter(c, r); return { k, x: t.x + nx, y: t.y + ny, seated: kind === "seat" }; });
    for (const p of spots) for (const q of spots) {
      if (p === q) continue;
      const b = spriteRect(q.x, q.y, q.seated);
      const my = spriteRect(p.x, p.y, p.seated).y + 16;
      assert.ok(!(p.x > b.x && p.x < b.x + b.w && my > b.y && my < b.y + b.h), `${card}: ${p.k} inside ${q.k}`);
    }
  }
});

test("out of quota: the agent walks to its cottage and lies down asleep", () => {
  const actors = new Map();
  run(actors, new Map([["z", place("smith-1:a", "desk-1")]]), 0.1);
  const pl = new Map([["z", place("cottage:z", "bed-1", "sleep")]]);
  run(actors, pl, 40);
  const a = actors.get("z");
  assert.deepEqual([a.card, a.col, a.row, a.state], ["cottage:z", ...at("cottage:z", "bed-1"), "sleep"]);
  assert.deepEqual(poseOf(a), { dir: "d", frame: 0, sleep: true });
});

test("reduced motion: nobody walks; a joiner and a mover are simply in place, the joiner still announced", () => {
  const actors = new Map();
  stepActors(actors, new Map([["a", place("smith-1:a", "desk-1")]]), 0.05, { layout: LAYOUT, instant: true });
  const joined = [];
  const pl = new Map([["a", place("study-reader:a", "study-1")], ["b", place("smith-2:b", "desk-1")]]);
  stepActors(actors, pl, 0.05, { layout: LAYOUT, walkIn: true, instant: true, onJoin: (n) => joined.push(n) });
  assert.deepEqual(joined, ["b"]);
  for (const [n, p] of pl) {
    const a = actors.get(n);
    assert.equal(a.street, null);
    assert.notEqual(a.state, "walk");
    assert.deepEqual([a.card, a.col, a.row], [p.card, p.col, p.row]);
  }
});

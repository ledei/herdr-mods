// Guild hall motion: agents walk tile by tile inside a room card and along the streets between room doors.
import test from "node:test";
import assert from "node:assert/strict";
import {
  stepActors, poseOf, startErrand, errandBlocked, lookAtViewer, talkSpot, spritePath, tileCenter, isSeated, spriteRect,
} from "../mod/motion.js";
import { layoutHall, slotOf, isWalkable, roomData, routeBetween, routeLength } from "../mod/hall.js";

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

test("reduced motion: whoever types holds one still frame, so nothing is drawn again while nobody moves", () => {
  for (const instant of [true, false]) {
    const actors = new Map(), pl = new Map([["a", { ...place("smith-1:a", "desk-1"), mode: "type" }]]), poses = new Set();
    const step = (dt) => stepActors(actors, pl, dt, { layout: LAYOUT, instant });
    step(0.05); step(0.05);
    assert.equal(actors.get("a").state, "type");
    let changes = 0;
    for (let t = 0; t < 60; t += 0.25) { if (step(0.25)) changes++; poses.add(poseOf(actors.get("a")).frame); }
    if (instant) assert.deepEqual([changes, [...poses]], [0, [3]]);
    else assert.ok(changes > 50 && poses.size === 2, "without it the hands move");
  }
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

// ---------- every pair of rooms ----------
const seatOf = (card) => Object.keys(roomData(card).slots).find((s) => ["seat", "bed"].includes(roomData(card).slots[s][3]));
const roomsOf = (n) => {
  // Builder, tester and the Keep are always there; the rest of a quest fills up after them.
  const ids = ["keep", "smith-1:builder", "lab:tester", "hearth", "council", "cottage:z"].slice(0, n === 3 ? 3 : 6);
  for (let i = 0; ids.length < n; i++) ids.push(i % 3 === 2 ? `lab:t${i}` : i % 3 === 0 ? `smith-${(i % 6) + 1}:s${i}` : `study-reader:r${i}`);
  return ids;
};

/** Sends one errand from a room to a room and follows it until the sender is home. Returns what went wrong, or null. */
function visit(layout, from, to, dt = 0.05) {
  const actors = new Map();
  const pl = new Map([["s", place(from, seatOf(from))], ["r", place(to, seatOf(to))]]);
  const step = () => stepActors(actors, pl, dt, { layout });
  step();
  if (!startErrand(actors, "s", "r", "found a problem")) return "did not start";
  const s = actors.get("s"), home = pl.get("s"), seat = pl.get("r");
  let talked = false, prev = null, walked = 0;
  for (let t = 0; t < 600 && s.errand; t += dt) {
    step();
    // One way, there or back, takes about 12 s at the most; only a walk held at the top pace of 3 may take longer.
    walked = s.errand && s.errand.phase !== "talk" ? walked + dt : 0;
    const pace = s.errand?.pace ?? 0;
    if (pace > 3) return `faster than 3 times (${pace})`;
    if (walked > (pace === 3 ? 16 : 12.2)) return `one way takes ${walked.toFixed(1)} s (${s.errand.phase})`;
    if (s.card && s.state === "walk") {
      const own = [home, seat].some((q) => q.card === s.card && q.col === s.col && q.row === s.row);
      if (!own && !isWalkable(s.card, s.col, s.row)) return `walked through furniture at ${s.card} ${s.col},${s.row}`;
    }
    // Walking, never jumping: one tile per step at most inside a room.
    if (s.card && prev?.card === s.card && Math.abs(s.x - prev.x) + Math.abs(s.y - prev.y) > 16.01) return `jumped in ${s.card}`;
    prev = { card: s.card, x: s.x, y: s.y };
    if (s.errand?.phase === "talk") {
      talked = true;
      if (s.card !== seat.card || Math.abs(s.col - seat.col) + Math.abs(s.row - seat.row) > 4) return `talked at ${s.card} ${s.col},${s.row}`;
    }
  }
  if (!talked) return "never talked";
  if (s.errand || s.card !== home.card || s.col !== home.col || s.row !== home.row) return `did not get home (${s.card} ${s.col},${s.row})`;
  return null;
}

for (const n of [3, 15, 40]) {
  test(`a message is walked over and back between every pair of ${n} rooms, each way within 12 s or at the top pace, at 650, 900 and 1700`, () => {
    const ids = roomsOf(n);
    assert.equal(ids.length, n);
    const bad = [];
    for (const width of [650, 900, 1700]) {
      const layout = layoutHall(ids, width, Infinity);
      for (const from of ids) for (const to of ids) {
        if (from === to) continue;
        const why = visit(layout, from, to);
        if (why) bad.push(`${width}: ${from} -> ${to}: ${why}`);
      }
    }
    assert.deepEqual(bad.slice(0, 5), [], `${bad.length} bad pairs`);
  });
}

test("a tester that finds a problem walks to the builder's room, talks and walks back, also at a narrow panel", () => {
  assert.equal(visit(layoutHall(roomsOf(15), 650, Infinity), "lab:tester", "smith-1:builder", 0.05), null);
});

// ---------- what can happen on the way ----------
const trio = () => {
  const actors = new Map();
  const pl = new Map([["a", place("smith-1:a", "desk-1")], ["b", place("smith-2:b", "desk-1")], ["r", place("study-reader:r", "study-1")]]);
  run(actors, pl, 0.2);
  return { actors, pl, a: actors.get("a"), b: actors.get("b"), r: actors.get("r") };
};
const until = (actors, pl, done, layout = LAYOUT) => {
  for (let t = 0; t < 120; t += 0.05) { if (done()) return true; stepActors(actors, pl, 0.05, { layout }); }
  return false;
};

test("two messages at once from one sender: the second waits until the sender is home", () => {
  const { actors, pl, a } = trio();
  assert.equal(startErrand(actors, "a", "r"), true);
  assert.equal(errandBlocked(actors, "a", "b"), true);
  assert.equal(startErrand(actors, "a", "b"), false);
  assert.ok(until(actors, pl, () => !a.errand));
  assert.equal(errandBlocked(actors, "a", "b"), false);
  assert.equal(startErrand(actors, "a", "b"), true);
});

test("two senders to one receiver stand on different tiles", () => {
  const { actors, pl, a, b } = trio();
  assert.equal(startErrand(actors, "a", "r"), true);
  assert.equal(startErrand(actors, "b", "r"), true);
  assert.notDeepEqual([a.errand.spot.col, a.errand.spot.row], [b.errand.spot.col, b.errand.spot.row]);
  assert.ok(until(actors, pl, () => !a.errand && !b.errand));
});

test("a receiver who is away: the sender is told to wait; a walker already there waits for them to come back", () => {
  const { actors, pl, a, r } = trio();
  assert.equal(startErrand(actors, "r", "b"), true);
  assert.ok(until(actors, pl, () => !r.card), "the receiver has left");
  assert.equal(errandBlocked(actors, "a", "r"), true);
  assert.equal(errandBlocked(actors, "a", "ghost"), false, "not in the hall is not a wait: it is said at the desk");
  // Started anyway: it aims at the receiver's room, not at wherever they are, and talks once they are back.
  assert.equal(startErrand(actors, "a", "r"), true);
  assert.equal(a.errand.spot.card, "study-reader:r");
  let talkedToEmptyChair = false;
  assert.ok(until(actors, pl, () => {
    if (a.errand?.phase === "talk" && r.card !== "study-reader:r") talkedToEmptyChair = true;
    return !a.errand && !r.errand;
  }));
  assert.equal(talkedToEmptyChair, false);
});

test("two agents sent to each other in the same instant both finish", () => {
  const { actors, pl, a, b } = trio();
  assert.equal(startErrand(actors, "a", "b"), true);
  assert.equal(startErrand(actors, "b", "a"), true);
  assert.ok(until(actors, pl, () => !a.errand && !b.errand), "nobody waits for ever");
});

test("someone being talked to does not walk off mid-sentence", () => {
  const { actors, pl, a } = trio();
  startErrand(actors, "a", "r");
  assert.equal(errandBlocked(actors, "r", "b"), false);
  assert.ok(until(actors, pl, () => a.errand?.phase === "talk"));
  assert.equal(errandBlocked(actors, "r", "b"), true);
});

test("a receiver who moves to another room mid-walk is followed there", () => {
  const { actors, pl, a } = trio();
  startErrand(actors, "a", "r");
  run(actors, pl, 0.5);
  pl.set("r", place("hearth", "lounge-1", "sit"));
  let at = null;
  assert.ok(until(actors, pl, () => { if (a.errand?.phase === "talk") at = a.card; return !a.errand; }));
  assert.equal(at, "hearth");
  assert.equal(a.card, "smith-1:a");
});

test("several receivers: one walk that stops at each of them in turn, then home", () => {
  const { actors, pl, a } = trio();
  assert.equal(startErrand(actors, "a", ["b", "ghost", "r"]), true);
  const stops = [];
  assert.ok(until(actors, pl, () => {
    if (a.errand?.phase === "talk" && stops.at(-1) !== a.card) stops.push(a.card);
    return !a.errand;
  }));
  assert.deepEqual(stops, ["smith-2:b", "study-reader:r"]);
  assert.equal(a.card, "smith-1:a");
});

test("the receiver leaves the quest mid-walk: the sender turns for home", () => {
  const { actors, pl, a } = trio();
  startErrand(actors, "a", "r");
  run(actors, pl, 0.5);
  pl.delete("r");
  assert.ok(until(actors, pl, () => !a.errand && a.card === "smith-1:a"));
  assert.deepEqual([a.col, a.row], at("smith-1:a", "desk-1"));
});

test("a sender that leaves mid-walk leaves nobody turned towards it", () => {
  const { actors, pl, r } = trio();
  startErrand(actors, "a", "r");
  run(actors, pl, 0.2);
  assert.ok(r.faceTarget);
  pl.delete("a");
  run(actors, pl, 0.1);
  assert.equal(r.faceTarget, null);
});

test("a room that goes away mid-walk puts the walker back home instead of freezing it", () => {
  const gone = (id) => layoutHall(["keep", "smith-1:a", "smith-2:b", "study-reader:r", "hearth", "cottage:z"].filter((c) => c !== id), 650, 400);
  for (const [when, drop] of [["on the street", "study-reader:r"], ["inside the room", "study-reader:r"]]) {
    const { actors, pl, a } = trio();
    startErrand(actors, "a", "r");
    assert.ok(until(actors, pl, () => (when === "on the street" ? !a.card : a.card === "study-reader:r")), when);
    pl.delete("r");
    stepActors(actors, pl, 0.05, { layout: gone(drop) });
    assert.ok(until(actors, pl, () => !a.errand && a.card === "smith-1:a", gone(drop)), when);
    assert.deepEqual([a.col, a.row, a.street], [...at("smith-1:a", "desk-1"), null], when);
  }
  // A walker whose starting room disappears arrives where it was going.
  const { actors, pl, a } = trio();
  pl.set("a", place("hearth", "lounge-1", "sit"));
  assert.ok(until(actors, pl, () => !a.card));
  assert.ok(until(actors, pl, () => a.card === "hearth" && a.state === "sit", gone("smith-1:a")));
});

test("a saved hall that drops an agent's room puts the agent at its placement", () => {
  const without = layoutHall(["keep", "smith-2:a", "smith-2:b", "hearth"], 650, 400);
  const home = place("smith-2:a", "desk-1");
  for (const [when, ready] of [
    ["sitting in it", (a) => a.state === "type"],
    ["on the way out of it", (a) => !a.card],
    ["on the way to it", (a) => !a.card],
  ]) {
    const actors = new Map();
    const start = new Map([["a", place(when === "on the way to it" ? "hearth" : "smith-1:a", when === "on the way to it" ? "lounge-1" : "desk-1")]]);
    run(actors, start, 0.2);
    const a = actors.get("a");
    if (when !== "sitting in it") {
      start.set("a", place(when === "on the way to it" ? "smith-1:a" : "hearth", when === "on the way to it" ? "desk-1" : "lounge-1"));
      assert.ok(until(actors, start, () => ready(a)), when);
    }
    stepActors(actors, new Map([["a", home]]), 0.05, { layout: without });
    assert.deepEqual([a.card, a.col, a.row, a.street], ["smith-2:a", home.col, home.row, null], when);
  }
});

/** The pace of each walking step of one actor: px moved in the hallway, and how long each walking frame is shown. */
function gait(layout, placements, name, start, dt = 0.01) {
  const actors = new Map();
  const step = () => stepActors(actors, placements, dt, { layout });
  step();
  start(actors);
  const a = actors.get(name), legs = [];
  let leg = null, frame = null, since = 0, prev = null;
  for (let t = 0; t < 120; t += dt) {
    step();
    const phase = a.errand?.phase ?? (a.state === "walk" ? "move" : null);
    if (a.state !== "walk") { prev = null; continue; }
    if (!leg || leg.phase !== phase) { leg = { phase, street: [], frames: [], paces: new Set() }; legs.push(leg); frame = a.frame; since = 0; prev = null; }
    since += dt;
    if (a.errand?.pace) leg.paces.add(a.errand.pace);
    if (a.frame !== frame) { leg.frames.push(since); frame = a.frame; since = 0; }
    if (a.street && prev) leg.street.push(Math.abs(a.sx - prev[0]) + Math.abs(a.sy - prev[1]));
    prev = a.street ? [a.sx, a.sy] : null;
  }
  return legs;
}
const mean = (list) => list.reduce((x, y) => x + y, 0) / list.length;
/** Full steps only: a corner or the last step of a hallway is shorter. */
const full = (street) => street.filter((d) => d > Math.max(...street) - 0.01);

test("a long walk is brisk at one pace from door to door, and its steps keep up; a short one keeps today's pace", () => {
  const ids = roomsOf(40), layout = layoutHall(ids, 650, Infinity);
  const send = (from, to) => gait(layout, new Map([["s", place(from, seatOf(from))], ["r", place(to, seatOf(to))]]), "s",
    (actors) => assert.ok(startErrand(actors, "s", "r")));
  const long = send("keep", ids.at(-1)), short = send("keep", "smith-1:builder");
  for (const [legs, brisk] of [[long, true], [short, false]]) {
    assert.deepEqual(legs.map((l) => l.phase), ["go", "back"]);
    for (const l of legs) {
      assert.equal(l.paces.size, 1, `one pace from door to door, rooms included: ${[...l.paces]}`);
      const pace = mean(full(l.street)) / (150 * 0.01);
      // What the way needs: its length at today's speeds, over the longest a walk may take.
      const sec = routeLength(routeBetween(layout, "keep", brisk ? ids.at(-1) : "smith-1:builder")) / 150;
      assert.ok(brisk ? sec > 11.5 && pace >= Math.min(3, sec / 11.5) - 0.01 && pace <= Math.min(3, (sec + 6) / 11.5) + 0.01 : Math.abs(pace - 1) < 0.01, `pace ${pace} for ${sec} s of hallway`);
      assert.ok(full(l.street).length > l.street.length * 0.8, "one pace for the whole walk");
      // The feet: one frame per 0.15 s at today's pace, faster by the same factor when hurrying (no sliding).
      // The median: a frame cut short where a door restarts the step cycle says nothing about the pace.
      const frame = [...l.frames].sort((x, y) => x - y)[l.frames.length >> 1];
      assert.ok(Math.abs(frame - 0.15 / pace) < 0.011, `frame ${frame} at pace ${pace}`);
    }
  }
});

test("walks that are not errands keep their calm pace however far they go", () => {
  const ids = roomsOf(40), layout = layoutHall(ids, 650, Infinity);
  const pl = new Map([["s", place("keep", "keep-1")]]);
  const legs = gait(layout, pl, "s", () => pl.set("s", place(ids.at(-1), seatOf(ids.at(-1)))));
  assert.ok(Math.abs(mean(full(legs[0].street)) - 1.5) < 0.01);
});

test("the longest walks are held at 3 times today's pace, so every step frame is drawn", () => {
  const ids = roomsOf(40), layout = layoutHall(ids, 500, Infinity);
  let worst = null;
  for (const to of ids.slice(1)) {
    const way = routeLength(routeBetween(layout, "keep", to));
    if (!worst || way > worst.way) worst = { to, way };
  }
  assert.ok(worst.way / 150 > 3 * 11.5, `${worst.way} px needs more than 3 times`);
  const actors = new Map();
  const pl = new Map([["s", place("keep", "keep-1")], ["r", place(worst.to, seatOf(worst.to))]]);
  stepActors(actors, pl, 0.05, { layout });
  assert.ok(startErrand(actors, "s", "r"));
  const s = actors.get("s"), moved = new Set();
  let prev = null, street = false;
  for (let t = 0; t < 60 && s.errand?.phase !== "talk"; t += 0.05) {
    stepActors(actors, pl, 0.05, { layout });
    // Going out of a door or in by one starts the step cycle over: compare only within a room or a hallway.
    if (s.state !== "walk" || Boolean(s.street) !== street) { prev = null; street = Boolean(s.street); }
    if (s.state !== "walk" || s.errand?.phase !== "go") continue;
    assert.equal(s.errand.pace, 3);
    if (prev !== null) moved.add((s.frame - prev + 4) % 4);
    prev = s.frame;
  }
  assert.ok(!moved.has(2) && !moved.has(3), `frames skipped: ${[...moved]}`);
});

// ---------- a receiver that is gone, or moves, while the sender is in a hallway ----------
const DT = 0.05;
/** A long errand in a big house: the sender in the Keep, receivers in the rooms furthest from it. */
function farErrand(n) {
  const ids = roomsOf(n), layout = layoutHall(ids, 650, Infinity);
  const far = ids.slice(1).filter((id) => /^(smith|study|lab)/.test(id))
    .sort((a, b) => routeLength(routeBetween(layout, "keep", b)) - routeLength(routeBetween(layout, "keep", a)));
  const actors = new Map();
  const pl = new Map([["s", place("keep", "keep-1")], ["r", place(far[0], seatOf(far[0]))], ["q", place(far[1], seatOf(far[1]))]]);
  const step = () => stepActors(actors, pl, DT, { layout });
  step();
  return { actors, pl, step, layout, far, s: actors.get("s") };
}
/** Steps until the errand is over, recording the hallway speed of every step and the rooms walked into. */
function follow(w, seconds = 90) {
  const speeds = [], rooms = [];
  let prev = null, t = 0;
  for (; t < seconds && w.s.errand; t += DT) {
    w.step();
    if (w.s.card && rooms.at(-1) !== w.s.card) rooms.push(w.s.card);
    if (w.s.street && prev) speeds.push(Math.abs(w.s.sx - prev[0]) + Math.abs(w.s.sy - prev[1]));
    prev = w.s.street ? [w.s.sx, w.s.sy] : null;
  }
  return { speeds, rooms, t };
}
/** Runs until the sender is `seconds` into a hallway; returns the px it moves in one step there. */
function intoHallway(w, seconds = 1) {
  let t = 0, prev = null, px = 0;
  for (let i = 0; i < 2000 && t < seconds; i++) {
    w.step();
    if (!w.s.street) continue;
    if (prev) px = Math.max(px, Math.abs(w.s.sx - prev[0]) + Math.abs(w.s.sy - prev[1]));
    prev = [w.s.sx, w.s.sy];
    t += DT;
  }
  return px;
}
/** One pace: no step is longer than the walk's own, and only corners and the turn are shorter. */
const onePace = (speeds, px, what) => {
  assert.ok(Math.max(...speeds) <= px + 0.01, `${what}: faster than before, ${Math.max(...speeds)} against ${px}`);
  const full = speeds.filter((v) => v > px - 0.01).length;
  assert.ok(full >= speeds.length * 0.8, `${what}: slowed down, only ${full} of ${speeds.length} steps at ${px}`);
};

/** Every hallway step up to the next talk, the rooms walked into, and where the talk was. */
function untilTalk(w) {
  const speeds = [], rooms = [];
  let prev = w.s.street ? [w.s.sx, w.s.sy] : null;
  for (let t = 0; t < 90 && w.s.errand?.phase !== "talk"; t += DT) {
    w.step();
    if (w.s.card && rooms.at(-1) !== w.s.card) rooms.push(w.s.card);
    if (w.s.street && prev) speeds.push(Math.abs(w.s.sx - prev[0]) + Math.abs(w.s.sy - prev[1]));
    prev = w.s.street ? [w.s.sx, w.s.sy] : null;
  }
  return { speeds, rooms, at: w.s.card };
}

test("the next receiver is in a room the sender has already passed: back to where the ways part, no jump, then there", () => {
  const w = farErrand(40);
  w.pl.set("q", place("smith-1:builder", "desk-1"));
  w.step();
  assert.ok(startErrand(w.actors, "s", ["r", "q"], "hi"));
  const px = intoHallway(w, 3);
  const home = [w.s.street.from, routeBetween(w.layout, "keep", "smith-1:builder")[0]];
  const turnedAt = [w.s.sx, w.s.sy];
  w.pl.delete("r");
  let back = false, atDoor = false, before = turnedAt;
  const step = w.step;
  w.step = () => {
    step();
    if (!w.s.street) return;
    atDoor ||= Math.abs(w.s.sx - home[1][0]) + Math.abs(w.s.sy - home[1][1]) < 16;
    back ||= Math.abs(w.s.sx - home[1][0]) + Math.abs(w.s.sy - home[1][1]) < Math.abs(before[0] - home[1][0]) + Math.abs(before[1] - home[1][1]) - 1;
  };
  const { speeds, rooms, at: heardIn } = untilTalk(w);
  assert.ok(Math.max(...speeds) <= px + 0.01, `a jump of ${Math.max(...speeds)}`);
  onePace(speeds, px, "back to the fork");
  assert.ok(back, "it did turn back");
  assert.ok(!atDoor, "only as far as the ways part, not all the way home");
  assert.deepEqual([heardIn, rooms.includes(w.far[0])], ["smith-1:builder", false]);
});

for (const n of [15, 40]) {
  test(`${n} rooms: the receiver leaves while the sender is in a hallway: it turns round at the same pace and says it at its desk`, () => {
    const w = farErrand(n);
    assert.ok(startErrand(w.actors, "s", "r", "found a problem"));
    const px = intoHallway(w);
    w.pl.delete("r");
    const { speeds, rooms, t } = follow(w);
    onePace(speeds, px, "turning round");
    assert.deepEqual(rooms, ["keep"], "never walked on to the empty room");
    assert.ok(t < 3, `home ${t.toFixed(1)} s after the receiver left, 1 s into the hallway`);
    assert.deepEqual([w.s.card, w.s.col, w.s.row], ["keep", ...at("keep", "keep-1")]);
    assert.deepEqual([w.s.say?.label, w.s.say?.text], ["@r", "found a problem"]);
  });

  test(`${n} rooms: with several receivers, one that leaves is passed over at the same pace and named at the desk`, () => {
    const w = farErrand(n);
    assert.ok(startErrand(w.actors, "s", ["r", "q"], "hi"));
    const px = intoHallway(w);
    w.pl.delete("r");
    const { speeds, rooms, at: heardIn } = untilTalk(w);
    onePace(speeds, px, "on to the next");
    assert.equal(heardIn, w.far[1], "the second receiver heard it");
    assert.ok(!rooms.includes(w.far[0]), "not into the empty room");
    follow(w);
    assert.equal(w.s.say?.label, "@r");
  });

  test(`${n} rooms: a receiver that only moves is followed, at the same pace`, () => {
    const w = farErrand(n);
    assert.ok(startErrand(w.actors, "s", "r"));
    const px = intoHallway(w);
    w.pl.set("r", place("hearth", "lounge-1", "sit"));
    const { speeds, rooms, at: talked } = untilTalk(w);
    onePace(speeds, px, "following");
    assert.equal(talked, "hearth");
    assert.ok(!rooms.includes(w.far[0]), "not by way of the room it left");
  });
}

test("a receiver that leaves while the sender waits at its place: home, then said at the desk", () => {
  const { actors, pl, a, r } = trio();
  assert.ok(startErrand(actors, "r", "b"));
  assert.ok(until(actors, pl, () => !r.card));
  assert.ok(startErrand(actors, "a", "r", "later"));
  assert.ok(until(actors, pl, () => a.card === "study-reader:r" && a.errand.waited > 0.5));
  pl.delete("r");
  assert.ok(until(actors, pl, () => !a.errand));
  assert.deepEqual([a.card, a.say?.label], ["smith-1:a", "@r"]);
});

// ---------- even steps ----------
/** Px walked inside a room in each step of one path, without its first and last step. */
function roomSteps(dt, far) {
  const ids = roomsOf(far ? 40 : 3), layout = layoutHall(ids, far ? 500 : 1700, Infinity);
  const to = far ? ids.slice(1).sort((a, b) => routeLength(routeBetween(layout, "keep", b)) - routeLength(routeBetween(layout, "keep", a)))[0] : ids[1];
  const actors = new Map();
  const pl = new Map([["s", place("keep", "keep-1")], ["r", place(to, seatOf(to))]]);
  const step = () => stepActors(actors, pl, dt, { layout });
  step();
  startErrand(actors, "s", "r");
  const s = actors.get("s"), paths = [];
  let prev = null, path = null, pace = 1;
  for (let t = 0; t < 90 && s.errand?.phase !== "talk"; t += dt) {
    step();
    pace = s.errand?.pace || pace;
    const walking = s.card && s.state === "walk" && s.path.length;
    if (walking && prev?.card === s.card) path.push(Math.abs(s.x - prev.x) + Math.abs(s.y - prev.y));
    else if (walking) paths.push((path = []));
    prev = walking ? { card: s.card, x: s.x, y: s.y } : null;
  }
  return { steps: paths.flatMap((p) => p.slice(1)), pace };
}

test("steps inside a room are even, at today's pace and at 3 times it", () => {
  for (const [far, pace] of [[false, 1], [true, 3]]) {
    const got = roomSteps(DT, far);
    assert.equal(got.pace, pace);
    const want = 48 * pace * DT;
    assert.ok(got.steps.length > 3, `${got.steps.length} steps`);
    const uneven = got.steps.filter((v) => Math.abs(v - want) > 0.01);
    assert.deepEqual(uneven, [], `${want} px a step`);
  }
});

test("a long tick never makes a jump: no step is longer than a tenth of a second's walk", () => {
  for (const far of [false, true]) {
    const { steps, pace } = roomSteps(0.5, far);
    assert.ok(steps.every((v) => v <= 48 * pace * 0.1 + 0.01), `${Math.max(...steps)} px in one step`);
  }
  const w = farErrand(40);
  startErrand(w.actors, "s", "r");
  intoHallway(w, 0.5);
  const from = [w.s.sx, w.s.sy];
  stepActors(w.actors, w.pl, 0.5, { layout: w.layout });
  assert.ok(Math.abs(w.s.sx - from[0]) + Math.abs(w.s.sy - from[1]) <= 150 * 3 * 0.1 + 0.01);
});

// ---------- where visitors stand (the approved board) ----------
const BOARD = { keep: [[4, 5], [10, 5], [12, 7]], smith: [[3, 7]] };
const SEATS = { keep: "keep-1", "smith-1:a": "desk-1", "smith-2:a": "desk-1", "smith-3:a": "desk-1", "smith-4:a": "desk-1", "smith-5:a": "desk-1", "smith-6:a": "desk-1",
  "study-reader:a": "study-1", "study-reviewer:a": "study-1", "lab:a": "lab-1", "cottage:a": "bed-1", council: "council-1", hearth: "lounge-1" };

test("visitors stand where the board puts them, cover nobody at the desk and never talk in a doorway", () => {
  for (const [card, slot] of Object.entries(SEATS)) {
    const seat = place(card, slot);
    const actors = new Map(), pl = new Map([["r", seat]]);
    for (let i = 0; i < 4; i++) pl.set(`v${i}`, place("smith-1:home", "desk-1"));
    const layout = layoutHall([...new Set([card, "smith-1:home", "keep"])], 900, Infinity);
    stepActors(actors, pl, DT, { layout });
    const spots = [0, 1, 2, 3].map((i) => {
      assert.ok(startErrand(actors, `v${i}`, "r"), `${card}: visitor ${i} has a place`);
      return actors.get(`v${i}`).errand.spot;
    });
    const door = slotOf(card, "door");
    for (const [i, p] of spots.entries()) {
      assert.ok(isWalkable(card, p.col, p.row), `${card}: ${p.col},${p.row} is blocked`);
      assert.ok(!(p.col === door.col && p.row === door.row), `${card}: visitor ${i} talks in the doorway`);
      // A sprite is 2 tiles tall and a seated one sits 6 px low: two rows below the chair still touches it.
      assert.ok(!(p.col === seat.col && p.row - seat.row >= -1 && p.row - seat.row <= 2), `${card}: visitor ${i} covers the one at the desk`);
    }
    assert.equal(new Set(spots.map((p) => `${p.col},${p.row}`)).size, 4, `${card}: a shared tile`);
    const board = BOARD[card.startsWith("smith") ? "smith" : card] ?? [];
    assert.deepEqual(spots.slice(0, board.length).map((p) => [p.col, p.row]), board, card);
  }
});

test("visitors to the Council table take its standing places, nearest first", () => {
  const stands = Object.entries(roomData("council").slots).filter(([, v]) => v[3] === "stand").map(([, v]) => `${v[0]},${v[1]}`);
  for (const chair of ["council-1", "council-3", "council-5"]) {
    const seat = place("council", chair), taken = new Set();
    for (let i = 0; i < stands.length; i++) {
      const p = talkSpot("council", seat, taken);
      assert.ok(stands.includes(`${p.col},${p.row}`), `${chair}: visitor ${i} at ${p.col},${p.row}`);
      taken.add(`council:${p.col},${p.row}`);
    }
    assert.equal(taken.size, stands.length);
  }
  assert.deepEqual([talkSpot("council", place("council", "council-1")).col, talkSpot("council", place("council", "council-1")).row], [2, 4]);
});

test("a receiver who left while the message was still waiting is named at the desk too", () => {
  const { actors, pl, a } = trio();
  assert.ok(startErrand(actors, "a", ["ghost", "r"], "hi"));
  assert.ok(until(actors, pl, () => !a.errand));
  assert.equal(a.say?.label, "@ghost");
});

test("after turning round in a hallway the sender faces the way it walks", () => {
  const w = farErrand(40);
  startErrand(w.actors, "s", "r");
  intoHallway(w, 2);
  w.pl.delete("r");
  let prev = [w.s.sx, w.s.sy], checked = 0;
  for (let i = 0; i < 200 && w.s.errand; i++) {
    w.step();
    if (!w.s.street) { prev = null; continue; }
    const [dx, dy] = prev ? [w.s.sx - prev[0], w.s.sy - prev[1]] : [0, 0];
    prev = [w.s.sx, w.s.sy];
    if (Boolean(dx) === Boolean(dy)) continue; // standing, or a corner within the step
    assert.equal(w.s.dir, dx ? (dx > 0 ? "r" : "l") : dy > 0 ? "d" : "u");
    checked++;
  }
  assert.ok(checked > 10, `${checked} steps`);
});

test("a goal that moves while its walker is inside a room is not walked to first", () => {
  const stand = (col) => ({ card: "keep", col, row: 7, mode: "stand" });
  const actors = new Map(), pl = new Map([["a", stand(1)]]);
  run(actors, pl, 0.1);
  pl.set("a", stand(13));
  run(actors, pl, 1);
  const a = actors.get("a"), turnedAt = a.col;
  pl.set("a", stand(1));
  let furthest = 0;
  run(actors, pl, 6, 0.05, () => { furthest = Math.max(furthest, a.col); });
  assert.ok(furthest <= turnedAt + 1, `walked on to column ${furthest} after turning at ${turnedAt}`);
  assert.equal(a.col, 1);
});

test("no seat in any kind of room ever gets a visitor in its doorway, however many come", () => {
  for (const [card] of Object.entries(SEATS)) {
    const door = slotOf(card, "door");
    for (const slot of Object.keys(roomData(card).slots).filter((s) => s !== "door" && s !== "enter")) {
      const seat = place(card, slot), taken = new Set();
      for (let i = 0; i < 12; i++) {
        const p = talkSpot(card, seat, taken);
        if (!p) break;
        assert.ok(!(p.col === door.col && p.row === door.row), `${card} ${slot}: visitor ${i} in the doorway`);
        taken.add(`${card}:${p.col},${p.row}`);
      }
    }
  }
});

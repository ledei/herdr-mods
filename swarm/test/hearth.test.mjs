// The Hearth: finished agents drink, talk and change seats. One small event at a time.
import test from "node:test";
import assert from "node:assert/strict";
import { newHearth, stepHearth, hearthPlacements } from "../mod/hearth.js";
import { stepActors, startErrand } from "../mod/motion.js";
import { layoutHall, slotOf, roomData, isWalkable, assignRooms, newHallMemo, memoToJson } from "../mod/hall.js";

const LAYOUT = layoutHall(["keep", "hearth", "smith-1:a"], 900, Infinity);
const DT = 0.2;
/** Seeded random numbers (mulberry32). */
const seeded = (seed) => () => {
  let t = (seed = (seed + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const done = (n) => Array.from({ length: n }, (_, i) => ({ name: `g${i}`, status: "done" }));
const hallOf = (n) => { const memo = newHallMemo("q"); return { memo, placements: assignRooms(done(n), memo).placements }; };

/** Runs the Hearth and the actors for `seconds`, calling see() after every step. */
function live(n, seconds, { seed = 1, reduced = false, dt = DT, see = () => {} } = {}) {
  const { memo, placements } = hallOf(n);
  const hearth = newHearth(), actors = new Map(), rnd = seeded(seed);
  for (let t = 0; t < seconds; t += dt) {
    const changed = stepHearth(hearth, placements, actors, dt, { reduced, rnd });
    const placed = hearthPlacements(hearth, placements);
    const moved = stepActors(actors, placed, dt, { layout: LAYOUT, instant: reduced });
    see({ t, changed, moved, hearth, placed, actors, placements, memo });
  }
  return { hearth, actors, placements, memo };
}

for (const n of [1, 5, 17]) {
  test(`${n} guests: no shared seat, nobody walks through furniture, one event at a time every 8 to 10 seconds`, () => {
    for (const seed of [1, 2, 3]) {
      const events = [], kinds = new Set();
      const chairs = new Map(); // name -> tiles of the chairs it has had, which it may step on
      const last = new Map();
      let changes = 0;
      live(n, 900, { seed, see: ({ t, changed, hearth, placed, actors }) => {
        if (changed) changes++;
        if (hearth.event && events.at(-1) !== hearth.event) { events.push(hearth.event); kinds.add(hearth.event.kind); }
        const slots = [...hearth.guests.values()].map((g) => g.slot);
        assert.equal(slots.length, n);
        assert.equal(new Set(slots).size, n, `a shared seat at ${t.toFixed(1)}`);
        let walking = 0;
        for (const [name, a] of actors) {
          const p = placed.get(name);
          if (!chairs.has(name)) chairs.set(name, new Set());
          chairs.get(name).add(`${p.col},${p.row}`);
          // Walking, never jumping: at most one tile per step.
          const q = last.get(name);
          if (q) assert.ok(Math.abs(a.x - q.x) + Math.abs(a.y - q.y) <= 16.01, `${name} jumped at ${t.toFixed(1)}`);
          last.set(name, { x: a.x, y: a.y });
          if (a.state !== "walk") continue;
          walking++;
          assert.ok(chairs.get(name).has(`${a.col},${a.row}`) || isWalkable("hearth", a.col, a.row), `${name} through furniture at ${a.col},${a.row}`);
        }
        if (t > 30) assert.ok(walking <= 1, "one guest moves at a time");
      } });
      const gaps = events.slice(1).map((e, i) => e.at - events[i].at);
      assert.ok(gaps.length > 60, `${gaps.length} events in 15 minutes`);
      assert.ok(Math.min(...gaps) >= 8 - 1e-6 && Math.max(...gaps) <= 10 + DT + 1e-6, `gaps ${Math.min(...gaps)} to ${Math.max(...gaps)}`);
      assert.ok(changes < 900 / 2, `${changes} redraws in 900 s`);
      assert.ok(kinds.has("sip"));
      if (n === 5) assert.deepEqual([...kinds].sort(), ["chat", "cheers", "move", "sip"]);
    }
  });
}

test("the longest step main.js takes (0.5 s) keeps the 8 to 10 second pace", () => {
  const events = [];
  live(17, 600, { dt: 0.5, see: ({ hearth }) => { if (hearth.event && events.at(-1) !== hearth.event) events.push(hearth.event); } });
  const gaps = events.slice(1).map((e, i) => e.at - events[i].at);
  assert.ok(gaps.length > 40 && Math.min(...gaps) >= 8 - 1e-6 && Math.max(...gaps) <= 10.5 + 1e-6, `gaps ${Math.min(...gaps)} to ${Math.max(...gaps)}`);
});

test("every guest has a drink, and a chat turns two neighbours to each other with one talking", () => {
  let chats = 0;
  live(5, 600, { see: ({ hearth, placed }) => {
    for (const g of hearth.guests.values()) assert.ok(["beer", "cider", "tea"].includes(g.drink));
    if (hearth.event?.kind !== "chat") return;
    const [a, b] = hearth.event.names.map((n) => hearth.guests.get(n));
    if (!a.talk) return;
    chats++;
    assert.deepEqual([a.face, b.face, a.speaks, b.speaks], ["r", "l", true, false]);
    assert.deepEqual(hearth.event.names.map((n) => placed.get(n).dir), ["r", "l"]);
  } });
  assert.ok(chats > 0);
});

for (const n of [12, 17]) test(`reduced motion: ${n} guests stay still with a drink, seated while there are seats`, () => {
  let first = null, changes = 0;
  const { hearth } = live(n, 120, { reduced: true, see: ({ t, changed, moved, placed, hearth }) => {
    if (t > 0 && (changed || moved)) changes++;
    first ??= JSON.stringify([...placed]);
    assert.equal(JSON.stringify([...placed]), first);
    assert.equal(hearth.event, null);
    // The room has 12 seats; the 13th to 17th guest have a standing spot.
    assert.equal([...placed.values()].filter((p) => p.mode === "sit").length, Math.min(n, 12));
    for (const g of hearth.guests.values()) assert.ok(g.drink && !g.sip && !g.talk);
  } });
  assert.equal(changes, 0);
  assert.equal(hearth.guests.size, n);
});

test("guests never rewrite the saved hall: hall.json and the placements stay as assignRooms made them", () => {
  const { memo, placements } = hallOf(5);
  const json = JSON.stringify(memoToJson(memo)), before = JSON.stringify([...placements]);
  const hearth = newHearth(), actors = new Map(), rnd = seeded(7);
  let moved = false;
  for (let t = 0; t < 600; t += DT) {
    stepHearth(hearth, placements, actors, DT, { rnd });
    const placed = hearthPlacements(hearth, placements);
    stepActors(actors, placed, DT, { layout: LAYOUT });
    moved ||= [...placed].some(([n, p]) => p.slot !== placements.get(n).slot);
  }
  assert.ok(moved, "somebody did change seat");
  assert.equal(JSON.stringify(memoToJson(memo)), json);
  assert.equal(JSON.stringify([...placements]), before);
});

test("a newcomer whose saved seat a guest moved to gets another one; a guest that goes back to work is dropped", () => {
  const spot = (slot) => ({ card: "hearth", slot, ...slotOf("hearth", slot), mode: "sit" });
  const hearth = newHearth(), actors = new Map();
  const one = new Map([["a", spot("lounge-1")]]);
  stepHearth(hearth, one, actors, DT);
  hearth.guests.get("a").slot = "lounge-2"; // a moved there
  const two = new Map([...one, ["b", spot("lounge-2")], ["w", { card: "smith-1:a", slot: "desk-1", ...slotOf("smith-1:a", "desk-1") }]]);
  stepHearth(hearth, two, actors, DT);
  const placed = hearthPlacements(hearth, two);
  assert.equal(placed.get("a").slot, "lounge-2");
  assert.notEqual(placed.get("b").slot, "lounge-2");
  assert.equal(placed.get("w"), two.get("w"), "others are left alone");
  stepHearth(hearth, new Map([["b", spot("lounge-2")]]), actors, DT);
  assert.deepEqual([...hearth.guests.keys()], ["b"]);
});

test("a guest about to walk a message over, and the one it goes to, are left alone", () => {
  const hearth = newHearth(), actors = new Map();
  const { placements } = hallOf(2);
  for (let i = 0; i < 2; i++) {
    stepHearth(hearth, placements, actors, DT);
    stepActors(actors, hearthPlacements(hearth, placements), DT, { layout: LAYOUT });
  }
  assert.equal(startErrand(actors, "g0", "g1"), true);
  const before = JSON.stringify([...hearth.guests]);
  hearth.next = hearth.t; // an event is due while g0 still sits on its own seat
  stepHearth(hearth, placements, actors, DT, { rnd: () => 0.9 });
  assert.equal(hearth.event, null);
  assert.equal(JSON.stringify([...hearth.guests]), before);
});

test("17 spots on the approved board", () => {
  assert.equal(Object.keys(roomData("hearth").slots).filter((k) => k.startsWith("lounge-")).length, 17);
});

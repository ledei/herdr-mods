// Guild hall bento: rooms from the approved art, the dense packer, streets in the gaps, room assignment from a
// live-shaped snapshot, build order (a card per agent), stages, and the stage fit.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildStudioViewState } from "../mod/view-state.js";
import { HALL } from "../mod/hall-data.js";
import {
  packCards, layoutHall, fitStage, routeBetween, pointAlong, doorPoint, streetDoor, assignRooms, newHallMemo, homeRoom,
  isWalkable, findPath, slotOf, roomData, kindOf, roomOf, ownerOf, charOf, checkRoutes, streetPath, summonAt, SUMMON_SEC, memoToJson,
  mergeMemo, wakesAt, MIN_SCALE, BAR_PT, GAP, TILE,
} from "../mod/hall.js";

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
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Every leg is axis-aligned and never crosses a card, except inside the source and target cards' own door column. */
function assertRouteClear(L, from, to) {
  const pts = routeBetween(L, from, to);
  assert.ok(pts && pts.length >= 2, `route ${from} -> ${to}`);
  assert.deepEqual(pts.at(-1), doorPoint(L, to), "ends in the target door");
  if (from) assert.deepEqual(pts[0], doorPoint(L, from), "starts in the source door");
  else assert.deepEqual(pts[0], [L.gateX, 2], "newcomers walk in at the gate");
  for (let i = 1; i < pts.length; i++) {
    const [p, q] = [pts[i - 1], pts[i]];
    assert.ok(p[0] === q[0] || p[1] === q[1], "axis-aligned leg");
    const len = Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]);
    for (let t = 0; t <= len; t += 2) {
      const x = p[0] + Math.sign(q[0] - p[0]) * t, y = p[1] + Math.sign(q[1] - p[1]) * t;
      for (const id of Object.keys(L.cards)) {
        const r = rectOf(L, id);
        if (!(x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h)) continue;
        assert.ok(id === from || id === to, `${from} -> ${to} crosses ${id} at ${x},${y}`);
      }
    }
  }
}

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
    assert.ok(fs.existsSync(new URL(`../mod/assets/hall/${room}/base.png`, import.meta.url)), `${room} base art`);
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

test("packer: skyline in build order, the lowest free spot first, one gap around every card", () => {
  const items = [{ id: "a", w: 100, h: 50 }, { id: "b", w: 120, h: 80 }, { id: "c", w: 150, h: 40 }, { id: "d", w: 40, h: 60 }];
  const pk = packCards(items, 300 + 2 * GAP);
  assert.deepEqual([pk.cards.a.x, pk.cards.a.y], [GAP, GAP]);
  assert.deepEqual([pk.cards.b.x, pk.cards.b.y], [GAP + 100 + GAP, GAP], "next to a");
  assert.deepEqual([pk.cards.c.x, pk.cards.c.y], [GAP, GAP + 80 + GAP], "no room left in the top row: under the tallest card it spans");
  assert.deepEqual([pk.cards.d.x, pk.cards.d.y], [GAP + 100 + GAP + 120 + GAP, GAP], "a small card fills the hole at the top");
  for (const x of items) for (const y of items) {
    if (x === y) continue;
    const pad = (r) => ({ x: r.x - GAP / 2, y: r.y - GAP / 2, w: r.w + GAP, h: r.h + GAP });
    assert.ok(!overlaps(pad(pk.cards[x.id]), pad(pk.cards[y.id])), `${x.id} keeps a gap to ${y.id}`);
  }
  assert.equal(packCards([{ id: "wide", w: 500, h: 10 }], 300), null, "a card wider than the hall does not fit");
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

test("build order: a new quest builds only the Keep; a card per agent appears when it spawns and stays", () => {
  const memo = newHallMemo("s1");
  let r = assignRooms(nodesOf({}), memo, { boardEmpty: true });
  assert.deepEqual(r.built, ["keep"], "a new quest builds only the Keep");
  assert.equal(r.placements.get("coordinator").card, "keep", "the coordinator waits at the Keep desk, no Summons");
  r = assignRooms(nodesOf({}), newHallMemo("s0"));
  assert.deepEqual(r.built, ["keep"], "also without a stage or posts");
  r = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer" } }), memo);
  assert.deepEqual(r.built, ["keep", "study-reviewer:rev"], "spawning a reviewer adds an Archive card");
  r = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer" }, a: { role: "builder" }, b: { role: "builder" } }), memo);
  assert.deepEqual(r.built, ["keep", "study-reviewer:rev", "smith-1:a", "smith-2:b"], "one Forge room per smith, themes in spawn order");
  r = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer", status: "done" }, a: { role: "builder", status: "done" } }), memo);
  assert.deepEqual(r.built, ["keep", "study-reviewer:rev", "smith-1:a", "smith-2:b", "hearth"], "appended, nothing removed");
  r = assignRooms(nodesOf({ a: { role: "builder" } }), memo);
  assert.equal(r.placements.get("a").card, "smith-1:a", "back to work: the same room");
  assert.deepEqual(assignRooms(nodesOf({}), newHallMemo("s2")).built, ["keep"], "a new swarm starts over");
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

test("route check at every step of the approved quest, at 500, 650 and 900 pt: every door reaches the gate and every other door", (t) => {
  for (const w of [500, 650, 900]) {
    const memo = newHallMemo("q");
    let last = null;
    for (const step of QUEST) {
      assignRooms(nodesOf(step.m), memo, step);
      const fit = fitStage(memo.built, w, 960);
      const L = fit.layout;
      const ids = Object.keys(L.cards);
      assert.deepEqual(ids, memo.built, "every built card is laid out, in build order");
      const { pairs, bad } = checkRoutes(L);
      assert.equal(pairs, ids.length * ids.length);
      assert.equal(bad, 0, `${w}pt, ${ids.length} cards: ${bad} of ${pairs} routes without a way through`);
      for (const a of ids) for (const b of ids) if (a < b) assert.ok(!overlaps(rectOf(L, a), rectOf(L, b)), `${a} overlaps ${b}`);
      last = L;
    }
    for (const a of [null, ...Object.keys(last.cards)]) for (const b of Object.keys(last.cards)) if (a !== b) assertRouteClear(last, a, b);
    t.diagnostic(`${w}pt: ${Object.keys(last.cards).length} cards, ${checkRoutes(last).pairs} routes, 0 unreachable, scale ${last.scale.toFixed(2)}`);
  }
});

test("routes: fewest turns, cached per layout, null for rooms not built", () => {
  const memo = newHallMemo("q");
  for (const step of QUEST) assignRooms(nodesOf(step.m), memo, step);
  const L = layoutHall(memo.built, 650, 400);
  const a = routeBetween(L, "keep", "hearth");
  assert.equal(routeBetween(L, "keep", "hearth"), a, "same layout, same route object");
  assert.equal(routeBetween(L, "keep", "cottage:nobody"), null);
  assert.equal(pointAlong(a, 1e9).end, true);
  // A straight street is never broken by a detour turn.
  const p = streetPath(L, streetDoor(L, "keep"), streetDoor(L, "keep"));
  assert.ok(p.length <= 2);
});

test("cards slide, never disappear: a new card can move the others, every built card stays in the layout", () => {
  const memo = newHallMemo("s");
  assignRooms(nodesOf({ a: { role: "builder" } }), memo);
  const L1 = layoutHall(memo.built, 500, 300);
  assignRooms(nodesOf({ a: { role: "builder" }, b: { role: "builder" }, c: { role: "builder" }, r: { role: "reviewer", workspace: "reviewer" } }), memo);
  const L2 = layoutHall(memo.built, 500, 300);
  for (const id of Object.keys(L1.cards)) assert.ok(L2.cards[id], `${id} still there`);
  assert.ok(L2.scale <= L1.scale, "the hall shrinks to fit more cards");
  assert.ok(L2.scale >= MIN_SCALE || L2.scroll);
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

test("a full Council sends reported researchers to the Hearth, not to an empty study", () => {
  const many = nodesOf(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`r${i}`, { role: "researcher", workspace: "reviewer" }])))
    .map((n) => (n.isCoordinator ? n : { ...n, status: "done" }));
  const cards = [...assignRooms(many, newHallMemo("a"), { stage: "council" }).placements.values()].map((p) => p.card);
  assert.equal(cards.filter((c) => c === "council").length, 6);
  assert.equal(cards.filter((c) => c === "hearth").length, 3);
});

test("more researchers than Council seats keep their study", () => {
  const many = nodesOf(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`r${i}`, { role: "researcher", workspace: "reviewer" }])));
  const r = assignRooms(many, newHallMemo("a"), { stage: "council", awaitingApproval: true });
  const at = (kind) => [...r.placements.values()].filter((p) => kindOf(p.card) === kind).length;
  assert.equal(at("council"), 6, "the table seats six");
  assert.equal(at("archive"), 3, "the rest keep their study");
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

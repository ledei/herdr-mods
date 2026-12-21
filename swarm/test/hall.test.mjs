// Guild hall bento: packer, streets, room assignment from a live-shaped snapshot, build order, and the stage fit.
import test from "node:test";
import assert from "node:assert/strict";
import { buildStudioViewState } from "../mod/view-state.js";
import {
  packCards, layoutHall, fitStage, routeBetween, pointAlong, doorPoint, assignRooms, newHallMemo, homeRoom,
  isWalkable, findPath, slotOf, roomData, CARD_ORDER, MIN_SCALE, BAR_PT, GAP, TILE,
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

/** n workers in a realistic mix: mostly builders, some reviewers and verifiers, a few done. */
function crew(n) {
  const out = {};
  for (let i = 0; i < n; i++) {
    const kind = i % 6;
    if (kind === 2) out[`rev${i}`] = { role: "reviewer", workspace: "reviewer" };
    else if (kind === 4) out[`ver${i}`] = { role: "verifier", workspace: "reviewer" };
    else if (kind === 5 && n > 8) out[`old${i}`] = { role: "builder", status: "done" };
    else out[`b${i}`] = { role: "builder" };
  }
  return out;
}

const rectOf = (L, id) => { const c = L.cards[id]; return { x: c.x, y: c.y, w: c.w, h: c.h }; };
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Every street leg is axis-aligned and never crosses a card, except straight down out of its own door. */
function assertRouteClear(L, from, to) {
  const pts = routeBetween(L, from, to);
  assert.ok(pts && pts.length >= 2, `route ${from} -> ${to}`);
  assert.deepEqual(pts.at(-1), doorPoint(L, to), "ends in the target door");
  if (from) assert.deepEqual(pts[0], doorPoint(L, from), "starts in the source door");
  for (let i = 1; i < pts.length; i++) {
    const [p, q] = [pts[i - 1], pts[i]];
    assert.ok(p[0] === q[0] || p[1] === q[1], "axis-aligned leg");
    const len = Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]);
    for (let t = 0; t <= len; t += 2) {
      const x = p[0] + Math.sign(q[0] - p[0]) * t, y = p[1] + Math.sign(q[1] - p[1]) * t;
      for (const id of Object.keys(L.cards)) {
        const r = rectOf(L, id);
        const inside = x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h;
        if (!inside) continue;
        const ownDoor = (id === from || id === to) && x === doorPoint(L, id)[0];
        assert.ok(ownDoor, `${from} -> ${to} crosses ${id} at ${x},${y}`);
      }
    }
  }
}

test("packer: shelf first-fit in order, no overlaps, rows never wider than the pack width", () => {
  const items = [
    { id: "a", w: 100, h: 50 }, { id: "b", w: 120, h: 80 }, { id: "c", w: 300, h: 40 }, { id: "d", w: 50, h: 60 },
  ];
  const pk = packCards(items, 300);
  assert.deepEqual(pk.pos.a, [0, 0]);
  assert.deepEqual(pk.pos.b, [100 + GAP, 0]);
  assert.deepEqual(pk.pos.c, [0, 80 + GAP], "too wide for shelf 1, starts shelf 2");
  assert.deepEqual(pk.pos.d, [100 + GAP + 120 + GAP, 0], "first fit goes back to shelf 1");
  for (const x of items) assert.ok(pk.pos[x.id][0] + x.w <= 300);
  for (const x of items) for (const y of items) {
    if (x === y) continue;
    assert.ok(!overlaps({ x: pk.pos[x.id][0], y: pk.pos[x.id][1], w: x.w, h: x.h }, { x: pk.pos[y.id][0], y: pk.pos[y.id][1], w: y.w, h: y.h }));
  }
  assert.equal(pk.height, 80 + GAP + 40);
});

test("routes: door to door along the streets, from the lane for newcomers, null for rooms not built", () => {
  const L = layoutHall(["keep", "summons", "forge1", "archive", "watch", "hearth"], 650, 400);
  for (const a of [null, ...Object.keys(L.cards)]) for (const b of Object.keys(L.cards)) if (a !== b) assertRouteClear(L, a, b);
  assert.equal(routeBetween(L, "keep", "pods"), null);
  const pts = routeBetween(L, null, "keep");
  assert.deepEqual(pts[0], [L.laneX, 0], "newcomers walk in from the top of the lane");
  assert.equal(pointAlong(pts, 1e9).end, true);
});

test("assignment from a live snapshot: Keep, Forge, Archive, Watch, Hearth, pods, amber ring", () => {
  const nodes = nodesOf({
    api: { role: "builder" },
    ui: { role: "builder", rateLimit: { message: "quota reached" } },
    qa: { role: "verifier", workspace: "reviewer" },
    rev: { role: "reviewer", workspace: "reviewer" },
    docs: { role: "builder", status: "done" },
    stuck: { role: "builder", status: "blocked" },
  });
  const memo = newHallMemo("s1");
  const r = assignRooms(nodes, memo);
  const at = (n) => { const p = r.placements.get(n); return `${p.card}:${p.slot}`; };
  assert.equal(at("coordinator"), "keep:keep-1");
  assert.equal(at("api"), "forge1:desk-1");
  assert.equal(at("stuck"), "council:council-1");
  assert.equal(r.placements.get("stuck").ring, true, "blocked sits in the Council with an amber ring");
  assert.ok(r.needs.has("council"), "the Council card shows needs you");
  assert.ok(r.built.includes("council"), "the Council is built once someone needs the user");
  assert.equal(at("ui"), "pods:pod-1");
  assert.equal(at("qa"), "watch:watch-1");
  assert.equal(at("rev"), "archive:archive-1");
  assert.equal(at("docs"), "hearth:lounge-1");
  assert.equal(r.placements.get("api").mode, "type");
  assert.equal(r.placements.get("docs").mode, "sit");
  assert.deepEqual(r.built, ["keep", "archive", "council", "forge1", "watch", "pods", "hearth"]);
  const d2 = slotOf("forge1", "desk-2");
  assert.deepEqual(r.freeDesk, { card: "forge1", col: d2.col, row: d2.row });
  assert.equal(homeRoom({ role: "verifier", workspace: "reviewer" }), "watch", "a verifier wins over the reviewer workspace");
  assert.equal(homeRoom({ role: "latest-usage-message", workspace: "worktree" }), "forge", "word starts only");
  assert.equal(homeRoom({ role: "test runner", workspace: "worktree" }), "watch");
});

test("build order: Summons while the coordinator is alone, rooms stay once built, reset with the swarm", () => {
  const memo = newHallMemo("s1");
  let r = assignRooms(nodesOf({}), memo);
  assert.equal(r.placements.get("coordinator").card, "summons");
  assert.deepEqual(r.built, ["keep", "summons"], "Keep is always first");
  r = assignRooms(nodesOf({ a: { role: "builder" } }), memo);
  assert.equal(r.placements.get("coordinator").card, "keep");
  assert.deepEqual(r.built, ["keep", "summons", "forge1"]);
  r = assignRooms(nodesOf({ a: { role: "builder", status: "done" }, b: { role: "reviewer", workspace: "reviewer" } }), memo);
  assert.deepEqual(r.built, ["keep", "summons", "forge1", "archive", "hearth"], "appended in order, nothing removed");
  r = assignRooms(nodesOf({}), memo);
  assert.deepEqual(r.built, ["keep", "summons", "forge1", "archive", "hearth"], "empty again: rooms stay");
  assert.deepEqual(assignRooms(nodesOf({}), newHallMemo("s2")).built, ["keep", "summons"], "a new swarm starts over");
  const quiet = assignRooms(nodesOf({ a: { role: "builder" } }), newHallMemo("s3"), { boardEmpty: true });
  assert.equal(quiet.placements.get("coordinator").card, "summons", "workers but an empty board: still in the Summons");
});

test("Forge rows: one card per 4 builders up to 3, standing chips beyond 12, seats are sticky", () => {
  const many = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`w${String(i).padStart(2, "0")}`, { role: "builder" }]));
  const memo = newHallMemo("s1");
  const r = assignRooms(nodesOf(many), memo);
  assert.deepEqual(r.built.filter((c) => c.startsWith("forge")), ["forge1", "forge2", "forge3"]);
  const ps = [...r.placements.values()].filter((p) => p.card.startsWith("forge"));
  assert.equal(ps.filter((p) => p.slot.startsWith("desk")).length, 12);
  assert.equal(ps.filter((p) => p.slot.startsWith("chip")).length, 4);
  assert.ok(ps.filter((p) => p.slot.startsWith("chip")).every((p) => p.mode === "stand"));
  assert.equal(r.overflow.length, 0);
  assert.equal(r.freeDesk, null, "every desk taken");
  // One leaves: nobody else changes seat.
  const before = new Map([...r.placements].map(([k, v]) => [k, `${v.card}:${v.slot}`]));
  delete many.w03;
  const r2 = assignRooms(nodesOf(many), memo);
  for (const [k, v] of r2.placements) if (k !== "coordinator") assert.equal(`${v.card}:${v.slot}`, before.get(k), k);
});

test("every slot of every room is walkable or next to a walkable tile reachable from the door", () => {
  for (const card of ["keep", "summons", "archive", "council", "forge1", "watch", "pods", "hearth"]) {
    const d = roomData(card);
    const door = slotOf(card, "door");
    assert.ok(isWalkable(card, door.col, door.row), `${card} door walkable`);
    for (const [name, [c, r]] of Object.entries(d.slots)) {
      if (name === "door") continue;
      assert.ok(findPath(card, door.col, door.row, c, r, { col: c, row: r }).length > 0, `${card}: door -> ${name}`);
    }
  }
});

test("stage fit at 650x900, 500x700, 900x1000 with 3, 8, 16 workers and with every room built", (t) => {
  for (const [w, h] of [[650, 900], [500, 700], [900, 1000]]) {
    const cases = [3, 8, 16].map((n) => {
      const memo = newHallMemo("s1");
      assignRooms(nodesOf({}), memo); // the coordinator alone first, as a real swarm starts
      assignRooms(nodesOf(crew(n)), memo);
      return [`${n} workers`, memo.built];
    });
    cases.push(["all rooms", CARD_ORDER]);
    for (const [label, built] of cases) {
      const fit = fitStage(built, w, h);
      const L = fit.layout;
      const slot = BAR_PT + fit.viewH;
      assert.ok(slot <= fit.maxH, `${w}x${h} ${label}: slot ${slot} <= ${fit.maxH}`);
      assert.equal(L.scroll, fit.hallH > fit.maxH - BAR_PT, `${w}x${h} ${label}: scrolls exactly when taller`);
      assert.ok(L.scale >= MIN_SCALE, `${w}x${h} ${label}: scale ${L.scale}`);
      assert.ok(L.width * L.scale <= w + 0.5, `${w}x${h} ${label}: width fits`);
      const ids = Object.keys(L.cards);
      assert.deepEqual(ids.sort(), [...built].sort());
      for (const a of ids) for (const b of ids) if (a < b) assert.ok(!overlaps(rectOf(L, a), rectOf(L, b)), `${label}: ${a} overlaps ${b}`);
      for (const a of [null, ...ids]) for (const b of ids) if (a !== b) assertRouteClear(L, a, b);
      t.diagnostic(`${w}x${h} ${label.padEnd(10)} rooms ${String(ids.length).padStart(2)} scale ${L.scale.toFixed(2)} hall ${fit.hallH}pt view ${fit.viewH}pt slot ${slot}/${fit.maxH} ${L.scroll ? "scroll" : "fits"}`);
    }
  }
  assert.ok(TILE === 16);
});

test("the built rooms and seats survive a reload: saved rooms come back first, newer ones are kept", async () => {
  const { memoToJson, mergeMemo } = await import("../mod/hall.js");
  const memo = newHallMemo("s1");
  const r = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer" }, api: { role: "builder" } }), memo);
  assert.ok(memo.built.includes("archive"));
  const saved = JSON.parse(JSON.stringify(memoToJson(memo)));
  // After a reload everyone is done: only the Hearth is used now.
  const fresh = newHallMemo("s1");
  assert.equal(mergeMemo(fresh, saved), true);
  const after = assignRooms(nodesOf({ rev: { role: "reviewer", workspace: "reviewer", status: "done" }, api: { role: "builder", status: "done" } }), fresh);
  assert.deepEqual(after.built.slice(0, 3), saved.built.slice(0, 3), "the old rooms keep their order");
  assert.ok(after.built.includes("archive") && after.built.includes("forge1") && after.built.includes("hearth"));
  assert.equal(mergeMemo(newHallMemo("s1"), { v: 2 }), false);
  assert.equal(mergeMemo(newHallMemo("s1"), { v: 1, built: ["nonsense", "watch"] }), true);
  assert.ok(r.placements.size > 0);
});

test("stages place the coordinator and researchers: Keep desk while researching, Council table at the council, back after approval", () => {
  const nodes = nodesOf({ read1: { role: "researcher", workspace: "reviewer" }, read2: { role: "researcher", workspace: "reviewer" }, ver: { role: "verifier", workspace: "reviewer" }, smith: { role: "builder" } });
  const cardOf = (r, name) => r.placements.get(name).card;
  for (const stage of ["summons", "archive"]) {
    const r = assignRooms(nodes, newHallMemo("a"), { stage, boardEmpty: true });
    assert.equal(cardOf(r, "coordinator"), "keep", `${stage}: coordinator at the Keep desk, even with an empty board`);
    assert.equal(cardOf(r, "read1"), "archive");
    assert.equal(r.planReady, false);
  }
  const memo = newHallMemo("a");
  const c = assignRooms(nodes, memo, { stage: "council", awaitingApproval: true });
  assert.equal(cardOf(c, "coordinator"), "council");
  assert.equal(cardOf(c, "read1"), "council");
  assert.equal(cardOf(c, "read2"), "council");
  assert.equal(cardOf(c, "ver"), "watch", "verifiers stay in the Watch");
  assert.equal(cardOf(c, "smith"), "forge1");
  assert.equal(c.planReady, true);
  assert.equal(c.placements.get("coordinator").ring, true, "the ring marks who waits on the person");
  assert.ok(c.needs.has("council"));
  assert.ok(memo.built.includes("council"));
  const d = assignRooms(nodes, memo, { stage: "council" });
  assert.equal(d.planReady, false, "drafting: gathered, but nothing to approve yet");
  const f = assignRooms(nodes, memo, { stage: "forge" });
  assert.equal(cardOf(f, "coordinator"), "keep");
  assert.equal(cardOf(f, "read1"), "archive", "researchers go back to their studies after approval");
  assert.ok(memo.built.includes("council"), "a built card stays");
});

test("no stage (a quest from before the gate) keeps the old placement; more researchers than seats stay in the Archive", () => {
  const nodes = nodesOf({ smith: { role: "builder" } });
  assert.equal(assignRooms(nodes, newHallMemo("a"), { boardEmpty: true }).placements.get("coordinator").card, "summons");
  assert.equal(assignRooms(nodes, newHallMemo("a"), {}).placements.get("coordinator").card, "keep");
  const many = nodesOf(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`r${i}`, { role: "researcher", workspace: "reviewer" }])));
  const r = assignRooms(many, newHallMemo("a"), { stage: "council", awaitingApproval: true });
  const at = (card) => [...r.placements.values()].filter((p) => p.card === card).length;
  assert.equal(at("council"), 6, "the table seats six");
  assert.equal(at("archive"), 3, "the rest keep their study");
});

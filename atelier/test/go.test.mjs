// Agents that move the person's view: atelier_go and pictures that need another view. First the rules alone (shell/moves.js),
// with many random orders; then atelierd and the MCP server; then the real shell in a Chrome of its own. Every waiting time
// is a clock that the test turns.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { emptyOwners, setAllow, take, takeBack } from "../../panel/lib/owners.js";
import { NATIVE, board, browser, noChrome, serve, until } from "./newpill/shell.mjs";
import { SOURCE, fake, random } from "./go/clock.mjs";

const moves = await import("../shell/moves.js").catch(() => ({}));
const MCP = new URL("../bin/atelier-mcp.mjs", import.meta.url).pathname;

// ---------- the rules alone ----------
/** A view without a screen: place {page, x, y, s}, a flight that the clock runs, and the person's hand. */
function world() {
  assert.equal(typeof moves.createMoves, "function", "shell/moves.js has the rules");
  const clock = fake(), w = { page: "a", at: { x: 0, y: 0, s: 1 }, sel: null, drag: false, playing: false, whole: false, frames: new Set(["f"]), flight: null, starts: [], pages: {}, W: 800 };
  const aim = (p) => () => ({ tx: p.x, ty: p.y, s: p.s });
  const set = (v) => { stop(); w.at = { x: v.tx, y: v.ty, s: v.s }; };
  function stop() { // where it is right now
    const f = w.flight;
    if (!f) return;
    const k = (clock.now() - f.t0) / f.ms, mid = (a, b) => a + (b - a) * k;
    w.flight = null; f.off();
    w.at = { x: mid(f.from.x, f.to.x), y: mid(f.from.y, f.to.y), s: mid(f.from.s, f.to.s) };
    f.end(false);
  }
  const camera = {
    place: () => ({ ...(w.flight?.to ?? w.at) }), get: () => { const p = w.flight?.to ?? w.at; return { tx: p.x, ty: p.y, s: p.s }; }, set, jump: set, stop, width: () => w.W,
    frame: (r) => { w.starts.push({ t: clock.now(), kind: "picture" }); set({ tx: r.x, ty: r.y, s: 0.05 }); },
    at: aim, on: (r, zoom) => aim({ x: r.x, y: r.y, s: zoom ?? 0.5 }), whole: (zoom) => aim({ x: 0, y: 0, s: zoom ?? 0.2 }),
    fly(a, how) {
      stop();
      const v = a(), ms = how === "agent" ? 450 : 200;
      if (how === "agent") w.starts.push({ t: clock.now(), kind: "go" });
      return new Promise((end) => { const f = { from: { ...w.at }, to: { x: v.tx, y: v.ty, s: v.s }, t0: clock.now(), ms, end, off: clock.after(ms, () => { w.at = f.to; w.flight = null; end(true); }) }; w.flight = f; });
    },
  };
  w.camera = camera;
  w.clock = clock;
  w.show = (id) => { stop(); w.pages[w.page] = w.at; w.page = id; w.at = w.pages[id] ?? { x: 0, y: 0, s: 1 }; w.sel = null; };
  w.m = moves.createMoves({ clock, camera, page: () => w.page, showPage: w.show, selection: () => w.sel, reselect: (x) => { w.sel = x; }, hand: () => (w.drag ? "The person holds the canvas" : null),
    playing: () => w.playing, whole: () => w.whole, alive: (f) => w.frames.has(f), changed: () => {} });
  /** An agent's call, both trips; gap: how long atelierd takes in between. */
  w.gap = () => 0;
  const gap = async (id) => { const ms = w.gap(); if (ms) await new Promise((ok) => clock.after(ms, ok)); return id; };
  w.go = (by, what) => w.m.enter(true).then(gap).then((id) => w.m.run(id, () => w.m.go({ by, name: by, ...what })));
  w.shot = (rect) => w.m.enter(Boolean(rect)).then(gap).then((id) => w.m.run(id, () => (rect ? w.m.picture(rect, async () => { const s = w.at.s; await new Promise((r) => clock.after(50, r)); return s; }) : "as it is")));
  w.pan = (dx, dy = 0, k = 1) => { stop(); w.m.mine(); w.at = { x: w.at.x + dx, y: w.at.y + dy, s: w.at.s * k }; };
  w.settle = () => w.m.settled();
  w.now = () => ({ page: w.page, ...w.at });
  return w;
}
const says = (p) => { const r = { out: undefined, no: undefined }; p.then((x) => { r.out = x; }, (e) => { r.no = e.message; }); return r; };
const to = (x, y = 0, page) => ({ to: { rect: { x, y, w: 1, h: 1 }, ...(page ? { page } : {}) } });

test("the person's hand wins: a move waits one second after a pan, and gives up after ten seconds with the reason", async () => {
  const w = world();
  const free = says(w.go("a", to(500)));
  await w.clock.tick(460);
  assert.equal(free.out.moved, true, "with a still hand it moves at once");
  w.pan(10);
  const one = says(w.go("a", to(900)));
  await w.clock.tick(950);
  assert.equal(w.flight, null, "it waits");
  await w.clock.tick(100);
  assert.ok(w.flight, "a second after the last movement it goes");
  await w.clock.tick(450);
  assert.deepEqual([one.out.moved, w.at.x], [true, 900]);
  const held = says(w.go("a", to(100)));
  await w.clock.tick(0);
  w.pan(1);
  await w.clock.tick(1);
  assert.match(held.out.note, /took hold/, "grabbed: it says so");
  const late = says(w.go("a", to(1500)));
  for (let i = 0; i < 19; i++) { await w.clock.tick(500); w.pan(1); }
  assert.equal(late.no, undefined, "9.5 seconds: it still waits");
  await w.clock.tick(600);
  assert.match(late.no, /moving the view, and it waited 10 seconds/);
  assert.equal(w.starts.filter((x) => x.kind === "go").length, 3);
});

test("a press in the board they play holds the view until five seconds after it ends, however it ends", async () => {
  const w = world(), used = { release: () => w.m.release("f"), "the board loads again or goes": () => w.frames.delete("f"), "they leave Play": () => { w.playing = false; } };
  const play = says(w.go("a", to(1)));
  w.playing = true;
  await w.clock.tick(460);
  assert.equal(play.out.moved, true, "Play by itself stops nobody");
  let x = 100;
  for (const [how, end] of Object.entries(used)) {
    w.playing = true; w.frames.add("f");
    w.m.press("f");
    await w.clock.tick(20000); // a slider held long
    const go = says(w.go("a", to(x += 100)));
    await w.clock.tick(4000);
    assert.equal(w.flight, null, `${how}: it waits while the press lasts`);
    end();
    if (how === "release") { await w.clock.tick(4800); assert.equal(w.flight, null, "and five seconds after it"); await w.clock.tick(300); } else await w.clock.tick(200);
    assert.ok(w.flight, `${how}: then it goes`);
    await w.clock.tick(460);
    assert.equal(go.out.moved, true);
  }
  w.playing = true;
  w.m.used();
  const key = says(w.go("a", to(x += 100)));
  await w.clock.tick(4800);
  assert.equal(key.out ?? w.flight, null, "a key or a scroll counts too");
  await w.clock.tick(700);
  assert.equal(key.out.moved, true);
});

test("what you do in Atelier's own panels holds the view too: a press and a second more, typing five seconds, a scroll one; a hold stops a move", async () => {
  const w = world(), goes = () => w.starts.splice(0).length;
  const calls = { move: () => w.go("a", to(500, w.clock.now() % 997)), "a picture that needs another view": () => w.shot({ x: 7, y: 7, w: 1, h: 1 }), "a move to another page": () => w.go("a", to(1, 1, w.page === "a" ? "b" : "a")) };
  for (const [what, call] of Object.entries(calls)) {
    for (const [how, act, end, wait] of [["a press", "press", "release", 1000], ["typing", "type", null, 5000], ["a scroll", "touch", null, 1000]]) {
      goes();
      w.m.shell(act);
      if (end) { await w.clock.tick(6000); }
      const c = says(call());
      if (end) { await w.clock.tick(3000); assert.deepEqual([goes(), c.out, c.no], [0, undefined, undefined], `${what} waits while ${how} lasts`); w.m.shell(end); }
      const page = w.page;
      await w.clock.tick(wait - 150);
      assert.deepEqual([goes(), w.page, c.out, c.no], [0, page, undefined, undefined], `${what} waits after ${how}`);
      await w.clock.tick(2000);
      assert.ok(c.out, `${what} after ${how}: then it goes (${c.no})`);
    }
  }
  // Back asked by an agent stands in the same line; a picture of what is there moves nothing, so it does not wait.
  await w.clock.tick(4000);
  w.m.close();
  const had = w.at.x;
  const away = says(w.go("a", to(900))); await w.clock.tick(500); assert.equal(away.out.moved, true);
  w.m.shell("press");
  const back = says(w.go("a", { back: true }));
  await w.clock.tick(2000);
  const still = says(w.shot(null));
  await w.clock.tick(3000);
  assert.deepEqual([back.out ?? back.no, still.out], [undefined, undefined], "one line, so what comes after it waits too");
  await w.clock.tick(5100);
  assert.match(back.no, /^The person is using a panel in Atelier, and it waited 10 seconds$/);
  assert.equal(still.out, "as it is");
  w.m.shell("release"); w.m.shell("release"); // a second end of the same press counts for nothing
  await w.clock.tick(1100);
  const again = says(w.go("a", { back: true })); await w.clock.tick(250);
  assert.equal(again.out.moved, true, "a press in a panel is no move of yours, so their back still works");
  assert.equal(w.at.x, had);
  // Taking hold of something in a panel during a move: it stops where it is, and the view is yours.
  for (const act of ["press", "type", "touch"]) {
    await w.clock.tick(6000);
    const x = w.at.x, c = says(w.go("a", to(x + 800))); await w.clock.tick(200);
    assert.ok(w.flight, "it flies");
    w.m.shell(act);
    assert.equal(w.flight, null, `${act}: it stops`);
    assert.ok(w.at.x > x + 100 && w.at.x < x + 700, `on the way: ${w.at.x - x}`);
    await w.clock.tick(0);
    assert.match(c.out.note, /took hold/);
    w.m.shell("release");
  }
});

test("one line for all: two agents, pictures, a recording; full-screen Play refuses at once", async () => {
  const w = world(), order = [];
  w.pan(1);
  const all = [w.go("a", to(100)), w.shot({ x: 7, y: 7, w: 1, h: 1 }), w.go("b", to(200)), w.shot(null)].map((p, i) => { p.then(() => order.push(i)); return says(p); });
  await w.clock.tick(900);
  assert.deepEqual([order, w.at.x], [[], 1]);
  await w.clock.tick(3000);
  assert.deepEqual(order, [0, 1, 2, 3], "one after the other, as they came");
  assert.deepEqual([all[1].out, w.at.x], [0.05, 200], "the picture had its own view, and the next move was not undone");
  let done;
  const film = w.m.still(() => new Promise((r) => { done = r; }));
  const go = says(w.go("a", to(300)));
  await w.clock.tick(3000);
  assert.equal(go.out ?? w.flight, null, "no move while a board is filmed");
  done(); await film;
  await w.clock.tick(600);
  assert.equal(go.out.moved, true);
  w.whole = true;
  const no = [says(w.go("a", to(1))), says(w.shot({ x: 1, y: 1, w: 1, h: 1 })), says(w.shot(null))];
  await w.clock.tick(0);
  assert.match(no[0].no, /full screen/); assert.match(no[1].no, /full screen/);
  assert.equal(no[2].out, "as it is", "a picture of what is there moves nothing");
});

test("a turn that nobody uses is given on, and a hand between the two trips ends the move", async () => {
  const w = world();
  const id = await w.m.enter(true), next = says(w.go("b", to(50)));
  await w.clock.tick(2900);
  assert.equal(next.out ?? w.flight, null);
  await w.clock.tick(800);
  assert.equal(next.out.moved, true, "atelierd went away: the next one goes after 3 seconds");
  await assert.rejects(w.m.run(id, () => w.m.go({ by: "a", name: "a", ...to(1) })), /over/);
  const again = await w.m.enter(true);
  w.pan(3);
  await assert.rejects(w.m.run(again, () => w.m.go({ by: "a", name: "a", ...to(1) })), /moving the view/);
  assert.equal(w.at.x, 53);
});

test("Back keeps the first view through several moves, and the one of now once the person has moved on", async () => {
  const w = world();
  w.pan(40, 30, 0.8);
  w.sel = "A";
  const had = w.now(), run = async (p) => { const r = says(p); await w.clock.tick(3000); assert.equal(r.no, undefined); return r.out; };
  await run(w.go("ann", to(5000)));
  await run(w.go("bo", to(7000, 0, "b")));
  assert.equal(w.sel, null);
  assert.deepEqual(w.m.home().names, ["ann", "bo"]);
  assert.equal((await run(w.go("ann", { back: true }))).moved, true, "an agent's back, while the person did nothing");
  assert.deepEqual([w.now(), w.sel, w.m.home()], [had, "A", null]);

  await run(w.go("ann", to(5000)));
  w.pan(300);
  const mine = w.now();
  assert.equal((await run(w.go("ann", { back: true }))).moved, false, "it is the person's view now");
  assert.deepEqual(w.now(), mine);
  await run(w.go("bo", to(9000)));
  assert.deepEqual(w.m.home().names, ["bo"], "only who moved them since");
  const back = w.m.back();
  await w.clock.tick(300);
  assert.equal(await back, true);
  assert.deepEqual(w.now(), mine);

  await run(w.go("ann", to(5000)));
  w.pan(mine.x - w.at.x + 20, 0, mine.s / w.at.s);
  w.settle();
  assert.equal(w.m.home(), null, "they found the way back themselves");
  await run(w.go("ann", { to: { rect: { x: w.at.x, y: w.at.y } }, zoom: w.at.s }));
  assert.equal(w.m.home(), null, "a move to where they are is none");
  w.sel = "A";
  await run(w.go("ann", to(5000)));
  w.sel = "B"; w.m.picked();
  w.m.back(); await w.clock.tick(300);
  assert.equal(w.sel, "B", "their own new selection stays");
});

test("Back grabbed on the way is still there, and a flight stops where it is", async () => {
  const w = world(), go = says(w.go("ann", to(1000)));
  await w.clock.tick(0);
  await w.clock.tick(225);
  w.m.mine();
  await w.clock.tick(0);
  assert.equal(w.at.x, 500, "halfway");
  assert.match(go.out.note, /stopped on the way/);
  assert.ok(w.m.home(), "the place before is not lost");
  const back = w.m.back();
  assert.equal(w.m.home(), null);
  await w.clock.tick(100);
  w.pan(0);
  assert.equal(await back, false);
  assert.ok(w.m.home());
});

test("in any order: the view the person had is never lost, and their hand is never overridden", async () => {
  const seed = Number(process.env.SEED) || Date.now() % 1e9, runs = Number(process.env.RUNS) || 1500;
  console.log(`# random orders: SEED=${seed} RUNS=${runs}`);
  let went = 0, shots = 0, backs = 0, grabbed = 0, held = 0;
  for (let i = 0; i < runs; i++) {
    const r = random(seed + i), w = world(), log = [];
    let mine = w.now(), last = -Infinity, down = false; // mine: the view the person chose last; down: they hold something in a panel
    const hand = (fn) => { fn(); mine = w.now(); last = w.clock.now(); };
    const calls = [];
    const say = (x) => `${x}. SEED=${seed + i} RUNS=1: ${log.join(", ")}`;
    w.gap = () => r.pick([0, 0, 40, 700]);
    const seen = () => { // nothing of an agent's began within a second of the hand, or while it holds something
      const bad = w.starts.splice(0).find((x) => down || x.t - last < 1000);
      assert.ok(!bad, `${say("an agent started")} ${JSON.stringify([bad, last])}`);
    };
    for (let k = 0; k < 14; k++) {
      const what = r.pick(["go", "go", "page", "shot", "shot", "still", "pan", "pan", "press", "turn page", "back", "agent back", "wait", "wait", "wait", "near", "panel", "let go"]);
      const flying = w.m.moving();
      log.push(what);
      if (what === "go") calls.push(says(w.go(r.pick(["ann", "bo"]), to(r.int(9000), r.int(9000)))));
      if (what === "page") calls.push(says(w.go(r.pick(["ann", "bo"]), to(r.int(9000), 0, r.pick(["a", "b"])))));
      if (what === "shot") { shots++; calls.push(says(w.shot({ x: 77777, y: 0, w: 1, h: 1 }))); }
      if (what === "still") calls.push(says(w.shot(null)));
      if (what === "agent back") calls.push(says(w.go("ann", { back: true })));
      const frame = w.at.x === 77777, before = mine;
      if (what === "pan") hand(() => { w.pan(r.int(2000) - 1000, 0); if (frame) assert.ok(Math.abs(w.at.x) < 70000, say("the picture's view became the person's")); if (flying) grabbed++; w.settle(); });
      if (what === "press" && flying) hand(() => { r.pick([() => w.m.mine(), () => w.m.used(), () => { w.m.press("f"); w.m.release("f"); }])(); });
      if (what === "panel") { const hold = () => { down = true; w.m.shell("press"); }; if (flying) hand(hold); else hold(); }
      if (what === "let go" && down) { down = false; last = w.clock.now(); w.m.shell("release"); held++; }
      if (what === "turn page") hand(() => { w.m.mine(); w.show(w.page === "a" ? "b" : "a"); w.settle(); });
      if (what === "near" && w.m.home() && !flying) { const h = w.now(); hand(() => w.pan(0)); assert.deepEqual(w.now(), h); }
      if (what === "back" && w.m.home()) {
        backs++;
        const home = w.m.back();
        last = w.clock.now();
        await w.clock.tick(250);
        assert.equal(await home, true, say("Back did not arrive"));
        mine = w.now();
      }
      await w.clock.tick(r.pick([0, 30, 200, 460, 1100, 2500]));
      went += w.starts.filter((x) => x.kind === "go").length;
      seen();
      // Off their own view only while Back shows, or while something moves it now.
      if (!w.m.moving() && !w.flight && !w.m.home()) assert.deepEqual(w.now(), mine, say(`the view is lost, before ${JSON.stringify(before)}`));
    }
    if (down) { down = false; last = w.clock.now(); w.m.shell("release"); }
    for (let k = 0; k < 40 && calls.some((c) => c.out === undefined && !c.no); k++) await w.clock.tick(1000);
    await w.clock.tick(500);
    seen();
    assert.ok(calls.every((c) => c.out !== undefined || c.no), say("a call never ended"));
    assert.ok(w.at.x !== 77777, say("a picture's view stayed"));
    if (w.m.home() && JSON.stringify(w.now()) !== JSON.stringify(mine)) {
      w.m.back(); await w.clock.tick(250);
      const all = JSON.stringify(w.now());
      assert.equal(all, JSON.stringify(mine), say("Back goes to another place than the person had"));
    }
  }
  assert.ok(went > runs && shots > runs / 2 && backs > runs / 20 && grabbed > runs / 50 && held > runs / 10, `the orders hold enough of each: ${JSON.stringify({ went, shots, backs, grabbed, held })}`);
});

// ---------- atelierd and the MCP server ----------
const M = "Main.dc.html", EL = `${M}#1:0`, hash = (dir) => fs.readdirSync(dir).filter((f) => !f.startsWith(".")).sort().map((f) => `${f}\n${fs.readFileSync(path.join(dir, f))}`).join("\n");
const four = { pages: [{ id: "shop", name: "Shop" }, { id: "account", name: "Account" }], boards: { [M]: { x: 0, y: 0, page: "shop" }, "Cart.dc.html": { x: 450, y: 0, page: "shop" }, "Far.dc.html": { x: 9000, y: 0, page: "shop" }, "Profile.dc.html": { x: 0, y: 0, page: "account" } } };

/** Keeps the first board as it is now; its version. */
async function version(s) {
  await s.post("/__agent/checkpoint", { canvas: s.id, label: "Before" });
  const r = await fetch(`${s.d.ui}/__atelier/versions?canvas=${s.id}&file=${M}`, { headers: { authorization: `Bearer ${s.d.token}`, connection: "close" } });
  return (await r.json()).versions[0];
}

async function setup(t) {
  const s = await serve(t, four), panel = path.join(s.root, "data", "panel"), ask = path.join(panel, "ask");
  fs.mkdirSync(ask, { recursive: true });
  let owners = emptyOwners();
  const map = (next) => { owners = next(owners); fs.writeFileSync(path.join(panel, "owners.json"), JSON.stringify(owners)); };
  map((o) => o);
  const A = {
    s, map, key: `atelier:${s.id}`,
    asks: (op) => fs.readdirSync(ask).filter((n) => n.endsWith(".json")).sort().map((n) => JSON.parse(fs.readFileSync(path.join(ask, n), "utf8"))).filter((r) => r.op === op),
    member(name, role, terminal) { const q = path.join(s.root, "data", "herdr-swarm", "gate"); fs.mkdirSync(q, { recursive: true }); fs.writeFileSync(path.join(q, "members.json"), JSON.stringify({ members: { [name]: { name, role, terminal } } })); },
    pause: () => map((o) => ({ ...o, paused: { [A.key]: { kind: "atelier", why: "person", at: Date.now(), held: [] } } })),
    go: (body, by = "t7", h = {}) => s.post("/__agent/go", { canvas: s.id, ...body }, { ...(by ? { "x-herdr-terminal": by } : {}), ...h }),
    shot: (body, by = "t7") => s.post("/__agent/shot", { canvas: s.id, view: true, ...body }, { "x-herdr-terminal": by }),
    /** An old version of the board and how it is compared, over HTTP. */
    async compare(by = "t7") {
      this.ts ??= await version(s);
      return s.post("/__agent/version", { canvas: s.id, action: "compare", file: M, ts: this.ts }, { "x-herdr-terminal": by });
    },
    block: (agents) => s.post("/__atelier/block", { canvas: s.id, agents }, { "x-atelier-shell": "1" }),
    /** A stand-in for an open view. free(): why it is not, or null, asked when an agent waits. */
    async view({ hidden = false, free = () => null } = {}) {
      const v = { ops: [], went: [], compared: [], stop: new AbortController() };
      let n = 0;
      const r = await fetch(`${s.d.ui}/__atelier/events?role=shell&canvas=${s.id}`, { headers: { authorization: `Bearer ${s.d.token}` }, signal: v.stop.signal });
      const act = async ({ op, args }) => {
        if (op === "bbox") return { bbox: [10, 20, 100, 40] };
        if (hidden) throw new Error("hidden view");
        if (op !== "turn") { const no = await free(op, args); if (no) throw new Error(no); return { turn: `${v.ops.length}-${++n}` }; }
        if (args.go) { v.went.push(args.go); return { moved: true, page: args.go.to?.page ?? "shop", zoom: 0.5, view: { x: -10, y: -10, w: 900, h: 900 } }; }
        if (args.picture) { v.went.push(args.picture); throw new Error("no window here"); }
        return {};
      };
      (async () => {
        let buf = "";
        for await (const c of r.body.pipeThrough(new TextDecoderStream())) {
          buf += c;
          for (let i; (i = buf.indexOf("\n\n")) >= 0; buf = buf.slice(i + 2)) {
            const line = buf.slice(0, i), ev = line.startsWith("data: ") ? JSON.parse(line.slice(6)) : null;
            if (ev?.type === "compare") v.compared.push(ev.file);
            if (ev?.type !== "cmd") continue;
            v.ops.push(ev.args?.drop ? "drop" : ev.op);
            act(ev).then((result) => ({ result }), (e) => ({ error: e.message })).then((out) => s.post("/__agent/result", { id: ev.id, ...out, hidden }, { "x-atelier-shell": "1" })).catch(() => {});
          }
        }
      })().catch(() => {});
      t.after(() => v.stop.abort());
      return v;
    },
    /** A tool call through an MCP server of its own; more than one keeps the same process. */
    async mcp(calls, { by = "", program = "claude-code" } = {}) {
      const child = spawn(process.execPath, [MCP], { env: { ...process.env, HERDR_APP_HOME: s.root, ATELIER_HOME: s.home, HOME: s.root, HC_TERMINAL_ID: by, ATELIER_NO_SPAWN: "1" }, stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (c) => { out += c; });
      const send = (id, method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      send(0, "initialize", { clientInfo: { name: program, version: "1" } });
      const texts = [];
      for (const [i, [name, args]] of calls.entries()) {
        send(i + 1, name === "tools/list" ? name : "tools/call", name === "tools/list" ? {} : { name, arguments: { canvas: s.id, ...args } });
        const line = await until(() => out.split("\n").find((l) => l.startsWith(`{"jsonrpc":"2.0","id":${i + 1},`)), `an answer to ${name}`);
        const r = JSON.parse(line).result;
        texts.push(r.tools ?? r.content[0].text);
        if (typeof args === "function") await args();
      }
      child.stdin.end();
      await new Promise((r) => child.on("exit", r));
      return texts;
    },
  };
  return A;
}

test("every open view is asked by itself: the one on the screen moves, and its reason counts when none does", async (t) => {
  const A = await setup(t);
  assert.match((await A.go({ board: M })).error, /not open/);
  const hidden = await A.view({ hidden: true });
  let no = null;
  const shown = await A.view({ free: () => no }), later = await A.view({ hidden: true });
  const r = await A.go({ board: "Cart.dc.html" });
  assert.deepEqual([r.status, r.moved, r.boardsInView, r.boardsOnPage], [200, true, 2, 3], JSON.stringify(r));
  assert.deepEqual([hidden.went, shown.went.length, later.went], [[], 1, []]);
  assert.deepEqual(shown.went[0].to, { page: "shop", rect: { x: 450, y: 0, w: 390, h: 844 } });
  no = "The person is drawing, and it waited 10 seconds";
  const refused = await A.go({ board: M });
  assert.deepEqual([refused.status, /^The person is drawing, and it waited 10 seconds\. The view was left alone/.test(refused.error)], [409, true], refused.error);
  shown.stop.abort();
  await until(async () => /hidden view/.test((await A.go({ board: M })).error), "only hidden views are left: neither moves");
  assert.deepEqual([hidden.went, shown.went.length, later.went], [[], 1, []]);
});

test("where to: each target from the files, and what makes no sense is refused in plain words", async (t) => {
  const A = await setup(t), v = await A.view(), was = hash(A.s.dir);
  const at = async (b) => { const r = await A.go(b); assert.equal(r.status, 200, JSON.stringify([b, r])); return v.went.at(-1); };
  assert.deepEqual((await at({ boards: [M, "Cart.dc.html"] })).to, { page: "shop", rect: { x: 0, y: 0, w: 840, h: 844 } });
  assert.deepEqual((await at({ id: EL })).to, { page: "shop", rect: { x: 10, y: 20, w: 100, h: 40 } });
  assert.deepEqual((await at({ area: { x: 1, y: 2, w: 3, h: 4 } })).to, { rect: { x: 1, y: 2, w: 3, h: 4 } });
  assert.deepEqual((await at({ page: "account" })).to, { page: "account" });
  assert.deepEqual((await at({ page: "account", whole: true })).to, { page: "account", whole: true });
  assert.deepEqual([(await at({ zoom: 1.5 })).zoom, (await at({ board: M, zoom: 0.1 })).zoom, (await at({ back: true })).back], [1.5, 0.1, true]);
  const n = v.went.length;
  for (const [b, re] of [[{}, /where to/], [{ board: M, whole: true }, /one thing at a time/], [{ zoom: 0.05 }, /0\.1/], [{ zoom: 3 }, /2 \(200/], [{ board: "No.dc.html" }, /No board/], [{ page: "x" }, /No page x/], [{ id: "x" }, /element id/],
    [{ boards: [M, "Profile.dc.html"] }, /not all on one page/], [{ area: { x: 1, y: 1, w: 0, h: 1 } }, /area must be/], [{ back: true, zoom: 1 }, /takes no other/], [{ speed: 1 }, /has no speed/], [{ boards: [] }, /1 to 100/]]) {
    const r = await A.go(b);
    assert.equal(r.status, 400, JSON.stringify([b, r])); assert.match(r.error, re); assert.match(r.error, /Nothing was moved/);
  }
  for (const op of ["go", "view", "turn"]) assert.equal((await A.s.post("/__agent/cmd", { canvas: A.s.id, op, args: { turn: "1", go: { to: {} } } }, { "x-herdr-terminal": "t7" })).status, 400, `a raw ${op} would pass by the pause and Block`);
  assert.equal(v.went.length, n);
  assert.equal(hash(A.s.dir), was, "no move changes a file");
});

test("a pause refuses it, also one that came while it waited; Continue wakes that agent; it is no use of the canvas", async (t) => {
  const A = await setup(t);
  let during = null;
  const v = await A.view({ free: async () => { await during?.(); return null; } });
  assert.equal((await A.go({ board: M })).status, 200);
  assert.deepEqual(A.asks("used"), [], "a move is no use");
  assert.equal((await A.s.post("/__atelier/stepin", { canvas: A.s.id }, { "x-atelier-shell": "1" })).stopped, false, "so pressing Play afterwards pauses nobody");
  during = () => A.pause();
  const mid = await A.go({ board: M });
  assert.deepEqual([mid.status, v.went.length], [423, 1], mid.error);
  assert.match(mid.error, /^Paused: the person stepped in on this canvas/);
  await until(() => v.ops.includes("drop"), "the turn is given back");
  assert.deepEqual(A.asks("refused").map((r) => [r.key, r.terminal]), [[A.key, "t7"]], "so Continue wakes it");
  during = null;
  const n = v.ops.length;
  assert.equal((await A.go({ board: M })).status, 423);
  assert.equal(v.ops.length, n, "and at once while it lasts");
  A.map((o) => ({ ...o, paused: {} }));
  assert.match((await A.go({ board: M })).error, /pause on this canvas is over/, "first it has to look again");
  assert.equal((await A.go({ board: M })).status, 200);
  // A picture that moves the view: the same second look.
  during = () => A.pause();
  assert.equal((await A.shot({ fit: true })).status, 423);
  assert.equal(v.went.some((x) => x.ref), false);
});

test("in a quest it is refused after Take back and with agent drives off, with its own words", async (t) => {
  const A = await setup(t), v = await A.view();
  A.member("dev", "worker", "t7");
  const driven = take(emptyOwners(), { by: "t7", name: "dev", quest: "gate", tabId: "atelier:1", kind: "atelier" }, 1).owners;
  A.map(() => driven);
  assert.equal((await A.go({ board: M })).status, 200);
  assert.equal(v.went.at(-1).name, "dev", "the quest's name for it");
  for (const [after, re] of [[takeBack(driven, "atelier:1", 2).owners, /took this tab back/], [setAllow(driven, "gate", false), /turned off agent drives/]]) {
    A.map(() => after);
    const r = await A.go({ board: M });
    assert.equal(r.status, 423); assert.match(r.error, re); assert.match(r.error, /cannot move the person's view now.*Nothing was moved/); assert.doesNotMatch(r.error, /draw/);
    const n = v.ops.length, p = await A.shot({ fit: true });
    assert.equal(p.status, 423, `a picture that moves the view is a move too: ${JSON.stringify(p)}`); assert.match(p.error, re); assert.match(p.error, /No picture was taken/);
    assert.equal(v.ops.length, n);
    await A.shot({});
    assert.equal(v.went.at(-1).fit, false, "one of what is there is not");
  }
  const browser = takeBack(take(driven, { by: "t7", name: "dev", quest: "gate", tabId: "browser:1", kind: "browser" }, 1).owners, "browser:1", 2).owners;
  A.map(() => browser);
  assert.equal((await A.go({ board: M })).status, 200, "a Take back of another kind of tab counts as for marks: not at all");
});

test("Block: every blocked agent, its pictures that move the view too, until the person asked; gone with the server", async (t) => {
  const A = await setup(t), v = await A.view();
  assert.equal((await A.s.post("/__atelier/block", { canvas: A.s.id, agents: ["t7", "t8"] }, { "x-atelier-shell": "1" })).status, 200);
  for (const by of ["t7", "t8"]) {
    const r = await A.go({ board: M }, by);
    assert.equal(r.status, 423); assert.match(r.error, /Ask the person first/); assert.doesNotMatch(r.error, /asked/, "it doesn't name the way around");
  }
  assert.equal((await A.shot({ fit: true })).status, 423);
  assert.equal((await A.shot({ area: { x: 0, y: 0, w: 10, h: 10 } })).status, 423);
  assert.equal(v.ops.length, 0);
  await A.shot({});
  assert.equal(v.went.at(-1)?.fit, false, "a picture of what is there is none of these");
  assert.equal((await A.go({ board: M }, "t9")).status, 200, "nobody else is blocked");
  assert.equal((await A.go({ board: M, asked: true })).status, 200);
  assert.equal((await A.go({ board: M })).status, 200, "the person asked: it may again");
  assert.equal((await A.go({ board: M }, "t8")).status, 423, "but not the other one");
  let waits = async () => { waits = null; await A.block(["t9"]); };
  const w = await A.view({ free: async () => { await waits?.(); return null; } });
  v.stop.abort();
  await until(async () => (await A.go({ board: M }, "t9")).status === 423, "a Block that came while it waited counts");
  assert.equal(w.went.length, 0);
  // The person's word lifts the Block they knew of, not one they press while that move waits.
  waits = async () => { waits = null; await A.block(["t9"]); };
  assert.equal((await A.go({ board: M, asked: true }, "t9")).status, 423, "a Block that came after they asked");
  assert.deepEqual([waits, w.went.length], [null, 0]);
  assert.equal((await A.go({ board: M, asked: true }, "t9")).status, 200, "until they ask again");
  await A.s.restart();
  await A.view();
  assert.equal((await A.go({ board: M }, "t8")).status, 200, "forgotten when the server stops");
});

test("a comparison opens in every view at once and asks for the move by itself; refused, it stays open and the agent hears why", async (t) => {
  const A = await setup(t), shut = await A.compare();
  assert.deepEqual([shut.status, shut.shown, shut.moved], [200, false, false], JSON.stringify(shut)); assert.match(shut.note, /not open/);
  let no = null;
  const hidden = await A.view({ hidden: true }), v = await A.view({ free: () => no });
  const r = await A.compare();
  assert.deepEqual([r.status, r.file, r.ts, r.shown, r.moved, r.note], [200, M, A.ts, true, true, undefined], JSON.stringify(r));
  assert.deepEqual([hidden.compared, v.compared, hidden.went.length], [[M], [M], 0], "both open it, the one on the screen moves");
  assert.deepEqual([v.went[0].by, v.went[0].name, v.went[0].compare], ["t7", "An agent", { file: M, ts: A.ts }]);
  const refusedBy = async (by, what, re) => {
    const n = v.compared.length, went = v.went.length, x = await A.compare(by);
    await until(() => v.compared.length === n + 1, `${what}: it opens`);
    assert.deepEqual([x.status, x.shown, x.moved, v.went.length], [200, true, false, went], `${what}: ${JSON.stringify(x)}`); assert.match(x.note, re, what);
  };
  const refused = (...a) => refusedBy("t7", ...a);
  no = "The person is moving the view, and it waited 10 seconds";
  await refused("their hand", /^The person is moving the view, and it waited 10 seconds/);
  no = null;
  await A.block(["t7"]);
  await refused("Block", /Ask the person first/);
  assert.equal((await A.compare("t9")).moved, true, "another agent");
  A.member("dev", "worker", "t9");
  A.map((o) => setAllow(take(o, { by: "t9", name: "dev", quest: "gate", tabId: "atelier:1", kind: "atelier" }, 1).owners, "gate", false));
  await refusedBy("t9", "agent drives off", /turned off agent drives.*cannot move the person's view now/);
  v.stop.abort();
  await until(async () => /hidden view/.test((await A.compare("t8")).note), "only a hidden view is left");
  assert.equal((await A.s.post("/__agent/version", { canvas: A.s.id, action: "compare", file: M, ts: "2020-01-01T00-00-00-000Z" })).status, 404, "a version that is not there");
});

test("MCP: atelier_go says who calls: the terminal, else its own process and program", async (t) => {
  const A = await setup(t), v = await A.view();
  const [tools] = await A.mcp([["tools/list"]]);
  const tool = tools.find((x) => x.name === "atelier_go");
  assert.ok(tool, "the tool is there");
  const [text] = await A.mcp([["atelier_go", { board: M }]], { program: "codex-mcp-client" });
  assert.match(text, /"moved":true/);
  assert.equal(v.went[0].name, "Codex");
  const [, no] = await A.mcp([["atelier_go", { board: M }], ["atelier_go", { back: true }]]);
  assert.match(no, /moved/);
  assert.deepEqual([v.went[1].name, v.went[1].by === v.went[2].by, v.went[0].by === v.went[1].by], ["Claude", true, false], "one id for each MCP process");
  await A.mcp([["atelier_go", { board: M }]], { by: "t7" });
  assert.equal(v.went.at(-1).by, "t7");
  assert.deepEqual(A.asks("used"), [], "nor does the MCP server file it as use");
  const raw = await A.go({ board: M }, null);
  assert.equal(raw.status, 200); assert.equal(v.went.at(-1).name, "An agent");
});

// ---------- the real shell ----------
const H = 836;
const BACK = `(() => {
  const n = document.querySelector(".npill.back.on"); if (!n) return null;
  const at = (s) => { const q = n.querySelector(s).getBoundingClientRect(); return { x: q.x, y: q.y, w: q.width, h: q.height, r: q.right, b: q.bottom }; }, r = n.getBoundingClientRect();
  return { x: r.x, y: r.y, r: r.right, b: r.bottom, w: r.width, h: r.height, rests: !n.getAnimations({ subtree: true }).length, more: at(".more").w > 0 && getComputedStyle(n.querySelector(".more")).opacity === "1", cross: at(".cl"), block: at(".blk"), go: at(".go"),
    text: [".main", ".more"].map((s) => n.querySelector(s).textContent).join(" "), label: n.querySelector(".go").getAttribute("aria-label"), names: n.querySelector(".go").title, blocks: n.querySelector(".blk").getAttribute("aria-label") };
})()`;

/** What the boards told the shell: how often each kind came. __deaf: the shell itself hears no release. */
const HEARD = `window.__heard = {}; addEventListener("message", (e) => { const k = e.data?.type ?? e.data?.__atelier; if (typeof k === "string") __heard[k] = (__heard[k] ?? 0) + 1; if (k === "release" && window.__deaf) e.stopImmediatePropagation(); }, true);`;

/** The shell on that canvas in a Chrome of its own, with a clock the test turns, and what the tests do in it. */
async function real(t, canvas) {
  const s = await serve(t, canvas);
  const b = await browser(t), v = await b.open(s, { before: NATIVE + SOURCE + HEARD });
  const go = (body, by = "ann", h = {}) => { const r = { out: null }; r.done = s.post("/__agent/go", { canvas: s.id, ...body }, { "x-atelier-agent": by, "x-atelier-program": by, ...h }).then((x) => (r.out = x)); return r; };
  /** It goes, after the wait for your last movement. */
  const went = async (body, by) => {
    const w = go(body, by);
    for (; !w.out; await new Promise((q) => setTimeout(q, 40))) if (await v.ev("__atelierClock.waits(100)")) await tick(100);
    const r = w.out;
    assert.deepEqual([r.status, r.moved], [200, true], JSON.stringify(r));
    await still();
    return r;
  };
  const tick = (ms) => v.ev(`__tick(${ms})`), waits = () => until(() => v.ev("__atelierClock.waits(100)"), "it waits in the line");
  const cam = () => v.ev(`(() => { const m = new DOMMatrix(getComputedStyle(document.getElementById("layer")).transform); return { s: m.a, x: m.e, y: m.f }; })()`);
  const flying = () => v.ev(`document.getElementById("layer").getAnimations().length > 0`);
  const still = async () => { let was = ""; await until(async () => { const now = JSON.stringify([await cam(), await v.ev(`document.getElementById("layer").className`)]), same = now === was && !now.includes("moving"); was = now; return same && !(await flying()); }, "the view is still"); };
  const page = () => v.ev(`document.querySelector("#pages .page-cur").textContent`);
  const chosen = () => v.ev(`[...document.querySelectorAll(".lbl.sel")].map((n) => n.dataset.file.replace(".dc.html", "")).join()`);
  const back = () => v.ev(BACK), shows = (what, ok = () => true) => until(async () => { const p = await back(); return p?.rests && ok(p) && p; }, what, 2500), gone = (what) => until(async () => !(await back()), what, 2500);
  const near = (a, z, what, by = 1) => assert.ok(Math.abs(a.x - z.x) <= by && Math.abs(a.y - z.y) <= by && Math.abs(a.s / z.s - 1) < 0.002, `${what}: ${JSON.stringify([a, z])}`);
  const said = () => v.ev(`[...document.querySelectorAll("#pills [role=status]")].map((n) => n.textContent).filter(Boolean).join("|")`);
  const play = (how) => v.ev(`document.querySelector('.lbl[data-file="${M}"] .play').click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play ${how}").click()`);
  const wide = async (w, h = H) => { await v.size(w, h); await until(async () => (await v.ev("innerWidth")) === w, `${w} px`); await v.ev("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))"); };
  /** The first page, all of it in view, nothing selected, no pill, a still hand. */
  const clean = async () => {
    await wide(807);
    await v.mouse("mouseReleased", 400, 760, { button: "left" }).catch(() => {});
    await v.ev(`if (document.querySelector(".cpop")) document.activeElement?.blur()`);
    for (let i = 0; i < 8 && (await v.ev(`!!document.querySelector(".lbl.sel, .cpop, .lpanel:not([hidden]), .playfull") || !document.body.classList.contains("select")`)); i++) await v.key("Escape");
    if ((await page()) !== "Shop") { await v.ev(`document.querySelector("#pages").click(); [...document.querySelectorAll("#pages-list [role=option], #pages-list button")].find((n) => n.textContent.includes("Shop")).click()`); }
    await v.ev(`document.querySelector(".npill.back.on .cl")?.click(); document.getElementById("zoom").click(); document.activeElement.blur()`);
    await v.mouse("mouseMoved", 400, 700);
    await still(); await tick(6000);
    await v.ev(`document.querySelector(".npill.back.on .cl")?.click()`);
  };
  const each = (name, run) => t.test(name, { timeout: 45000 }, async (x) => { try { await run(x); } finally { await clean().catch(() => {}); } });
  await clean();
  return { s, v, go, went, tick, waits, cam, flying, still, page, chosen, back, shows, gone, near, said, play, wide, clean, each };
}

test("agents move the view in the real shell", { skip: noChrome, timeout: 240000 }, async (t) => {
  const { s, v, go, went, tick, waits, cam, flying, still, page, chosen, back, shows, gone, near, said, play, wide, clean, each } = await real(t, { pages: four.pages, boards: {
    [M]: { x: 0, y: 0, page: "shop", html: board({ body: '<button data-dc-tpl="2">Tap</button><img data-dc-tpl="3" id="pic" draggable="true" width="60" height="60" src="data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs="><div data-dc-tpl="4" style="height:3000px">Long</div>' }) },
    "Cart.dc.html": { x: 450, y: 0, page: "shop" }, "Far.dc.html": { x: 2200, y: 0, page: "shop" }, "Profile.dc.html": { x: 0, y: 0, page: "account", html: board({ body: '<div data-dc-tpl="2" style="height:800px">Profile</div>' }) } } });

  await each("it flies there, says who it was for three seconds, and Back takes you back", async () => {
    const had = await cam();
    await v.ev(`window.__flights = []; const real = Element.prototype.animate; Element.prototype.animate = function (k, o) { if (this.id === "layer") __flights.push(o); return real.call(this, k, o); }`);
    const r = await went({ board: "Far.dc.html" });
    assert.deepEqual([r.page, r.boardsInView, r.boardsOnPage], ["shop", 1, 3]);
    const at = await v.box('.board[data-file="Far.dc.html"]');
    assert.ok(at.x >= 0 && at.y >= 0 && at.r <= 807 && at.b <= H, "the whole board is in view");
    const p = await shows("it opens by itself", (q) => q.more);
    assert.deepEqual([p.text, p.label, p.x, p.y + p.h / 2, p.block.w], ["Back moved by ann", "Back to where you were. Moved by ann.", 10, H / 2, 0], "and Block stays away");
    assert.equal(await said(), "ann moved your view");
    const left = await v.ev("__atelierClock.left(3000)"); // the clock may have gone on a little since it opened
    assert.ok(left > 2700 && left <= 3000, `${left} ms`);
    await tick(left - 100); await v.ev("new Promise((r) => setTimeout(r, 200))"); // time to fade, if it were too early
    assert.ok((await back()).more, "for three seconds");
    await tick(200);
    const q = await shows("then it folds", (x) => !x.more && x.w < 120);
    assert.ok(q.w < 85, `to Back alone: ${q.w}`);
    await v.click(".npill.back .go");
    await gone("it goes with you");
    await still();
    near(await cam(), had, "you are back");
    assert.equal(await v.focused(), "view");
    assert.deepEqual(await v.ev("__flights"), [{ duration: 450, easing: "cubic-bezier(.77, 0, .175, 1)" }, { duration: 200, easing: "cubic-bezier(.2, .8, .2, 1)" }]);
  });

  await each("grabbed halfway it stops where it is: by wheel, by a press, by a pinch", async () => {
    for (const how of ["wheel", "press", "pinch"]) {
      const had = await cam(), r = go({ board: "Far.dc.html" });
      await until(flying, "it flies");
      const mid = await v.ev(`(() => { const l = document.getElementById("layer"), [a] = l.getAnimations(); a.pause(); a.currentTime = 225; const m = new DOMMatrix(getComputedStyle(l).transform); return { s: m.a, x: m.e, y: m.f }; })()`);
      assert.ok(Math.abs(mid.x - had.x) > 300, `it is on its way: ${JSON.stringify([had, mid])}`);
      if (how === "wheel") await v.wheel(400, 700, 0, 7);
      if (how === "press") { await v.mouse("mousePressed", 400, 745, { button: "left", clickCount: 1 }); await v.mouse("mouseReleased", 400, 745, { button: "left", clickCount: 1 }); }
      if (how === "pinch") await v.ev(`for (const type of ["gesturestart", "gesturechange"]) document.getElementById("view").dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { scale: 1, clientX: 400, clientY: 400 }))`);
      const out = await r.done;
      assert.match(out.note ?? JSON.stringify(out), /took hold/, how);
      await still();
      near(await cam(), { ...mid, y: mid.y - (how === "wheel" ? 7 : 0) }, `${how}: it is where it was then`);
      await shows("the way back is still there");
      await clean();
      near(await cam(), had, "as before", 2);
    }
  });

  await each("a canvas that is hidden during a move: it is there at once, and the agent has its answer", async () => {
    const r = go({ board: "Far.dc.html" });
    await until(flying, "it flies");
    await v.ev(`document.getElementById("layer").getAnimations()[0].pause()`); // as where no frame is drawn: by itself it never ends
    await v.ev(`Object.defineProperty(document, "hidden", { configurable: true, value: true }); document.dispatchEvent(new Event("visibilitychange"))`);
    try {
      assert.equal((await r.done).moved, true);
      const at = await v.box('.board[data-file="Far.dc.html"]');
      assert.ok(at.x >= 0 && at.r <= 807, JSON.stringify(at));
    } finally { await v.ev("delete document.hidden"); }
  });

  await each("a new width during a move: on to the same target, and Back finds the same middle", async () => {
    await v.wheel(400, 700, 37, 12); await still(); await tick(1100);
    const c = await cam(), middle = { x: (403.5 - c.x) / c.s, y: (418 - c.y) / c.s };
    const r = go({ board: "Far.dc.html" });
    await until(flying, "it flies");
    await v.ev(`document.getElementById("layer").getAnimations()[0].pause()`);
    await wide(368);
    assert.equal((await r.done).moved, true);
    await still();
    const at = await v.box('.board[data-file="Far.dc.html"]');
    assert.ok(at.x >= 20 && at.r <= 348 && Math.abs(at.x + at.r - 368) < 2, `in the middle of the new width: ${JSON.stringify(at)}`);
    await v.click(".npill.back .go"); await still();
    const n = await cam();
    assert.ok(Math.abs((184 - n.x) / n.s - middle.x) < 1.5 && Math.abs((418 - n.y) / n.s - middle.y) < 1.5 && Math.abs(n.s - c.s) < 0.001, JSON.stringify([c, n]));
  });

  await each("another page: no flight, the marks and the selection go, and Back brings page, place and selection", async () => {
    await v.click(`.lbl[data-file="${M}"] .t`);
    await v.wheel(400, 700, 25, 0); await still(); await tick(1100);
    const had = await cam();
    assert.equal((await s.post("/__agent/marks", { canvas: s.id, marks: [{ shape: "box", board: M }] }, { "x-herdr-terminal": "t7" })).status, 200);
    await went({ zoom: 0.9 });
    const drawn = () => v.ev(`document.querySelectorAll(".amarks > *").length`);
    assert.ok(await drawn(), "the mark is there, and a move within the page leaves it");
    assert.equal(await chosen(), "Main", "and the selection");
    await went({ board: "Profile.dc.html" });
    assert.deepEqual([await page(), await chosen(), await drawn()], ["Account", "", 0]);
    await v.click(".npill.back .go");
    await until(async () => (await page()) === "Shop", "back on the page");
    await still();
    near(await cam(), had, "the first place, not the one in between");
    assert.equal(await chosen(), "Main");
    // Selected something since: Back to another page clears it.
    await went({ board: "Profile.dc.html" });
    await v.click('.lbl[data-file="Profile.dc.html"] .t');
    await shows("a click on what they showed keeps it");
    const at = await v.box('.board[data-file="Profile.dc.html"]');
    await v.ev(`document.querySelector('[data-more="comments"]').click()`);
    await v.mouse("mouseMoved", at.x + 60, at.y + 200);
    for (const type of ["mousePressed", "mouseReleased"]) await v.mouse(type, at.x + 60, at.y + 200, { button: "left", clickCount: 1 });
    await until(() => v.ev(`!!document.querySelector(".cpop")`), "a comment box");
    await shows("and so does a comment on it");
    await v.key("Escape"); await until(() => v.ev(`!document.querySelector(".cpop")`), "it closes");
    await v.click(".npill.back .go");
    await until(async () => (await page()) === "Shop", "back on the page");
    assert.equal(await chosen(), "");
    // Within the page: the new selection stays.
    await went({ board: "Far.dc.html" });
    await v.click('.lbl[data-file="Far.dc.html"] .t');
    await v.click(".npill.back .go"); await still();
    assert.equal(await chosen(), "Far");
  });

  await each("your pan, stroke and comment box hold it; after ten seconds it gives up with the reason", async () => {
    const waitsFor = async (what, hold, end, re) => {
      const from = await cam();
      await hold();
      const had = await cam(), r = go({ board: "Far.dc.html" });
      await waits();
      await tick(5000);
      assert.equal(r.out, null, `${what}: it waits`);
      near(await cam(), had, what, 0);
      await tick(5200);
      const out = await r.done;
      assert.equal(out.status, 409, what); assert.match(out.error, re);
      const next = go({ board: "Far.dc.html" });
      await waits();
      await end();
      await tick(1200);
      assert.equal((await next.done).moved, true, `${what}: over, so it goes`);
      await clean(); near(await cam(), from, "as before", 2);
    };
    await v.wheel(400, 700, 10, 0); await still();
    const r = go({ board: "Far.dc.html" });
    await waits();
    await tick(850);
    assert.equal(r.out, null, "within a second of the pan");
    await tick(300);
    assert.equal((await r.done).moved, true);
    await clean();
    await waitsFor("a drag held still", async () => { await v.mouse("mousePressed", 400, 745, { button: "left", clickCount: 1 }); await v.mouse("mouseMoved", 420, 750, { button: "left", buttons: 1 }); }, () => v.mouse("mouseReleased", 420, 750, { button: "left", clickCount: 1 }), /holds the canvas, and it waited 10 seconds/);
    const at = await v.box(`.board[data-file="${M}"]`);
    await waitsFor("a stroke", async () => { await v.key("r"); await v.mouse("mousePressed", at.x + 60, at.y + 160, { button: "left", clickCount: 1 }); await v.mouse("mouseMoved", at.x + 120, at.y + 220, { button: "left", buttons: 1 }); }, () => v.mouse("mouseReleased", at.x + 120, at.y + 220, { button: "left", clickCount: 1 }), /is drawing/);
    await waitsFor("a comment box", async () => { await v.ev(`document.querySelector('[data-more="comments"]').click()`); await v.mouse("mouseMoved", at.x + 60, at.y + 200); for (const type of ["mousePressed", "mouseReleased"]) await v.mouse(type, at.x + 60, at.y + 200, { button: "left", clickCount: 1 }); await until(() => v.box(".cpop"), "the box"); }, async () => { for (let i = 0; i < 4 && (await v.box(".cpop")); i++) await v.key("Escape"); }, /comment box open/);
  });

  /** That, while the board is played. held(what, act, after, steps, end): act holds an agent off until five seconds after
   *  after (null: after act), and steps in that many times. */
  const inPlay = (what, run) => each(what, async () => {
    await play("on canvas");
    await tick(100);
    const at = await v.box(`.board[data-file="${M}"]`), x = at.x + 100, y = at.y + 200, down = { button: "left", buttons: 1, clickCount: 1 };
    assert.equal((await went({ zoom: 0.6 })).moved, true, "Play by itself stops nobody");
    await v.click(".npill.back .go"); await still(); await tick(1100);
    const asked = () => v.ev(`__asked.filter((u) => u.includes("stepin")).length`);
    const heard = (kind) => v.ev(`__heard.${kind} ?? 0`);
    /** Does that, and waits until the board has told the shell: only then may the clock go on, however slow the page is. */
    const told = async (kind, what, act) => { const n = await heard(kind); await act(); await until(async () => (await heard(kind)) > n, `${what}: the shell hears of the ${kind}`); };
    const held = async (what, act, after, steps, end) => {
      const n = await asked();
      await v.inBoard(M, `window.__got = []; for (const e of ["pointerdown", "wheel", "dragstart", "pointerup"]) addEventListener(e, () => __got.push(e), true)`);
      await told(after ? "person" : "scroll", what, act);
      const r = go({ zoom: 0.61 });
      await waits();
      if (after) { await tick(8000); assert.equal(r.out, null, `${what}: a long hold is one press`); await told("release", what, after); }
      await tick(after ? 1900 : 4800); // the ten seconds are nearly over
      assert.equal(r.out, null, `${what}: five seconds have not passed`);
      if (after) { await tick(400); assert.match((await r.done).error, /using the board they play/); const next = go({ zoom: 0.61 }); await waits(); await tick(2900); assert.equal((await next.done).moved, true, what); }
      else { await tick(400); assert.equal((await r.done).moved, true, what); }
      assert.equal((await asked()) - n, steps, `${what}: stepping in`);
      await end?.(); await still();
      await v.click(".npill.back .go"); await still(); await tick(1100);
    };
    await run({ held, told, at, x, y, press: () => v.mouse("mousePressed", x, y, down), letGo: () => v.mouse("mouseReleased", x, y, { button: "left", clickCount: 1 }), down });
  });

  await inPlay("while you use the board you play it waits five seconds from when you let go; a pause it is none", async ({ held, told, at, x, y, press, letGo, down }) => {
    await held("a scroll", () => v.wheel(x, y, 0, 40), null, 0);
    await held("a press", press, letGo, 1);
    const again = () => told("__dc_booted", "it loads again", async () => {
      await v.inBoard(M, "void location.reload()").catch(() => {});
      // Not waited for: Chrome sometimes never answers when the page that had the press is gone. The shell lets go at the
      // latest when the board has started again.
      letGo().catch(() => {});
    });
    await held("a press on a board that loads again", press, again, 1);
    await v.ev("window.__deaf = true");
    await held("a press on a board that loads again, and its last word is lost", press, again, 1, () => v.ev("window.__deaf = false"));
    await tick(6000);
    // An agent's own scroll is none of yours.
    const step = await s.post("/__agent/play", { canvas: s.id, board: M, steps: [{ do: "scroll", id: `${M}#1:0`, dy: 200 }] }, { "x-herdr-terminal": "t7" });
    assert.equal(step.status, 200, JSON.stringify(step));
    assert.equal((await went({ zoom: 0.62 })).moved, true);
    await v.click(".npill.back .go"); await still(); await tick(1100);
    const pic = await v.inBoard(M, `(() => { scrollTo(0, 0); const r = document.getElementById("pic").getBoundingClientRect(); return [r.x + 20, r.y + 20]; })()`), k = (await cam()).s;
    await v.p("Input.setInterceptDrags", { enabled: true }); // a real drag keeps the mouse in a headless Chrome
    await held("a picture dragged", async () => { await v.mouse("mousePressed", at.x + pic[0] * k, at.y + pic[1] * k, down); }, async () => {
      for (const d of [6, 14, 30]) await v.mouse("mouseMoved", at.x + pic[0] * k + d, at.y + pic[1] * k + d, { button: "left", buttons: 1 });
      await until(() => v.inBoard(M, `__got.includes("dragstart")`), "a drag starts");
    }, 1, async () => {
      for (const type of ["dragEnter", "dragOver", "dragCancel"]) await v.p("Input.dispatchDragEvent", { type, x, y, data: { items: [], dragOperationsMask: 1 } });
      await v.mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
    });
    await v.p("Input.setInterceptDrags", { enabled: false });
    await v.p("Page.navigate", { url: "about:blank" }); await v.load(); // the drag it kept back leaves that board without a mouse
  });

  await inPlay("a press in it that ends without a word: another window has the keys, its page is gone, Play is over", async ({ held, told, press, letGo }) => {
    await held("a press, and then another window has the keys", press, () => v.ev(`document.getElementById("view").focus()`), 1, letGo);
    await held("a press, and its page is gone before its word comes", press, () => v.ev(`dispatchEvent(new MessageEvent("message", { data: { __atelier: "release" } }))`), 1, letGo);
    await held("a press on a board that goes to a page without a word for the shell", press, () => v.inBoard(M, `void (location.href = "about:blank")`).catch(() => {}), 1, async () => {
      letGo().catch(() => {}); // not waited for, as above
      await v.p("Page.navigate", { url: "about:blank" }); await v.load(); await play("on canvas"); await went({ zoom: 0.61 });
    });
    // Play ends in the middle of a press, and the board's word that it ended counts no more.
    await told("person", "the press", press);
    await told("release", "the press that ends after Play", async () => { await v.ev(`document.querySelector('[data-tool="select"]').click(); document.getElementById("view").focus()`); await letGo(); });
    await play("on canvas"); await tick(6000);
    assert.equal((await went({ zoom: 0.63 })).moved, true, "a press of the last Play holds nobody");
  });

  await each("full-screen Play refuses it at once, also a picture that would move the view; leaving puts your view back", async () => {
    const had = await cam();
    await play("full screen"); await still();
    const solo = await cam();
    const r = await go({ board: "Far.dc.html" }).done;
    assert.equal(r.status, 409); assert.match(r.error, /full screen/);
    const shot = await s.post("/__agent/shot", { canvas: s.id, view: true, fit: true }, { "x-atelier-agent": "ann" });
    assert.equal(shot.status, 409); assert.match(shot.error, /full screen/);
    near(await cam(), solo, "nothing moved", 0);
    await v.key("Escape"); await still();
    near(await cam(), had, "the view of before");
    assert.equal((await went({ board: "Far.dc.html" })).moved, true, "and then it can");
  });

  const shot = (body) => s.post("/__agent/shot", { canvas: s.id, view: true, ...body }, { "x-atelier-agent": "ann" });
  await each("an agent's picture waits for your pan, and a pan in the middle of one ends it: the view is yours", async () => {
    await v.ev("__shots.length = 0");
    await v.wheel(400, 700, 30, 0);
    const first = shot({ fit: true });
    await waits(); await still();
    const had = await cam();
    await tick(800);
    assert.equal(await v.ev("__shots.length"), 0, "it waits");
    near(await cam(), had, "and nothing moved", 0);
    await tick(300);
    await until(async () => (await cam()).s !== had.s, "then the view is the picture's");
    await tick(900);
    await first;
    assert.equal(await v.ev("__shots.length"), 1, "and the picture is taken");
    await still(); near(await cam(), had, "and the view is back");
    assert.equal(await back(), null);
    const second = shot({ area: { x: 2200, y: 0, w: 390, h: 844 } });
    await until(async () => Math.abs((await cam()).x - had.x) > 500, "the picture's view");
    await v.wheel(400, 700, 11, 5);
    const r = await second;
    assert.match(r.error, /took hold/);
    assert.equal(await v.ev("__shots.length"), 1, "no picture of a view that is yours again");
    await still(); near(await cam(), { ...had, x: had.x - 11, y: had.y - 5 }, "your place and your pan");
  });

  await each("a move waits while a board is filmed, and one of two agents after the other", async () => {
    const film = s.post("/__agent/cmd", { canvas: s.id, op: "frames", args: { board: M, ms: 1000, every: 200 }, timeoutMs: 8000 }, { "x-atelier-shell": "1" });
    await until(() => v.ev(`document.body.classList.contains("filming")`), "it films");
    const had = await cam(), one = go({ board: "Far.dc.html" }, "ann"), two = go({ board: "Cart.dc.html" }, "bo");
    await waits();
    await tick(1000);
    near(await cam(), had, "no move in the film", 0);
    assert.equal((await film).status, 200);
    for (let i = 0; i < 40 && !(one.out && two.out); i++) { await tick(100); await v.ev("new Promise((r) => setTimeout(r, 50))"); }
    assert.deepEqual([(await one.done).moved, (await two.done).moved], [true, true]);
    await still();
    const p = await shows("both are named");
    assert.match(p.blocks, /^Block (ann and bo|bo and ann): can't move your view again until you ask$/);
    await v.click(".npill.back .go"); await still();
    near(await cam(), had, "Back goes to before the first");
  });

  await each("Block: only while you point at the pill or are in it by key; the cross stays put; then they have to ask you", async () => {
    await went({ board: "Far.dc.html" });
    const by = await shows("it opens by itself", (p) => p.more);
    assert.equal(by.block.w, 0);
    await v.mouse("mouseMoved", by.go.x + 10, by.go.y + 10);
    const over = await until(async () => { const p = await back(); return p.block.w > 0 && p; }, "Block, pointed at");
    assert.deepEqual([over.cross.x, Math.round(over.block.x - over.cross.r)], [by.cross.x, 8], "8 px outside the cross, which stays");
    assert.equal(Math.round(over.cross.x - over.go.r), 8);
    const at = await cam();
    await v.click(".npill.back .blk");
    const says = (p) => p.more && p.text === "Back Blocked ann" && p.block.w === 0;
    await shows("the pill stays and says so, without the word Block", says);
    assert.equal(await said(), "Blocked ann");
    const no = await go({ board: M }).done;
    assert.equal(no.status, 423); assert.match(no.error, /Ask the person first/);
    assert.equal((await shot({ fit: true })).status, 423);
    assert.ok(says(await back()), "it asks again: the same words"); near(await cam(), at, "and nothing moves", 0);
    await tick(2900); assert.ok((await back()).more, "for three seconds");
    await tick(200);
    const small = await shows("then it folds to Back", (p) => !p.more && p.w < 85);
    await v.mouse("mouseMoved", small.x + 20, small.y + 14);
    assert.equal((await shows("pointed at", (p) => p.more)).block.w, 0, "there is nobody left to block");
    assert.equal((await go({ zoom: 0.5 }, "bo").done).moved, true, "another agent");
    const again = await shows("Block is back, for that one", (p) => p.block.w > 0 && p.text === "Back moved by bo");
    assert.equal(again.blocks, "Block bo: can't move your view again until you ask");
    await tick(1100);
    assert.equal((await go({ board: M, asked: true }).done).status, 200);
    await shows("and for one you asked again", (p) => p.blocks === "Block bo and ann: can't move your view again until you ask");
    await v.ev(`document.querySelector(".npill.back.on .cl").click()`);
  });

  await each("Block by key: the focus goes to Back; several are counted, with their names in the tooltip; Back still takes you back", async () => {
    const had = await cam();
    await went({ zoom: 0.6 }); await went({ board: "Far.dc.html" }, "bo");
    await v.ev(`for (const q of [".go", ".blk"]) document.querySelector(".npill.back " + q).focus({ focusVisible: true })`);
    await until(async () => (await back()).block.w > 0, "Block, by key");
    await v.key("Enter");
    const p = await shows("both are blocked", (q) => q.more && q.text === "Back Blocked 2 agents" && q.block.w === 0);
    assert.deepEqual([p.names, await said(), await v.focused()], ["Blocked ann and bo", "Blocked ann and bo", "go"]);
    assert.equal(await v.ev(`document.querySelector(".npill.back .go").matches(":focus-visible")`), true);
    await v.key("Tab"); assert.equal(await v.focused(), "cl", "then the cross");
    await v.ev(`document.querySelector(".npill.back .go").focus({ focusVisible: true })`);
    await v.key("Enter"); await gone("Back goes"); await still(); near(await cam(), had, "you are back");
    assert.equal((await go({ zoom: 0.5 }, "bo").done).status, 423, "and they stay blocked");
    for (const by of ["ann", "bo"]) await went({ zoom: by === "ann" ? 0.5 : 0.6, asked: true }, by);
    await v.ev(`for (const q of [".go", ".blk"]) document.querySelector(".npill.back " + q).focus({ focusVisible: true })`); await v.key("Enter");
    await shows("once more", (q) => q.text === "Back Blocked 2 agents");
    await v.key("Escape"); await gone("Esc closes it"); assert.equal(await v.focused(), "view");
    for (const by of ["ann", "bo"]) await went({ zoom: by === "ann" ? 0.5 : 0.6, asked: true }, by);
  });

  await each("Block that the server can't carry out: the pill never says it, and Block is there to press again", async () => {
    await v.ev(`window.__fetch = window.fetch; window.fetch = (url, o) => (String(url).includes("/__atelier/block") ? new Promise((ok, no) => { window.__fail = () => no(new TypeError("Failed to fetch")); }) : __fetch(url, o))`);
    try {
      await went({ board: "Far.dc.html" });
      const p = await shows("open", (q) => q.more);
      await v.mouse("mouseMoved", p.go.x + 10, p.go.y + 10); await until(async () => (await back()).block.w > 0, "Block");
      await v.click(".npill.back .blk"); await until(() => v.ev("!!window.__fail"), "it is asked");
      for (const when of ["no answer yet", "refused"]) {
        const q = await back();
        assert.deepEqual([q.text, q.block.w > 0, await said()], ["Back moved by ann", true, "ann moved your view"], when);
        await v.ev("__fail()"); await v.ev("new Promise((r) => setTimeout(r, 50))");
      }
    } finally { await v.ev("window.fetch = __fetch; delete window.__fail"); }
    await v.click(".npill.back .blk"); await shows("the next press does it", (q) => q.text === "Back Blocked ann");
    await tick(1100); await went({ zoom: 0.5, asked: true });
  });

  await each("an agent's comparison opens at once; its move waits for your hand, gives you Back, and leaves your selection", async () => {
    const ts = await version(s), compare = (by = "ann") => { const r = { out: null }; r.done = s.post("/__agent/version", { canvas: s.id, action: "compare", file: M, ts }, { "x-atelier-agent": by, "x-atelier-program": by }).then((x) => (r.out = x)); return r; };
    const open = () => v.ev(`!!document.querySelector(".vcompare")`), close = async () => { if (await open()) await v.ev(`document.querySelector(".vclose").click()`); };
    try {
      await v.click('.lbl[data-file="Cart.dc.html"] .t');
      // First that it moves, then that it does not.
      let had = await cam(), r = compare();
      await until(async () => { await tick(100); return r.out; }, "an answer");
      assert.deepEqual([r.out.status, r.out.shown, r.out.moved], [200, true, true], JSON.stringify(r.out));
      await still();
      assert.notDeepEqual(await cam(), had, "it moves");
      const b = await v.box(".vcompare");
      assert.ok(b.x >= 0 && b.r <= 807 && b.y >= 0 && b.b <= H, "the old version is in view");
      assert.equal(await chosen(), "Cart", "your selection stays");
      assert.match((await shows("you see who it was")).text, /moved by ann/);
      await v.click(".npill.back .go"); await still(); near(await cam(), had, "Back");
      await close();
      // In the middle of your pan.
      await v.wheel(400, 700, 30, 0); await still();
      had = await cam(); r = compare();
      await until(open, "it opens at once");
      await waits(); await tick(800);
      assert.equal(r.out, null, "the move waits"); near(await cam(), had, "the view is yours", 0);
      for (let i = 0; i < 12; i++) { await v.wheel(400, 700, i % 2 ? 1 : -1, 0); await tick(900); }
      await until(() => r.out, "it gives up");
      assert.deepEqual([r.out.status, r.out.shown, r.out.moved], [200, true, false], JSON.stringify(r.out)); assert.match(r.out.note, /moving the view.*10 seconds/);
      await still(); near(await cam(), had, "and never moved"); assert.ok(await open(), "the comparison stays"); assert.equal(await back(), null);
      await close(); await tick(1100);
      // Closed while its move waits: nothing to go to.
      await v.wheel(400, 700, 5, 0); r = compare(); await until(open, "open"); await waits(); await close(); had = await cam(); await tick(1200);
      await until(() => r.out, "an answer");
      assert.equal(r.out.moved, false); assert.match(r.out.note, /closed/); near(await cam(), had, "no move", 0);
      // Another page: turning it is part of the move.
      await v.ev(`document.querySelector("#pages").click(); [...document.querySelectorAll("#pages-list [role=option], #pages-list button")].find((n) => n.textContent.includes("Account")).click()`);
      await until(async () => (await page()) === "Account", "the other page"); await still();
      r = compare(); await waits(); await tick(800);
      assert.deepEqual([r.out, await page()], [null, "Account"], "your page stays while you just moved");
      await until(async () => { await tick(100); return r.out; }, "an answer");
      assert.deepEqual([r.out.moved, await page()], [true, "Shop"]); await until(open, "beside its board");
      await still(); const at = await v.box(".vcompare"); assert.ok(at.x >= 0 && at.r <= 807, "in view");
      await v.click(".npill.back .go"); await until(async () => (await page()) === "Account", "Back to your page");
    } finally { await close(); }
  });

  await each("a comparison you open yourself moves the view at once", async () => {
    await v.click(`.lbl[data-file="${M}"] .t`);
    await version(s);
    await v.wheel(400, 700, 20, 0); await still();
    const had = await cam();
    await v.ev(`document.querySelector('[data-more="versions"]').click()`);
    await v.click(".vpanel .vrow:not(.cp)");
    await until(() => v.ev(`!![...document.querySelectorAll(".vpanel button")].find((n) => /^Compare v/.test(n.textContent))`), "the Versions panel");
    await v.ev(`[...document.querySelectorAll(".vpanel button")].find((n) => /^Compare v/.test(n.textContent)).click()`);
    try {
      await until(() => v.box(".vcompare"), "it opens"); await still();
      assert.notDeepEqual(await cam(), had); assert.equal(await back(), null);
    } finally { await v.ev(`document.querySelector(".vclose")?.click(); if (document.querySelector(".vpanel:not([hidden])")) document.querySelector('[data-more="versions"]').click()`); }
  });

  await each("all of the small pill is Back, also where the cross comes when it opens; open, that gap is nobody's", async () => {
    const had = await cam(), press = async (x, y, held = 0) => { await v.mouse("mousePressed", x, y, { button: "left", clickCount: 1 }); await new Promise((q) => setTimeout(q, held)); await v.mouse("mouseReleased", x, y, { button: "left", clickCount: 1 }); };
    const small = () => shows("it folds", (p) => !p.more && p.w < 90);
    for (const held of [0, 250]) { // let go before it opens under the pointer, and after
      await went({ board: "Far.dc.html" }); await tick(3000);
      const p = await small();
      assert.ok(p.r - p.go.r > 5, "there is room beside the button");
      await press(p.r - 4, p.y + p.h / 2, held); await gone(`Back, held ${held} ms`); await still(); near(await cam(), had, "your view");
      await v.mouse("mouseMoved", 400, 700);
    }
    await went({ board: "Far.dc.html" });
    const there = await cam(), p = await shows("open", (q) => q.more);
    await press((p.go.r + p.cross.x) / 2, p.y + p.h / 2); await still();
    assert.ok(await back(), "between Back and the cross a press is neither"); near(await cam(), there, "and nothing moves");
  });

  await each("the cross and Esc only close it; an agent's back does nothing once you have moved; finding the way back clears it", async () => {
    for (const close of [() => v.click(".npill.back .cl"), async () => { await v.ev(`document.querySelector(".npill.back .go").focus({ focusVisible: true })`); await v.key("Escape"); }]) {
      await went({ board: "Far.dc.html" });
      await shows("it is there", (p) => p.more);
      const at = await cam();
      await close(); await gone("closed"); near(await cam(), at, "you stay", 0);
      await tick(1100); // that press holds an agent off for a second
      assert.equal((await go({ back: true }).done).moved, false, "and nothing is left to undo");
      await clean();
    }
    const had = await cam();
    await went({ board: "Far.dc.html" });
    assert.equal((await went({ back: true })).moved, true, "an agent's back, while you did nothing");
    near(await cam(), had, "your view"); await gone("the pill goes too");
    await went({ zoom: 0.4 });
    const p0 = await cam();
    await v.wheel(400, 700, 200, 0); await still(); await tick(1100);
    const r = await go({ back: true }).done;
    assert.deepEqual([r.status, r.moved], [200, false]); assert.match(r.note, /has moved the view since/);
    near(await cam(), { ...p0, x: p0.x - 200 }, "your view");
    await shows("your own Back still works");
    await v.click(".npill.back .go"); await still(); near(await cam(), had, "back");
    await went({ area: { x: 2000, y: 0, w: 807 / had.s, h: 200 }, zoom: had.s });
    const away = await cam();
    await v.wheel(400, 700, away.x - had.x - 60, away.y - had.y); await still();
    await gone("you found the way back yourself");
  });

  await each("never under 10 % zoom, also after a picture that was; reduced motion does not fly", async () => {
    s.add({ "Huge.dc.html": { x: 0, y: 2000, w: 30000, h: 30000, page: "shop" } });
    await until(() => v.ev(`!!document.querySelector('.board[data-file="Huge.dc.html"]')`), "a very big board");
    try {
      const had = await cam();
      const pic = shot({ fit: true });
      await until(async () => (await cam()).s < 0.09, "the picture is under it");
      const r = go({ whole: true });
      await tick(900); await pic;
      const out = await r.done;
      assert.deepEqual([out.moved, out.zoom], [true, 0.1]);
      assert.ok(out.boardsInView < out.boardsOnPage, "it says that not all of it fits");
      await still(); assert.ok(Math.abs((await cam()).s - 0.1) < 1e-6);
      await v.click(".npill.back .go"); await still(); near(await cam(), had, "Back is to your view, not the picture's");
      await v.p("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await v.ev("window.__flights = []; const r2 = Element.prototype.animate; Element.prototype.animate = function (...a) { __flights.push(this.id); return r2.apply(this, a); }");
      await went({ board: "Far.dc.html" });
      assert.deepEqual(await v.ev(`__flights.filter((x) => x === "layer")`), []);
    } finally { await v.p("Emulation.setEmulatedMedia", { features: [] }); s.remove("Huge.dc.html"); await until(() => v.ev(`!document.querySelector('.board[data-file="Huge.dc.html"]')`), "gone"); }
  });
});

const NEW = BACK.replace(".npill.back.on", ".npill.new.on").replace("block: at(\".blk\"), ", "").replace(/, blocks: .*? \};/, ", side: n.classList.contains(\"l\") ? \"l\" : \"r\" };");
test("Back and New together in the real shell", { skip: noChrome, timeout: 240000 }, async (t) => {
  const { s, v, go, went, tick, cam, still, page, back, shows, gone, near, said, wide, clean, each } = await real(t, { pages: four.pages, boards: {
    [M]: { x: 0, y: 0, page: "shop" }, "Cart.dc.html": { x: 450, y: 0, page: "shop" }, "Profile.dc.html": { x: 0, y: 0, page: "account" } } });
  const fresh = () => v.ev(NEW), both = (what, ok = () => true) => until(async () => { const b = await back(), n = await fresh(); return b?.rests && n?.rests && ok(b, n) && [b, n]; }, what, 2500);
  let came = 0;
  /** An agent moves the view a little, and a new board lands beyond that side. */
  const pair = async (side) => {
    s.add({ [`Out${++came}.dc.html`]: { x: side === "l" ? -9000 : 9000, y: 0, page: "shop" } });
    await until(fresh, "a new board's pill");
    await went({ zoom: (await cam()).s * 1.05 });
    return both(`both, the new board on ${side}`, (b, n) => n.side === side);
  };
  const alone = async () => { await v.ev(`document.querySelector(".npill.new.on .cl")?.click(); document.querySelector(".npill.back.on .cl")?.click()`); s.remove(`Out${came}.dc.html`); await until(async () => !(await fresh()) && !(await back()) && !(await v.box(`.board[data-file="Out${came}.dc.html"]`)), "none is left"); };
  const PANELS = [".lpanel", ".ipanel", ".tweaks"], cross = (a, b, by = 0) => a.x < b.r + by && b.x < a.r + by && a.y < b.b + by && b.y < a.b + by;
  const tall = (px) => v.ev(`for (const n of document.querySelectorAll(".lpanel, .ipanel")) n.style.height = "${px}"`);
  const layers = async () => { if (!(await v.ev(`!!document.querySelector(".lbl.sel")`))) await v.click(`.lbl[data-file="${M}"] .t`); await v.click("#tb-layers"); };

  for (const panel of [null, "Layers"]) for (const side of ["r", "l"]) await each(`both show at every width, open or not, and neither lies over the other: ${side === "l" ? "both left" : "one on each side"}${panel ? `, ${panel} open` : ""}`, async () => {
    const bad = [];
    if (panel) { await layers(); await until(() => v.box(".lpanel"), panel); await tall("560px"); }
    try {
      await pair(side);
      for (const w of [807, 660, 599, 368, 280]) {
        await wide(w);
        for (const open of [null, "back", "new"]) {
          const say = (x) => bad.push(`${w} px, ${open ?? "none"} open: ${x}`);
          await v.ev(open ? `document.querySelector(".npill.${open} .go").focus({ focusVisible: true })` : "document.activeElement.blur()");
          const got = await both("both rest", (b, n) => (open === "back" ? b.block.w > 40 : b.block.w === 0) && (open === "new") === n.cross.w > 20).catch(() => null);
          if (!got) { say(`not both: ${JSON.stringify([await back(), await fresh()])}`); continue; }
          const [b, n] = got;
          if (cross(b, n)) say(`one lies over the other: ${JSON.stringify([b, n])}`);
          for (const p of got) {
            if (p.x < 10 || p.r > w - 10 || p.y < 52 || p.b > H - 60) say(`outside: ${JSON.stringify(p)}`);
            for (const q of PANELS) { const at = await v.box(q); if (at && cross(p, at, 8)) say(`not 8 px clear of ${q}: ${JSON.stringify([p, at])}`); }
          }
          if (open === "back" && !(b.block.x >= b.cross.r + 8 && b.block.r <= b.r && b.cross.x >= b.go.r + 8)) say(`its buttons: ${JSON.stringify(b)}`);
          if (!panel && side === "r" && w >= 660 && b.y !== n.y) say("there is room beside each other, so both are halfway up");
          if ((side === "l" || w <= 368) && !panel && n.y - b.y !== 34) say(`Back is not right above New: ${b.y}, ${n.y}`);
        }
      }
    } finally { await v.ev("document.activeElement.blur()"); await wide(807); await tall(""); if (panel) await v.click("#tb-layers"); await alone(); }
    assert.deepEqual(bad, []);
  });

  await each("while Back says who was blocked, and after it, neither lies over the other or its cross", async () => {
    const bad = [];
    let n = 0;
    for (const w of [807, 368, 280]) for (const side of ["r", "l"]) {
      await wide(807); await pair(side); await went({ zoom: (await cam()).s * 1.05 }, `designer ${++n}`); await wide(w);
      await v.ev(`for (const q of [".go", ".blk"]) document.querySelector(".npill.back " + q).focus({ focusVisible: true })`); await until(async () => (await back())?.block.w > 40, "Block");
      await v.key("Enter");
      const look = async (what, ok) => { const got = await both(what, ok).catch(() => null); if (!got) return bad.push(`${w} px, ${side}, ${what}: ${JSON.stringify([await back(), await fresh()])}`);
        const [b, q] = got; if (cross(b, q) || b.x < 10 || b.r > w - 10 || q.x < 10 || q.r > w - 10) bad.push(`${w} px, ${side}, ${what}: ${JSON.stringify(got)}`); };
      await look("it says who", (b) => b.more && b.text === "Back Blocked 2 agents");
      await v.ev(`document.querySelector(".npill.new .go").focus({ focusVisible: true })`);
      await look("New is open too", (b, q) => b.more && q.cross.w > 20);
      await v.ev("document.activeElement.blur()"); await tick(3100);
      await look("folded", (b) => !b.more && b.block.w === 0);
      await go({ zoom: 0.5, asked: true }).done; await alone();
    }
    assert.deepEqual(bad, []);
  });

  await each("in a window so low that a panel leaves no row free, New waits and Back stays, over no button and no cross", async () => {
    await v.click(`.lbl[data-file="${M}"] .t`);
    const w = 368, h = 260;
    await v.size(w, h); await until(async () => (await v.ev("innerHeight")) === h, "a low window");
    try {
      await pair("r");
      await layers(); await tall("560px");
      const q = await until(() => v.box(".lpanel"), "Layers");
      assert.ok(q.y - 36 < 52 && q.b + 8 > h - 66 - 28 && q.w > w - 98, `the panel leaves no row: ${JSON.stringify(q)}`);
      await until(async () => !(await fresh()), "New waits");
      for (const open of [false, true]) {
        if (open) await v.ev(`document.querySelector(".npill.back .go").focus({ focusVisible: true })`);
        const p = await shows("Back stays", (x) => (x.block.w > 0) === open);
        const under = await v.ev(`[...document.querySelectorAll("button, input, select, [role=option], [role=treeitem]")].filter((n) => !n.closest("#pills, .board") && getComputedStyle(n).visibility !== "hidden").map((n) => [n, n.getBoundingClientRect()]).filter(([, r]) => r.width && r.x < ${p.r} && r.right > ${p.x} && r.y < ${p.b} && r.bottom > ${p.y}).map(([n]) => n.outerHTML.slice(0, 90))`);
        assert.deepEqual(under, [], `${w} × ${h}: it lies over a button`);
        assert.ok(p.x >= 0 && p.r <= w, "it is inside");
        for (const part of open ? ["go", "cl", "blk"] : ["go"]) { const b = await v.box(`.npill.back .${part}`); assert.ok(await v.ev(`!!document.elementFromPoint(${b.x + b.w / 2}, ${b.y + b.h / 2}).closest(".npill.back .${part}")`), `${part} can be pressed`); }
      }
      await v.ev("document.activeElement.blur()");
      await v.click("#tb-layers");
      await both("the new board was not forgotten");
    } finally { await tall(""); await alone(); }
  });

  await each("\"by designer\" where \"moved by designer\" has no room, and all of it again where it has", async () => {
    await went({ zoom: (await cam()).s * 1.05 }, "designer");
    const cut = () => v.ev(`(() => { const n = document.querySelector(".npill.back .more"); return n.scrollWidth > n.clientWidth; })()`);
    const at = async (w) => { await wide(w); await v.ev(`document.querySelector(".npill.back .go").focus({ focusVisible: true })`); const p = await shows(`open at ${w} px`, (x) => x.block.w > 0); return [p.text, await cut()]; };
    for (const [w, text] of [[807, "Back moved by designer"], [280, "Back by designer"], [368, "Back moved by designer"], [280, "Back by designer"], [807, "Back moved by designer"]]) assert.deepEqual(await at(w), [text, false], `${w} px`);
    assert.equal(await v.ev(`document.querySelector(".npill.back .go").getAttribute("aria-label")`), "Back to where you were. Moved by designer.");
    await v.ev("document.activeElement.blur()");
  });

  await each("a long name is cut at its end, and Block names each agent that moved you", async () => {
    const long = "An agent with a very long name that never fits in here";
    await went({ board: "Cart.dc.html" }, "bo");
    await went({ whole: true }, long);
    for (const w of [807, 280]) {
      await wide(w);
      await v.ev(`document.querySelector(".npill.back .go").focus({ focusVisible: true })`);
      const p = await shows("open", (x) => x.block.w > 0);
      assert.ok(p.r <= w - 10 && p.cross.w === 26 && p.block.r <= p.r, `${w} px: ${JSON.stringify(p)}`);
      assert.ok(await v.ev(`(() => { const n = document.querySelector(".npill.back .more"); return n.scrollWidth > n.clientWidth && getComputedStyle(n).textOverflow === "ellipsis"; })()`), "with dots at the end");
      assert.equal(p.blocks, `Block bo and ${long}: can't move your view again until you ask`);
      await v.ev("document.activeElement.blur()");
    }
    assert.equal(await said(), `${long} moved your view`, "a screen reader hears all of it");
  });

  await each("Tab goes from the canvas to Back, then to New, and Shift+Tab back to the canvas; each has its own words for a screen reader", async () => {
    await pair("l");
    assert.deepEqual(await v.ev(`[...document.querySelectorAll("#pills [role=status]")].map((n) => n.textContent)`), [`New board Out${came}`, "ann moved your view"]);
    // The canvas has the focus when a pill goes with it.
    await v.ev(`document.querySelector(".npill.back .cl").focus({ focusVisible: true })`);
    await v.key("Escape"); await gone("Esc closes Back"); assert.ok(await fresh(), "and only Back"); assert.equal(await v.focused(), "view");
    await went({ zoom: (await cam()).s * 1.05 }); await both("Back again");
    const at = () => v.ev(`(() => { const n = document.activeElement; return (n.closest(".npill")?.classList[1] ?? "") + " " + (n.id || n.classList[0]); })()`), tab = async (back) => { await v.key("Tab", back ? 8 : 0); return at(); };
    await v.ev(`document.getElementById("view").focus()`);
    const there = []; for (let i = 0; i < 5; i++) there.push(await tab());
    assert.deepEqual(there, ["back go", "back cl", "back blk", "new go", "new cl"]);
    // At a person's pace Back is folded again by now, and its cross and Block are still on the way back.
    await tick(3100); await until(async () => { const b = await back(); return b?.rests && !b.more && !b.cross.w && !b.block.w; }, "Back is folded");
    const again = []; for (let i = 0; i < 5; i++) again.push(await tab(true));
    assert.deepEqual(again, ["new go", "back blk", "back cl", "back go", " view"]);
    assert.ok(!(await tab()).includes("go"), "and then Tab goes on, not back into the pills"); // last: a busy board takes the focus of this Tab late
  });

  await each("neither is in a picture or a recording", async () => {
    await wide(1100); // the board stays whole on the screen
    await alone(); await pair("r"); // without the board on the left from the step before: with one on each side New keeps its side
    await v.ev("__shots.length = 0");
    const ref = () => crypto.randomUUID();
    for (const op of ["shot", "frames"]) assert.equal((await s.post("/__agent/cmd", { canvas: s.id, op, args: { board: M, ms: 1000, ref: ref() } })).error, undefined);
    for (const x of [{}, { chrome: false }, { fit: true }]) {
      const p = s.post("/__agent/shot", { canvas: s.id, view: true, ...x }, { "x-atelier-agent": "ann" }); let done = false; p.finally(() => { done = true; });
      while (!done) { await tick(100); await new Promise((r) => setTimeout(r, 20)); }
      assert.ok((await back()) && (await fresh()), "and then both show as before");
    }
    const shots = await v.ev("__shots");
    assert.ok(shots.length >= 6, `${shots.length} pictures`);
    assert.deepEqual(shots.filter((x) => x.pills), []);
  });

  await each("in any order, in the real shell: Back leads to the view you had, and your hand wins", async () => {
    const seed = Number(process.env.SEED) || Date.now() % 1e9, r = random(seed), log = [];
    console.log(`# random orders in the real shell: SEED=${seed}`);
    const now = async () => ({ page: await page(), ...(await cam()) }), same = (a, z, what) => { assert.equal(a.page, z.page, `${what}. SEED=${seed}: ${log.join(", ")}`); near(a, z, `${what}. SEED=${seed}: ${log.join(", ")}`, 2); };
    const until2 = async (done) => { for (let i = 0; i < 300 && !done(); i++) { await tick(100); await new Promise((q) => setTimeout(q, 10)); } assert.ok(done(), `it never ended. SEED=${seed}: ${log.join(", ")}`); };
    await alone(); await pair("l"); await v.ev(`document.querySelector(".npill.back .cl").click()`); await gone("only New, as it may be there too"); await tick(1100);
    let mine = await now(), backs = 0, moved = 0, kept = null, left = false; // kept: where Back goes; left: you moved on since
    const agent = async (w) => { const was = (await back()) && !left ? kept : mine; await until2(() => w.out); if (w.out.moved) { moved++; kept = was; left = false; } };
    const hand = async () => { mine = await now(); left = true; };
    for (let k = 0; k < 24; k++) {
      const what = k === 22 ? "last go" : k === 23 ? "back" : r.pick(["go", "go", "page", "picture", "pan", "grab", "agent back", "back", "turn page"]);
      log.push(what);
      if (what === "go") { const w = go(r.pick([{ board: "Cart.dc.html" }, { board: M }, { whole: true }, { zoom: r.pick([0.3, 0.5, 0.8]) }]), r.pick(["ann", "bo"])); await agent(w); }
      if (what === "last go") { const w = go({ zoom: 0.37 }); await agent(w); }
      if (what === "page") { const w = go({ page: r.pick(["shop", "account"]), whole: true }); await agent(w); }
      if (what === "picture") { let done = false; s.post("/__agent/shot", { canvas: s.id, view: true, fit: true }, { "x-atelier-agent": "ann" }).then(() => { done = true; }); await until2(() => done); }
      if (what === "agent back") { const w = go({ back: true }); await until2(() => w.out); }
      if (what === "pan") { await v.wheel(400, 700, r.pick([-90, 40, 160]), r.pick([-50, 0, 70])); await still(); await hand(); }
      if (what === "grab") {
        await tick(1100);
        const was = (await back()) && !left ? kept : mine, w = go({ zoom: r.pick([0.25, 0.6, 0.9]) }); await until(() => w.out || v.ev(`document.getElementById("layer").getAnimations().length > 0`), "it flies");
        await v.wheel(400, 700, 5, 5); await still(); await until2(() => w.out); if (w.out.moved) kept = was; await hand();
      }
      if (what === "turn page") { const was = await page(); await v.ev(`document.querySelector("#pages").click(); [...document.querySelectorAll("#pages-list [role=option], #pages-list button")].find((n) => n.textContent.includes("${r.pick(["Shop", "Account"])}")).click()`); await still(); if ((await page()) !== was) await hand(); }
      if (what === "back" && (await back())) { backs++; await shows("Back stands still, so the press is on it"); await v.click(".npill.back .go"); await gone("back"); await still(); mine = await now(); same(mine, kept, "Back goes to the view you had"); }
      await still();
      if (!(await back())) same(await now(), mine, "no Back, so this is your view");
    }
    assert.ok(moved && backs, `enough of each. SEED=${seed}: ${moved} moves, ${backs} times back`);
    console.log(`# ${log.join(", ")}; ${moved} moves, ${backs} times back`);
  });
});

// ---------- your hand in Atelier's own panels ----------
const TWO = "Second.dc.html", PROPS = { title: { editor: "text", default: "Hello" }, size: { editor: "range", min: 0, max: 100, default: 20 }, big: { editor: "boolean", default: false } };
/** A board whose source has what it shows, so the inspector can change it. */
const source = (name) => { const lines = (at) => Array.from({ length: 40 }, (_, i) => `<p${at(i + 3)}>Line ${i}</p>`).join("");
  return board({ name, props: PROPS, css: "x-dc{display:none}", body: `<button data-dc-tpl="2">Tap</button>${lines((n) => ` data-dc-tpl="${n}"`)}` })
    .replace(/(data-dc-tpl=\\?")(\d+)/g, (_, at, n) => at + (n - 1)) // in a source the first element is 0
    .replace("<x-dc></x-dc>", `<x-dc><div><button style="margin: 1px; color: #112233">Tap</button>${lines(() => "").replace("Line 39", "Line\n39")}</div></x-dc>`); };

test("your hand in Atelier's own panels, in the real shell", { skip: noChrome, timeout: 300000 }, async (t) => {
  const pages = [["shop", "Shop"], ["account", "Account"], ["c", "Cards"], ["d", "Deals"], ["e", "Extras"], ["f", "Forms"]].map(([id, name]) => ({ id, name })); // enough for the search
  const { s, v, go, went, tick, waits, cam, flying, still, page, clean, each } = await real(t, { pages, boards: {
    [M]: { x: 0, y: 0, page: "shop", html: source("Main") }, [TWO]: { x: 450, y: 0, page: "shop", html: source("Second") }, "Far.dc.html": { x: 2600, y: 0, page: "shop" },
    "Profile.dc.html": { x: 0, y: 0, page: "account" }, "Card.dc.html": { x: 0, y: 0, page: "c" }, "Deal.dc.html": { x: 0, y: 0, page: "d" }, "Extra.dc.html": { x: 0, y: 0, page: "e" }, "Form.dc.html": { x: 0, y: 0, page: "f" } } });
  const real1 = (ms) => v.ev(`new Promise((r) => setTimeout(r, ${ms}))`); // what the boards and atelierd answer has no clock of its own
  const TEXT = ".tweaks input[type=text]", RANGE = ".tweaks input[type=range]", FIELD = '.ipanel [aria-label="Margin"]';
  const value = (sel) => v.ev(`document.querySelector(${JSON.stringify(sel)})?.value ?? null`), has = (sel) => v.ev(`document.activeElement === document.querySelector(${JSON.stringify(sel)})`);
  const prop = (file, k) => v.inBoard(file, `__dcRegistry[__dcRootName()].propOverrides.${k} ?? null`);
  /** The page you are on goes, and the first one shows: nothing took the focus. Returns what puts it back. */
  const vanish = async () => {
    const file = path.join(s.dir, "canvas.json"), was = fs.readFileSync(file, "utf8"), n = (await v.ev("window.__pages = (window.__pages ?? 0) + 1"));
    fs.writeFileSync(file, was.replaceAll('"shop"', `"shop${n}"`));
    await until(() => v.ev(`!document.querySelector('.board[data-file="${M}"]')?.classList.contains("off") && !document.querySelector(".lbl.sel")`), "the page is another one"); await real1(300);
    return async () => { fs.writeFileSync(file, was); await real1(400); await until(async () => (await page()) === "Shop" && v.box(`.lbl[data-file="${M}"] .t`), "the page is back"); };
  };
  /** Another page, from the list. */
  const turn = (name) => v.ev(`document.querySelector("#pages").click(); [...document.querySelectorAll("#pages-list button, #pages-list [role=option]")].find((n) => n.textContent.includes("${name}")).click()`);
  const type = async (sel, text) => { await until(() => v.box(sel), `${sel} shows`); await v.ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.focus(); i.select?.(); })()`); for (const c of text) await v.key(c); };
  const tweak = async (file = M) => { await v.ev(`document.querySelector('.lbl[data-file="${file}"] .play').click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play on canvas").click()`); await v.ev(`if (document.querySelector(".tweaks").hidden) document.querySelector("#tb-tweaks").click()`); await until(() => v.box(TEXT), "Tweaks"); await real1(50); };
  const layers = async (file = M) => { await v.click(`.lbl[data-file="${file}"] .t`); if (!(await v.box(".lpanel"))) await v.click("#tb-layers"); await until(() => v.box(".lpanel .lrow"), "its layers"); };
  const inspect = async () => { await layers(); await v.ev(`[...document.querySelectorAll(".lpanel .lrow")].find((n) => n.querySelector(".tag").textContent === "button").click(); document.querySelector("#tb-inspector").click()`); await until(() => v.box(FIELD), "the inspector"); };
  const name = async () => { await v.click(`.lbl[data-file="${M}"] .t`); await v.ev(`document.querySelector('[data-more="versions"]').click()`); await until(() => v.ev(`[...document.querySelectorAll(".vpanel button")].some((n) => n.textContent === "Checkpoint")`), "Versions"); await v.ev(`[...document.querySelectorAll(".vpanel button")].find((n) => n.textContent === "Checkpoint").click()`); await until(() => has(".vname"), "a field for the name"); };
  const comment = async () => { const at = await v.box(`.board[data-file="${M}"]`); await v.ev(`document.querySelector('[data-more="comments"]').click()`); await v.mouse("mouseMoved", at.x + 60, at.y + 100); for (const e of ["mousePressed", "mouseReleased"]) await v.mouse(e, at.x + 60, at.y + 100, { button: "left", clickCount: 1 }); await until(() => has(".cpop input"), "a comment box"); };
  const shut = async () => { await v.ev(`document.activeElement?.blur()`); for (const q of [".vpanel", ".tweaks"]) await v.ev(`document.querySelector("${q}:not([hidden]) :is(.pclose, .x)")?.click()`); await v.ev(`document.querySelector("#pages-pop").hidden || document.querySelector("#pages").click()`); };
  const step = (what, run) => each(what, async () => { try { await run(); } finally { await shut().catch(() => {}); } });
  /** An agent goes to another page while you do that: it waits until ms after you ended, not sooner. */
  const holds = async (what, ms, end = null) => {
    const w = go({ board: "Profile.dc.html" }), was = await page();
    await waits();
    if (end) { await tick(6000); assert.deepEqual([w.out, await page()], [null, was], `${what}: a hold has no end`); await end(); }
    await tick(ms - 200);
    assert.deepEqual([w.out, await page()], [null, was], `${what}: ${ms} ms have not passed`);
    await tick(400);
    assert.equal((await w.done).moved, true, `${what}: then it goes`); assert.equal(await page(), "Account");
  };
  const down = { button: "left", buttons: 1, clickCount: 1 }, up = { button: "left", clickCount: 1 };

  await step("a press on a slider, in Play: until you let go and a second more", async () => {
    await tweak(); await tick(6000);
    const r = await v.box(RANGE);
    await v.mouse("mousePressed", r.x + 20, r.y + r.h / 2, down);
    await holds("the slider", 1000, async () => { await v.mouse("mouseMoved", r.x + 50, r.y + r.h / 2, down); await v.mouse("mouseReleased", r.x + 50, r.y + r.h / 2, up); });
    assert.ok((await until(() => prop(M, "size"), "the board has what you chose")) > 40);
  });

  await step("a row of Layers that is dragged: until it is dropped, or the drag ends without a word", async () => {
    await v.p("Input.setInterceptDrags", { enabled: true });
    try {
      for (const how of ["dropped", "never told"]) {
        await layers(); await tick(6000);
        const r = await v.box(".lpanel .lrow:nth-child(3)"), x = r.x + 90, y = r.y + r.h / 2;
        await v.ev(`window.__drag = []; for (const e of ["dragstart", "pointercancel", "dragend"]) addEventListener(e, () => __drag.push(e), true)`);
        await v.mouse("mouseMoved", x, y); await v.mouse("mousePressed", x, y, down);
        for (const d of [6, 14, 30]) await v.mouse("mouseMoved", x, y + d, { button: "left", buttons: 1 });
        await until(() => v.ev(`__drag.includes("dragstart")`), "a drag starts");
        await holds(`a row, ${how}`, 1000, async () => {
          if (how === "dropped") { for (const type of ["dragEnter", "dragOver", "dragCancel"]) await v.p("Input.dispatchDragEvent", { type, x, y, data: { items: [], dragOperationsMask: 1 } }); await v.mouse("mouseReleased", x, y, up); if (!(await v.ev(`__drag.includes("dragend")`))) await v.ev(`document.querySelector(".lrow").dispatchEvent(new DragEvent("dragend", { bubbles: true }))`); }
          else await v.ev(`dispatchEvent(new PointerEvent("pointermove", { buttons: 0 }))`);
        });
        await turn("Shop"); await clean();
      }
    } finally { await v.p("Input.setInterceptDrags", { enabled: false }); await v.p("Page.navigate", { url: "about:blank" }); await v.load(); } // the drag it kept back leaves the page without a mouse
  });

  await step("typing: five seconds after the last key; a scroll in a panel: one; the focus alone: nothing", async () => {
    await inspect(); await tick(6000);
    await v.ev(`document.querySelector(${JSON.stringify(FIELD)}).focus()`);
    assert.equal((await went({ zoom: 0.5 })).moved, true, "a field that has the focus holds nobody");
    assert.ok(await has(FIELD));
    await tick(1100);
    await v.key("ArrowLeft");
    await holds("a key", 5000);
    await turn("Shop"); await clean(); await layers(); await tick(6000);
    const r = await v.box(".llist");
    const top = () => v.ev(`document.querySelector(".llist").scrollTop`), at = await top();
    await v.wheel(r.x + 60, r.y + 100, 0, at ? -60 : 60);
    await until(async () => (await top()) !== at, "the panel scrolls");
    await holds("a scroll", 1000);
  });

  await step("you take hold of something in a panel while an agent moves the view: it stops where it is", async () => {
    await tweak(); await tick(6000);
    const r = await v.box(RANGE), w = go({ board: "Far.dc.html" });
    await until(flying, "it flies");
    await v.ev(`(() => { const [a] = document.getElementById("layer").getAnimations(); a.pause(); a.currentTime = 225; })()`);
    const mid = await cam();
    await v.mouse("mousePressed", r.x + 20, r.y + r.h / 2, down);
    assert.match((await w.done).note ?? "", /took hold/);
    await v.mouse("mouseReleased", r.x + 20, r.y + r.h / 2, up); await still();
    const now = await cam(); assert.ok(Math.abs(now.x - mid.x) < 1.5, JSON.stringify([mid, now]));
  });

  // Every field with text in it that isn't saved.
  const FIELDS = { "Tweaks": [tweak, TEXT], "the inspector": [inspect, FIELD], "a checkpoint's name": [name, ".vname"], "the search for a page": [() => v.ev(`document.querySelector("#pages").click()`), "#pages-filter"],
    "a label on a picture": [async () => { await v.click(`.lbl[data-file="${M}"] .t`); await v.key("s"); await until(() => v.box(".cap-stage canvas"), "the editor"); await v.key("t"); await v.click(".cap-stage canvas"); }, ".cap-label"], "a comment": [comment, ".cpop input"] };
  await step("text that isn't saved yet: the move waits, gives up after ten seconds with the reason, and the text stays", async () => {
    const bad = [];
    for (const [what, [open, sel]] of Object.entries(FIELDS)) {
      await open(); await until(() => has(sel), what, 1500).catch(() => {});
      await type(sel, "7px"); await tick(6000);
      const w = go({ board: "Profile.dc.html" }); await waits().catch(() => {});
      await tick(9000); if (w.out) bad.push(`${what}: it did not wait: ${JSON.stringify(w.out).slice(0, 160)}`);
      await tick(1200);
      const out = await w.done;
      if (!(out.status === 409 && /(typed something that isn't saved yet|has a comment box open), and it waited 10 seconds/.test(out.error))) bad.push(`${what}: ${JSON.stringify(out).slice(0, 200)}`);
      if ((await value(sel)) !== "7px" || !(await has(sel))) bad.push(`${what}: the text or the focus is gone: ${await value(sel)}`);
      await v.key("Escape"); await v.key("Escape"); await shut(); await clean();
    }
    assert.deepEqual(bad, []);
  });

  // ---------- and typed text is never lost, whatever happens under it: here nothing waits ----------
  await step("Tweaks: an agent changes the board you type for, and what you type stays; leaving the field saves it", async () => {
    await tweak(); await type(TEXT, "Mine");
    const set = await s.post("/__agent/props", { canvas: s.id, board: M, action: "set", values: { size: 77 } }, { "x-herdr-terminal": "t7" });
    assert.equal(set.status, 200, JSON.stringify(set));
    await until(async () => (await value(RANGE)) === "77", "the panel shows what the agent set");
    assert.deepEqual([await value(TEXT), await has(TEXT)], ["Mine", true]);
    await v.key("!"); assert.equal(await value(TEXT), "Mine!", "and you type on");
    await v.ev(`document.activeElement.blur()`);
    await until(async () => (await prop(M, "title")) === "Mine!", "the board has it");
  });

  await step("Tweaks: another board, another page, or no Play any more: what you typed goes to the board it was for", async () => {
    const ways = { "another board": () => tweak(TWO), "another page": () => turn("Account"), "no Play": () => v.ev(`document.querySelector('[data-tool="select"]').click()`), "its page goes": vanish, "Tweaks closed": () => v.ev(`document.querySelector("#tb-tweaks").click()`) };
    let n = 0;
    for (const [how, act] of Object.entries(ways)) {
      const text = `T${++n}`;
      await tweak(); await type(TEXT, text); const undo = await act(); await real1(200);
      if ((await page()) !== "Shop") await turn("Shop");
      await until(async () => (await prop(M, "title")) === text, `${how}: the board has it`);
      await undo?.();
      await until(() => v.box(`.lbl[data-file="${M}"] .t`), "the page"); await shut(); await clean();
    }
  });

  await step("Tweaks: a slider's value goes to its own board, also when another one plays a moment later", async () => {
    await v.click(`.lbl[data-file="${M}"] .t`); await tweak(); const was = await prop(TWO, "size");
    await v.ev(`(() => { const r = document.querySelector(${JSON.stringify(RANGE)}); r.value = 63; r.dispatchEvent(new Event("input", { bubbles: true })); [...document.querySelectorAll('.lbl[data-file="${TWO}"] .play')][0].click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play on canvas").click(); })()`);
    await until(async () => (await prop(M, "size")) === 63, "its board has it");
    assert.equal(await prop(TWO, "size"), was, "and the other one is as it was");
  });

  await step("the inspector: another element or another page saves what you typed, in the element it was for", async () => {
    const file = () => fs.readFileSync(path.join(s.dir, M), "utf8").split("x-dc>")[1];
    await inspect(); await type(FIELD, "9px");
    await turn("Account"); await until(() => file().includes("margin: 9px"), "the file has it");
    await turn("Shop"); await still(); await real1(400); await inspect(); await type(FIELD, "5px");
    await v.ev(`[...document.querySelectorAll(".lpanel .lrow")].find((n) => n.textContent.includes("Line 3")).click()`);
    await until(() => file().includes("margin: 5px"), "the file has it");
    assert.equal(file().match(/margin:/g).length, 1, "in that element alone");
    for (const [px, how, act] of [["6px", "its page goes", vanish], ["8px", "it is closed", () => v.ev(`document.querySelector("#tb-inspector").click()`)]]) {
      await shut(); await clean(); await inspect(); await type(FIELD, px);
      const undo = await act(); await until(() => file().includes(`margin: ${px}`), `${how}: the file has it`); await undo?.();
    }
  });

  await step("a comment and an answer: the page turns and comes back, and the text is still in the box", async () => {
    await comment(); await type(".cpop input", "Too big");
    await turn("Account"); await until(async () => (await page()) === "Account", "away"); await turn("Shop"); await until(() => v.box(".cpop"), "the box is back");
    assert.equal(await value(".cpop input"), "Too big");
    await v.ev(`document.querySelector(".cpop input").focus()`); await v.key("Enter"); await until(() => v.box(".cmsg"), "it is sent");
    assert.equal(await value(".cpop input"), "", "the answer's own field is empty");
    await type(".cpop input", "So"); await turn("Account"); await turn("Shop"); await until(() => v.box(".cpop"), "the thread is back");
    assert.equal(await value(".cpop input"), "So");
    await v.ev(`document.querySelector(".cpop input").focus()`); await v.key("Escape"); await still(); await v.click(".pin"); await until(() => v.box(".cpop"), "open again"); // still: the page that came back is in its place from the next frame
    assert.equal(await value(".cpop input"), "", "Esc drops it, as before");
    // The pins are drawn again while you press one, as when its board loads again: your press still counts.
    await v.key("Escape"); await until(async () => !(await v.box(".cpop")), "closed");
    const pin = await v.box(".pin"), x = pin.x + pin.w / 2, y = pin.y + pin.h / 2, answers = () => v.ev("__heard.res ?? 0");
    await v.mouse("mouseMoved", x, y); await v.mouse("mousePressed", x, y, down);
    const had = await answers();
    await v.ev(`(() => { const f = document.querySelector('.board[data-file="${M}"] iframe'); dispatchEvent(new MessageEvent("message", { data: { __atelier: "event", type: "__dc_booted" }, source: f.contentWindow, origin: new URL(f.src).origin })); })()`);
    await until(async () => (await answers()) >= had + 2, "the board's answers"); await real1(100);
    await v.mouse("mouseReleased", x, y, up); await until(() => v.box(".cpop"), "the press on the pin opens it");
    await v.key("Escape"); await v.ev(`document.querySelector(".cpop") && document.querySelector(".pin").click()`);
  });

  /** The server refuses what is posted there, until end(); hold: it answers only when let() says so. */
  const refuse = async (route, hold = false) => { await v.ev(`{ document.querySelectorAll(".ctoast").forEach((n) => n.remove()); const real = window.__real ??= fetch; const wait = ${hold} ? new Promise((r) => { window.__let = r; }) : null; window.fetch = async (u, o) => { if (o?.method !== "POST" || !String(u).endsWith("${route}")) return real(u, o); await wait; return Response.json({ error: "no room on the disk" }, { status: 500 }); }; }`); return { let: () => v.ev("__let()"), end: () => v.ev("void (window.fetch = window.__real ?? fetch)") }; };
  const toast = (re) => until(async () => re.test(await v.ev(`[...document.querySelectorAll(".ctoast")].map((n) => n.textContent).join("|")`)), `it says ${re}`);

  /** The focus sits in that field: an agent moves the view. And one is told what holds it. */
  const free = async (what, sel) => { assert.ok(await has(sel), `${what} has the focus`); await tick(6000); await went({ zoom: (await cam()).s * 0.9 }); };
  const held = async (what) => { await tick(6000); const w = go({ board: "Profile.dc.html" }); await waits(); await tick(9000); assert.equal(w.out, null, `${what}: it waits`); await tick(1200); const { status, error } = await w.done; assert.equal(status, 409, what); assert.match(error, /typed something that isn't saved yet/, what); };
  const focus = (sel) => v.ev(`document.querySelector(${JSON.stringify(sel)}).focus()`);

  await step("the inspector: a field that is saved holds nobody when you go back into it; what you type there since does", async () => {
    const PAD = '.ipanel [aria-label="Padding"]', FILL = '.ipanel [aria-label="Fill colour"]', LINES = '.ipanel [aria-label="Text"]', file = () => fs.readFileSync(path.join(s.dir, M), "utf8").split("x-dc>")[1];
    // The panel has read the element again, for its own save and for the file that changed.
    const read = () => v.ev(`__asked.filter((u) => u.includes("/element")).length`), quiet = async () => { for (let n = -1; n !== (n = await read());) await real1(700); };
    await inspect(); await type(PAD, "24"); await v.key("Tab"); // the next field has the focus: the panel is not drawn again
    await until(() => file().includes("padding: 24"), "the file has it"); await quiet();
    await focus(PAD); await free("Padding", PAD);
    // Its save is on its way, and you type on in it.
    await v.ev(`{ const real = window.__real ??= fetch, wait = new Promise((r) => { window.__let = r; }); window.fetch = async (u, o) => { if (o?.method === "POST" && String(u).endsWith("/edit")) await wait; return real(u, o); }; }`);
    try { await type(PAD, "30"); await v.key("Tab"); await type(PAD, "31"); await v.ev("__let()"); await until(() => file().includes("padding: 30"), "the first is saved"); } finally { await v.ev("void (window.fetch = window.__real)"); }
    await quiet(); assert.equal(await value(PAD), "31"); await held("Padding, typed in since"); assert.equal(await value(PAD), "31", "and it stays");
    await v.key("Escape"); assert.equal(await value(PAD), "30", "Esc gives what is saved");
    await v.ev(`{ const c = document.querySelector(${JSON.stringify(FILL)}); c.focus(); c.value = "#00ff00"; c.dispatchEvent(new Event("change", { bubbles: true })); document.querySelector(${JSON.stringify(FIELD)}).focus(); }`);
    await until(() => file().includes("#00FF00"), "the file has the colour"); await quiet();
    await focus(FILL); await free("the colour", FILL);
    // Another colour is refused, and you type one that is saved beside it.
    const no = await refuse("/edit"), COLOUR = '.ipanel [aria-label="Fill"]';
    await v.ev(`{ const c = document.querySelector(${JSON.stringify(FILL)}); c.focus(); c.value = "#0000ff"; c.dispatchEvent(new Event("change", { bubbles: true })); document.querySelector(${JSON.stringify(FIELD)}).focus(); }`);
    await until(() => v.ev(`/no room/.test(document.querySelector('.ipanel .inote[data-for="Fill"]').textContent)`), "it says why"); await no.end();
    await type(COLOUR, "red"); await v.key("Tab"); await until(() => /background[^;"]*: red/.test(file()), "the file has yours"); await quiet();
    await focus(FILL); await free("the colour, after one that was refused", FILL);
    // A field shows the text of two lines in the source as one: that is not something you typed.
    await v.ev(`[...document.querySelectorAll(".lpanel .lrow")].at(-1).click()`); await until(async () => /^Line ?39$/.test(await value(LINES)), "the last line's text");
    const was = file(); await focus(LINES); await free("two lines", LINES);
    await v.key("Enter"); await real1(300); assert.equal(file(), was, "and Enter saves nothing");
  });

  await step("Tweaks: the number box pressed right after its slider holds nobody; what you type there does", async () => {
    const BOX = ".tweaks input[type=number]";
    await tweak(); // before the board has answered the slider
    await v.ev(`(() => { const r = document.querySelector(${JSON.stringify(RANGE)}); r.value = 75; r.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector(${JSON.stringify(BOX)}).focus(); })()`);
    await until(async () => (await prop(M, "size")) === 75, "the board has it"); await real1(200);
    assert.equal(await value(BOX), "75"); await free("the number box", BOX);
    await type(BOX, "8"); await held("the number box, typed in"); assert.equal(await value(BOX), "8", "and it stays");
  });

  await step("a comment or an answer that can't be saved: it says why, and the text is in its box again", async () => {
    try {
      let no = await refuse("/comments");
      await comment(); await type(".cpop input", "Too small"); await v.key("Enter");
      await toast(/The comment was not saved: no room on the disk/);
      assert.deepEqual([await value(".cpop input"), await has(".cpop input")], ["Too small", true]);
      await no.end(); await v.key("Enter"); await until(() => v.box(".cmsg"), "and now it is sent");
      no = await refuse("/reply");
      await type(".cpop input", "Yes"); await v.key("Enter"); await toast(/The answer was not saved: no room on the disk/);
      assert.equal(await value(".cpop input"), "Yes");
      await no.end(); await v.key("Enter"); await until(async () => (await v.ev(`document.querySelectorAll(".cmsg").length`)) === 2, "the answer too");
      // You write another one by the time the refusal comes: yours stays, and the first comes back after it.
      const pick = async (y) => { const at = await v.box(`.board[data-file="${M}"]`); for (const e of ["mousePressed", "mouseReleased"]) await v.mouse(e, at.x + 40, at.y + y, { button: "left", clickCount: 1 }); await until(() => has(".cpop input"), "a comment box"); };
      await v.key("Escape"); no = await refuse("/comments", true);
      await pick(30); await type(".cpop input", "First"); await v.key("Enter"); assert.equal(await value(".cpop input"), "", "on its way"); await type(".cpop input", "one");
      await pick(60); await type(".cpop input", "Second"); await no.let(); await toast(/not saved/);
      assert.equal(await value(".cpop input"), "Second");
      await v.key("Escape"); assert.equal(await value(".cpop input"), "First one", "with what you typed after it");
      await v.key("Escape"); assert.equal(await v.box(".cpop"), null, "Esc drops it, as any other");
    } finally { await v.ev("void (window.fetch = window.__real ?? fetch)"); }
  });

  await step("the inspector: a change that is refused when you are elsewhere already: it says why, and the text is there when you come back", async () => {
    const file = () => fs.readFileSync(path.join(s.dir, M), "utf8"), note = () => v.ev(`document.querySelector('.ipanel .inote[data-for="Margin"]')?.textContent`);
    for (const [px, how, act] of [["11px", "another element", `[...document.querySelectorAll(".lpanel .lrow")].find((n) => n.textContent.includes("Line 3")).click()`], ["12px", "it is closed", `document.querySelector("#tb-inspector").click()`]]) {
      await shut(); await clean(); await inspect(); await type(FIELD, px);
      const saved = file(); await v.ev(`document.querySelectorAll(".ctoast").forEach((n) => n.remove())`);
      fs.appendFileSync(path.join(s.dir, M), "<!-- an agent -->"); await v.ev(act); // before the panel has read the file again
      await toast(new RegExp(`Margin.*${px}.*not saved.*changed`)); assert.ok(!file().includes(px), how);
      await real1(400); await shut(); await clean(); await inspect();
      assert.equal(await value(FIELD), px, how); assert.match(await note(), /Not saved for/);
      await v.ev(`document.querySelector(${JSON.stringify(FIELD)}).focus()`);
      if (how === "it is closed") { // Esc drops it: the field has what the file has
        await v.key("Escape"); assert.ok(saved.includes(`margin: ${await value(FIELD)}`), await value(FIELD)); assert.equal(await note(), ""); await real1(300); assert.ok(!file().includes(px)); continue;
      }
      await v.key("Enter"); await until(() => file().includes(`margin: ${px}`), `${how}: Enter saves it`); await until(async () => (await note()) === "", "and the reason goes");
    }
  });

  await step("a checkpoint's name: a file that changes, another board, another page, and it is still there", async () => {
    await name(); await type(".vname", "Before");
    fs.appendFileSync(path.join(s.dir, M), "<!-- 1 -->"); const asked = () => v.ev(`__asked.filter((u) => u.includes("versions")).length`), n = await asked();
    await until(async () => (await asked()) > n, "the panel reads the versions again"); await real1(150);
    assert.deepEqual([await value(".vname"), await has(".vname")], ["Before", true]);
    await v.key("2"); assert.equal(await value(".vname"), "Before2", "at the end of the word");
    await turn("Account"); await real1(200); assert.equal(await value(".vname"), "Before2");
    await v.ev(`document.querySelector(".vname").focus()`); await v.key("Enter");
    await until(() => v.ev(`document.querySelector(".vnote").textContent.includes("Before2")`), "it is saved");
  });

  await step("the search for a page: a page that turns under it leaves it open", async () => {
    await v.ev(`document.querySelector("#pages").click()`); await until(() => has("#pages-filter"), "the search"); await type("#pages-filter", "ea");
    const undo = await vanish();
    assert.deepEqual([await value("#pages-filter"), await v.ev(`document.querySelector("#pages-pop").hidden`)], ["ea", false]);
    await undo();
  });
});

// The release is lost by hand: a mouse button that goes down and is never let go, then each of the three things that
// tell the shell that it is over.
test("a press whose release is lost lets go of the canvas", { skip: noChrome, timeout: 240000 }, async (t) => {
  const { s, v, went, tick, cam, still, play, each } = await real(t, { pages: four.pages, boards: {
    [M]: { x: 0, y: 0, page: "shop" }, "Cart.dc.html": { x: 450, y: 0, page: "shop" } } });
  const left = { button: "left", buttons: 1 }, press = (x, y) => v.mouse("mousePressed", x, y, { ...left, clickCount: 1 });
  const move = (x, y, o = {}) => v.mouse("mouseMoved", x, y, o), up = (x, y, button = "left") => v.mouse("mouseReleased", x, y, { button, clickCount: 1 });
  const has = (sel) => v.ev(`!!document.querySelector(${JSON.stringify(sel)})`), blur = () => v.ev(`dispatchEvent(new FocusEvent("blur"))`);
  const filed = () => JSON.parse(fs.readFileSync(path.join(s.dir, "canvas.json"), "utf8")).boards[M];
  const board = () => v.ev(`(() => { const n = document.querySelector('.board[data-file="${M}"]'); return [n.style.left, n.style.top]; })()`);
  /** An agent's move goes through. */
  const goes = async () => { await tick(1100); await went({ zoom: (await cam()).s * 0.9 }); };

  await each("the mouse moves with no button down", async () => {
    for (const dragged of [false, true]) {
      await press(400, 745);
      if (dragged) await move(420, 750, left);
      await still();
      const had = await cam();
      await move(300, 600);
      await move(330, 640);
      assert.deepEqual([await cam(), await has("#view.panning")], [had, false], `dragged ${dragged}: the view does not follow`);
      await goes();
      await up(330, 640);
    }
  });

  await each("the window loses focus: a dragged board goes back, nothing is selected or saved", async () => {
    const had = await board(), file = filed(), at = await v.box(`.board[data-file="${M}"]`), x = at.x + 20, y = at.y + 20;
    await press(x, y);
    await move(x + 40, y + 30, left);
    assert.notDeepEqual(await board(), had, "the board is in hand");
    await blur();
    assert.deepEqual([await board(), await has(".board.held"), await has("#view.panning"), await has(".lbl.sel")], [had, false, false, false]);
    await move(x + 80, y + 60, left); // the mouse of the test still has the button down
    await up(x + 80, y + 60);
    assert.deepEqual([await board(), filed(), await has(".lbl.sel")], [had, file, false]);
    await goes();
  });

  await each("the played board reports a press or a release", async () => {
    await play("on canvas");
    await tick(100);
    const say = (data) => v.inBoard(M, `parent.postMessage(${JSON.stringify(data)}, "*")`);
    for (const reports of [[{ __atelier: "person", held: true }, { __atelier: "release" }], [{ __atelier: "release" }]]) {
      await press(400, 745);
      await move(420, 750, left);
      // No board's word: a message of the shell's own page, and the last one of a page that is gone.
      await v.ev(`postMessage({ __atelier: "release" }, "*"); dispatchEvent(new MessageEvent("message", { data: { __atelier: "release" } }))`);
      await still();
      assert.equal(await has("#view.panning"), true, "the drag goes on");
      for (const data of reports) await say(data);
      await until(async () => !(await has("#view.panning")), "the board's word ends the drag", 2000);
      await still();
      const had = await cam();
      await move(300, 600, left);
      assert.deepEqual(await cam(), had, "the view does not follow");
      await tick(5000);
      await goes(); // while the mouse has not moved over the shell without a button
      await up(300, 600);
    }
  });

  await each("a normal pan and board drag go on as before", async () => {
    for (const [button, buttons] of [["left", 1], ["middle", 4]]) {
      const had = await cam();
      await v.mouse("mousePressed", 400, 745, { button, buttons, clickCount: 1 });
      await move(420, 750, { button, buttons });
      await move(-60, 750, { button, buttons }); // out of the window
      await move(440, 750, { button, buttons }); // and back
      await up(440, 750, button);
      await still();
      assert.ok(Math.abs((await cam()).x - had.x - 40) < 1, `${button}: it panned: ${JSON.stringify([had, await cam()])}`);
    }
    const had = await board(), at = await v.box(`.board[data-file="${M}"]`), x = at.x + 20, y = at.y + 20;
    await press(x, y);
    await move(x + 40, y + 30, left);
    await v.key("Escape");
    await up(x + 40, y + 30);
    assert.deepEqual(await board(), had, "Esc: it goes back");
    const seen = await cam();
    await v.mouse("mousePressed", x, y, { button: "middle", buttons: 4, clickCount: 1 });
    await move(x + 40, y + 30, { button: "middle", buttons: 4 });
    await up(x + 40, y + 30, "middle");
    await still();
    assert.deepEqual(await board(), had, "the middle button pans, it moves no board");
    assert.notDeepEqual(await cam(), seen);
    const now = await v.box(`.board[data-file="${M}"]`), before = filed().x;
    await press(now.x + 20, now.y + 20);
    await move(now.x + 60, now.y + 20, left);
    await up(now.x + 60, now.y + 20);
    await until(() => filed().x > before, "a dropped board is saved");
  });
});

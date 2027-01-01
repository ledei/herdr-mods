// `herdr-panel size`: an agent sets the side panel's width, and the person's own width is never lost.
// The real panel-header runs in a small stand-in for Herdr (size/world.mjs).   node --test panel/test/size.test.mjs
// SEED=<n> repeats one random run.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { World, tree, ROOM, FILE, restoreClock } from "./size/world.mjs";
import { host } from "./host.mjs";
import { emptyOwners, trustedAsk, setAllow, take, takeBack, FILE_OWNER_OPS } from "../lib/owners.js";
import { runSize, runCli } from "../bin/herdr-panel.mjs";
import { room, plan } from "../lib/width.js";
Object.assign(process.env, { HERDR_APP_HOME: path.join(os.tmpdir(), "no-herdr-here"), HC_TERMINAL_ID: "" }); // never the Herdr this runs in
after(restoreClock);

const two = () => ({ a: tree(), b: tree({ panel: 368 }) });
const atelier = (chat = 420) => tree({ chat, active: "atelier" });

// ---- what it sets ----

test("size prints the drawn and the saved width; when the panel is hidden only the saved one", async () => {
  const w = new World();
  await w.go(200);
  const r = await w.size();
  assert.deepEqual([r.ok, r.shown, r.width, r.saved], [true, true, 500, 500]);
  const h = await new World({ layouts: { a: tree({ hidden: true }) } }).size();
  assert.deepEqual([h.ok, h.shown, h.width, h.saved], [true, false, undefined, 500]);
});

test("a number, phone and half; both limits hold and a width that was cut says so", async () => {
  const w = new World();
  for (const [ask, want] of [[900, 900], ["phone", 390], ["half", ROOM / 2], [100, 280], [5000, ROOM - 360]]) {
    const r = await w.size(ask);
    assert.deepEqual([ask, r.ok, r.width, w.drawn], [ask, true, want, want]);
    assert.equal(Boolean(r.note), ask === 100 || ask === 5000, `${ask}: ${r.note}`);
  }
});

test("with Atelier shown the chat's width changes and Atelier takes the rest", async () => {
  const w = new World({ layouts: { a: atelier() } });
  const r = await w.size(700);
  assert.deepEqual([r.width, w.px("main"), w.px("panel"), w.drawn], [700, ROOM - 700, null, 700]);
  await w.size("back");
  assert.equal(w.px("main"), 420);
});

test("zoom: the window's pixels are not the panel's points", async () => {
  const w = new World({ zoom: 1.25, width: 2000 });
  assert.equal((await w.size("half")).width, ROOM / 2);
  assert.equal(w.px("panel"), ROOM / 2);
});

test("room: gaps, lines, padding, borders, hidden and unknown neighbours, and what a layout option sets", () => {
  assert.equal(room(tree(), 1600), ROOM);
  const t = tree(), body = t.children[1].children[0], panel = body.children[1];
  body.divider = { width: 6 };
  assert.equal(room(t, 1600), ROOM - 6);
  t.children[0].hidden = true; // the line beside it goes too
  assert.equal(room(t, 1600), ROOM - 6 + 200);
  body.children.push({ id: "rail", size: { px: 50 } });
  assert.equal(room(t, 1600), ROOM - 6 + 200 - 50 - 14);
  body.children.at(-1).size = { weight: 1 };
  assert.equal(room(t, 1600), null, "never a guess");
  assert.equal(room({ id: "root", children: [{ id: "main" }] }, 1600), null);
  const o = { ...tree(), options: { gaps: { default: "b", set: { b: { body: { gap: 40 } } } }, pin: { set: { on: { panel: { size: { px: 333 } } } } } } };
  assert.equal(plan(o, { gaps: "b", pin: false }, 1600, "half").px, (ROOM - 32) / 2);
  assert.match(plan(o, { gaps: "b", pin: true }, 1600, "half").no, /layout option/);
  assert.ok(panel);
});

// ---- when it is refused ----

test("refused, with the reason, and nothing moves: chat not open, panel hidden, no tab, no room, no terminal", async () => {
  const no = async (w, opts, why) => { const before = w.drawn, r = await w.size(900, opts); assert.equal(r.ok, false); assert.match(r.reason, why); assert.equal(w.drawn, before); assert.equal(host.runs.filter((x) => x[0] === "layout.resize").length, 0); assert.equal(host.files[FILE], undefined); };
  await no(new World(), { t: "t7" }, /chat open/);
  await no(new World({ layouts: { a: tree({ hidden: true }) } }), {}, /hidden/);
  await no(new World(), { t: "t8" }, /no tab of your own/);
  await no(new World({ width: 850 }), {}, /no room/i);
  for (const asked of [true]) { await no(new World(), { t: "t7", asked }, /chat open/); await no(new World({ layouts: { a: tree({ hidden: true }) } }), { asked }, /hidden/); }
});

test("in a quest: refused after Take back, with drives off, in a pause and without a map; back is not", async () => {
  const dev = { by: "t21", name: "dev", provider: "codex", role: "worker", quest: "gate" };
  const taken = takeBack(take(emptyOwners(), { ...dev, tabId: "prs", kind: "prs" }, 1).owners, "prs", 2).owners;
  const paused = { ...emptyOwners(), paused: { "browser:9": { kind: "browser", why: "person", at: 1, held: [{ by: "t21" }] } } };
  for (const [owners, why] of [[taken, /took .*back/i], [setAllow(emptyOwners(), "gate", false), /turned off/], [paused, /pause/i]]) {
    for (const asked of [false, true]) {
      const w = new World();
      assert.equal((await w.size(700, { t: "t21" })).ok, true);
      for (const h of w.headers) h.setOwners(owners);
      const r = await w.size(900, { t: "t21", asked });
      assert.equal(r.ok, false); assert.match(r.reason, why); assert.equal(w.drawn, 700);
      assert.equal((await w.size("back", { t: "t21" })).ok, true); assert.equal(w.drawn, 500);
    }
  }
});

test("outside a quest a drag is the stop: refused until --asked, also after a restart; the refusal does not name the flag", async () => {
  const w = new World();
  await w.size(900);
  w.drag(640);
  await w.go(2000);
  let r = await w.size(900);
  assert.equal(r.ok, false); assert.match(r.reason, /ask the person/i); assert.doesNotMatch(r.reason, /--/);
  w.restart();
  assert.equal((await w.size(900)).ok, false);
  assert.equal((await w.size(700, { t: "t6" })).ok, true, "an agent that had not changed it");
  await w.size("back");
  assert.equal(w.drawn, 640, "the dragged width is the person's own");
  assert.equal((await w.size(900, { asked: true })).ok, true);
  assert.equal((await w.size(800)).ok, true, "asked once lifts it");
  await w.size("back");
  assert.equal(w.drawn, 640);
});

test("an agent refused after a drag stays refused when its chat runs in a new terminal; one in a quest is not refused", async () => {
  const w = new World();
  await w.size(900);
  w.drag(640);
  await w.go(2000);
  host.terminals = host.terminals.map((t) => (t.address === "t5" ? { ...t, address: "t55" } : t));
  host.panes = host.panes.map((p) => (p.terminal === "t5" ? { ...p, terminal: "t55" } : p));
  assert.equal((await w.size(900, { t: "t55" })).ok, false);
  await w.size(900, { t: "t21" });
  w.drag(610);
  await w.go(2000);
  assert.equal((await w.size(900, { t: "t21" })).ok, true);
});

test("it waits while the person types, 10 seconds at most; back waits too", async () => {
  for (const what of [900, "back"]) {
    const w = new World();
    if (what === "back") await w.size(700);
    const before = w.drawn, ref = w.file_({ width: what, terminal: "t5" });
    for (let i = 0; i < 100; i++) { w.type(); await w.go(100); }
    assert.equal(w.drawn, before);
    await w.go(500);
    const r = w.answer(ref);
    assert.equal(r?.ok, false); assert.match(r.reason, /typing/);
    await w.go(15000);
    assert.equal(w.drawn, before, "a refused request does nothing later");
    const again = w.file_({ width: what, terminal: "t5" });
    w.type(); await w.go(1000); assert.equal(w.answer(again), null);
    await w.go(4000);
    assert.equal(w.answer(again)?.ok, true);
  }
});

test("a slow drag is one drag: its values can be 1.1 and 2.5 seconds apart, and nothing moves until 3 seconds after the last", async () => {
  for (const gap of [1100, 2500]) for (const what of [900, "back"]) {
    const w = new World(), asked = [];
    await w.size(700);
    await w.go(5000);
    for (const px of [690, 680, 670]) {
      w.drag(px); await w.go(gap - 100);
      asked.push(w.file_({ width: what, terminal: "t5", asked: true })); // late in the gap: the mouse still holds the edge
      await w.go(100);
      assert.equal(w.drawn, px, `${what}, ${gap} ms after a value`); assert.equal(w.answer(asked.at(-1)), null, "it waits");
    }
    const left = 3000 - gap; // since the last value
    await w.go(left - 100);
    assert.equal(w.drawn, 670); assert.equal(w.answer(asked[2]), null, "not yet");
    await w.go(1200);
    assert.equal(w.answer(asked[2])?.ok, true); assert.equal(w.drawn, what === "back" ? 670 : 900);
    if (what === 900) assert.match(w.answer(asked[0]).reason, /after you asked/); // two values came after it, the last one much later
    await w.size("back"); await w.go(1000); assert.equal(w.drawn, 670, "the width the person let go at is theirs");
  }
});

test("the start of a drag: the edge moves on the screen before layout() says so, and nothing moves under the hand", async () => {
  for (const chat of [null, 420]) for (const what of [900, "back"]) {
    const w = new World({ layouts: { a: chat ? atelier(chat) : tree() } }), own = w.drawn, id = chat ? "main" : "panel", sign = chat ? -1 : 1;
    await w.size(700); await w.go(5000);
    const was = w.px(id), runs = host.runs.length;
    w.hand(690); await w.go(100);
    const ref = w.file_({ width: what, terminal: "t5", asked: true });
    for (const px of [680, 670, 660, 650]) { await w.go(200); w.hand(px); }
    assert.equal(host.runs.length, runs, `${what}: nothing is sent`); assert.equal(w.answer(ref), null, "it waits");
    w.drag(was - sign * 50, id); // layout() says 650 now
    await w.go(8000);
    if (what === 900) assert.match(w.answer(ref).reason, /after you asked/); else assert.equal(w.answer(ref).ok, true);
    assert.equal(w.drawn, 650, "the width they let go at"); assert.notEqual(own, 650);
  }
});

test("the start of a drag right after the panel's code starts: a restart, a reload, another layout", async () => {
  for (const chat of [null, 420]) for (const start of ["restart", "show"]) for (const what of [900, "back"]) {
    const w = new World({ layouts: { a: chat ? atelier(chat) : tree() } });
    await w.size(700); await w.go(5000);
    w[start](w.shown);
    const ref = w.file_({ width: what, terminal: "t5", asked: true }), runs = host.runs.length;
    for (let i = 1; i <= 8; i++) { w.hand(700 - 5 * i); await w.tick(); }
    assert.equal(host.runs.length, runs, `${start}, ${what}: nothing is sent`); assert.equal(w.answer(ref), null, "it waits");
  }
});

test("back is sent in the very look that allows it, and never tried again under the hand", async () => {
  for (const chat of [null, 420]) for (const at of [50, 100, 150, 200, 250, 300]) for (const copies of [1, 2]) {
    const w = new World({ layouts: { a: chat ? atelier(chat) : tree() }, copies }), sent = () => host.runs.length;
    await w.size(700); await w.go(5000);
    const before = sent();
    w.file_({ width: "back" });
    for (let t = 0; t < at; t += 50) await w.tick();
    const was = sent();
    for (let i = 1; i <= 8; i++) { w.hand(700 - 5 * i); await w.tick(); }
    assert.equal(sent(), was, `the hand comes ${at} ms after the request (${was - before} sent before that)`);
  }
  const w = new World();
  await w.size(700); await w.go(5000);
  w.pinned = "panel"; w.file_({ width: "back" }); await w.go(500); // it is sent, and does not land
  const was = host.runs.length;
  for (let i = 1; i <= 15; i++) { w.hand(700 - 5 * i); await w.tick(200); }
  assert.equal(host.runs.length, was, "not again while the edge moves");
  w.pinned = null; w.hand(null); await w.go(6000);
  assert.equal(w.drawn, 500, "and it still comes back");
});

test("the screen and layout() differ for other reasons too: a request waits 3 seconds at most", async () => {
  const cases = {
    "a narrower window": (w) => { w.width = 1300; }, "a wider one": (w) => { w.width = 2000; }, zoom: () => { host.zoom = 1.2; },
    "a limit draws it wider than layout() says": (w) => { w.drag(64); }, "the window squeezes it": (w) => { w.hand(431); },
    "a panel opens": (w) => { find(w.tree, "panel").hidden = false; }, "another panel": (w) => { w.pick(w.px("main") === null ? "atelier" : "prs"); }, "another layout": (w) => { w.show("b"); },
  };
  const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
  for (const chat of [null, 420]) for (const [what, change] of Object.entries(cases)) for (const width of [500, "back"]) {
    const a = chat ? atelier(chat) : tree({ panel: 520 });
    if (what === "a panel opens") find(a, "panel").hidden = true;
    const w = new World({ layouts: { a, b: tree({ panel: 368 }) }, width: 1700, paint: 300 });
    await w.go(1000);
    change(w); await w.go(100);
    const r = await w.size(width, { asked: true });
    assert.equal(r?.ok, true, `${what}, chat ${chat}, ${width}: ${r?.reason}`);
    assert.ok(r.took <= 4500, `${what}, chat ${chat}, ${width}: ${r.took} ms`);
  }
});

test("an agent's own change is drawn late, and that is no drag: its next request and its back come right after", async () => {
  for (const chat of [null, 420]) {
    const w = new World({ layouts: { a: chat ? atelier(chat) : tree() }, paint: 900 }), own = w.drawn;
    await w.go(2000);
    for (const width of [700, 390, 640, "back"]) {
      const r = await w.size(width);
      assert.equal(r.ok, true); assert.ok(r.took < 1800, `${width}: ${r.took} ms`); assert.equal(w.drawn, width === "back" ? own : width);
    }
  }
});

test("an edge that keeps moving on the screen: a width is refused after 10 seconds, back is not", async () => {
  const w = new World();
  await w.size(700); await w.go(5000);
  const set = w.file_({ width: 900, terminal: "t5" }), back = w.file_({ width: "back", terminal: "t6" });
  for (let i = 0; i < 60; i++) { w.hand(600 + i); await w.go(200); if (i === 5) assert.equal(w.answer(back), null, "it waits a moment"); }
  assert.equal(w.answer(back).ok, true); assert.equal(w.px("panel"), 500);
  assert.equal(w.answer(set).ok, false); assert.match(w.answer(set).reason, /edge is moving on the person's screen.*left alone/);
});

test("back waits 10 seconds at most for a drag that goes on", async () => {
  const w = new World();
  await w.size(700); await w.go(5000);
  w.drag(699); await w.go(100);
  const ref = w.file_({ width: "back", terminal: "t5" });
  for (let i = 0; i < 6; i++) { await w.go(2000); w.drag(690 - i); }
  assert.equal(w.answer(ref)?.ok, false); assert.match(w.answer(ref).reason, /is dragging/); assert.equal(w.drawn, 685);
});

test("every check is made again right before the width changes", async () => {
  const changes = {
    typing: (w) => w.type(), chat: () => { host.spaces = [{ id: "s1", active: true, tabs: [{ id: "tab1", active: false }, { id: "tab2", active: true }] }]; },
    hidden: (w) => { w.tree.children[1].children[0].children[1].hidden = true; }, quest: (w) => w.headers[0].setOwners(setAllow(emptyOwners(), "gate", false)), drag: (w) => w.drag(620), hand: (w) => w.hand(620),
  };
  for (const [what, change] of Object.entries(changes)) {
    const w = new World();
    let go;
    w.hold = new Promise((r) => { go = r; });
    w.file_({ width: 900, terminal: "t21" });
    await w.go(200);
    assert.equal(host.runs.length, 0, "the person's width is not on disk yet");
    change(w); w.hold = null; go();
    await w.tick(10);
    assert.deepEqual(host.runs.filter((x) => x[0] === "layout.resize"), [], what);
  }
});

test("12. a layout option or a limit that stops it is said, and no record is kept", async () => {
  const w = new World();
  w.pinned = "panel";
  const r = await w.size(900);
  assert.equal(r.ok, false); assert.match(r.reason, /did not change/);
  assert.equal(w.drawn, 500);
  await w.go(70000);
  assert.deepEqual(w.file().owed, {});
  w.pinned = null; w.drag(640); await w.go(2000);
  assert.equal((await w.size(700)).ok, true, "it had changed nothing, so the drag was not a stop for it");
});

test("a request nobody can answer any more is dropped; a width that is there already changes nothing", async () => {
  const w = new World();
  const ref = w.file_({ width: 900, terminal: "t5", at: w.now - 60000 });
  await w.go(1000);
  assert.equal(w.drawn, 500); assert.notEqual(w.answer(ref)?.ok, true);
  assert.equal((await w.size(500)).ok, true);
  assert.equal(host.files[FILE], undefined);
});

// ---- the orders of events that could lose the person's width (section 6 of the map) ----

test("1. the person's width is on disk before the first change; if it cannot be written nothing changes", async () => {
  const w = new World();
  let go;
  w.hold = new Promise((r) => { go = r; });
  w.file_({ width: 900, terminal: "t5" });
  await w.go(1000);
  assert.equal(host.runs.length, 0);
  w.hold = null; go(); await w.tick(0);
  assert.equal(host.runs.length, 1); assert.equal(w.file().owed.a.panel.own, 500);
  w.restart(); // before the command landed
  await w.go(500);
  assert.equal(w.drawn, 500);
  const f = new World();
  f.fail = (x) => x === FILE;
  const r = await f.size(900);
  assert.equal(r.ok, false); assert.match(r.reason, /saved/); assert.equal(f.drawn, 500); assert.equal(host.runs.length, 0);
  f.fail = null; await f.go(3000); assert.equal(f.drawn, 500);
});

test("2. a second agent never saves the first one's width as the person's; two at once leave one of the two", async () => {
  const w = new World();
  await w.size(900); await w.size(700, { t: "t6" });
  await w.size("back", { t: "t6" });
  assert.equal(w.drawn, 500);
  const a = w.file_({ width: 900, terminal: "t5" }), b = w.file_({ width: 710, terminal: "t6" });
  await w.go(8000);
  assert.ok(w.answer(a).ok && w.answer(b).ok); assert.equal(w.drawn, 710);
  await w.size("back"); assert.equal(w.drawn, 500);
});

test("3. a drag less than a look before a request is the person's", async () => {
  const w = new World();
  await w.go(200);
  w.drag(640); w.file_({ width: 900, terminal: "t21" });
  await w.go(4000);
  assert.equal(w.drawn, 900);
  await w.size("back"); assert.equal(w.drawn, 640);
});

test("3b. a drag after the request, while it still waits, is the person's newer word", async () => {
  const w = new World(), ref = w.file_({ width: 900, terminal: "t21", asked: true });
  for (let i = 0; i < 8; i++) { w.type(); await w.go(250); }
  w.drag(640); await w.go(6000);
  assert.equal(w.drawn, 640); assert.match(w.answer(ref).reason, /after you asked/);
});

test("4. a drag while the command is on its way wins, also when the command lands after it", async () => {
  for (const [t, dragAt] of [["t5", 100], ["t21", 100], ["t21", 150]]) {
    const w = new World({ late: 300 });
    const ref = w.file_({ width: 900, terminal: t });
    for (let i = 0; i < 20 && !host.runs.length; i++) await w.tick();
    await w.go(dragAt); w.drag(640);
    await w.go(6000);
    assert.equal(w.drawn, 640); assert.equal(w.answer(ref).ok, false); assert.match(w.answer(ref).reason, /dragged/);
    await w.size("back"); assert.equal(w.drawn, 640);
  }
});

test("5. a drag, then a restart before anybody saw it", async () => {
  const w = new World();
  await w.size(900);
  w.drag(640); w.restart(); await w.go(500);
  await w.size("back"); assert.equal(w.drawn, 640);
});

test("6. a drag, then another layout or panel before anybody saw it", async () => {
  const w = new World({ layouts: two() });
  await w.size(900);
  w.drag(640); w.show("b"); await w.go(500);
  await w.size("back"); w.show("a"); await w.go(1000);
  assert.equal(w.drawn, 640);
});

test("7. another layout's own width overwrites the shared one: back there, then home again", async () => {
  const w = new World({ layouts: two() });
  await w.size(900);
  w.show("b"); await w.go(500);
  assert.equal(w.drawn, 368);
  const r = await w.size("back");
  assert.equal(r.ok, true); assert.equal(w.drawn, 368, "b never had the agent's");
  w.show("a"); await w.go(1000);
  assert.equal(w.drawn, 500); assert.equal(w.record().panel, 500);
});

test("8. an agent's width, then Atelier and a drag of the chat: the drag stays, and so does the panel's own width", async () => {
  const w = new World();
  await w.size(900);
  w.pick("atelier"); await w.go(500);
  w.drag(444); await w.go(500);
  await w.size("back");
  assert.equal(w.px("main"), 444);
  w.pick("prs"); await w.go(500);
  assert.equal(w.drawn, 500);
});

test("9. back while Atelier is shown, then the tab bar shows another panel at once", async () => {
  const w = new World();
  await w.size(900);
  w.pick("atelier"); await w.go(500);
  const ref = w.file_({ width: "back" }); await w.tick(); await w.tick();
  w.pick("prs"); await w.go(1000);
  assert.ok(w.answer(ref).ok); assert.equal(w.drawn, 500);
});

test("9b. back, and the person switches panel in the same moment", async () => {
  for (const wait of [0, 50, 100]) {
    const w = new World({ late: 200 });
    await w.size(900);
    w.file_({ width: "back" }); await w.tick(); if (wait) await w.go(wait);
    w.pick("atelier"); await w.go(1000); w.pick("prs"); await w.go(6000);
    assert.equal(w.drawn, 500);
  }
});

test("9c. the person's click on another panel is on its way with the agent's width when back runs", async () => {
  const w = new World({ late: 200 });
  await w.size(747);
  w.pick("atelier"); await w.go(1000);
  w.pick("prs"); await w.size("back"); await w.go(6000);
  assert.equal(w.drawn, 500); assert.equal(w.record().panel, 500);
  await w.size(900); await w.size("back"); await w.go(1000); assert.equal(w.drawn, 500);
});

test("10. several headers: one request has the effect of one, and an old one does not come back after back", async () => {
  const w = new World({ copies: 3 });
  await w.size(900);
  assert.equal(host.runs.filter((x) => x[0] === "layout.resize").length, 1);
  await w.size("back"); assert.equal(w.drawn, 500);
  await w.go(10000); assert.equal(w.drawn, 500);
  const saved = w.saved.length, shared = JSON.stringify(host.shared), runs = host.runs.length;
  await w.go(5000);
  assert.deepEqual([w.saved.length, JSON.stringify(host.shared), host.runs.length], [saved, shared, runs], "at rest nothing is written");
});

test("11. --asked after a drag: the dragged width is the person's own", async () => {
  const w = new World();
  await w.size(900); w.drag(640); await w.go(2000);
  await w.size(700, { asked: true }); assert.equal(w.drawn, 700);
  await w.size("back"); assert.equal(w.drawn, 640);
});

test("13. a missing or broken file never makes an agent's width the person's; a broken one is kept", async () => {
  for (const text of [undefined, "{ not json", "[]", JSON.stringify({ v: 1, owed: 3 })]) {
    const w = new World();
    await w.size(900);
    const put = () => { if (text === undefined) delete host.files[FILE]; else host.files[FILE] = text; };
    put(); w.restart(); await w.go(500);
    await w.size(700); await w.size("back");
    assert.equal(w.drawn, 500, String(text));
    if (text) assert.ok(Object.entries(host.files).some(([f, t]) => f !== FILE && f.startsWith("/h/data/panel/width") && t === text), "kept");
    // The shared store is gone as well: nobody knows whose width this is.
    const x = new World();
    await x.size(900);
    if (text === undefined) continue; // nothing at all is left: the same as a new install
    host.files[FILE] = text; x.restart({}); await x.go(500);
    const r = await x.size(700);
    assert.equal(r.ok, false); assert.match(r.reason, /ask the person to drag/i);
    assert.equal((await x.size("back")).ok, false); assert.equal(host.files[FILE], text);
    x.drag(640); await x.go(2000);
    assert.equal((await x.size(700, { t: "t6" })).ok, true); await x.size("back"); assert.equal(x.drawn, 640);
  }
});

// ---- layouts ----

test("an agent's width that was carried into a second layout is put back there, and switching is not a drag", async () => {
  const w = new World({ layouts: { a: tree(), b: tree({ chat: 400, active: "atelier" }) } });
  await w.size(900);
  w.show("b"); await w.go(500);
  w.pick("prs"); await w.go(500);
  assert.equal(w.drawn, 900, "it follows");
  assert.equal((await w.size(800)).ok, true, "a switch did not stop the agent");
  const r = await w.size("back");
  assert.equal(w.drawn, 500); assert.match(r.note, /next shown/);
  w.show("a"); await w.go(1000);
  assert.equal(w.drawn, 500);
});

test("a layout that already had, by the person's hand, the number the agent chose keeps it", async () => {
  const w = new World({ layouts: { a: tree(), b: tree({ panel: 900 }) }, shown: "b" });
  await w.go(200);
  w.show("a"); await w.size(900);
  w.show("b"); await w.go(1500);
  assert.equal(w.file().owed.b, undefined, "nothing of an agent's is noted for it");
  await w.size("back"); await w.go(1000);
  assert.equal(w.drawn, 900);
  w.show("a"); await w.go(1000); assert.equal(w.drawn, 500);
});

test("the person may drag to the very number an agent had: right after back, and slowly", async () => {
  for (const id of ["panel", "main"]) for (const wait of [0, 300, 3000]) {
    const w = new World({ layouts: { a: id === "panel" ? tree({ panel: 580 }) : atelier(420) } });
    await w.go(200);
    await w.size(id === "panel" ? 500 : 700);
    const theirs = w.px(id); // the agent's number
    await w.size("back"); await w.go(wait);
    for (const more of [68, 52, 36, 22, 8, 0]) { w.drag(theirs + more, id); await w.go(500); }
    await w.go(10000);
    assert.equal(w.px(id), theirs, `${id}, ${wait} ms after back`);
    await w.size("back"); await w.go(5000);
    assert.equal(w.px(id), theirs, "and back leaves it");
  }
});

test("back gives a width outside the limits back as it was, and works from a chat that is not open", async () => {
  const w = new World({ layouts: { a: tree({ panel: 64 }) } });
  await w.size(600);
  assert.equal((await w.size("back", { t: "t7" })).ok, true);
  assert.equal(w.px("panel"), 64);
  const r = await w.size("back");
  assert.equal(r.ok, true); assert.match(r.note, /nothing/i);
});

test("back works while the panel is hidden, and what the shared store lost in a crash does not bring the agent's back", async () => {
  const w = new World();
  await w.size(900);
  w.pick(null); await w.go(500);
  assert.equal((await w.size("back")).ok, true);
  w.pick("prs"); await w.go(500); assert.equal(w.drawn, 500);
  const c = new World();
  await c.size(900);
  c.pick("atelier"); await c.go(500);
  const old = c.snapshot();
  await c.size("back");
  c.restart(old); await c.go(500); c.pick("prs"); await c.go(500);
  assert.equal(c.drawn, 500);
});

// ---- any order (Warden's rule) ----

const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** Not claimed: a drag that ends while a command is on its way, when that lands on top of it before anybody could look (test 4
 *  has the ones that were seen). Herdr has no event for a drag, so nothing can know of it.
 *  Agents only ever ask for odd panel widths and the person only drags to even ones (the room is even, so an odd panel is an
 *  odd chat): an odd number is an agent's. `mine` is what the person has per layout and side: what they last chose there. */
async function anyOrder(seed) {
  const r = rng(seed), pickOne = (list) => list[Math.floor(r() * list.length)], log = [];
  const w = new World({ layouts: { a: tree(), b: tree({ panel: 368 }), c: tree({ chat: 400, active: "atelier" }) }, copies: 1 + Math.floor(r() * 2), late: pickOne([10, 60, 200]) });
  const agents = ["t5", "t6", "t21"];
  let last = null, askedAt = 0; // the person's last drag, while no agent has asked since (or in the half second before)
  const act = {
    ask: () => { const width = 281 + 2 * Math.floor(r() * 350), t = pickOne(agents); w.file_({ width, terminal: t, asked: r() < 0.5 }); last = null; askedAt = w.now; return `${t} ${width}`; },
    drag: () => { const px = 2 * (150 + Math.floor(r() * 250)); w.drag(px); last = w.now - askedAt < 700 || w.queue.length ? null : [w.shown, w.px("main") === null ? "panel" : "main", px]; return px; },
    hand: async () => { // a drag from its first moment: the screen moves, layout() says it 400 ms later
      const free = w.now - askedAt >= 700 && !w.queue.length, sent = host.runs.length;
      for (let i = 0; i < 4; i++) { w.hand(w.drawn + 3); await w.tick(100); }
      if (free) assert.equal(host.runs.length, sent, `seed ${seed}: a width was set under the hand\n${log.join("\n")}`);
      return act.drag();
    },
    panel: () => { const c = pickOne(["prs", "browser", "atelier", "atelier"]); w.pick(c); last = null; return c; },
    layout: () => { const l = pickOne(["a", "b", "c"]); w.queue = []; w.show(l); last = null; return l; },
    restart: () => { w.restart(); last = null; return ""; },
    back: () => { w.file_({ width: "back" }); return ""; },
    fail: () => { w.fail = r() < 0.5 ? (f) => f === FILE : null; return Boolean(w.fail); },
  };
  for (let i = 0; i < 25; i++) {
    const what = pickOne(["ask", "ask", "ask", "drag", "hand", "panel", "layout", "restart", "back", "fail"]);
    log.push(`${what} ${await act[what]()}`);
    await w.go(pickOne([0, 50, 100, 300, 1200, 5000]));
  }
  const say = (why) => `seed ${seed}: ${why}\n${log.join("\n")}`;
  w.fail = null;
  await w.go(16000);
  if (last && last[0] === w.shown) assert.equal(w.px(last[1]), last[2], say("the person's last drag was overwritten"));
  const r1 = await w.size("back");
  assert.ok(r1?.ok, say(`back: ${JSON.stringify(r1)}`));
  for (const l of ["a", "b", "c"]) {
    w.show(l); await w.go(6000);
    for (const p of ["prs", "atelier", "prs"]) {
      w.pick(p); await w.go(1000);
      for (const id of ["main", "panel"]) assert.ok(!((w.px(id) ?? 0) % 2), say(`${l}/${p}: ${id} ${w.px(id)} is an agent's`));
      for (const [k, v] of Object.entries(w.record())) assert.ok(!(v % 2), say(`the shared ${k} ${v} is an agent's`));
    }
  }
}

test("an agent's resize, a drag, a panel or layout switch, a restart and back, in any order, never lose the person's width", async () => {
  const seeds = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: Number(process.env.RUNS ?? 15) }, (_, i) => (realSeed + i) >>> 0);
  console.log(`seeds ${seeds[0]} to ${seeds.at(-1)}`);
  for (const s of seeds) await anyOrder(s);
});
const realSeed = Math.floor(Math.random() * 2 ** 31);

/** The same steps without the agents must end with the same widths. */
test("with agents that put it back, every layout ends as if no agent had been there", async () => {
  for (let k = 0; k < 8; k++) {
    const seed = process.env.SEED ? Number(process.env.SEED) : realSeed + k, ends = [];
    for (const agents of [false, true]) {
      const r = rng(seed), w = new World({ layouts: { a: tree(), b: tree({ panel: 368 }), c: tree({ chat: 400, active: "atelier" }) } });
      await w.go(500);
      for (let i = 0; i < 12; i++) {
        const x = r(), y = r(), z = r();
        if (agents && z < 0.7) { await w.size(281 + 2 * Math.floor(y * 350), { asked: true }); if (z < 0.2) await w.size("back"); }
        if (x < 0.35) w.drag(2 * (150 + Math.floor(y * 250)));
        else if (x < 0.65) w.pick(["prs", "atelier"][Math.floor(y * 2)]);
        else if (x < 0.85) w.show(["a", "b", "c"][Math.floor(y * 3)]);
        else w.restart();
        await w.go(1500);
      }
      if (agents) await w.size("back");
      const end = [];
      for (const l of ["a", "b", "c"]) { w.show(l); await w.go(2000); end.push([l, w.px("main"), w.px("panel")]); }
      ends.push(end);
    }
    assert.deepEqual(ends[1], ends[0], `seed ${seed}`);
  }
});

// ---- an agent's number is never the person's, whoever wrote it and wherever it shows ----

test("a click on a panel just as an agent's change goes out: two layouts, and one with two requests", async () => {
  for (const wait of [0, 50, 100, 150]) {
    const w = new World({ layouts: two() });
    await w.go(1000);
    w.file_({ width: 685, terminal: "t5" }); await w.go(wait); w.pick("atelier"); await w.go(2000);
    w.switchTo("b"); await w.go(1000); await w.size(725, { t: "t21" });
    w.switchTo("a"); await w.go(1500); w.pick("prs"); await w.go(1500);
    assert.deepEqual(w.file().barred, [], "nobody dragged");
    await w.size("back"); await w.go(3000);
    assert.ok([500, 368].includes(w.px("panel")), `${wait} ms: ${w.px("panel")}`);
    w.switchTo("b"); await w.go(3000); assert.equal(w.px("panel"), 368);
  }
  for (const wait of [50, 100, 150]) for (const again of [50, 100, 200]) {
    const w = new World({ layouts: { a: atelier(360) } });
    await w.go(1500);
    w.file_({ width: 811, terminal: "t5" }); await w.go(100); const ref = w.file_({ width: 549, terminal: "t5" }); await w.go(wait);
    w.pick("prs"); await w.go(again); w.pick("atelier"); await w.go(20000);
    assert.doesNotMatch(w.answer(ref)?.reason ?? "", /dragged/);
    assert.deepEqual(w.file().barred, []);
    await w.size("back"); await w.go(3000);
    assert.equal(w.px("main"), 360, `${wait}, ${again}`);
  }
});

test("a command that lands in the next layout: an agent's width, and the person's own on its way back, are not that layout's", async () => {
  for (const what of [901, "back"]) {
    const w = new World({ layouts: two(), late: 200 });
    await w.go(500);
    if (what === "back") await w.size(701);
    const n = host.runs.length;
    w.file_({ width: what, terminal: "t5" });
    for (let i = 0; i < 20 && host.runs.length === n; i++) await w.tick();
    w.queue.unshift({ at: w.now, name: "layout.switch", args: { name: "b" } }); // it was a moment earlier
    await w.go(6000);
    await w.size("back"); await w.go(1000);
    assert.equal(w.px("panel"), 368, `b, ${what}`);
    w.switchTo("a"); await w.go(6000);
    assert.equal(w.px("panel"), 500, `a, ${what}`); assert.deepEqual(w.file().barred, []);
  }
});

test("a drag while a back is on its way: the dragged width is the person's, also after another panel and one more back", async () => {
  for (const late of [60, 200, 1500]) for (const wait of [50, 150, 300, 1100, 2500]) {
    const w = new World({ late }), at = `command ${late} ms, drag ${wait} ms after back`;
    await w.size(900); await w.go(1000);
    w.file_({ width: "back" }); await w.go(wait); w.drag(640); await w.go(8000);
    assert.equal(w.drawn, 640, `${at}: the drag was undone`);
    w.pick("atelier"); await w.go(1000); w.pick("prs"); await w.go(8000); assert.equal(w.drawn, 640, `${at}, then Atelier and home`);
    await w.size("back"); await w.go(3000); assert.equal(w.drawn, 640, `${at}, then back again`);
  }
});

test("while back is on its way the shared record keeps the person's width: a click then brings that one", async () => {
  const w = new World({ late: 300 });
  await w.go(500); await w.size(901); await w.go(1000);
  assert.equal(w.record().panel, 901);
  const n = host.runs.length; w.file_({ width: "back" });
  for (let i = 0; i < 20 && host.runs.length === n; i++) await w.tick();
  assert.equal(w.px("panel"), 901, "sent, and not landed yet");
  for (let i = 0; i < 40; i++) { if (i) await w.tick(); assert.equal(w.record().panel, 500, "an agent's width came back into the shared record"); }
  assert.equal(w.px("panel"), 500);
});

test("a layout never looked at before that has an agent's old number: it gets the person's", async () => {
  const w = new World({ layouts: two() });
  await w.go(1000); w.pick("atelier"); await w.go(1000); await w.size(479);
  assert.equal(w.px("main"), 897);
  w.layouts.b = atelier(897); // a click there, before anybody looked, brought it from the shared record
  await w.size("back"); await w.go(60000);
  w.switchTo("b"); await w.go(6000);
  assert.equal(w.px("main"), 360);
});

test("a drag to the very number that the shared record has, right after a layout came: it stays", async () => {
  for (const wait of [0, 50, 100, 300, 1200]) {
    const w = new World({ layouts: { a: atelier(360), c: atelier(400) } });
    await w.go(1000); await w.size(701); await w.size("back"); await w.go(5000);
    w.show("c"); await w.go(wait); w.drag(360); await w.go(6000);
    assert.equal(w.px("main"), 360, `${wait} ms`);
    await w.size(901, { t: "t6" }); await w.size("back"); assert.equal(w.px("main"), 360, `${wait} ms, after back`);
  }
});

test("a drag to a width that another layout has, while an agent's shows or right after back: it stays", async () => {
  for (const after of ["agent", "back"]) {
    const w = new World({ layouts: { a: tree({ panel: 594 }), b: tree({ panel: 368 }) } });
    await w.go(1000); w.switchTo("b"); await w.go(3000);
    await w.size(901); if (after === "back") await w.size("back");
    w.drag(594); await w.go(6000);
    assert.equal(w.px("panel"), 594, after);
    await w.size("back"); await w.go(5000); assert.equal(w.px("panel"), 594, `${after}, then back`);
  }
});

/** No drag at all: agents ask for odd widths only. After back, a layout whose panel always had a width of its own has that very
 *  one. While Atelier is shown a panel has none: then it gets the app's one shared record, which another layout may have
 *  written, with or without agents, and a click or the panel's own upkeep that lands in the next layout brings it there too. That is still a width of
 *  the person's, never an agent's. */
async function noDrag(seed) {
  const refs = [], stopped = new Set(), r = rng(seed), pickOne = (list) => list[Math.floor(r() * list.length)], log = [];
  const w = new World({ layouts: two(), copies: 1 + Math.floor(r() * 2), late: pickOne([10, 60, 200]) }), quick = r() < 0.7;
  await w.go(1000);
  const gaps = quick ? [0, 20, 50, 100, 100, 600] : [0, 50, 100, 600, 1500, 5000, 12000];
  for (let i = 0; i < 24; i++) {
    const what = pickOne(["ask", "ask", "ask", "panel", "panel", "panel", "layout", "back", "hide", "reload"]), x = r(), y = r(), gap = pickOne(gaps), moving = w.queue.some((c) => c.name === "layout.switch");
    if (what === "ask") { refs.push(w.file_({ width: 281 + 2 * Math.floor(x * 350), terminal: y < 0.5 ? "t5" : "t6", asked: true })); }
    else if (what === "back") { refs.push(w.file_({ width: "back" })); }
    else if (what === "reload") w.start();
    else if (moving) { /* the person sees the layout change first */ }
    else if (what === "layout") w.switchTo(w.shown === "a" ? "b" : "a");
    else w.pick(what === "hide" ? null : x < 0.5 ? "prs" : "atelier");
    log.push(`${what} ${x.toFixed(3)} ${y.toFixed(3)} +${gap}`);
    for (let t = 0; t < gap; t += 20) { await w.tick(Math.min(20, gap - t)); for (const x of host.shared["panel.width"]?.barred ?? []) stopped.add(x.terminal); }
    log.push(`     ${w.shown}: chat ${w.px("main")} panel ${w.px("panel")} ${JSON.stringify(w.record())}`);
  }
  await w.go(20000);
  const b = await w.size("back"), ends = {}, had = { ...w.none };
  assert.equal(b?.ok, true, `seed ${seed}: back ${JSON.stringify(b)}`);
  for (const l of ["a", "b"]) {
    w.switchTo(l); await w.go(6000);
    for (const p of ["prs", "atelier", "prs"]) { w.pick(p); await w.go(1500); ends[`${l} ${p}`] = p === "prs" ? w.px("panel") : w.px("main"); }
  }
  for (const x of host.shared["panel.width"]?.barred ?? []) stopped.add(x.terminal);
  const told = refs.map((x) => JSON.stringify(w.answer(x) ?? "")).filter((x) => /dragg|null|undefined|NaN/.test(x));
  return { ends, had, log, barred: [...stopped, ...told] };
}

test("no drag at all, in any order and 0 to 100 ms apart: after back each layout has the person's own width, and nobody is stopped", async () => {
  const from = Number(process.env.FROM ?? 41000), n = Number(process.env.RUNS ?? 20), bad = [];
  for (let seed = from; seed < from + n; seed++) {
    const got = await noDrag(seed), theirs = { a: 500, b: 368 };
    const wrong = Object.entries(got.ends).filter(([k, v]) => (k.endsWith("prs") ? !(got.had[`${k[0]} panel`] ? Object.values(theirs) : [theirs[k[0]]]).includes(v) : v !== 360));
    if (wrong.length || got.barred.length) bad.push(`seed ${seed}: ${JSON.stringify(wrong)} stopped ${JSON.stringify(got.barred)}\n${process.env.SHOW ? got.log.join("\n") : ""}`);
  }
  assert.equal(bad.length, 0, `${bad.length} of ${n}\n${bad.slice(0, 3).join("\n")}`);
});

/** The same with drags of several values. Left out, as they are known limits: a drag while a command is on its way, and an
 *  edge held still for more than 3 seconds. */
test("with drags in between, 0 to 100 ms from the rest: a dragged width is the person's and stays it", async () => {
  const from = Number(process.env.FROM ?? 52000), n = Number(process.env.RUNS ?? 20), bad = [];
  for (let seed = from; seed < from + n; seed++) {
    const r = rng(seed), pickOne = (list) => list[Math.floor(r() * list.length)], log = [];
    const w = new World({ layouts: two(), copies: 1 + Math.floor(r() * 2), late: pickOne([10, 60]) });
    let theirs = {}; // layout: {id, px, away}: the last drag there. The app's one shared record may replace it only after a visit to another layout
    const check = (l) => { const t = theirs[l]; if (t && !(t.away && w.none[`${l} ${t.id}`]) && w.px(t.id) !== null && w.px(t.id) !== t.px) bad.push(`seed ${seed}: ${l} ${t.id} is ${w.px(t.id)}, dragged to ${t.px}\n${log.join("\n")}`); };
    await w.go(1000);
    for (let i = 0; i < 20; i++) {
      const what = pickOne(["ask", "ask", "ask", "panel", "panel", "layout", "back", "reload", "drag", "drag", "drag"]), x = r(), moving = w.queue.some((c) => c.name === "layout.switch");
      if (what === "ask") w.file_({ width: 281 + 2 * Math.floor(x * 350), terminal: r() < 0.5 ? "t5" : "t6", asked: true });
      else if (what === "back") w.file_({ width: "back" });
      else if (what === "reload") w.start();
      else if (moving) { /* the person sees the layout change first */ }
      else if (what === "layout") { w.switchTo(w.shown === "a" ? "b" : "a"); for (const t of Object.values(theirs)) t.away = true; }
      else if (what === "panel") { w.pick(x < 0.5 ? "prs" : "atelier"); }
      else {
        for (let k = 0; k < 20 && w.queue.length; k++) await w.tick(20);
        const id = w.px("main") === null ? "panel" : "main", to = 2 * (185 + Math.floor(x * 200));
        for (const more of [24, 16, 8, 0]) { w.hand(w.drawn + 2); await w.tick(100); if (w.queue.length) break; w.drag(to + more); await w.tick(300); }
        if (w.queue.length || w.px(id) !== to) { theirs = {}; log.push("(a command was on its way)"); } else { theirs[w.shown] = { id, px: to }; w.none[`${w.shown} ${id}`] = false; }
      }
      log.push(`${what} ${x.toFixed(3)} -> ${w.shown}: ${w.px("main")}/${w.px("panel")}`);
      await w.go(pickOne([0, 20, 50, 100, 100, 600, 1500]));
    }
    await w.go(20000);
    const b = await w.size("back");
    if (b?.ok !== true) bad.push(`seed ${seed}: back ${JSON.stringify(b)}`);
    if (theirs[w.shown] && !theirs[w.shown].away) for (const p of ["atelier", "prs"]) { w.pick(p); await w.go(1500); check(w.shown); }
    for (const l of ["a", "b"]) {
      w.switchTo(l); await w.go(6000); check(l);
      for (const p of ["prs", "atelier", "prs"]) { w.pick(p); await w.go(1500); for (const id of ["main", "panel"]) if ((w.px(id) ?? 0) % 2) bad.push(`seed ${seed}: ${l}/${p} ${id} ${w.px(id)} is an agent's\n${log.join("\n")}`); }
    }
  }
  assert.equal(bad.length, 0, `${bad.length} problems in ${n}\n${bad.slice(0, 2).join("\n")}`);
});

// ---- a file that is damaged or cannot be read ----

/** No answer holds null, undefined or NaN, and it says whether it is ok. */
const clean = (a, what) => { assert.ok(a && typeof a.ok === "boolean", `${what}: not answered`); assert.doesNotMatch(JSON.stringify(a), /null|undefined|NaN/, what); return a; };
const saved = { v: 1, n: 1e15, owed: { a: { panel: { want: "agent", agent: 900, own: 500, at: 1 } } }, rec: { panel: { agent: 900, own: 500 } }, seen: { a: { chat: null, panel: 500 } }, by: [{ terminal: "t5", chat: "c5" }], barred: [], done: [], on: "a", dragAt: 0, sizes: { panel: 900 } };
const entry = (more) => ({ owed: { a: { panel: { ...saved.owed.a.panel, ...more } } } });
const DAMAGED = [{ barred: [null] }, { barred: "t5" }, { by: [null] }, { by: [{}, 3] }, { by: { terminal: "t5" } }, entry({ ours: 5 }), entry({ ours: [null, "x", {}] }), entry({ at: "now", tries: null, sent: {} }), entry({ who: null, from: null, ref: 5 }), entry({ agent: "900" }), entry({ from: 500, at: 1e18, who: { terminal: "t5" } }),
  { seen: null }, { seen: { a: 5 } }, { seen: { a: { panel: "500" } } }, { rec: null }, { rec: { panel: 5 } }, { rec: { panel: { agent: 900 } } }, { done: null }, { done: [null, {}] }, { sizes: null }, { sizes: { panel: "wide", chat: null } }, { late: 7 }, { late: [null, { side: "panel" }] }, { book: [] }, { n: "x" }, { n: null }, { n: 1e300 }, { on: 5, dragAt: "x", dragOn: {} }, { dragAt: 1e18 }];

test("a damaged file: the wrong part is dropped, the person's width and the other parts are kept, and every look goes on", async () => {
  for (const patch of DAMAGED) for (const gone of [false, true]) {
    const what = `${JSON.stringify(patch)}${gone ? ", nothing shared" : ""}`, w = new World();
    await w.size(900);
    host.files[FILE] = JSON.stringify({ ...saved, ...patch });
    w.restart(gone ? {} : undefined); await w.go(1000);
    for (const h of w.headers) h.queue.push({ op: "allow", quest: "gate", allow: false, at: w.now }); // the person's Off switch in the Tabs view
    await w.go(1000);
    assert.equal(w.headers[0].owners.quests.gate?.allow, false, `${what}: the Off switch`);
    assert.equal(w.headers[0].widthBad, undefined, what);
    clean(await w.size(), what);
    assert.equal(clean(await w.size("back"), what).ok, true, what); assert.equal(w.drawn, 500, what);
    assert.equal(clean(await w.size(700), what).ok, true, what);
    w.drag(640); await w.go(4000);
    assert.equal(clean(await w.size(700), what).ok, false, `${what}: the drag is a stop`); assert.equal(w.drawn, 640, what);
  }
});

test("a file with anything in any place never stops a look, and never brings a side under its floor", async () => {
  const from = Number(process.env.FROM ?? 61000), n = Number(process.env.RUNS ?? 60);
  for (let seed = from; seed < from + n; seed++) {
    const r = rng(seed), junk = () => [null, 0, -5, 50, 1e18, "x", "", [], {}, [null], [[]], { panel: 5 }, { a: null }, true, 901][Math.floor(r() * 15)];
    const spoil = (v) => { if (r() < 0.12) return junk(); return v && typeof v === "object" ? (Array.isArray(v) ? v.map(spoil) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, spoil(x)]))) : v; };
    const text = JSON.stringify({ ...spoil({ ...saved, late: [{ side: "panel", px: 900, own: 500, at: 5 }], book: { panel: 500 }, owed: { ...saved.owed, b: { chat: { want: "own", own: 420, agent: 901, at: 1, put: 420, sent: 1, tries: 2, ours: [901, 420] } } } }), v: 1 });
    const w = new World({ layouts: { a: tree(), b: atelier() } });
    await w.size(900);
    host.files[FILE] = text; w.restart(r() < 0.7 ? {} : undefined); await w.go(1000);
    for (const width of [undefined, 700, "back"]) clean(await w.size(width, { t: "t6" }), `seed ${seed}: ${text}`);
    w.pick("atelier"); await w.go(1000); assert.ok(w.px("main") >= 360, `seed ${seed}: chat ${w.px("main")}, ${text}`);
    w.switchTo("b"); await w.go(3000); w.pick("prs"); await w.go(1000); assert.ok(w.px("panel") >= 280, `seed ${seed}: panel ${w.px("panel")}, ${text}`);
    w.drag(640); await w.go(4000);
    assert.equal(clean(await w.size(700, { t: "t21" }), `seed ${seed}`).ok, true, `seed ${seed}: ${text}`); await w.size("back"); assert.equal(w.drawn, 640, `seed ${seed}: ${text}`);
    assert.equal(w.headers[0].widthBad, undefined, `seed ${seed}: ${text}`);
  }
});

test("widths from a file written by hand: only numbers a side can have", async () => {
  const w = new World();
  await w.size(900); w.drag(640); await w.go(4000);
  host.files[FILE] = JSON.stringify({ ...saved, owed: {}, rec: {}, by: [], sizes: { panel: 1300, chat: 50 } });
  w.restart(); await w.go(1000);
  w.pick("atelier"); await w.go(1000);
  assert.ok(w.px("main") >= 360, `chat ${w.px("main")}`);
});

test("a file that cannot be read: every request is answered with the reason, and a drag heals it", async () => {
  const w = new World();
  await w.size(900); host.unreadable = new Set([FILE]); w.restart({}); await w.go(5000);
  try {
    assert.equal(clean(await w.size(), "size").width, 900);
    for (const ask of [700, "back"]) { const r = clean(await w.size(ask, { t: "t6" }), String(ask)); assert.equal(r.ok, false); assert.match(r.reason, /cannot be read.*drag the side panel's edge/); }
    assert.equal(w.drawn, 900);
    w.drag(640); await w.go(6000);
    assert.equal(clean(await w.size(700, { t: "t6" }), "after a drag").ok, true);
    assert.equal(w.file().owed.a.panel.own, 640, "on disk again");
    await w.size("back"); assert.equal(w.drawn, 640);
    for (const wait of [100, 1000]) { // dragged before the panel's code has given up reading
      const y = new World();
      await y.size(900); host.unreadable = new Set([FILE]); y.restart(); await y.go(wait); y.drag(640); await y.go(8000);
      assert.equal(y.drawn, 640); assert.equal(clean(await y.size("back"), "back").ok, true); assert.equal(y.drawn, 640, `dragged after ${wait} ms`);
    }
    // What is shared is still there: the person's width is known, so back works.
    const x = new World();
    await x.size(900); host.unreadable = new Set([FILE]); x.restart(); await x.go(5000);
    assert.equal(clean(await x.size("back"), "back").ok, true); assert.equal(x.drawn, 500);
  } finally { host.unreadable = null; }
});

test("the saved widths go back into the shared record at a start", async () => {
  const w = new World({ layouts: { a: tree({ panel: 640 }) } });
  await w.go(500); w.pick("atelier"); await w.go(1000); w.drag(420); await w.go(4000);
  await w.size(701); await w.size("back"); await w.go(5000);
  w.restart({}); await w.go(1000);
  w.pick("prs"); await w.go(1000);
  assert.equal(w.px("panel"), 640, "not the panel's first width");
});

test("a crash while Atelier is shown: the file still knows that the shared record's width is an agent's", async () => {
  const w = new World();
  await w.go(500); const old = w.snapshot();
  await w.size(900); w.pick("atelier"); await w.go(3000);
  w.restart(old); await w.go(3000); // the shared store had not written anything since before the agent
  const r = await w.size("back");
  assert.equal(r.ok, true); assert.doesNotMatch(r.note ?? "", /nothing to put back/);
  w.pick("prs"); await w.go(3000);
  assert.equal(w.drawn, 500, "the person's own width, from the file's record");
});

test("who a drag stopped is on disk: an agent whose request only waited stays refused when the shared state is lost", async () => {
  const w = new World();
  await w.go(500); w.type(); const ref = w.file_({ width: 900, terminal: "t5" });
  await w.go(1500); w.drag(640); await w.go(8000);
  assert.equal(w.answer(ref)?.ok, false);
  w.restart({}); await w.go(3000);
  const r = await w.size(900);
  assert.equal(r.ok, false, "let in without --asked after the shared state was lost"); assert.match(r.reason, /ask the person/i);
  assert.equal(w.drawn, 640);
});

// ---- a width that does not land ----

test("a width that cannot be put back: five tries, back promises nothing, others are not held up, and the person's width stays saved", async () => {
  const stuck = async () => {
    const w = new World({ layouts: two() });
    await w.size(900); w.pinned = "panel"; const n = host.runs.length, r = clean(await w.size("back"), "back");
    assert.equal(r.ok, true); assert.match(r.note, /did not change/); assert.match(r.note, /still saved/); assert.match(r.note, /back again/); assert.doesNotMatch(r.note, /comes back/);
    await w.go(60000);
    assert.equal(host.runs.slice(n).filter((x) => x[0] === "layout.resize").length, 5);
    assert.equal(w.file().owed.a.panel.own, 500);
    w.pinned = null; await w.go(5000); assert.equal(w.drawn, 900, "given up");
    return w;
  };
  let w = await stuck();
  assert.equal(clean(await w.size("back"), "a new back").ok, true); assert.equal(w.drawn, 500);
  w = await stuck(); // another agent's request is judged as any other
  assert.equal(clean(await w.size(700, { t: "t6" }), "a new request").ok, true); assert.equal(w.drawn, 700);
  await w.size("back"); assert.equal(w.drawn, 500);
  w = await stuck();
  w.switchTo("b"); await w.go(3000); w.switchTo("a"); await w.go(3000); assert.equal(w.drawn, 500, "a layout switch");
  w = await stuck();
  w.drag(640); await w.go(5000); await w.size(700, { t: "t6" }); await w.size("back"); assert.equal(w.drawn, 640, "a drag");
});

test("a second back that ends what the first one could not does not say that there was nothing to put back", async () => {
  const w = new World();
  await w.size(900); w.pinned = "panel"; const n = host.runs.length; w.file_({ width: "back" });
  for (let i = 0; i < 40 && host.runs.length === n; i++) await w.tick();
  for (let i = 0; i < 60; i++) { w.type(); await w.go(100); } // nothing is tried again while the person types: one of its five tries
  w.pinned = null;
  assert.equal(w.drawn, 900);
  const r = clean(await w.size("back"), "back");
  assert.equal(r.ok, true); assert.equal(w.drawn, 500); assert.equal(r.note, undefined);
  assert.match((await w.size("back")).note, /nothing to put back/);
});

// ---- the drag is the stop ----

test("a drag stops the agent whose request waits or is on its way too: not carried out, and the next one is refused", async () => {
  let w = new World();
  await w.go(500);
  let ref = w.file_({ width: 900, terminal: "t5" });
  for (let i = 0; i < 8; i++) { w.type(); await w.go(250); }
  w.drag(640); await w.go(6000);
  assert.equal(clean(w.answer(ref), "waiting").ok, false); assert.match(w.answer(ref).reason, /dragged/); assert.equal(w.drawn, 640);
  let r = await w.size(900);
  assert.equal(r.ok, false); assert.match(r.reason, /ask the person/i); assert.doesNotMatch(r.reason, /--/); assert.equal(w.drawn, 640);
  assert.equal((await w.size("back")).ok, true, "back is never refused");
  assert.equal((await w.size(900, { t: "t6" })).ok, true, "one that asked for nothing");
  await w.size("back"); assert.equal((await w.size(900, { asked: true })).ok, true);
  w = new World({ late: 300 });
  await w.go(500);
  ref = w.file_({ width: 900, terminal: "t5" });
  for (let i = 0; i < 20 && !host.runs.length; i++) await w.tick();
  assert.equal(host.runs.length, 1); w.drag(640); await w.go(8000);
  assert.equal(w.answer(ref).ok, false); assert.equal(w.drawn, 640);
  r = await w.size(900); assert.equal(r.ok, false); assert.equal(w.drawn, 640);
});

test("a drag stops every agent that changed the width since the last one, also with a back in between", async () => {
  const w = new World();
  await w.size(900); await w.size("back"); await w.go(5000); await w.size(800, { t: "t6" }); await w.size("back"); await w.go(5000);
  w.drag(640); await w.go(5000);
  for (const t of ["t5", "t6"]) { const r = await w.size(700, { t }); assert.equal(r.ok, false, t); assert.match(r.reason, /dragged/); }
  assert.equal(w.drawn, 640); assert.equal((await w.size("back")).ok, true);
  assert.equal((await w.size(700, { asked: true })).ok, true);
});

// ---- what it answers, and rules of the plan ----

test("the panel is hidden before the new width is drawn: the answer says so", async () => {
  for (const paint of [300, 900]) for (const at of [100, 200, 400]) {
    const w = new World({ paint });
    await w.go(2000);
    const ref = w.file_({ width: 900, terminal: "t5" });
    for (let i = 0; i < 20 && !host.runs.length; i++) await w.tick();
    await w.go(at); w.pick(null); await w.go(6000);
    const a = clean(w.answer(ref), `drawn ${paint} ms late, hidden after ${at}`);
    if (a.width === undefined) assert.match(a.note ?? a.reason, /hidden|changed at the same moment/);
  }
});

test("a pause on the shown tab stops an agent it does not name, in a quest and outside one; no map: only one in a quest is refused", async () => {
  const none = { ...emptyOwners(), tabs: null }, pause = { ...emptyOwners(), paused: { prs: { kind: "prs", why: "person", at: 1, held: [{ by: "t6" }] } } }, other = { ...emptyOwners(), paused: { "browser:9": { kind: "browser", why: "person", at: 1, held: [{ by: "t6" }] } } };
  for (const [owners, t, why] of [[pause, "t21", /pause/i], [pause, "t5", /pause/i], [other, "t21", null], [none, "t21", /ownership map/], [none, "t5", null]]) for (const asked of [false, true]) {
    const w = new World();
    await w.size(700, { t: "t6" });
    for (const h of w.headers) h.owners = owners;
    const r = clean(await w.size(900, { t, asked }), `${t} ${why}`);
    assert.equal(r.ok, !why, `${t} ${why}: ${r.reason}`); if (why) assert.match(r.reason, why);
    assert.equal(w.drawn, why ? 700 : 900);
    for (const h of w.headers) h.owners = owners;
    assert.equal((await w.size("back", { t })).ok, true); assert.equal(w.drawn, 500);
  }
});

test("a request filed before the panel's code started is not carried out", async () => {
  const w = new World();
  await w.go(500); w.headers = []; await w.go(200);
  const ref = w.file_({ width: 900, terminal: "t5" });
  await w.go(1000); w.restart(); await w.go(15000);
  assert.equal(w.drawn, 500); assert.equal(host.runs.length, 0); assert.notEqual(w.answer(ref)?.ok, true);
});

test("with Atelier shown the chat keeps 360 and the panel 280, also when the layout names no limits", async () => {
  for (const limits of [true, false]) {
    const w = new World({ layouts: { a: atelier() } });
    if (!limits) { delete w.tree.children[1].children[0].children[1].min; delete w.tree.children[1].children[0].children[1].max; }
    let r = await w.size(5000);
    assert.deepEqual([r.width, w.px("main")], [ROOM - 360, 360]); assert.match(r.note, /too wide/);
    r = await w.size(100);
    assert.deepEqual([r.width, w.px("main")], [280, ROOM - 280]); assert.match(r.note, /too narrow/);
    await w.size("back"); assert.equal(w.px("main"), 420);
  }
});

test("only the skill names --asked: the command's help and a refusal do not", async () => {
  assert.match(fs.readFileSync(new URL("../skill/herdr-panel/SKILL.md", import.meta.url), "utf8"), /--asked/);
  assert.doesNotMatch(runCli(["--help"]).out + runCli(["nope"]).err + (await runSize(["wide"], { HERDR_APP_HOME: "/nonexistent", HC_TERMINAL_ID: "t5" })).err, /asked/);
});

test("a request that was done is not carried out again after a restart, also when the clock was set back", async () => {
  const w = new World();
  w.file_({ width: 900, terminal: "t5" }); await w.go(3000);
  await w.size("back"); await w.go(5000);
  await w.tick(-600000); // the clock was set back, so both requests are newer than the panel's start
  const sent = host.runs.length;
  w.restart({}); await w.go(8000); // and what the shared record had not written yet is lost
  assert.equal(host.runs.length, sent, "no command is sent");
});

test("a second change waits while another agent's is on its way", async () => {
  const w = new World({ copies: 2, late: 1500 });
  w.file_({ width: 900, terminal: "t5" });
  for (let i = 0; i < 40 && !host.runs.length; i++) await w.tick();
  const sent = host.runs.length;
  assert.ok(sent, "the first is on its way");
  w.file_({ width: 700, terminal: "t21", asked: true });
  for (let i = 0; i < 4; i++) await w.tick();
  assert.equal(host.runs.length, sent);
});

test("a change waits while the panel has just changed the width itself", async () => {
  const w = new World({ late: 100 });
  await w.go(1000);
  const before = host.runs.length;
  w.tree.children[1].children[0].children[1].children[0].active = "atelier"; // shown, and its widths not set in the same step
  await w.tick();
  const own = host.runs.length;
  assert.ok(own > before, "the panel sends its own widths");
  w.file_({ width: 900, terminal: "t5" });
  await w.tick();
  assert.equal(host.runs.length, own, "nothing for the agent while they are on their way");
});

// ---- the request file and the command ----

test("the request: a list of its own, and only its known fields", () => {
  const ref = "0123456789abcdef";
  assert.deepEqual([...FILE_OWNER_OPS].sort(), ["release", "take"]);
  assert.deepEqual(trustedAsk({ op: "size", width: 900, asked: true, ref, terminal: "t5", at: 5, by: "t1", role: "coordinator", evil: 1 }, null), { op: "size", width: 900, asked: true, ref, terminal: "t5", at: 5, by: "t5", fromFile: true });
  for (const width of [0, -5, 1.5, 1e9, "900", "wide", {}, null]) assert.equal(trustedAsk({ op: "size", width, ref, terminal: "t5", at: 5 }, null), null, String(width));
  assert.equal(trustedAsk({ op: "size", width: 900, ref, at: 5 }, null), null, "a set needs a terminal");
  assert.ok(trustedAsk({ op: "size", width: "back", ref, at: 5 }, null)); assert.ok(trustedAsk({ op: "size", ref, at: 5 }, null));
  assert.equal(trustedAsk({ op: "size", ref: "../../x", at: 5 }, null), null);
  assert.equal("width" in trustedAsk({ op: "open", id: "browser", width: 900, asked: true, terminal: "t5" }, null), false);
});

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), "panel-size-"));
/** Answers the next request in `h` as panel-header would. */
function header(h, answers) {
  const seen = [], dir = path.join(h, "data", "panel");
  const t = setInterval(() => {
    for (const n of fs.existsSync(path.join(dir, "ask")) ? fs.readdirSync(path.join(dir, "ask")).filter((x) => /^\d.*json$/.test(x)) : []) {
      const req = JSON.parse(fs.readFileSync(path.join(dir, "ask", n), "utf8"));
      if (!seen.length) seen.push(req);
      fs.mkdirSync(path.join(dir, "size"), { recursive: true });
      const a = answers.length > 1 ? answers.shift() : answers[0];
      fs.writeFileSync(path.join(dir, "size", `${req.ref}.json`), JSON.stringify(a));
    }
  }, 5);
  return { seen, stop: () => clearInterval(t) };
}

test("herdr-panel size: the request it files, the answer it prints, a refusal as an error, and nothing left behind", async () => {
  restoreClock();
  const h = home(), env = { HERDR_APP_HOME: h, HC_TERMINAL_ID: "t5" };
  let f = header(h, [{ waiting: true }, { waiting: true }, { ok: true, shown: true, width: 390 }]);
  let r = await runSize(["phone"], env);
  f.stop();
  assert.equal(r.code, 0); assert.equal(JSON.parse(r.out).width, 390);
  const { at, ref, ...req } = f.seen[0];
  assert.deepEqual(req, { op: "size", width: "phone", terminal: "t5" }); assert.match(ref, /^[0-9a-f]{16}$/); assert.ok(at > 0);
  f = header(h, [{ ok: false, reason: "The side panel is hidden." }]);
  r = await runSize(["900", "--asked"], env);
  f.stop();
  assert.deepEqual([r.code, r.out, r.err, f.seen[0].width, f.seen[0].asked], [1, "", "The side panel is hidden.", 900, true]);
  for (const d of ["ask", "size"]) assert.deepEqual(fs.readdirSync(path.join(h, "data", "panel", d)), []);
});

test("herdr-panel size: what it does not understand, and a header that does not answer", async () => {
  const h = home(), env = { HERDR_APP_HOME: h, HC_TERMINAL_ID: "t5" };
  for (const a of [["wide"], ["12.5"], ["-5"], ["0"], ["900", "800"], ["900", "--terminal", "t9"], ["900", "--active"], ["--asked"], ["back", "--asked"]]) assert.equal((await runSize(a, env)).code, 1, a.join(" "));
  assert.equal(fs.existsSync(path.join(h, "data")), false, "nothing was filed");
  assert.match((await runSize(["900"], { HERDR_APP_HOME: h })).err, /HC_TERMINAL_ID/);
  const r = await runSize([], env, { ack: 60 });
  assert.equal(r.code, 1); assert.match(r.err, /did not answer/); assert.match(r.err, /was just updated.*try once more/);
  const f = header(h, [{ waiting: true }]); // taken, and then the panel was updated or reloaded: nobody can say what came of it
  const lost = await runSize(["900"], env, { ack: 500, ms: 300 });
  f.stop();
  assert.equal(lost.code, 1); assert.match(lost.err, /reloaded while it worked on this.*herdr-panel size/); assert.doesNotMatch(lost.err, /Is it running/);
  assert.deepEqual(fs.readdirSync(path.join(h, "data", "panel", "ask")), []);
  assert.match(runCli(["--help"]).out, /herdr-panel size/); assert.match(runCli(["nope"]).err, /size/);
});

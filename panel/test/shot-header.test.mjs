// Where the side panel is, and what panel-header says of it to `herdr-panel shot`.   node --test panel/test/shot-header.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { host } from "./host.mjs";
import { emptyOwners, askFileName } from "../lib/owners.js";
import { panelRect } from "../lib/place.js";
import { patch, copyOf } from "../layout.mjs";
const { default: PanelHeader } = await import("../mods/panel-header/main.js");

const VP = { width: 1000, height: 700 };
const body = (more = {}) => ({ id: "panel-body", type: "stack", children: [{ id: "browser" }], ...more });

test("the panel's place: what is right of it, above and below it, with gaps, padding and zoom", () => {
  assert.deepEqual(panelRect({ type: "row", children: [{ id: "a" }, body()] }, 300, VP, 1), { x: 700, y: 0, w: 300, h: 700 });
  const tree = { type: "column", padding: [4, 6], gap: 2, children: [{ id: "bar", size: { px: 30 } }, { id: "gone", hidden: true }, { type: "row", gap: 8, children: [{ id: "a" }, { type: "column", children: [body()] }, { id: "rail", size: { px: 50 } }] }, { id: "foot", size: { px: 20 } }] };
  assert.deepEqual(panelRect(tree, 300, VP, 1), { x: 1000 - 6 - 58 - 300, y: 36, w: 300, h: 700 - 36 - 26 });
  assert.deepEqual(panelRect(tree, 300, VP, 2), { x: 1000 - 128 - 300, y: 72, w: 300, h: 700 - 72 - 52 });
});

test("in the layouts install.sh makes: under the tab bar, above the status row, left of the margin", () => {
  const load = (f) => JSON.parse(fs.readFileSync(new URL(`fixtures/${f}.json`, import.meta.url), "utf8")), mods = ["browser", "atelier", "ios-sim", "prs", "usage-limits"];
  const vp = { width: 1600, height: 1000 };
  // Herdr's main: tab bar 46, the panel's own padding 1, bottom row 28, right margin 8.
  assert.deepEqual(panelRect(patch(copyOf(load("main"), "main"), mods).tree, 368, vp, 1), { x: 1600 - 8 - 368, y: 47, w: 368, h: 1000 - 47 - 28 - 1 });
  // A personal one: tab bar 42, padding 8 around the row, status 28.
  assert.deepEqual(panelRect(patch(load("personal"), mods).tree, 368, vp, 1), { x: 1600 - 8 - 368, y: 50, w: 368, h: 1000 - 50 - 28 - 8 });
});

test("a place that cannot be told is null, never a guess", () => {
  assert.equal(panelRect({ type: "row", children: [body(), { id: "b", size: { weight: 1 } }] }, 300, VP, 1), null);
  assert.equal(panelRect({ type: "stack", children: [body()] }, 300, VP, 1), null);
  assert.equal(panelRect({ type: "row", children: [body()] }, undefined, VP, 1), null);
  assert.equal(panelRect({ type: "row", children: [body()] }, 300, null, 1), null);
  assert.equal(panelRect({ type: "row", children: [{ id: "x" }] }, 300, VP, 1), null);
  assert.equal(panelRect({ type: "row", children: [body()] }, 1200, VP, 1), null);
});

const REF = "0123456789abcdef";
let n = 0, last;
async function answer({ req = { op: "place", ref: REF }, hidden = false, active = "browser", tab = "browser:1" } = {}) {
  Object.assign(host, { home: "/h", files: {}, hc: [], runs: [], terminals: [], stored: { owners: JSON.stringify(emptyOwners()), tabs: JSON.stringify({ seq: 5, closed: [], tabs: { s1: { open: ["browser:1", "browser:2", "browser:3", "atelier:1"], active: tab, last: {} } } }) },
    shared: { "browser.tabs": { titles: { "browser:1": "Secret page", "browser:2": "Browser", "browser:3": "Other secret" }, agents: [{ tabId: "browser-agent:t:t9:a1", title: "Agent page" }] } },
    spaces: [{ id: "s1", active: true, tabs: [{ id: "tab1", active: true }] }], panes: [{ pane: "p1", tab: "tab1", terminal: "t9" }],
    layout: { id: "root", type: "row", children: [{ id: "work" }, { id: "panel", type: "column", hidden, children: [{ ...body(), active, children: ["browser", "atelier", "simulator", "prs"].map((id) => ({ id })) }] }] } });
  globalThis.window = { viewport_size: () => VP };
  const h = new PanelHeader(), cx = { notify() {}, spawn: (f) => { void f(cx); }, timer: { every() {} } };
  h.init({}, cx);
  h.width = 300; h.height = 36;
  last = h;
  const before = JSON.stringify(host.shared["panel.owners"] ?? null);
  host.files[`/h/data/panel/ask/${askFileName(Date.now(), `p${++n}`)}`] = JSON.stringify({ at: Date.now(), ...req });
  await h.scanAsks();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.queue.length, 0, "not a take, a use or anything else for the map");
  assert.equal(JSON.stringify(host.shared["panel.owners"] ?? null), before);
  return Object.entries(host.files).filter(([f]) => f.startsWith("/h/data/panel/place/"));
}

test("panel-header answers with the place, the tab, and which Browser tabs have their title in the header", async () => {
  const [[file, text], ...rest] = await answer();
  assert.deepEqual([file, rest], [`/h/data/panel/place/${REF}.json`, []]);
  const { changed } = JSON.parse(text);
  assert.deepEqual(JSON.parse(text), { shown: true, panel: "browser", tab: "browser:1", rect: { x: 700, y: 0, w: 300, h: 700 }, header: 36, vw: 1000, vh: 700, titled: ["browser:1", "browser:3", "browser-agent:t:t9:a1"], rows: ["browser-agent:t:t9:a1"], herdr: null, changed });
  assert.ok(changed > 0 && changed <= Date.now());
  assert.doesNotMatch(text, /secret|page/i, "never a title");
});

test("a closed panel is said to be closed; a name that is not ours is not answered", async () => {
  assert.equal(JSON.parse((await answer({ hidden: true }))[0][1]).shown, false);
  for (const ref of ["../../x", "", undefined, `${REF}0`, REF.toUpperCase()]) assert.deepEqual(await answer({ req: { op: "place", ref } }), []);
});

test("the time of the last change: a tab, a panel or the shown state that changed and came back is seen; nothing else is", async () => {
  const changed = async () => { const [[, t]] = [await ask()]; return JSON.parse(t).changed; };
  const ask = async () => { host.files[`/h/data/panel/ask/${askFileName(Date.now(), `q${++n}`)}`] = JSON.stringify({ op: "place", ref: REF, at: Date.now() }); await last.scanAsks(); return Object.entries(host.files).find(([f]) => f.startsWith("/h/data/panel/place/")); };
  await answer();
  const cx = { notify() {} }, pause = () => new Promise((r) => setTimeout(r, 3));
  const e = last.mem.tabs.s1, body = host.layout.children[1].children[0], panel = host.layout.children[1];
  let was = await changed();
  await pause(); last.render(cx); assert.equal(await changed(), was, "nothing changed");
  for (const [what, there, back] of [["tab", () => { e.active = "browser:3"; }, () => { e.active = "browser:1"; }], ["panel", () => { body.active = "prs"; }, () => { body.active = "browser"; }], ["shown", () => { panel.hidden = true; }, () => { panel.hidden = false; }]]) {
    await pause(); there(); last.render(cx); back(); last.render(cx);
    const now = await changed(); assert.ok(now > was, what); was = now;
  }
});

test("the time of the last change always moves on, also within a millisecond or when the clock was set back", async () => {
  await answer();
  const real = Date.now, e = last.mem.tabs.s1, body = host.layout.children[1].children[0], fixed = last.placeChanged - 60000;
  try {
    Date.now = () => fixed;
    const seen = [last.placeChanged];
    for (const p of ["prs", "browser", "prs"]) { body.active = p; last.notePlace(); seen.push(last.placeChanged); }
    assert.ok(e && seen.every((x, i) => !i || x > seen[i - 1]), seen.join());
  } finally { Date.now = real; }
});

test("several copies of the header give one time; a change any of them saw counts; at rest nothing is written, for a resize once at its end", async () => {
  await answer();
  const one = last, two = new PanelHeader(), cx = { notify() {}, spawn: (f) => { void f(cx); }, timer: { every() {} } };
  await new Promise((r) => setTimeout(r, 5));
  two.init({}, cx); two.width = 300; two.height = 36;
  const ask = async (h) => { host.files[`/h/data/panel/ask/${askFileName(Date.now(), `c${++n}`)}`] = JSON.stringify({ op: "place", ref: REF, at: Date.now() }); await h.scanAsks(); return JSON.parse(host.files[`/h/data/panel/place/${REF}.json`]).changed; };
  one.tick(cx); two.tick(cx); one.tick(cx);
  const was = await ask(one);
  assert.equal(await ask(two), was);
  const body = host.layout.children[1].children[0];
  body.active = "prs"; two.render(cx); body.active = "browser"; two.render(cx); two.tick(cx); // only one copy drew it
  const now = await ask(one);
  assert.ok(now > was); assert.equal(await ask(two), now);
  const at = host.shared["panel.changed"];
  one.tick(cx); two.tick(cx);
  assert.equal(host.shared["panel.changed"], at, "at rest");
  for (const w of [310, 320, 300]) { one.width = two.width = w; one.tick(cx); two.tick(cx); }
  assert.equal(host.shared["panel.changed"], at, "not on every step");
  assert.ok(await ask(one) > now, "but a resize, also there and back, is a change at once: Herdr can still draw the old size");
  await new Promise((r) => setTimeout(r, 250));
  one.tick(cx); two.tick(cx); one.tick(cx);
  const end = host.shared["panel.changed"];
  assert.ok(end > at); assert.equal(await ask(one), end); assert.equal(await ask(two), end);
});

test("rows: the Browser tabs the Quest panel's Tabs view can name, in use, earlier, or an agent's own", async () => {
  await answer();
  last.owners = { ...emptyOwners(), tabs: { "browser:2": { kind: "browser", label: "x" }, simulator: { kind: "simulator" } }, earlier: [{ tab: "browser:3", kind: "browser", label: "y" }] };
  host.files[`/h/data/panel/ask/${askFileName(Date.now(), `r${++n}`)}`] = JSON.stringify({ op: "place", ref: REF, at: Date.now() });
  await last.scanAsks();
  assert.deepEqual(JSON.parse(host.files[`/h/data/panel/place/${REF}.json`]).rows, ["browser:2", "browser:3", "browser-agent:t:t9:a1"]);
});

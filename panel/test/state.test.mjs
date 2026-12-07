// The side panel's state (panel/lib, run by panel-header and the key launchers) on a layout install.sh patched: which
// panels a space has open, when the person closed the panel, and the layout commands.   node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { seen, toggle, record, ask, offer, hint, select, SHOW, HIDE } from "../lib/state.js";
import { sizeCmds, withSizes } from "../lib/sizes.js";
import { patch } from "../layout.mjs";

const MAIN = patch(JSON.parse(fs.readFileSync(new URL("fixtures/main.json", import.meta.url), "utf8")), ["browser", "atelier", "ios-sim"]).tree;
const find = (n, id) => (n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean));
const ALL = ["files", "changes", "browser", "atelier", "simulator"];
const look = (space, shown, active, now = 0, ids = ALL) => ({ space, shown, active, ids, now });

// Herdr's layout commands, as far as these tests need them (applied in order, as one batch).
function applyCmds(tree, cmds) {
  const t = structuredClone(tree);
  for (const [name, a] of cmds) {
    if (name === "layout.select") find(t, a.stack).active = a.child;
    else if (name === "layout.show" || name === "layout.hide") find(t, a.id).hidden = name === "layout.hide";
    else if (name === "layout.resize") find(t, a.id).size = a.px !== undefined ? { px: a.px } : { weight: a.weight };
  }
  return t;
}

test("seen: the panel, its shown child and the panels the layout holds", () => {
  assert.deepEqual(seen(MAIN), { shown: false, active: "files", ids: ALL, ok: true });
  assert.equal(seen({ id: "root", children: [] }).ok, false);
});

test("toggle (the keys): opens a panel, hides the panel when it already shows; ⌘. shows or hides; missing: null", () => {
  assert.deepEqual(toggle(MAIN, "browser"), [select("browser"), SHOW]);
  const shown = applyCmds(MAIN, [select("browser"), SHOW]);
  assert.deepEqual(toggle(shown, "browser"), [HIDE]);
  assert.deepEqual(toggle(shown, "atelier"), [select("atelier"), SHOW]);
  assert.deepEqual(toggle(MAIN, "panel"), [SHOW]);
  assert.deepEqual(toggle(shown, "panel"), [HIDE]);
  assert.equal(toggle({ id: "root", children: [] }, "panel"), null, "a layout without the panel");
  const noSim = structuredClone(MAIN);
  find(noSim, "panel-body").children = find(noSim, "panel-body").children.filter((c) => c.id !== "simulator");
  assert.equal(toggle(noSim, "simulator"), null);
});

test("record: a newly shown panel joins the space's tabs, per space", () => {
  let r = record({}, look("s1", false, "files"));
  r = record(r.mem, look("s1", true, "browser", 10));
  r = record(r.mem, look("s1", true, "atelier", 20));
  assert.deepEqual(r.mem.tabs.s1, { open: ["browser", "atelier"], active: "atelier" });
  r = record(r.mem, look("s2", true, "files", 30));
  assert.deepEqual(r.mem.tabs.s2, { open: ["files"], active: "files" });
  assert.deepEqual(r.mem.tabs.s1.open, ["browser", "atelier"]);
});

test("record: hiding the panel is a close; a hide right after a space switch is the tab bar's restore, not a close", () => {
  let r = record({}, look("s1", true, "browser", 0));
  r = record(r.mem, look("s1", true, "browser", 2000));
  r = record(r.mem, look("s1", false, "browser", 2100));
  assert.equal(r.closed, true);
  assert.deepEqual(r.mem.tabs.s1, { open: ["browser"], active: "browser" }, "the open tabs stay for next time");
  r = record(r.mem, look("s1", true, "browser", 5000));
  r = record(r.mem, look("s2", true, "browser", 5100)); // switched; the tab bar hides a tick later
  r = record(r.mem, look("s2", false, "browser", 5200));
  assert.equal(r.closed, false);
  r = record(r.mem, look("s2", true, "files", 9000));
  r = record(r.mem, look("s2", false, "files", 9100));
  assert.equal(r.closed, true, "a second later it is the person's");
});

test("record: the first look is never a close", () => {
  assert.equal(record({ tabs: {} }, look("s1", false, "files", 99999)).closed, false);
});

test("ask open: selects and shows; a panel the layout doesn't have does nothing", () => {
  assert.deepEqual(ask({}, { op: "open", id: "atelier" }, look("s1", false, "files")).cmds, [select("atelier"), SHOW]);
  assert.deepEqual(ask({}, { op: "open", id: "simulator" }, look("s1", false, "files", 0, ["files"])).cmds, []);
});

test("ask close: the tab goes, the next one to the right (else left) shows; the last one hides the panel", () => {
  let r = record({}, look("s1", true, "files"));
  r = record(r.mem, look("s1", true, "browser"));
  r = record(r.mem, look("s1", true, "atelier"));
  r = record(r.mem, look("s1", true, "browser"));
  let a = ask(r.mem, { op: "close", id: "browser" }, look("s1", true, "browser"));
  assert.deepEqual(a.mem.tabs.s1.open, ["files", "atelier"]);
  assert.deepEqual(a.cmds, [select("atelier")]);
  r = record(a.mem, look("s1", true, "browser", 5)); // the layout has not caught up: the closed tab is not added back
  assert.deepEqual(r.mem.tabs.s1.open, ["files", "atelier"]);
  r = record(r.mem, look("s1", true, "atelier", 6));
  a = ask(r.mem, { op: "close", id: "atelier" }, look("s1", true, "atelier"));
  assert.deepEqual(a.cmds, [select("files")]);
  a = ask(a.mem, { op: "close", id: "files" }, look("s1", true, "files"));
  assert.deepEqual(a.mem.tabs.s1.open, []);
  assert.deepEqual(a.cmds, [HIDE]);
});

test("ask close on a tab that is not showing only removes it", () => {
  let r = record({}, look("s1", true, "files"));
  r = record(r.mem, look("s1", true, "browser"));
  const a = ask(r.mem, { op: "close", id: "files" }, look("s1", true, "browser"));
  assert.deepEqual(a.mem.tabs.s1.open, ["browser"]);
  assert.deepEqual(a.cmds, []);
});

test("offer: adds this layout's mod panels to workspace.panels, keeping the welcome's choice; unset is Files and Changes", () => {
  assert.deepEqual(offer(["files"], ALL), ["files", "browser", "atelier", "simulator"]);
  assert.deepEqual(offer(undefined, ["files", "browser"]), ["files", "changes", "browser"]);
  assert.equal(offer(["files", "changes", "browser"], ["files", "browser"]), null);
});

test("hint: a binding from keys() as the Mac menu writes it", () => {
  assert.equal(hint("cmd-shift-b"), "⇧⌘B");
  assert.equal(hint("cmd-."), "⌘.");
  assert.equal(hint(undefined), "");
});

test("Atelier's widths on main's copy: the canvas takes the room, and a switch carries them in the same batch", () => {
  assert.deepEqual(sizeCmds(MAIN).cmds, []);
  const browser = applyCmds(MAIN, [select("browser"), SHOW]);
  const atelier = applyCmds(browser, withSizes(browser, toggle(browser, "atelier")).cmds);
  assert.deepEqual([find(atelier, "main").size, find(atelier, "panel").size], [{ px: 360 }, { weight: 1 }]);
  assert.deepEqual(sizeCmds(atelier).cmds, []);
  // Hiding the panel (⌘.) gives the chat the room back in the same batch.
  const hidden = applyCmds(atelier, withSizes(atelier, toggle(atelier, "panel")).cmds);
  assert.deepEqual(sizeCmds(hidden).cmds, []);
  assert.deepEqual(find(hidden, "main").size, { weight: 1 });
});

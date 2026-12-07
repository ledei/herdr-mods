// The shared side panel's state, kept by the top bar (herdr-mods-tabs): which panels a space has open, which one shows,
// and the layout commands that get there.   node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { offered, menu, sync, ask, hint } from "../mods/herdr-mods-tabs/state.js";

const LAYOUT = JSON.parse(fs.readFileSync(new URL("../layouts/herdr-mods.json", import.meta.url), "utf8"));
const SHOW = ["layout.show", { id: "panel" }], HIDE = ["layout.hide", { id: "panel" }];
const select = (child) => ["layout.select", { stack: "panel-body", child }];
const ALL = ["files", "changes", "browser", "atelier"];
const seen = (space, shown, active, now = 0, ids = ALL) => ({ space, shown, active, ids, now });

test("offered: a panel shows when the layout has it and its mod is installed; Files and Changes follow the welcome", () => {
  assert.deepEqual(offered(LAYOUT, []).map((p) => p.id), ["files", "changes"]);
  assert.deepEqual(offered(LAYOUT, ["atelier", "browser"]).map((p) => p.id), ["files", "changes", "browser", "atelier"]);
  assert.deepEqual(offered(LAYOUT, ["browser"], ["changes"]).map((p) => p.id), ["changes", "browser"]);
  assert.deepEqual(offered(LAYOUT, ["ios-sim"]).map((p) => p.id), ["files", "changes", "simulator"]);
});

test("menu: the + menu and the empty state list only the mod panels (Files and Changes are top bar pills)", () => {
  assert.deepEqual(menu(offered(LAYOUT, ["atelier", "browser"])).map((p) => p.id), ["browser", "atelier"]);
  assert.deepEqual(menu(offered(LAYOUT, ["atelier", "browser", "ios-sim"])).map((p) => p.id), ["browser", "atelier", "simulator"]);
  assert.deepEqual(menu(offered(LAYOUT, [])), []);
});

test("the layout starts with the panel hidden on the empty state", () => {
  const find = (n, id) => (n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean));
  assert.equal(find(LAYOUT, "panel").hidden, true);
  assert.equal(find(LAYOUT, "panel-body").active, "panel-empty");
});

test("sync records what the person opens, per space, and leaves a space it never saw alone at start", () => {
  let r = sync({}, seen("s1", false, "panel-empty"));
  assert.deepEqual(r.cmds, []);
  r = sync(r.mem, seen("s1", true, "browser"));
  assert.deepEqual(r.mem.tabs.s1, { open: ["browser"], active: "browser", shown: true });
  r = sync(r.mem, seen("s1", true, "atelier"));
  assert.deepEqual(r.mem.tabs.s1, { open: ["browser", "atelier"], active: "atelier", shown: true });
});

test("a space switch restores that space's panel, and a space with none hides it", () => {
  let r = sync({}, seen("s1", true, "browser"));
  r = sync(r.mem, seen("s2", true, "browser", 10));
  assert.deepEqual(r.cmds, [HIDE], "s2 never had a panel");
  r = sync(r.mem, seen("s2", false, "browser", 20));
  r = sync(r.mem, seen("s1", false, "browser", 30));
  assert.deepEqual(r.cmds, [select("browser"), SHOW]);
});

test("a restore is not the person's choice until it lands (the pending guard), and is never a close", () => {
  let r = sync({}, seen("s1", true, "atelier"));
  r = sync(r.mem, seen("s2", true, "atelier", 100)); // asks to hide
  r = sync(r.mem, seen("s2", true, "atelier", 200)); // not landed yet
  assert.equal(r.mem.tabs.s2, undefined, "the old state was not recorded for s2");
  assert.equal(r.closed, undefined);
  r = sync(r.mem, seen("s2", false, "atelier", 300)); // landed
  assert.deepEqual(r.mem.tabs.s2, { open: [], active: null, shown: false });
  assert.equal(r.closed, false, "a restore that hides is nobody's close");
});

test("hiding the panel by hand is a close (panel.closed); the open tabs stay for next time", () => {
  let r = sync({}, seen("s1", true, "browser"));
  r = sync(r.mem, seen("s1", false, "browser", 10));
  assert.equal(r.closed, true);
  assert.deepEqual(r.mem.tabs.s1, { open: ["browser"], active: "browser", shown: false });
});

test("a space whose panels are all closed shows the empty state when restored", () => {
  let r = sync({}, seen("s1", true, "panel-empty"));
  assert.deepEqual(r.mem.tabs.s1, { open: [], active: null, shown: true });
  r = sync(r.mem, seen("s2", true, "panel-empty", 10));
  r = sync(r.mem, seen("s2", false, "panel-empty", 20));
  r = sync(r.mem, seen("s1", false, "panel-empty", 30));
  assert.deepEqual(r.cmds, [select("panel-empty"), SHOW]);
});

test("a panel that is no longer offered (its mod removed) is never selected: the empty state shows instead", () => {
  let r = sync({}, seen("s1", true, "browser"));
  r = sync(r.mem, seen("s2", false, "browser", 10));
  r = sync(r.mem, seen("s1", false, "browser", 20, ["files", "changes"]));
  assert.deepEqual(r.cmds, [select("panel-empty"), SHOW]);
  r = sync(r.mem, seen("s1", true, "browser", 2000, ["files", "changes"])); // later, something else showed it anyway
  assert.deepEqual(r.cmds, [select("panel-empty")]);
});

test("ask open: selects the panel and shows it; an unknown or missing panel does nothing", () => {
  const mem = sync({}, seen("s1", false, "panel-empty")).mem;
  assert.deepEqual(ask(mem, { op: "open", id: "atelier" }, seen("s1", false, "panel-empty")).cmds, [select("atelier"), SHOW]);
  assert.deepEqual(ask(mem, { op: "open", id: "simulator" }, seen("s1", false, "panel-empty")).cmds, []);
});

test("ask toggle panel (⌘. and the top bar's button) hides or shows the panel as it is, in the tab bar's batch", () => {
  assert.deepEqual(ask({}, { op: "toggle", id: "panel" }, seen("s1", true, "atelier")).cmds, [HIDE]);
  assert.deepEqual(ask({}, { op: "toggle", id: "panel" }, seen("s1", false, "atelier")).cmds, [SHOW]);
});

test("ask toggle (the panel's keys): hides it when that panel already shows, else opens it", () => {
  const mem = sync({}, seen("s1", true, "browser")).mem;
  assert.deepEqual(ask(mem, { op: "toggle", id: "browser" }, seen("s1", true, "browser")).cmds, [HIDE]);
  assert.deepEqual(ask(mem, { op: "toggle", id: "atelier" }, seen("s1", true, "browser")).cmds, [select("atelier"), SHOW]);
});

test("ask close: the tab goes, the next one to the right (else left) shows; the last one leaves the empty state", () => {
  let r = sync({}, seen("s1", true, "files"));
  r = sync(r.mem, seen("s1", true, "browser"));
  r = sync(r.mem, seen("s1", true, "atelier"));
  r = sync(r.mem, seen("s1", true, "browser"));
  let a = ask(r.mem, { op: "close", id: "browser" }, seen("s1", true, "browser"));
  assert.deepEqual(a.mem.tabs.s1.open, ["files", "atelier"]);
  assert.deepEqual(a.cmds, [select("atelier")]);
  // The layout has not caught up yet: the closed tab is not added back.
  r = sync(a.mem, seen("s1", true, "browser", 5));
  assert.deepEqual(r.mem.tabs.s1.open, ["files", "atelier"]);
  r = sync(r.mem, seen("s1", true, "atelier", 6));
  a = ask(r.mem, { op: "close", id: "atelier" }, seen("s1", true, "atelier"));
  assert.deepEqual(a.cmds, [select("files")]);
  a = ask(a.mem, { op: "close", id: "files" }, seen("s1", true, "files"));
  assert.deepEqual(a.mem.tabs.s1.open, []);
  assert.deepEqual(a.cmds, [select("panel-empty")]);
});

test("ask close on a tab that is not showing only removes it", () => {
  let r = sync({}, seen("s1", true, "files"));
  r = sync(r.mem, seen("s1", true, "browser"));
  const a = ask(r.mem, { op: "close", id: "files" }, seen("s1", true, "browser"));
  assert.deepEqual(a.mem.tabs.s1.open, ["browser"]);
  assert.deepEqual(a.cmds, []);
});

test("hint: a binding from keys() as the Mac menu writes it", () => {
  assert.equal(hint("cmd-shift-b"), "⇧⌘B");
  assert.equal(hint("cmd-."), "⌘.");
  assert.equal(hint("ctrl-alt-shift-cmd-k"), "⌃⌥⇧⌘K");
  assert.equal(hint(undefined), "");
});

test("Atelier's widths work on this layout (sizes.js, from tabs-atelier): the canvas takes the room, else the chat", async () => {
  const { sizeCmds } = await import("../mods/herdr-mods-tabs/sizes.js");
  const l = structuredClone(LAYOUT), find = (n, id) => (n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean));
  assert.deepEqual(sizeCmds(l).cmds, []);
  find(l, "panel").hidden = false; find(l, "panel-body").active = "atelier";
  assert.deepEqual(sizeCmds(l).cmds, [["layout.resize", { id: "main", px: 360 }], ["layout.resize", { id: "panel", weight: 1 }]]);
});

// Herdr's layout commands, as far as these tests need them (applied in order, as one batch).
function applyCmds(tree, cmds) {
  const t = structuredClone(tree), find = (n, id) => (n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean));
  for (const [name, a] of cmds) {
    if (name === "layout.select") find(t, a.stack).active = a.child;
    else if (name === "layout.show" || name === "layout.hide") find(t, a.id).hidden = name === "layout.hide";
    else if (name === "layout.resize") find(t, a.id).size = a.px !== undefined ? { px: a.px } : { weight: a.weight };
  }
  return t;
}

test("a switch's commands carry Atelier's widths, so the shown child and the widths change in the same frame", async () => {
  const { sizeCmds, withSizes } = await import("../mods/herdr-mods-tabs/sizes.js");
  const browser = applyCmds(LAYOUT, [select("browser"), SHOW]);
  assert.deepEqual(sizeCmds(browser).cmds, []); // the Browser panel at its px width: nothing to do
  const toAtelier = ask({ tabs: {} }, { op: "open", id: "atelier" }, seen("s1", true, "browser")).cmds;
  const atelier = applyCmds(browser, withSizes(browser, toAtelier).cmds);
  assert.deepEqual(sizeCmds(atelier).cmds, []);
  const toBrowser = ask({ tabs: {} }, { op: "open", id: "browser" }, seen("s1", true, "atelier")).cmds;
  assert.deepEqual(sizeCmds(applyCmds(atelier, withSizes(atelier, toBrowser).cmds)).cmds, []);
  // Hiding the panel gives the chat the room back in the same batch too.
  assert.deepEqual(sizeCmds(applyCmds(atelier, withSizes(atelier, [HIDE]).cmds)).cmds, []);
});

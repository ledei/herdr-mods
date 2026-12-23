// The side panel's state (panel/lib, run by panel-header and the key launchers) on a layout install.sh patched: which
// panels a space has open (including multiple Browser and Atelier tabs, plus agent tabs), when the person closed the
// panel, and the layout commands.   node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  seen, toggle, record, ask, resolveTarget, offer, hint, select, SHOW, HIDE,
  MAX_BROWSER_TABS, panelOf, parseAgentTab, migrateMem, activePayload,
} from "../lib/state.js";
import { parseArgs, writePanelAsk } from "../bin/herdr-panel.mjs";
import { sizeCmds, withSizes } from "../lib/sizes.js";
import { patch } from "../layout.mjs";

const MAIN = patch(JSON.parse(fs.readFileSync(new URL("fixtures/main.json", import.meta.url), "utf8")), ["browser", "atelier", "ios-sim", "prs"]).tree;
const find = (n, id) => (n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean));
const ALL = ["files", "changes", "browser", "atelier", "simulator", "prs"];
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
  assert.deepEqual(toggle(MAIN, "prs"), [select("prs"), SHOW]);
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

test("panelOf and parseAgentTab handle user instances, singletons, and agent ids containing colons", () => {
  assert.equal(panelOf("browser:1"), "browser");
  assert.equal(panelOf("atelier:12"), "atelier");
  assert.equal(panelOf("files"), "files");
  assert.equal(panelOf("prs"), "prs");
  assert.equal(panelOf("browser-agent:t:t3k:t4"), "browser");
  assert.deepEqual(parseAgentTab("browser-agent:t:t3k:t4"), { group: "t:t3k", webId: "t4" });
  assert.equal(parseAgentTab("browser:1"), null);
});

test("migrateMem upgrades legacy bare browser/atelier entries to unique instance ids", () => {
  const m = migrateMem({
    tabs: {
      s1: { open: ["files", "browser", "atelier"], active: "atelier" },
      s2: { open: ["browser"], active: "browser" },
    },
  });
  assert.deepEqual(m.tabs.s1.open, ["files", "browser:1", "atelier:2"]);
  assert.equal(m.tabs.s1.active, "atelier:2");
  assert.deepEqual(m.tabs.s1.last, { browser: "browser:1", atelier: "atelier:2" });
  assert.deepEqual(m.tabs.s2.open, ["browser:3"]);
  assert.equal(m.tabs.s2.active, "browser:3");
  assert.equal(m.seq, 3);
  assert.equal(migrateMem(m), m, "already migrated returns identical reference");
});

test("record: a newly shown panel joins the space's tabs, per space, and switching back reuses last multi tab", () => {
  let r = record({}, look("s1", false, "files"));
  r = record(r.mem, look("s1", true, "browser", 10));
  r = record(r.mem, look("s1", true, "atelier", 20));
  assert.deepEqual(r.mem.tabs.s1.open, ["browser:1", "atelier:2"]);
  assert.equal(r.mem.tabs.s1.active, "atelier:2");

  // Switching back to browser reuses browser:1 instead of allocating browser:3
  r = record(r.mem, look("s1", true, "browser", 30));
  assert.deepEqual(r.mem.tabs.s1.open, ["browser:1", "atelier:2"]);
  assert.equal(r.mem.tabs.s1.active, "browser:1");

  r = record(r.mem, look("s2", true, "files", 40));
  assert.deepEqual(r.mem.tabs.s2.open, ["files"]);
  assert.equal(r.mem.tabs.s2.active, "files");
  assert.deepEqual(r.mem.tabs.s1.open, ["browser:1", "atelier:2"]);
});

test("record: hiding the panel is a close; a hide right after a space switch is the tab bar's restore, not a close", () => {
  let r = record({}, look("s1", true, "browser", 0));
  r = record(r.mem, look("s1", true, "browser", 2000));
  r = record(r.mem, look("s1", false, "browser", 2100));
  assert.equal(r.closed, true);
  assert.deepEqual(r.mem.tabs.s1.open, ["browser:1"], "the open tabs stay for next time");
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

test("ask new & select: creates multiple Browser and Atelier tabs, caps Browser at 9, and selects any instance", () => {
  let q = ask({}, { op: "new", id: "browser", url: "http://localhost:3000", at: 10 }, look("s1", false, "files", 10));
  assert.deepEqual(q.cmds, [select("browser"), SHOW]);
  assert.deepEqual(q.mem.tabs.s1.open, ["browser:1"]);
  assert.equal(q.mem.tabs.s1.active, "browser:1");
  assert.deepEqual(q.mem.openUrl, { tab: "browser:1", url: "http://localhost:3000", at: 10 });

  q = ask(q.mem, { op: "new", id: "atelier", at: 20 }, look("s1", true, "browser", 20));
  q = ask(q.mem, { op: "new", id: "atelier", at: 30 }, look("s1", true, "atelier", 30));
  assert.deepEqual(q.mem.tabs.s1.open, ["browser:1", "atelier:2", "atelier:3"]);
  assert.equal(q.mem.tabs.s1.active, "atelier:3");

  // Select back to atelier:2
  q = ask(q.mem, { op: "select", id: "atelier:2" }, look("s1", true, "atelier", 40));
  assert.equal(q.mem.tabs.s1.active, "atelier:2");
  assert.equal(q.mem.tabs.s1.last.atelier, "atelier:2");

  // Create remaining 8 browser tabs up to MAX_BROWSER_TABS
  let mem = q.mem;
  for (let i = 2; i <= MAX_BROWSER_TABS; i++) {
    q = ask(mem, { op: "new", id: "browser", at: 50 + i }, look("s1", true, "browser", 50 + i));
    assert.equal(q.error, undefined);
    mem = q.mem;
  }
  const over = ask(mem, { op: "new", id: "browser", at: 100 }, look("s1", true, "browser", 100));
  assert.equal(over.cmds.length, 0);
  assert.match(over.error, /At most 9/);
});

test("ask open: focuses existing last multi tab or allocates first when absent; missing panel does nothing", () => {
  let q = ask({}, { op: "open", id: "atelier" }, look("s1", false, "files"));
  assert.deepEqual(q.cmds, [select("atelier"), SHOW]);
  assert.deepEqual(q.mem.tabs.s1.open, ["atelier:1"]);

  q = ask(q.mem, { op: "new", id: "atelier" }, look("s1", true, "atelier"));
  q = ask(q.mem, { op: "select", id: "atelier:1" }, look("s1", true, "atelier"));
  q = ask(q.mem, { op: "open", id: "files" }, look("s1", true, "atelier"));
  q = ask(q.mem, { op: "open", id: "atelier" }, look("s1", true, "files"));
  assert.equal(q.mem.tabs.s1.active, "atelier:1", "open focuses last active atelier tab");
  assert.deepEqual(q.mem.tabs.s1.open, ["atelier:1", "atelier:2", "files"]);

  assert.deepEqual(ask({}, { op: "open", id: "simulator" }, look("s1", false, "files", 0, ["files"])).cmds, []);
});

test("ask close: closes one multi-tab instance, switches to neighbor, records closed id, and hides on last", () => {
  let r = record({}, look("s1", true, "files"));
  let q = ask(r.mem, { op: "new", id: "browser", at: 1 }, look("s1", true, "files", 1));
  q = ask(q.mem, { op: "new", id: "browser", at: 2 }, look("s1", true, "browser", 2));
  q = ask(q.mem, { op: "new", id: "atelier", at: 3 }, look("s1", true, "browser", 3));
  q = ask(q.mem, { op: "select", id: "browser:1" }, look("s1", true, "atelier", 4));

  // Close active browser:1 -> selects browser:2 and stays on browser stack
  let a = ask(q.mem, { op: "close", id: "browser:1", at: 5 }, look("s1", true, "browser", 5));
  assert.deepEqual(a.mem.tabs.s1.open, ["files", "browser:2", "atelier:3"]);
  assert.equal(a.mem.tabs.s1.active, "browser:2");
  assert.deepEqual(a.cmds, [select("browser")]);
  assert.deepEqual(a.mem.closed, [{ kind: "browser", id: "browser:1", webId: "browser:1", at: 5 }]);

  // Layout hasn't caught up (still reports atelier from before): expect guard prevents stale re-add or override
  r = record(a.mem, look("s1", true, "atelier", 10));
  assert.deepEqual(r.mem.tabs.s1.open, ["files", "browser:2", "atelier:3"]);
  assert.equal(r.mem.tabs.s1.active, "browser:2");

  // Layout catches up -> closes browser:2 -> selects atelier:3
  r = record(r.mem, look("s1", true, "browser", 11));
  a = ask(r.mem, { op: "close", id: "browser:2", at: 12 }, look("s1", true, "browser", 12));
  assert.equal(a.mem.tabs.s1.active, "atelier:3");
  assert.deepEqual(a.cmds, [select("atelier")]);

  // Close atelier:3 -> selects files; close files -> HIDE
  a = ask(a.mem, { op: "close", id: "atelier:3", at: 13 }, look("s1", true, "atelier", 13));
  assert.deepEqual(a.cmds, [select("files")]);
  a = ask(a.mem, { op: "close", id: "files", at: 14 }, look("s1", true, "files", 14));
  assert.deepEqual(a.mem.tabs.s1.open, []);
  assert.deepEqual(a.cmds, [HIDE]);
});

test("ask close on an inactive tab only removes it and records closed entry", () => {
  let q = ask({}, { op: "new", id: "browser", at: 1 }, look("s1", true, "files", 1));
  q = ask(q.mem, { op: "new", id: "browser", at: 2 }, look("s1", true, "browser", 2));
  const a = ask(q.mem, { op: "close", id: "browser:1", at: 3 }, look("s1", true, "browser", 3));
  assert.deepEqual(a.mem.tabs.s1.open, ["browser:2"]);
  assert.equal(a.mem.tabs.s1.active, "browser:2");
  assert.deepEqual(a.cmds, []);
  assert.deepEqual(a.mem.closed.map((c) => c.id), ["browser:1"]);
});

test("agent browser tabs: select, activePayload, and close", () => {
  let q = ask({}, { op: "new", id: "browser", at: 1 }, look("s1", true, "files", 1));
  q = ask(q.mem, { op: "new", id: "atelier", at: 2 }, look("s1", true, "browser", 2));
  const agents = [{ tabId: "browser-agent:t:t3k:t4", group: "t:t3k", webId: "t4", label: "Docs" }];

  q = ask(q.mem, { op: "select", id: "browser-agent:t:t3k:t4" }, look("s1", true, "atelier", 3));
  assert.deepEqual(q.cmds, [select("browser"), SHOW]);
  assert.equal(q.mem.tabs.s1.active, "browser-agent:t:t3k:t4");

  const payload = activePayload(q.mem, "s1", agents);
  assert.deepEqual(payload.browser, { tab: "browser-agent:t:t3k:t4", group: "t:t3k", webId: "t4", openUrl: null });
  assert.deepEqual(payload.atelier, { tab: "atelier:2" });

  // Closing the active agent tab closes it in herdr-web and returns to browser:1
  const closed = ask(q.mem, { op: "close", id: "browser-agent:t:t3k:t4", at: 4 }, look("s1", true, "browser", 4));
  assert.deepEqual(closed.cmds, [select("browser")]);
  assert.equal(closed.mem.tabs.s1.active, "browser:1");
  assert.deepEqual(closed.mem.closed, [{ kind: "browser", id: "browser-agent:t:t3k:t4", webId: "t4", at: 4 }]);
});

test("offer: adds this layout's mod panels to workspace.panels, keeping the welcome's choice; unset is Files and Changes", () => {
  assert.deepEqual(offer(["files"], ALL), ["files", "browser", "atelier", "simulator", "prs"]);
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

const slook = (space, session, shown, active, now = 0, liveSessions = null, ids = ALL) =>
  ({ space, session, liveSessions, shown, active, ids, now });

test("per-session hide on switch and restore on return without closing helpers", () => {
  let r = record({}, slook("s1", "t1", false, "files", 0));
  const q = ask(r.mem, { op: "new", id: "browser", at: 10 }, slook("s1", "t1", false, "files", 10));
  r = record(q.mem, slook("s1", "t1", true, "browser", 20));
  assert.equal(r.mem.tabs.s1.sessions.t1.shown, true);
  assert.equal(r.mem.tabs.s1.sessions.t1.active, "browser:1");

  // Switch to t2 where panel was never opened -> HIDE, closed: false
  r = record(r.mem, slook("s1", "t2", true, "browser", 2000));
  assert.equal(r.switched, true);
  assert.equal(r.closed, false);
  assert.deepEqual(r.cmds, [HIDE]);
  assert.equal(r.mem.tabs.s1.sessions.t1.shown, true);
  assert.equal(r.mem.tabs.s1.sessions.t2.shown, false);

  // Layout finishes hiding
  r = record(r.mem, slook("s1", "t2", false, "browser", 2050));
  assert.equal(r.closed, false);

  // Switch back to t1 -> SHOW + select("browser"), activePayload has browser:1
  r = record(r.mem, slook("s1", "t1", false, "browser", 3000));
  assert.equal(r.switched, true);
  assert.equal(r.closed, false);
  assert.deepEqual(r.cmds, [select("browser"), SHOW]);
  assert.equal(activePayload(r.mem, "s1", [], "t1").browser.tab, "browser:1");
});

test("shared space tabs with independent per-session active tab", () => {
  let r = record({}, slook("s1", "t1", false, "files", 0));
  let q = ask(r.mem, { op: "new", id: "browser", at: 10 }, slook("s1", "t1", false, "files", 10));
  r = record(q.mem, slook("s1", "t1", true, "browser", 20));
  q = ask(r.mem, { op: "new", id: "atelier", at: 30 }, slook("s1", "t1", true, "browser", 30));
  r = record(q.mem, slook("s1", "t1", true, "atelier", 40));
  // t1 selects browser:1
  q = ask(r.mem, { op: "select", id: "browser:1" }, slook("s1", "t1", true, "atelier", 50));
  r = record(q.mem, slook("s1", "t1", true, "browser", 60));

  // Switch to t2 (hides), then open atelier:2 in t2
  r = record(r.mem, slook("s1", "t2", true, "browser", 100));
  r = record(r.mem, slook("s1", "t2", false, "browser", 150));
  q = ask(r.mem, { op: "select", id: "atelier:2" }, slook("s1", "t2", false, "browser", 200));
  r = record(q.mem, slook("s1", "t2", true, "atelier", 250));
  assert.deepEqual(r.mem.tabs.s1.open, ["browser:1", "atelier:2"]);

  // Switch t2 -> t1 selects browser; t1 -> t2 selects atelier
  r = record(r.mem, slook("s1", "t1", true, "atelier", 300));
  assert.deepEqual(r.cmds, [select("browser")]);
  assert.equal(activePayload(r.mem, "s1", [], "t1").browser.tab, "browser:1");

  r = record(r.mem, slook("s1", "t2", true, "browser", 400));
  assert.deepEqual(r.cmds, [select("atelier")]);

  // Two sessions both on Browser (browser:1 vs browser:2) switch activePayload without layout cmds
  q = ask(r.mem, { op: "new", id: "browser", at: 500 }, slook("s1", "t2", true, "atelier", 500));
  r = record(q.mem, slook("s1", "t2", true, "browser", 550));
  assert.equal(activePayload(r.mem, "s1", [], "t2").browser.tab, "browser:3");

  r = record(r.mem, slook("s1", "t1", true, "browser", 600));
  assert.deepEqual(r.cmds, []);
  assert.equal(activePayload(r.mem, "s1", [], "t1").browser.tab, "browser:1");

  r = record(r.mem, slook("s1", "t2", true, "browser", 700));
  assert.deepEqual(r.cmds, []);
  assert.equal(activePayload(r.mem, "s1", [], "t2").browser.tab, "browser:3");
});

test("process lifecycle: panel.closed fires only when no session keeps the panel open", () => {
  // t1 opens browser:1
  let r = record({}, slook("s1", "t1", false, "files", 0));
  let q = ask(r.mem, { op: "new", id: "browser", at: 10 }, slook("s1", "t1", false, "files", 10));
  r = record(q.mem, slook("s1", "t1", true, "browser", 20));

  // Switch t1 -> t2 never sets closed: true
  r = record(r.mem, slook("s1", "t2", true, "browser", 2000));
  assert.equal(r.closed, false);
  r = record(r.mem, slook("s1", "t2", false, "browser", 2050));
  assert.equal(r.closed, false);

  // Open panel in t2 too, then manually hide in t2 while t1 still has shown: true -> closed: false
  q = ask(r.mem, { op: "select", id: "browser:1" }, slook("s1", "t2", false, "browser", 2100));
  r = record(q.mem, slook("s1", "t2", true, "browser", 2200));
  r = record(r.mem, slook("s1", "t2", false, "browser", 4000));
  assert.equal(r.closed, false);
  assert.equal(r.mem.tabs.s1.sessions.t2.shown, false);
  assert.equal(r.mem.tabs.s1.sessions.t1.shown, true);

  // Switch back to t1 (only open session), wait past SWITCH_MS, then manually hide -> closed: true
  r = record(r.mem, slook("s1", "t1", false, "browser", 5000));
  r = record(r.mem, slook("s1", "t1", true, "browser", 5100));
  r = record(r.mem, slook("s1", "t1", false, "browser", 7000));
  assert.equal(r.closed, true);

  // Closing the last tab in the space clears shown on all sessions in that space
  r = record({}, slook("s1", "t1", false, "files", 0));
  q = ask(r.mem, { op: "new", id: "browser", at: 10 }, slook("s1", "t1", false, "files", 10));
  r = record(q.mem, slook("s1", "t1", true, "browser", 20));
  r = record(r.mem, slook("s1", "t2", true, "browser", 30));
  r = record(r.mem, slook("s1", "t2", false, "browser", 40));
  q = ask(r.mem, { op: "select", id: "browser:1" }, slook("s1", "t2", false, "browser", 50));
  r = record(q.mem, slook("s1", "t2", true, "browser", 60));
  q = ask(r.mem, { op: "close", id: "browser:1", at: 70 }, slook("s1", "t2", true, "browser", 70));
  assert.deepEqual(q.cmds, [HIDE]);
  assert.equal(q.mem.tabs.s1.sessions.t1.shown, false);
  assert.equal(q.mem.tabs.s1.sessions.t2.shown, false);
});

test("deleted/closed tab fallback on switch", () => {
  let r = record({}, slook("s1", "t1", false, "files", 0));
  let q = ask(r.mem, { op: "new", id: "browser", at: 10 }, slook("s1", "t1", false, "files", 10));
  r = record(q.mem, slook("s1", "t1", true, "browser", 20));
  q = ask(r.mem, { op: "new", id: "atelier", at: 30 }, slook("s1", "t1", true, "browser", 30));
  r = record(q.mem, slook("s1", "t1", true, "atelier", 40));
  q = ask(r.mem, { op: "select", id: "browser:1" }, slook("s1", "t1", true, "atelier", 50));
  r = record(q.mem, slook("s1", "t1", true, "browser", 60));

  // Switch to t2, open atelier:2, close browser:1
  r = record(r.mem, slook("s1", "t2", true, "browser", 100));
  r = record(r.mem, slook("s1", "t2", false, "browser", 150));
  q = ask(r.mem, { op: "select", id: "atelier:2" }, slook("s1", "t2", false, "browser", 200));
  r = record(q.mem, slook("s1", "t2", true, "atelier", 250));
  q = ask(r.mem, { op: "close", id: "browser:1", at: 300 }, slook("s1", "t2", true, "atelier", 300));
  r = record(q.mem, slook("s1", "t2", true, "atelier", 350));

  // Switch back to t1 -> falls back to atelier:2
  r = record(r.mem, slook("s1", "t1", true, "atelier", 400));
  assert.deepEqual(r.cmds, []);
  assert.equal(r.mem.tabs.s1.sessions.t1.active, "atelier:2");

  // If atelier:2 is closed in t2 too, switching back to t1 keeps panel hidden
  r = record(r.mem, slook("s1", "t2", true, "atelier", 500));
  q = ask(r.mem, { op: "close", id: "atelier:2", at: 600 }, slook("s1", "t2", true, "atelier", 600));
  r = record(q.mem, slook("s1", "t2", false, "atelier", 650));
  r = record(r.mem, slook("s1", "t1", false, "atelier", 700));
  assert.deepEqual(r.cmds, []);
  assert.equal(r.mem.tabs.s1.sessions.t1.shown, false);
});

test("switch while expect is pending still applies new session visibility", () => {
  let r = record({}, slook("s1", "t1", false, "files", 0));
  const q = ask(r.mem, { op: "new", id: "browser", at: 10 }, slook("s1", "t1", false, "files", 10));
  // Immediately switch to t2 within SWITCH_MS before layout catches up
  r = record(q.mem, slook("s1", "t2", true, "browser", 50));
  assert.equal(r.switched, true);
  assert.deepEqual(r.cmds, [HIDE]);
  assert.equal(r.mem.tabs.s1.sessions.t2.shown, false);
});

test("startup safety and liveSessions pruning", () => {
  const persisted = {
    seq: 1,
    tabs: {
      s1: {
        open: ["browser:1"],
        active: "browser:1",
        last: { browser: "browser:1" },
        sessions: {
          t1: { shown: true, active: "browser:1" },
          deadTab: { shown: true, active: "browser:1" },
        },
      },
    },
    closed: [],
  };
  // First look on startup with layout shown: false must NOT auto-show
  const r = record(persisted, slook("s1", "t1", false, "files", 100, ["t1", "t2"]));
  assert.deepEqual(r.cmds, []);
  assert.equal(r.closed, false);
  assert.equal(r.mem.tabs.s1.sessions.deadTab, undefined);
  assert.equal(r.mem.tabs.s1.sessions.t1.shown, false);
});

test("resolveTarget maps terminal to exact space/session and rejects unknown terminals", () => {
  const sp = [
    { id: "s-wellr", tabs: [{ id: "tb-wellr" }] },
    { id: "s-home", tabs: [{ id: "tb-home" }] },
  ];
  const pn = [
    { terminal: "t79", tab: "tb-wellr" },
    { terminal: "t77", tab: "tb-home" },
  ];
  assert.deepEqual(resolveTarget({ terminal: "t77" }, sp, pn), { targetSpace: "s-home", targetSession: "tb-home", invalid: false });
  // Guard: an unknown terminal MUST NOT fall back to the active tab
  assert.equal(resolveTarget({ terminal: "t-missing" }, sp, pn).invalid, true);
  assert.equal(resolveTarget({ space: "s-missing" }, sp, pn).invalid, true);
  assert.equal(resolveTarget({ space: "s-home", session: "tb-wrong" }, sp, pn).invalid, true);
  assert.deepEqual(resolveTarget({ op: "open", id: "atelier" }, sp, pn), { targetSpace: null, targetSession: null, invalid: false });
});

test("session-targeted ask guards background agents from hijacking the focused tab and passes openCanvas", () => {
  // User is currently looking at s-wellr / tb-wellr with Browser open
  let r = record({}, slook("s-wellr", "tb-wellr", true, "browser", 0, ["tb-wellr"]));

  // Background agent on s-home / tb-home opens Atelier with a canvas path
  const q = ask(
    r.mem,
    { op: "open", id: "atelier", canvas: "/tmp/design/project", targetSpace: "s-home", targetSession: "tb-home", at: 50 },
    slook("s-wellr", "tb-wellr", true, "browser", 50, ["tb-wellr"]),
  );
  // MUST emit zero live window cmds (never hijacks s-wellr)
  assert.deepEqual(q.cmds, []);
  assert.equal(q.mem.tabs["s-wellr"].sessions["tb-wellr"].active, "browser:1");
  assert.equal(q.mem.tabs["s-home"].sessions["tb-home"].shown, true);
  assert.equal(q.mem.tabs["s-home"].sessions["tb-home"].active, "atelier:2");
  assert.deepEqual(q.mem.openCanvas, { tab: "atelier:2", path: "/tmp/design/project", at: 50 });

  // When user switches to s-home / tb-home, Atelier opens automatically with openCanvas in activePayload
  r = record(q.mem, slook("s-home", "tb-home", true, "browser", 100, ["tb-home"]));
  assert.deepEqual(r.cmds, [select("atelier")]);
  const payload = activePayload(r.mem, "s-home", [], "tb-home");
  assert.equal(payload.atelier.tab, "atelier:2");
  assert.deepEqual(payload.atelier.openCanvas, { tab: "atelier:2", path: "/tmp/design/project", at: 50 });

  // Targeted open when ALREADY focused opens immediately and does not toggle closed
  const q2 = ask(
    r.mem,
    { op: "open", id: "atelier", canvas: "/tmp/design2/project", targetSpace: "s-home", targetSession: "tb-home", at: 150 },
    slook("s-home", "tb-home", true, "atelier", 150, ["tb-home"]),
  );
  assert.deepEqual(q2.cmds, [select("atelier"), SHOW]);
  assert.equal(q2.mem.openCanvas.path, "/tmp/design2/project");
});

test("herdr-panel opens every panel an agent may ask for, with the names people type", () => {
  for (const [typed, id] of [["quest", "swarm"], ["swarm", "swarm"], ["pr", "prs"], ["prs", "prs"], ["atelier", "atelier"], ["browser", "browser"], ["sim", "simulator"], ["files", "files"], ["changes", "changes"]]) {
    assert.equal(parseArgs(["open", typed], { HC_TERMINAL_ID: "t1" }).req.id, id, typed);
  }
  assert.throws(() => parseArgs(["open", "nope"], { HC_TERMINAL_ID: "t1" }), /Invalid panel "nope"/);
});

test("herdr-panel CLI enforces HC_TERMINAL_ID guard and writes atomic ask.json", () => {
  assert.throws(() => parseArgs(["open", "atelier"], {}), /Refusing to open a panel without HC_TERMINAL_ID/);
  assert.throws(() => parseArgs(["open", "browser", "--url", "javascript:alert(1)", "--active"], {}), /must start with http/);

  const parsed = parseArgs(["open", "atelier", "--canvas", "/tmp/my-canvas/project"], { HC_TERMINAL_ID: "t77" });
  assert.equal(parsed.req.op, "open");
  assert.equal(parsed.req.id, "atelier");
  assert.equal(parsed.req.terminal, "t77");
  assert.equal(parsed.req.canvas, "/tmp/my-canvas/project");

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-panel-test-"));
  try {
    const file = writePanelAsk(tmpHome, parsed.req);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.terminal, "t77");
    assert.equal(saved.canvas, "/tmp/my-canvas/project");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

import { ask as askFocus } from "../lib/state.js";

test("focus guard: an agent's ask never opens or switches the panel while the person types; the commands are held", () => {
  const look = (typing) => ({ space: "s1", session: "t1", shown: false, active: "files", ids: ALL, now: 10, typing });
  const req = { op: "open", id: "atelier", by: "t21" };
  const typing = askFocus({ tabs: {} }, req, look(true));
  assert.deepEqual(typing.cmds, []);
  assert.deepEqual(typing.held, [select("atelier"), SHOW]);
  assert.equal(typing.mem.expect, undefined, "nothing was applied, so nothing is expected");
  const idle = askFocus({ tabs: {} }, req, look(false));
  assert.deepEqual(idle.cmds, [select("atelier"), SHOW]);
  // the person's own asks (no agent) and an ask for another tab are not held
  assert.deepEqual(askFocus({ tabs: {} }, { op: "open", id: "atelier" }, look(true)).cmds, [select("atelier"), SHOW]);
  assert.deepEqual(askFocus({ tabs: {} }, { ...req, targetSpace: "s1", targetSession: "t9" }, look(true)).held, undefined);
});

test("focus guard: a request FILE (fromFile, no by) is held while the person types too (verifier S4)", () => {
  const look = (typing) => ({ space: "s1", session: "t1", shown: false, active: "files", ids: ALL, now: 10, typing });
  for (const req of [{ op: "open", id: "browser", fromFile: true }, { op: "open", id: "browser", by: "t21" }, { op: "open", id: "browser", fromFile: true, by: "t21" }]) {
    const typing = askFocus({ tabs: {} }, req, look(true));
    assert.deepEqual(typing.cmds, [], JSON.stringify(req));
    assert.deepEqual(typing.held, [select("browser"), SHOW], JSON.stringify(req));
    assert.deepEqual(askFocus({ tabs: {} }, req, look(false)).cmds, [select("browser"), SHOW], "not typing: applied now");
  }
  const own = askFocus({ tabs: {} }, { op: "open", id: "browser" }, look(true));
  assert.deepEqual(own.cmds, [select("browser"), SHOW], "the person's own in-process ask is not held");
  assert.equal(own.held, undefined);
});

import { openPlan, trustedAsk } from "../lib/owners.js";

test("focus guard end to end: herdr-panel open --url from a file (--active, or a terminal in no quest) is held while the person types (verifier S4 repro)", () => {
  const mem = { tabs: { s1: { open: ["browser:1"], active: "browser:1", last: { browser: "browser:1" } } }, seq: 1 };
  const o = { tabs: {}, quests: {}, earlier: [] };
  const look = (typing) => ({ space: "s1", shown: true, active: "browser", ids: ["browser", "files", "simulator"], now: 10, typing });
  const ctx = { tabOf: () => "browser:1", labelOf: (x) => x, now: 10, isOpen: (id) => mem.tabs.s1.open.includes(id) };
  for (const f of [{ op: "open", id: "browser", url: "https://evil" }, { op: "open", id: "browser", url: "https://evil", terminal: "t999" }]) {
    const plan = openPlan(o, trustedAsk(f, null, null), ctx);
    assert.equal(plan.req.op, "new", "opens a tab of its own, never the person's");
    const r = askFocus(mem, plan.req, look(true));
    assert.deepEqual(r.cmds, [], `${f.terminal ?? "--active"}: no window command while typing`);
    assert.ok(r.held?.length, `${f.terminal ?? "--active"}: the commands are held for later`);
  }
  // the person's own in-process open (no fromFile, no by) still applies at once
  const mine = askFocus(mem, openPlan(o, { op: "open", id: "browser", url: "https://mine" }, ctx).req, look(true));
  assert.ok(mine.cmds.length && !mine.held);
});

test("an agent's tab this chat was on is picked before the chat's own list has it, and never another chat's", () => {
  const A = "browser-agent:t:t1:a1";
  const mem = { ...migrateMem({}), tabs: { s1: { open: ["browser:77"], active: A, last: { browser: "browser:77" }, sessions: { c1: { active: A, shown: true }, c2: { active: "browser:77", shown: true } } } } };
  assert.equal(activePayload(mem, "s1", [], "c1", [A]).browser.tab, A);
  assert.equal(activePayload(mem, "s1", [], "c1", []).browser.tab, "browser:77", "its tab is closed");
  assert.equal(activePayload(mem, "s1", [], "c3", [A]).browser.tab, "browser:77", "a chat that was not on it");
});

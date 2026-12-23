import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

function makeEl() {
  const proxy = new Proxy({}, {
    get(_t, prop) {
      if (prop === "then") return undefined;
      return () => proxy;
    },
  });
  return proxy;
}

const ls = new Map();
globalThis.localStorage = {
  getItem: (k) => (ls.has(k) ? ls.get(k) : null),
  setItem: (k, v) => { ls.set(k, String(v)); },
  removeItem: (k) => { ls.delete(k); },
  clear: () => { ls.clear(); },
};
globalThis.window = {
  viewport_size: () => ({ width: 1200, height: 800 }),
};

const sharedStore = new Map();
let checkingFlag = true;
let setSharedImpl = null;
let mockLayout = { id: "root", type: "row", children: [] };

globalThis.__atelierHooks = {
  appHome: () => "/tmp/herdr-atelier-test",
  checking: () => checkingFlag,
  readTextFile: async () => null,
  writeTextFile: async () => {},
  exec: async () => ({ stdout: "", stderr: "", code: 0 }),
  shared: (k) => sharedStore.get(k),
  setShared: (k, v) => {
    if (setSharedImpl) return setSharedImpl(k, v);
    if (v == null) sharedStore.delete(k);
    else sharedStore.set(k, v);
  },
  layout: () => mockLayout,
  run: () => {},
  agents: () => [],
  terminals: () => [],
  spaces: () => [],
  panes: () => [],
  focused: () => null,
};

const STUBS = {
  "gpui-kit": `
    export class View {}
    export const div = () => globalThis.__atelierMakeEl();
    export const svg = () => globalThis.__atelierMakeEl();
  `,
  "gpui-base": `
    export const h_flex = () => globalThis.__atelierMakeEl();
    export const v_flex = () => globalThis.__atelierMakeEl();
    export const InputState = { new: () => ({ on() {}, value: () => "", set_value() {} }) };
    export const Input = { new: () => globalThis.__atelierMakeEl() };
  `,
  "herdr": `
    export const exec = (...a) => globalThis.__atelierHooks.exec(...a);
    export const appHome = () => globalThis.__atelierHooks.appHome();
    export const checking = () => globalThis.__atelierHooks.checking();
    export const theme = () => ({
      background: "#111", foreground: "#eee", muted: "#888", dim: "#666",
      border: "#333", hover: "#222", selected: "#333", raised: "#222",
      popover: "#1c1c1c", input: "#333", accent: "#48f",
    });
    export const settings = () => ({ zoom: 1 });
    export const shared = (k) => globalThis.__atelierHooks.shared(k);
    export const setShared = (k, v) => globalThis.__atelierHooks.setShared(k, v);
    export const layout = () => globalThis.__atelierHooks.layout();
    export const run = (...a) => globalThis.__atelierHooks.run(...a);
    export const closeOverlay = () => {};
    export const props = () => ({});
    export const pickFolder = async () => null;
    export const nextCommand = () => new Promise(() => {});
    export const readTextFile = (p) => globalThis.__atelierHooks.readTextFile(p);
    export const writeTextFile = (p, c) => globalThis.__atelierHooks.writeTextFile(p, c);
    export const agents = () => globalThis.__atelierHooks.agents();
    export const terminals = () => globalThis.__atelierHooks.terminals();
    export const spaces = () => globalThis.__atelierHooks.spaces();
    export const panes = () => globalThis.__atelierHooks.panes();
    export const focused = () => globalThis.__atelierHooks.focused();
  `,
};

globalThis.__atelierMakeEl = makeEl;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in STUBS) return { shortCircuit: true, url: `stub://${specifier}` };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("stub://")) {
      return { shortCircuit: true, format: "module", source: STUBS[url.slice(7)] };
    }
    return nextLoad(url, context);
  },
});

const N = await import("../mod/native.js");
const { default: Atelier } = await import("../mod/main.js");

function makeCx(opts = {}) {
  const spawns = [];
  let notifyCount = 0;
  const cx = {
    focus_handle: () => ({ focus() {} }),
    timer: {
      after: () => ({ cancel() {} }),
      every: () => ({ cancel() {} }),
    },
    spawn: (fn) => {
      if (opts.throwOnSpawn) throw new Error("cx.spawn not allowed in render");
      spawns.push(fn);
    },
    notify: () => {
      if (opts.throwOnNotify) throw new Error("cx.notify not allowed");
      notifyCount++;
    },
  };
  return { cx, spawns, get notifyCount() { return notifyCount; } };
}

function makeFakeSock() {
  const sent = [];
  return {
    sent,
    async write(s) {
      for (const line of String(s).split("\n")) {
        if (line.trim()) sent.push(JSON.parse(line));
      }
    },
    close() {},
  };
}

function makeView({ act = undefined } = {}) {
  sharedStore.clear();
  ls.clear();
  setSharedImpl = null;
  checkingFlag = true;
  if (act !== undefined) {
    if (act === null) sharedStore.delete("panel.active");
    else sharedStore.set("panel.active", act);
  }
  const { cx, spawns } = makeCx();
  const v = new Atelier();
  v.init(null, cx);
  spawns.length = 0;
  v.poll = N.initialPoll();
  v.lastPlace = { shown: true, top: 0, right: 0 };
  v.stopped = false;
  v.sock = makeFakeSock();
  v.q = Promise.resolve();
  return { v, cx, spawns };
}

test("native helpers resolveActiveTab and shouldRetryCanvas cover panel.active and retry bounds", () => {
  assert.equal(typeof N.resolveActiveTab, "function");
  assert.equal(typeof N.shouldRetryCanvas, "function");

  // Standalone (panel-header absent) keeps atelier:1 fallback
  assert.equal(N.resolveActiveTab(null), "atelier:1");
  assert.equal(N.resolveActiveTab(undefined), "atelier:1");

  // panel.active exists with atelier: null -> null (no phantom atelier:1)
  assert.equal(N.resolveActiveTab({ browser: { tab: "browser:1" }, atelier: null, closed: [] }), null);
  assert.equal(N.resolveActiveTab({ atelier: null, closed: [] }), null);

  // panel.active names an Atelier tab
  assert.equal(N.resolveActiveTab({ atelier: { tab: "atelier:31" }, closed: [] }), "atelier:31");

  // shouldRetryCanvas gates
  const baseTab = { created: true, canvas: null, opening: false, openAttempts: 0, retryAt: 0 };
  assert.equal(N.shouldRetryCanvas(baseTab, "/tmp/canvas", 1000), true);
  assert.equal(N.shouldRetryCanvas({ ...baseTab, created: false }, "/tmp/canvas", 1000), false);
  assert.equal(N.shouldRetryCanvas({ ...baseTab, canvas: { id: "c1" } }, "/tmp/canvas", 1000), false);
  assert.equal(N.shouldRetryCanvas({ ...baseTab, opening: true }, "/tmp/canvas", 1000), false);
  assert.equal(N.shouldRetryCanvas(baseTab, null, 1000), false);
  assert.equal(N.shouldRetryCanvas(baseTab, "relative/path", 1000), false);
  assert.equal(N.shouldRetryCanvas({ ...baseTab, retryAt: 2000 }, "/tmp/canvas", 1000), false);
  assert.equal(N.shouldRetryCanvas({ ...baseTab, openAttempts: 3 }, "/tmp/canvas", 1000), false);
});

test("Atelier render(cx) is pure: never calls syncPanelTabs, publishTitles, cx.notify, cx.spawn, or setShared", () => {
  const { v } = makeView({ act: { atelier: { tab: "atelier:31" }, closed: [] } });
  const sock = v.sock;
  let syncCalls = 0;
  let publishCalls = 0;
  v.syncPanelTabs = () => { syncCalls++; };
  v.publishTitles = () => { publishCalls++; };
  setSharedImpl = () => { throw new Error("setShared not allowed in render"); };

  const throwingCx = makeCx({ throwOnNotify: true, throwOnSpawn: true }).cx;
  const el = v.render(throwingCx);
  assert.ok(el);
  assert.equal(syncCalls, 0);
  assert.equal(publishCalls, 0);
  assert.equal(sock.sent.length, 0);
});

test("Atelier setStatus safely ignores throwing cx.notify", () => {
  const { v } = makeView({ act: { atelier: { tab: "atelier:31" }, closed: [] } });
  const tab = v.getTab("atelier:31");
  assert.doesNotThrow(() => {
    v.setStatus("Opening...", { notify() { throw new Error("re-entrant notify"); } }, tab);
  });
  assert.equal(tab.status, "Opening...");
  // Null-safe when tab is missing
  assert.doesNotThrow(() => {
    v.setStatus("Idle", { notify() {} }, null);
  });
});

test("syncPanelTabs skips atelier:1 fallback when panel.active exists with atelier: null", async () => {
  const { v, cx } = makeView({ act: { browser: { tab: "browser:1" }, atelier: null, closed: [] } });
  assert.equal(v.activeTabId, null);
  assert.equal(v.tabs.size, 0);

  v.syncPanelTabs(cx);
  await v.q;
  assert.equal(v.activeTabId, null);
  assert.equal(v.tabs.size, 0);
  assert.equal(v.sock.sent.length, 0);

  // Standalone (panel.active absent) falls back to atelier:1
  sharedStore.delete("panel.active");
  v.syncPanelTabs(cx);
  await v.q;
  assert.equal(v.activeTabId, "atelier:1");
  assert.equal(v.tabs.has("atelier:1"), true);
  assert.deepEqual(v.sock.sent[0], { op: "tab", id: "atelier:1", url: "about:blank" });
});

test("syncPanelTabs retries created tab without canvas respecting retryAt and max 3 attempts", async () => {
  const { v, cx, spawns } = makeView({ act: { atelier: { tab: "atelier:31" }, closed: [] } });
  v.savedCanvases["atelier:31"] = "/tmp/swarm";
  const t = v.getTab("atelier:31");
  t.created = true;
  t.canvas = null;
  t.opening = false;
  t.openAttempts = 1;
  t.retryAt = Date.now() + 60_000;
  v.selectedHelperTab = "atelier:31";

  v.syncPanelTabs(cx);
  assert.equal(spawns.length, 0);

  t.retryAt = 0;
  const openCalls = [];
  v.openCanvas = async (path, _cx, tabId) => { openCalls.push({ path, tabId }); };
  v.syncPanelTabs(cx);
  assert.equal(spawns.length, 1);
  await spawns[0](cx);
  assert.deepEqual(openCalls, [{ path: "/tmp/swarm", tabId: "atelier:31" }]);

  // Verify real openCanvas failure bookkeeping sets retryAt, increments openAttempts, clears opening, stops at 3
  const { v: v2, cx: cx2 } = makeView({ act: { atelier: { tab: "atelier:31" }, closed: [] } });
  v2.savedCanvases["atelier:31"] = "/tmp/swarm";
  v2.atelierd = async () => { throw new Error("atelierd offline"); };
  const t2 = v2.getTab("atelier:31");
  t2.created = true;
  v2.selectedHelperTab = "atelier:31";

  for (let attempt = 1; attempt <= 3; attempt++) {
    t2.retryAt = 0;
    const before = Date.now();
    await v2.openCanvas("/tmp/swarm", cx2, "atelier:31");
    assert.equal(t2.opening, false);
    assert.equal(t2.canvas, null);
    assert.equal(t2.openAttempts, attempt);
    assert.ok(t2.retryAt >= before + 2000 * attempt - 50);
  }
  t2.retryAt = 0;
  assert.equal(N.shouldRetryCanvas(t2, "/tmp/swarm", Date.now()), false);
});

test("syncPanelTabs preserves t7f openCanvas trigger on new and existing tabs without re-triggering", async () => {
  const act = { atelier: { tab: "atelier:35", openCanvas: { tab: "atelier:35", path: "/tmp/prs", at: 1000 } }, closed: [] };
  const { v, cx, spawns } = makeView({ act });
  const opens = [];
  v.openCanvas = async (path, _cx, tabId) => { opens.push({ path, tabId }); };

  // Newly created tab opens requested path
  v.syncPanelTabs(cx);
  assert.equal(v.lastOpenCanvasAt, 1000);
  assert.equal(spawns.length, 1);
  await spawns[0](cx);
  assert.deepEqual(opens, [{ path: "/tmp/prs", tabId: "atelier:35" }]);

  // Simulate already loaded canvas; repeat tick with same at=1000 does NOT re-open
  v.getTab("atelier:35").canvas = { id: "c1", path: "/tmp/prs" };
  v.syncPanelTabs(cx);
  assert.equal(spawns.length, 1);

  // New openCanvas stamp on existing tab opens new path
  act.atelier.openCanvas = { tab: "atelier:35", path: "/tmp/prs-2", at: 2000 };
  v.syncPanelTabs(cx);
  assert.equal(v.lastOpenCanvasAt, 2000);
  assert.equal(spawns.length, 2);
  await spawns[1](cx);
  assert.deepEqual(opens, [
    { path: "/tmp/prs", tabId: "atelier:35" },
    { path: "/tmp/prs-2", tabId: "atelier:35" },
  ]);
});

test("pollOverlays drives tab switch from timer, calls place(), and notifies", async () => {
  const { v } = makeView({ act: { atelier: { tab: "atelier:35" }, closed: [] } });
  const tickCx = makeCx();
  v.syncPanelTabs(tickCx.cx);
  await v.q;
  assert.equal(v.activeTabId, "atelier:35");

  let placeCalls = 0;
  const origPlace = v.place.bind(v);
  v.place = () => { placeCalls++; return origPlace(); };

  sharedStore.set("panel.active", { atelier: { tab: "atelier:31" }, closed: [] });
  v.pollOverlays(tickCx.cx);
  await v.q;

  assert.equal(v.activeTabId, "atelier:31");
  assert.equal(placeCalls >= 1, true);
  assert.equal(tickCx.notifyCount >= 1, true);
  assert.ok(v.sock.sent.some((m) => m.op === "tab" && m.id === "atelier:31"));
});

test("publishTitles says which canvas each tab shows, only from a connected copy", () => {
  const { v } = makeView();
  v.savedCanvases = { "atelier:2": "/c/two" };
  v.tabs = new Map([["atelier:1", { canvas: { path: "/c/one", id: "aaaaaaaaaaaa" } }], ["atelier:2", { canvas: null }]]);
  v.lastPublishedTabs = "";
  v.sock = null;
  v.publishTitles();
  assert.equal(sharedStore.get("atelier.tabs"), undefined);
  v.sock = {};
  v.publishTitles();
  assert.deepEqual(sharedStore.get("atelier.tabs").keys, { "atelier:1": "atelier:aaaaaaaaaaaa" });
  assert.deepEqual(Object.keys(sharedStore.get("atelier.tabs").titles).sort(), ["atelier:1", "atelier:2"]);
});

// ---- the marks agents draw (shell/marks.js): panel.marks, Clear marks, agents that ended ----

function drawnView() {
  const made = makeView({ act: { atelier: { tab: "atelier:1" }, closed: [] } }), { v, cx } = made;
  v.tabs = new Map(["atelier:1", "atelier:2", "atelier:3"].map((id, i) => [id, { ...v.getTab("atelier:1"), id, created: true, canvas: { path: `/c/${i}`, id: i < 2 ? "same" : "other" }, marks: [] }]));
  v.selectedHelperTab = "atelier:1";
  const drew = (id, by) => v.event({ op: "shell", id, data: { type: "marks", by } }, cx);
  const cleared = async () => { await v.q; const out = v.sock.sent.filter((m) => m.ref === "shell-marks").map((m) => [m.id, m.args.by]); v.sock.sent.length = 0; return out; };
  return { ...made, drew, cleared, marks: () => sharedStore.get("panel.marks") };
}

test("panel.marks has a canvas while it has marks; the other panels' keys stay", () => {
  const { v, cx, drew, marks } = drawnView();
  sharedStore.set("panel.marks", { "browser:x": true, "atelier:old": true });
  drew("atelier:1", ["t7"]);
  assert.deepEqual(marks(), { "browser:x": true, "atelier:same": true }, "and one of an earlier session goes");
  sharedStore.set("panel.marks", { ...marks(), "sim:y": true });
  drew("atelier:3", ["t7", "t8"]);
  assert.deepEqual(marks(), { "browser:x": true, "sim:y": true, "atelier:same": true, "atelier:other": true });
  let writes = 0;
  setSharedImpl = () => { writes++; };
  drew("atelier:3", ["t8"]);
  assert.equal(writes, 0, "nothing new to say");
  setSharedImpl = null;
  drew("atelier:1", []);
  assert.deepEqual(marks(), { "browser:x": true, "sim:y": true, "atelier:other": true });
  sharedStore.set("panel.active", { atelier: { tab: "atelier:1" }, closed: [{ kind: "atelier", id: "atelier:3", at: 5 }] });
  v.syncPanelTabs(cx);
  assert.deepEqual(marks(), { "browser:x": true, "sim:y": true }, "its tab closed");
});

test("Clear marks clears the tab's canvas once per press, in every tab that shows it", async () => {
  const { v, cx, cleared } = drawnView();
  v.pollOverlays(cx);
  assert.deepEqual(await cleared(), []);
  sharedStore.set("panel.clearMarks", { tab: "atelier:2", at: 50 });
  v.pollOverlays(cx);
  v.pollOverlays(cx);
  assert.deepEqual(await cleared(), [["atelier:1", null], ["atelier:2", null]]);
  assert.equal(sharedStore.get("panel.drive"), undefined, "a tab nobody drives");
  sharedStore.set("panel.clearMarks", { tab: "browser:1", at: 60 });
  v.pollOverlays(cx);
  sharedStore.set("panel.clearMarks", { tab: "atelier:2", at: 40 });
  v.pollOverlays(cx);
  assert.deepEqual(await cleared(), [], "another panel's, and an old one");
});

test("the marks of an agent that ended go; with no list of terminals nothing does", async () => {
  const { v, drew, cleared, marks } = drawnView(), H = globalThis.__atelierHooks;
  drew("atelier:1", ["t7", "t8", "t9", ""]);
  v.endedMarks();
  assert.deepEqual(await cleared(), []);
  H.terminals = () => [{ address: "t7", state: "live" }, { address: "t8", state: "finished" }];
  v.endedMarks();
  assert.deepEqual(await cleared(), [["atelier:1", ["t8", "t9"]]]);
  v.endedMarks();
  assert.deepEqual(await cleared(), [], "asked once");
  H.terminals = () => [{ address: "t1", state: "live" }];
  v.endedMarks();
  assert.deepEqual(await cleared(), [["atelier:1", ["t7"]]]);
  assert.deepEqual(marks(), { "atelier:same": true }, "an agent without a terminal still has one there");
  H.terminals = () => [];
});

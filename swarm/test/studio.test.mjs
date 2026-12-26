// Swarm Studio unit tests: pure view-state, index.json sync, native agy fallback, studio snapshot, and GPUI render invariants.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import module from "node:module";
import {
  assignBays,
  planBriefMarkdown,
  planFileOf,
  buildStudioViewState,
  deriveProgress,
  deriveRoutingWires,
  filterBoardPosts,
  pickNextProvider,
  proofOf,
} from "../mod/view-state.js";
import {
  appendPost,
  readNativeAgySwarms,
  swarmIndexPath,
  writeMembers,
  writePlan,
} from "../lib/store.mjs";
import { createServer } from "../bin/herdr-swarm.mjs";

function mkTmp(prefix = "swarm-studio-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("view-state places verifier on Verifier Bench, builders on Bays 1-3, and respects zero-agy failover", () => {
  const snapshot = {
    ok: true,
    availableProviders: ["claude", "codex"],
    defaultFailoverOrder: { claude: ["agy", "codex"], codex: ["claude", "agy"], agy: ["claude", "codex"] },
    swarms: [{ swarmId: "auth-1", title: "Auth Refactor", activeCount: 3 }],
    selected: {
      swarmId: "auth-1",
      source: "herdr-swarm",
      readOnly: false,
      plan: {
        title: "Auth Refactor",
        cwd: "/tmp/repo",
        coordinator: { provider: "claude", terminal: "t1" },
        tasks: [
          { id: "t1", title: "Build OAuth endpoint", owner: "api", status: "done" },
          { id: "t2", title: "Verify login flow", owner: "qa", status: "working" },
        ],
      },
      members: {
        api: { name: "api", role: "builder", provider: "codex", workspace: "worktree", terminal: "t2", chatId: "c-2", status: "waiting" },
        ui: { name: "ui", role: "builder", provider: "claude", workspace: "worktree", terminal: "t3", chatId: "c-3", status: "working", rateLimit: { message: "quota reached" } },
        qa: { name: "qa", role: "verifier", provider: "codex", workspace: "reviewer", terminal: "t4", chatId: "c-4", status: "working" },
      },
      posts: [
        { seq: 1, ts: 1000, from: "coordinator", to: ["api", "ui"], text: "Start auth split", kind: "brief" },
        { seq: 2, ts: 2000, from: "api", to: ["qa"], text: "Done OAuth route, @qa please verify", kind: "message" },
      ],
      stall: null,
      rateLimited: ["ui"],
      failoverSuggestions: [{ name: "ui", currentProvider: "claude", suggestedProvider: "codex" }],
    },
  };

  const st = buildStudioViewState(snapshot, { mode: "live", filter: "all", focusedMember: "ui" }, 5000);
  assert.equal(st.empty, false);
  assert.equal(st.workers.find((w) => w.name === "qa")?.bay?.slot, "verifier");
  assert.equal(st.workers.find((w) => w.name === "api")?.bay?.slot, "bay-1");
  assert.equal(st.workers.find((w) => w.name === "ui")?.bay?.slot, "bay-2");
  assert.equal(st.progress.doneCount, 1);
  assert.equal(st.progress.totalCount, 2);
  assert.ok(st.progress.pct >= 50 && st.progress.pct <= 70);
  assert.equal(st.focused.name, "ui");
  assert.equal(st.focused.fallbackProvider, "codex");
  assert.equal(st.focused.canSwitch, true);
  assert.equal(st.alert.kind, "rate_limit");
  assert.match(st.alert.actionLabel, /Codex/);
  assert.ok(st.wires.length >= 1);
  assert.equal(st.wires[0].from, "api");
  assert.equal(st.wires[0].to, "qa");

  const briefWires = deriveRoutingWires(snapshot.selected, st.allNodes, "brief");
  assert.equal(briefWires.length, 3);

  const filtered = filterBoardPosts(snapshot.selected.posts, "qa", 5000);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].seq, 2);
  assert.equal(filtered[0].tag, "done");
});

test("view-state handles empty state and read-only native agy swarm cleanly", () => {
  const empty = buildStudioViewState({ availableProviders: ["codex"], swarms: [], selected: null });
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.availableProviders, ["codex"]);

  const native = buildStudioViewState({
    availableProviders: ["agy"],
    swarms: [{ swarmId: "agy:abc", title: "Native Swarm", readOnly: true, source: "agy-native" }],
    selected: {
      swarmId: "agy:abc",
      source: "agy-native",
      readOnly: true,
      plan: { title: "Native Swarm", coordinator: { provider: "agy" } },
      members: { w1: { name: "w1", role: "worker", provider: "agy", status: "working" } },
      posts: [],
    },
  });
  assert.equal(native.readOnly, true);
  assert.equal(native.focused.canSwitch, false);
  assert.equal(native.focused.canKill, false);
  assert.equal(pickNextProvider("agy", ["agy"]), null);
});

test("store syncIndex writes compact index.json and readNativeAgySwarms parses .system_generated/swarm", () => {
  const tmp = mkTmp();
  const brain = path.join(tmp, "brain");
  try {
    writePlan(tmp, "alpha-1", {
      title: "Alpha",
      cwd: "/tmp/proj",
      coordinator: { provider: "claude", terminal: "t9" },
      updatedAt: 1000,
    });
    writeMembers(tmp, "alpha-1", {
      members: {
        w1: { name: "w1", provider: "codex", status: "working", rateLimit: { message: "429" } },
      },
    });
    appendPost(tmp, "alpha-1", { from: "w1", to: ["coordinator"], text: "Working on API" });

    const idx = JSON.parse(fs.readFileSync(swarmIndexPath(tmp), "utf8"));
    assert.equal(idx.swarms.length, 1);
    assert.equal(idx.swarms[0].swarmId, "alpha-1");
    assert.deepEqual(idx.swarms[0].providers, ["claude", "codex"]);
    assert.equal(idx.swarms[0].rateLimitedCount, 1);

    const nativeDir = path.join(brain, "conv-12345678", ".system_generated", "swarm");
    fs.mkdirSync(nativeDir, { recursive: true });
    fs.writeFileSync(path.join(nativeDir, "overview.json"), JSON.stringify({ title: "Agy Native", goal: "Ship UI" }));
    fs.writeFileSync(path.join(nativeDir, "roster.json"), JSON.stringify({ members: [{ name: "builder-1", role: "builder", status: "working" }] }));
    fs.writeFileSync(path.join(nativeDir, "board.jsonl"), `${JSON.stringify({ from: "builder-1", to: ["coordinator"], text: "Done" })}\n`);

    const found = readNativeAgySwarms({ brainDir: brain });
    assert.equal(found.length, 1);
    assert.equal(found[0].readOnly, true);
    assert.equal(found[0].title, "Agy Native");
    assert.equal(found[0].members["builder-1"].provider, "agy");
    assert.equal(found[0].posts.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("createServer().runStudioSnapshot returns combined live swarm + available providers without agy", async () => {
  const tmp = mkTmp();
  try {
    const srv = createServer({
      appHome: tmp,
      exec: async (cmd, args) => {
        if (cmd === "hc" && args[0] === "ls") return { code: 0, stdout: "[]", stderr: "" };
        if (cmd === "which" && args[0] === "codex") return { code: 0, stdout: "/usr/local/bin/codex\n", stderr: "" };
        if (cmd === "codex" && args[0] === "--version") return { code: 0, stdout: "codex 1.0", stderr: "" };
        return { code: 127, stdout: "", stderr: "not found" };
      },
    });
    const plan = await srv.callTool("swarm_plan", { title: "Zero Agy Swarm", cwd: "/tmp/zero" });
    const snap = await srv.runStudioSnapshot({ cwd: "/tmp/zero" });
    assert.equal(snap.ok, true);
    assert.deepEqual(snap.availableProviders, ["codex"]);
    assert.equal(snap.selected.swarmId, plan.swarmId);
    assert.equal(snap.selected.readOnly, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SwarmStudio GPUI mod renders cleanly under bare dark/light themes, enforces single-use elements, and keeps render() pure", async () => {
  const execCalls = [];
  const openOverlays = [];
  const renderedIds = new Set();

  function makeEl(kind, initial = null) {
    const node = { kind, id: null, text: initial, children: [], handlers: {}, consumed: false };
    const proxy = new Proxy(node, {
      get(target, prop) {
        if (prop === "__node") return target;
        if (prop === "id") return (v) => { target.id = v; renderedIds.add(v); return proxy; };
        if (prop === "child") return (c) => {
          if (c && c.__node) {
            assert.equal(c.__node.consumed, false, `GPUI element reused twice (${c.__node.kind} ${c.__node.id || ""})`);
            c.__node.consumed = true;
          }
          target.children.push(c);
          return proxy;
        };
        if (prop === "children") return (arr) => {
          for (const c of arr || []) {
            if (c && c.__node) {
              assert.equal(c.__node.consumed, false, `GPUI element reused twice (${c.__node.kind} ${c.__node.id || ""})`);
              c.__node.consumed = true;
            }
            target.children.push(c);
          }
          return proxy;
        };
        if (prop === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
        if (prop === "on_click") return (fn) => { target.handlers.click = fn; return proxy; };
        if (prop === "on_size_change") return (fn) => { target.handlers.size = fn; return proxy; };
        if (prop === "on_scroll_wheel") return (fn) => { target.handlers.wheel = fn; return proxy; };
        if (prop === "loop") return (what, o) => { (globalThis.__testLoops ??= []).push({ id: target.id, what, ...o }); return proxy; };
        if (prop === "hover") return () => proxy;
        return (...args) => { (target.ops ??= {})[prop] = args; return proxy; };
      },
    });
    return proxy;
  }

  const findNode = (el, id) => { let hit = null; const go = (e) => { const n = e?.__node; if (!n || hit) return; if (n.id === id) hit = n; n.children.forEach(go); }; go(el); return hit; };
  const imagesIn = (el) => { const out = []; const go = (e) => { const n = e?.__node ?? e; if (n?.kind === "image") out.push(n.text); n?.children?.forEach(go); }; go(el); return out; };

  let currentTheme = { background: "#111218", foreground: "#f4f4f5", muted: "#a1a1aa", border: "#2a2d3a" };
  let notifyCount = 0;
  let spawnCount = 0;

  const gpuiKitSrc = `
    export class View {}
    export const div = () => globalThis.__testMakeEl("div");
    export const image = (p) => globalThis.__testMakeEl("image", p);
    export const svg = (p) => globalThis.__testMakeEl("svg", p);
  `;
  const gpuiBaseSrc = `
    export const h_flex = () => globalThis.__testMakeEl("h_flex");
    export const v_flex = () => globalThis.__testMakeEl("v_flex");
    export const ScrollHandle = { new: () => ({}) };
    export const TextView = { markdown: (id, md) => globalThis.__testMakeEl("textview").id(id).text(md) };
    export const Button = { new: (id) => globalThis.__testMakeEl("button").id(id) };
    export const Popover = { new: (id) => globalThis.__testMakeEl("popover").id(id) };
    export const InputState = {
      new: (opts) => {
        let val = "";
        const listeners = {};
        return {
          value: () => val,
          set_value: (v) => { val = String(v ?? ""); },
          on: (ev, fn) => { listeners[ev] = fn; },
          emit: (ev, cx) => listeners[ev]?.({}, cx),
        };
      },
    };
    export const Input = { new: () => globalThis.__testMakeEl("input") };
  `;
  const herdrSrc = `
    export const appHome = () => "/tmp/herdr-test-home";
    export const home = () => "/Users/test";
    export const window = () => ({ visible: globalThis.__testVisible !== false });
    export const checking = () => false;
    export const closeOverlay = () => {};
    export const exec = async (cmd, args) => { globalThis.__testExecCalls.push([cmd, args]); if (globalThis.__testExecFail && args[0] === "approve") return globalThis.__testExecFail; return { code: 0, stdout: globalThis.__testReply || '{"ok":true}', stderr: "" }; };
    export const focused = () => globalThis.__testFocus || ({ terminal: "t1", tab: "tb1" });
    export const agents = () => globalThis.__testAgents || [{ address: "t1", tab: "tb1" }];
    export const nextCommand = () => new Promise((resolve) => { (globalThis.__testCommands ??= []).push(resolve); });
    export const notify = () => {};
    export const openOverlay = (o) => { globalThis.__testOverlays.push(o); return "ov-1"; };
    export const run = () => {};
    export const readTextFile = async (p) => { (globalThis.__testReads ??= []).push(p); return globalThis.__testPlanText ?? null; };
    export const writeTextFile = async () => null;
    export const shared = (k) => (globalThis.__testShared ??= {})[k] ?? null;
    export const setShared = (k, v) => { (globalThis.__testShared ??= {})[k] = v; globalThis.__testSetShared = (globalThis.__testSetShared || 0) + 1; return null; };
    export const spaces = () => [{ id: "s1", active: true, folder: "/tmp/repo" }];
    export const terminals = () => [{ address: "t2", labels: { "herdr-chat.chat": "c-2", "herdr-chat.provider": "codex" } }];
    export const theme = () => globalThis.__testTheme;
    export const settings = () => ({ zoom: globalThis.__testZoom ?? 1 });
    export const watchFolder = (dir) => {
      const w = { dir, cancelled: false };
      w.cancel = () => { w.cancelled = true; w.done = true; w.res?.([]); };
      if (globalThis.__testWatchReject) { const rp = Promise.reject(new Error("watch cap")); rp.catch(() => {}); rp.cancel = () => {}; globalThis.__testWatches.push(w); return rp; }
      const p = new Promise((res) => { w.res = res; w.fire = (paths = [dir + "/board.jsonl"]) => { w.done = true; res(paths); }; });
      p.cancel = () => w.cancel();
      globalThis.__testWatches.push(w);
      return p;
    };
  `;

  globalThis.__testWatches = [];
  globalThis.__testMakeEl = makeEl;
  globalThis.__testExecCalls = execCalls;
  globalThis.__testOverlays = openOverlays;
  globalThis.__testTheme = currentTheme;

  const hooks = module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "gpui-kit" || specifier === "gpui-base" || specifier === "herdr") {
        return { url: `test-mock:${specifier}`, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === "test-mock:gpui-kit") return { format: "module", source: gpuiKitSrc, shortCircuit: true };
      if (url === "test-mock:gpui-base") return { format: "module", source: gpuiBaseSrc, shortCircuit: true };
      if (url === "test-mock:herdr") return { format: "module", source: herdrSrc, shortCircuit: true };
      return nextLoad(url, context);
    },
  });

  try {
    const { default: SwarmStudio } = await import(`../mod/main.js?t=${Date.now()}`);
    const view = new SwarmStudio();
    const timers = { every: { cancelled: 0 }, after: { calls: [], cancelled: 0 } };
    const cx = {
      notify: () => { notifyCount += 1; },
      spawn: (fn) => { spawnCount += 1; void fn(cx); },
      timer: {
        every: () => ({ cancel: () => { timers.every.cancelled += 1; } }),
        after: (ms, fn) => { timers.after.calls.push({ ms, fn }); return { cancel: () => { timers.after.cancelled += 1; } }; },
      },
    };
    view.init({}, cx);
    assert.equal(timers.after.calls.length, 1, "init arms exactly one walk timer");
    // nextCommand() is a pending promise: one listener, however often the poll ticks.
    assert.equal(globalThis.__testCommands.length, 1, "init waits for key commands once");
    for (let i = 0; i < 5; i++) view.tick(cx);
    assert.equal(globalThis.__testCommands.length, 1, "tick never waits for commands itself");
    globalThis.__testCommands[0]("");
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(globalThis.__testCommands.length, 2, "a command re-arms the single listener");
    // The quest pill's feed: one setShared per change, removed when the chat has no quest.
    {
      const sel = { swarmId: "q9", plan: { title: "Q", tasks: [{ id: "a", title: "A", status: "done" }] }, members: {}, posts: [] };
      const n0 = globalThis.__testSetShared || 0;
      view.questPublished = true;
      view.publishQuest("t1|/x", sel, ["q9"]);
      view.publishQuest("t1|/x", sel, ["q9"]);
      assert.equal(globalThis.__testSetShared, n0 + 1, "unchanged quest is not published twice");
      assert.equal(globalThis.__testShared["swarm.quest"]["t1|/x"].planDone, true);
      // first publish of a session replaces the persisted map; a second copy's differing entry is not overwritten
      globalThis.__testShared["swarm.quest"] = { "old|/y": { swarmId: "gone", steps: [] } };
      view.questPublished = false;
      view.publishQuest("t1|/x", sel, ["q9"]);
      assert.deepEqual(Object.keys(globalThis.__testShared["swarm.quest"]), ["t1|/x"], "persisted map replaced on the first publish");
      const other = { ...sel, swarmId: "q8" };
      globalThis.__testShared["swarm.quest"]["t1|/x"] = { swarmId: "q8", title: "x", steps: [], doneCount: 0, totalCount: 1, complete: false };
      const nFlip = globalThis.__testSetShared;
      view.publishQuest("t1|/x", sel, ["q9", "q8"]);
      assert.equal(globalThis.__testSetShared, nFlip, "another copy's live entry for the same key is left alone");
      view.publishQuest("t1|/x", null, ["q9"]);
      assert.equal(globalThis.__testSetShared, nFlip + 1);
      assert.equal(globalThis.__testShared["swarm.quest"]["t1|/x"], undefined);
    }
    // Reset counters after init's initial refresh
    notifyCount = 0;
    spawnCount = 0;

    // A board change refreshes at once; switching swarm cancels the old watch and starts a new one.
    {
      const savedSnapshot = view.snapshot;
      const flush = () => new Promise((r) => setImmediate(r));
      globalThis.__testReply = JSON.stringify({ ok: true, swarms: [], selected: { swarmId: "s-a", source: "herdr-swarm", members: {}, posts: [] } });
      await flush(); // let init's first refresh settle
      view.watchSwarm("s-a", cx);
      assert.equal(globalThis.__testWatches.length, 1);
      assert.equal(globalThis.__testWatches[0].dir, "/tmp/herdr-test-home/data/herdr-swarm/s-a");
      view.watchSwarm("s-a", cx);
      assert.equal(globalThis.__testWatches.length, 1, "same swarm keeps its watch");
      view.polling = false;
      view.lastRefreshAt = 0;
      const before = globalThis.__testExecCalls.length;
      globalThis.__testWatches[0].fire();
      await flush();
      assert.equal(globalThis.__testExecCalls.length, before + 1, "a change triggers one refresh");
      await flush();
      assert.equal(globalThis.__testWatches.length, 2, "the watch is re-armed after a change");
      // A burst inside the coalesce window waits instead of refreshing again.
      view.polling = false;
      view.lastRefreshAt = Date.now();
      globalThis.__testWatches[1].fire();
      await flush();
      assert.equal(globalThis.__testExecCalls.length, before + 1, "burst is coalesced");
      assert.equal(view.dirty, true);
      globalThis.__testReply = JSON.stringify({ ok: true, swarms: [], selected: { swarmId: "s-b", source: "herdr-swarm", members: {}, posts: [] } });
      const W = globalThis.__testWatches;
      const armed = W[W.length - 1];
      view.watchSwarm("s-b", cx);
      assert.equal(armed.cancelled, true, "old watch cancelled on switch");
      assert.equal(W.length, W.indexOf(armed) + 2, "a new watch starts");
      const fresh = W[W.length - 1];
      assert.ok(fresh.dir.endsWith("/s-b"));
      assert.equal(fresh.cancelled, false);
      await flush();
      assert.equal(W[W.length - 1], fresh, "the cancelled loop does not re-arm");
      await view.close();
      assert.equal(fresh.cancelled, true, "close cancels the watch");
      // close() also cancels both timers, and a walk step already in flight does not re-arm.
      assert.equal(timers.every.cancelled, 1);
      assert.equal(timers.after.cancelled, 1);
      const timersArmed = timers.after.calls.length;
      timers.after.calls[timersArmed - 1].fn(cx);
      assert.equal(timers.after.calls.length, timersArmed, "a closed view arms no more timers");
      view.closed = false; // the rest of this test keeps using the view
      view.scheduleWalk(cx, 50);
      // Noise under worktrees/, logs/ and hall.json does not refresh; a root path does.
      view.watchSwarm("s-c", cx);
      const live = () => globalThis.__testWatches.filter((x) => !x.done && !x.cancelled);
      let cur = live();
      assert.equal(cur.length, 1);
      const dirC = cur[0].dir;
      view.polling = false;
      view.lastRefreshAt = 0;
      const n0 = globalThis.__testExecCalls.length;
      cur[0].fire([`${dirC}/worktrees/w1/src/a.js`, `${dirC}/logs/w1.log`, `${dirC}/hall.json`]);
      await flush();
      assert.equal(globalThis.__testExecCalls.length, n0, "noise batch is skipped");
      assert.equal(live().length, 1, "and the watch is re-armed");
      live()[0].fire([dirC]);
      await flush();
      assert.equal(globalThis.__testExecCalls.length, n0 + 1, "a root path refreshes");
      // A to B to A leaves exactly one live loop.
      view.watchSwarm("s-a", cx);
      view.watchSwarm("s-b", cx);
      view.watchSwarm("s-a", cx);
      await flush();
      assert.equal(live().length, 1);
      assert.ok(live()[0].dir.endsWith("/s-a"));
      // An empty batch that was not our cancel waits before re-arming; the tick re-arms it.
      const wn = globalThis.__testWatches.length;
      view.polling = false;
      view.lastRefreshAt = Date.now();
      const n1 = globalThis.__testExecCalls.length;
      live()[0].fire([]);
      await flush();
      assert.equal(globalThis.__testWatches.length, wn, "no immediate re-arm after an empty batch");
      assert.ok(view.watchRetryAt > Date.now() + 500 && view.watchRetryAt <= Date.now() + 1000);
      view.watchRetryAt = 0;
      view.tick(cx);
      assert.equal(globalThis.__testWatches.length, wn + 1, "the tick re-arms");
      assert.ok(view.dirty || view.polling || globalThis.__testExecCalls.length > n1, "re-arming after an empty batch also refreshes");
      // A rejected watch clears the handle and retries from the tick after 5 s.
      globalThis.__testPlanText = "{}"; // the Quest is there; only the watch fails
      view.watchSwarm("s-d", cx);
      globalThis.__testWatchReject = true;
      view.stopWatch();
      view.watchSwarm("s-d", cx);
      await flush();
      delete globalThis.__testWatchReject;
      assert.equal(view.watch, null);
      assert.equal(view.watchLive, false);
      assert.ok(view.watchRetryAt > Date.now() + 4000);
      const wr = globalThis.__testWatches.length;
      view.tick(cx);
      assert.equal(globalThis.__testWatches.length, wr, "no retry before 5 s");
      view.watchRetryAt = 0;
      view.tick(cx);
      assert.equal(globalThis.__testWatches.length, wr + 1, "retry after 5 s");
      delete globalThis.__testPlanText;
      view.stopWatch();
      // A deleted Quest: no error, no retry, and the poll still refreshes the panel.
      view.watchFailLogged = false;
      globalThis.__testWatchReject = true;
      view.watchSwarm("s-gone", cx);
      await flush();
      delete globalThis.__testWatchReject;
      const gone = globalThis.__testWatches.length;
      assert.equal(view.watchFailLogged, false, "a deleted Quest's folder is no error");
      view.watchRetryAt = 0;
      view.polling = false;
      view.lastRefreshAt = 0;
      // Still named by a snapshot: not tried again.
      globalThis.__testReply = JSON.stringify({ ok: true, swarms: [], selected: { swarmId: "s-gone", source: "herdr-swarm", members: {}, posts: [] } });
      globalThis.__testWatchReject = true;
      view.watchSwarm("s-gone", cx);
      view.tick(cx);
      await flush();
      view.watchSwarm("s-gone", cx);
      await flush();
      delete globalThis.__testWatchReject;
      assert.equal(globalThis.__testWatches.length, gone, "a folder that is gone is tried once");
      view.polling = false;
      view.lastRefreshAt = 0;
      const nPoll = globalThis.__testExecCalls.length;
      // Antigravity's own team: never watched, still polled.
      globalThis.__testReply = JSON.stringify({ ok: true, swarms: [], selected: { swarmId: "agy:made-up", source: "agy-native", readOnly: true, plan: {}, members: {}, posts: [] } });
      view.tick(cx);
      await flush();
      assert.equal(globalThis.__testExecCalls.length, nPoll + 1, "the poll goes on");
      assert.equal(view.snapshot.selected.swarmId, "agy:made-up");
      view.tick(cx);
      await flush();
      assert.equal(globalThis.__testWatches.length, gone, "nothing without a folder is watched");
      view.stopWatch();
      view.dirty = false;
      delete globalThis.__testReply;
      // Chat switch with every timer stopped: render alone notices it, once per change.
      const argsOf = (i) => globalThis.__testExecCalls[i][1];
      view.polling = false;
      view.snapshot = { ok: true, swarms: [{ swarmId: "s-102", coordinatorTerminal: "t102" }], selected: null };
      globalThis.__testFocus = { terminal: "t102", tab: "tbB" };
      globalThis.__testAgents = [{ address: "t102", tab: "tbB" }];
      const e0 = globalThis.__testExecCalls.length;
      for (let i = 0; i < 6; i++) view.render(cx);
      assert.equal(globalThis.__testExecCalls.length, e0 + 1, "a render storm starts exactly one refresh");
      assert.equal(argsOf(e0)[3], "t102", "the refresh carries the new chat's terminal");
      assert.equal(argsOf(e0)[1], "s-102", "the known Quest is selected without waiting");
      await flush();
      view.render(cx);
      assert.equal(globalThis.__testExecCalls.length, e0 + 1, "no refresh while the chat is unchanged");
      globalThis.__testFocus = { terminal: "t1", tab: "tb1" };
      globalThis.__testAgents = [{ address: "t1", tab: "tb1" }];
      view.render(cx);
      assert.equal(globalThis.__testExecCalls.length, e0 + 2);
      assert.equal(argsOf(e0 + 1)[3], "t1");
      await flush();
      delete globalThis.__testFocus;
      delete globalThis.__testAgents;
      view.snapshot = savedSnapshot;
      notifyCount = 0;
      spawnCount = 0;
    }

    // Empty render (bare dark theme)
    renderedIds.clear();
    const emptyTree = view.render(cx);
    assert.ok(emptyTree);
    assert.equal(notifyCount, 0, "render() must never call cx.notify()");
    assert.equal(spawnCount, 0, "render() must never call cx.spawn()");
    assert.ok(renderedIds.has("swarm-empty"));

    // Populated render (bare light theme)
    globalThis.__testTheme = { background: "#ffffff", foreground: "#111111", muted: "#555555" };
    view.snapshot = {
      ok: true,
      availableProviders: ["claude", "codex"],
      swarms: [{ swarmId: "s-live", title: "Live Team", activeCount: 1 }],
      selected: {
        swarmId: "s-live",
        source: "herdr-swarm",
        readOnly: false,
        plan: { title: "Live Team", coordinator: { provider: "claude", terminal: "t1" } },
        members: { w1: { name: "w1", role: "builder", provider: "codex", workspace: "worktree", terminal: "t2", chatId: "c-2", status: "working" } },
        posts: [{ seq: 1, ts: Date.now(), from: "coordinator", to: ["w1"], text: "Build studio" }],
        stall: null,
        rateLimited: [],
        failoverSuggestions: [],
      },
    };
    renderedIds.clear();
    const liveTree = view.render(cx);
    assert.ok(liveTree);
    assert.equal(notifyCount, 0);
    assert.equal(spawnCount, 0);
    assert.ok(renderedIds.has("studio-stage"));
    assert.ok(renderedIds.has("bay-w1"));
    assert.ok(renderedIds.has("swarm-filter-bar"));
    assert.ok(renderedIds.has("swarm-composer"));
    assert.ok(renderedIds.has("hall-card-keep") && [...renderedIds].some((id) => /^hall-card-smith-\d:/.test(id)), "Keep and a Forge room are built");
    assert.ok(renderedIds.has("screen-keep") && renderedIds.has("hall-gate"), "the Keep monitor and the street gate are drawn");
    assert.ok(renderedIds.has("hall-bar") && renderedIds.has("plan-popover") && renderedIds.has("hall-spawn"), "+ Spawn sits in the bar (every smith has its own room)");

    // Herdr reports the panel in window pixels; the Hall is laid out in points, so a zoomed window must not make it too narrow or too wide.
    globalThis.__testZoom = 0.5;
    liveTree.__node.handlers.size({ width: 850, height: 1050 }, cx);
    assert.deepEqual([view.widthPt, view.heightPt], [1700, 2100], "points, not window pixels");
    globalThis.__testZoom = 1;
    // Folding the chat shows more of the house; no room moves and nothing changes size.
    {
      const st = buildStudioViewState(view.snapshot, view.uiOpts()), folded = view.chatFolded;
      view.widthPt = 650;
      view.heightPt = 900;
      view.chatFolded = () => false;
      const open = view.hallState(st);
      view.chatFolded = () => true;
      const shut = view.hallState(st);
      assert.deepEqual([shut.layout.scale, shut.layout.cards], [open.layout.scale, open.layout.cards], "rooms stay where they are when the chat folds");
      view.chatFolded = folded;
    }

    // The walk timer places the team; a worker who joins later walks in along the street and is drawn there.
    view.widthPt = 650;
    view.heightPt = 900;
    view.walk(cx);
    view.snapshot = {
      ...view.snapshot,
      selected: { ...view.snapshot.selected, members: { ...view.snapshot.selected.members, rev: { name: "rev", role: "reviewer", provider: "claude", workspace: "reviewer", terminal: "t5", status: "working" } } },
    };
    view.lastWalk = Date.now() - 100;
    view.walk(cx);
    assert.equal(view.actors.get("rev").street?.from, null, "rev is on the street");
    assert.ok([50, 250].includes(view.walk(cx)), "walk returns the delay to its next step");
    globalThis.__testVisible = false;
    assert.equal(view.walk(cx), 1000, "a hidden window slows the walk to a crawl");
    globalThis.__testVisible = true;
    // Each walk step re-arms one timer; none pile up.
    const before = timers.after.calls.length;
    timers.after.calls[before - 1].fn(cx);
    assert.equal(timers.after.calls.length, before + 1, "a step arms exactly the next one");
    renderedIds.clear();
    view.render(cx);
    assert.ok(renderedIds.has("hall-card-study-reviewer:rev") && renderedIds.has("spr-rev") && renderedIds.has("bay-rev"), "a reviewer gets its own study");
    assert.equal(view.summon?.name, "rev", "the Keep plays its summon for the newcomer");
    // The people are a view of their own: a step redraws only them, and the panel (with the house) only when somebody
    // enters or leaves a room. A message to several goes to all of them, and none is dropped when many report at once.
    {
      const saved = view.snapshot, seen = [], people = { kid: true };
      const cx2 = { ...cx, notify: (target) => seen.push(target ?? "panel") };
      const crew = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`m${i}`, { name: `m${i}`, role: "builder", provider: "codex", workspace: "worktree", terminal: `t2${i}`, status: "working" }]));
      const sel = { ...saved.selected, members: { ...saved.selected.members, ...crew } };
      view.summon = null;
      view.hallWarm = false;
      view.snapshot = { ...saved, selected: sel };
      const step = () => { view.lastWalk = Date.now() - 50; view.walk(cx2); };
      step();
      view.render(cx);
      view.people = people;
      const posts = Object.keys(crew).map((from, i) => ({ seq: 100 + i, ts: Date.now(), from, to: i ? ["coordinator"] : ["m1", "m2"], text: "Ready", kind: "message" }));
      view.snapshot = { ...saved, selected: { ...sel, posts: [...sel.posts, ...posts] } };
      const queued = [];
      const run = view.runErrands;
      view.runErrands = () => { queued.push(...view.errandQueue); view.runErrands = run; return run.call(view); };
      step();
      assert.equal(queued.length, 8, "eight reports at once, eight messages");
      assert.deepEqual(queued[0].to, ["m1", "m2"], "every receiver is kept");
      seen.length = 0;
      let rooms = 0;
      for (let i = 0; i < 60; i++) {
        const before = view.stillKey;
        step();
        const facts = view.houseFacts(view.viewState(), view.hallState(view.viewState()), view.whoIsWhere(view.viewState(), view.hallState(view.viewState())));
        if (facts.key !== before) { rooms++; view.stillKey = facts.key; } // the panel's own render would note it
      }
      const panel = seen.filter((x) => x === "panel").length, only = seen.filter((x) => x === people).length;
      assert.ok(rooms > 0 && panel === rooms, `the panel repaints ${panel} times for ${rooms} changes in the house`);
      assert.ok(only >= 50, `the people move without it (${only} times)`);
      view.people = null;
      view.actors.clear();
      view.errandQueue = [];
      view.snapshot = saved;
      view.hallWarm = false;
      view.walk(cx);
      view.summon = { name: "rev", at: view.hallClock };
    }
    // Reduce motion: the summon's end state stays until its time is up, then one repaint clears it.
    view.reduceMotion = true;
    view.hallClock = view.summon.at + 3;
    view.lastWalk = Date.now();
    notifyCount = 0;
    view.walk(cx);
    assert.equal(view.summon, null, "the summon plays once");
    assert.ok(notifyCount > 0, "the hall repaints when the summon ends");
    // Out of quota with reduced motion: rev is simply asleep in its cottage (no walk), z's over the bed.
    const sel = view.snapshot.selected;
    view.snapshot = { ...view.snapshot, selected: { ...sel, rateLimited: ["rev"], members: { ...sel.members, rev: { ...sel.members.rev, rateLimit: { message: "quota resets at 14:20" } } } } };
    view.walk(cx);
    assert.equal(view.actors.get("rev").state, "sleep", "no walk with reduced motion");
    renderedIds.clear();
    view.render(cx);
    assert.ok(renderedIds.has("hall-card-cottage:rev") && renderedIds.has("zz-cottage:rev") && renderedIds.has("spr-rev"), "the sleeper lies in its cottage under drifting z's");
    // Herdr draws a loop's px in window pixels, the zoom left out: in a zoomed window they follow the zoom, and a loop only
    // moves something from where it stands (or the sleeper lands a row below the bed).
    view.reduceMotion = false;
    const loopsAt = (zoom) => { globalThis.__testZoom = zoom; globalThis.__testLoops = []; view.render(cx); view.renderPeople(); return globalThis.__testLoops.filter((l) => l.what !== "opacity"); };
    const one = loopsAt(1), half = loopsAt(0.5);
    globalThis.__testZoom = 1;
    assert.ok(one.some((l) => l.id?.startsWith("zz-")) && one.some((l) => l.id === "breath-rev") && one.some((l) => l.id?.startsWith("code-")), JSON.stringify(one.map((l) => l.id)));
    assert.deepEqual(half.map((l) => [l.id, l.from, l.to]), one.map((l) => [l.id, l.from / 2, l.to / 2]));
    for (const l of one) if (l.what === "top") assert.equal(l.from, 0, l.id);
    view.reduceMotion = true;
    view.reduceMotion = false;

    // Plan tab: the goal's .md file is read on the poll and shown as markdown
    globalThis.__testPlanText = "# Plan\n\n- step one";
    globalThis.__testReads = [];
    view.syncPlanFile({ goal: { line: "Run ~/notes/plan.md phase by phase" } }, cx);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(globalThis.__testReads, ["/Users/test/notes/plan.md"], "~ expands to the home folder");
    view.viewMode = "plan";
    renderedIds.clear();
    view.render(cx);
    assert.ok(renderedIds.has("plan-md") && !renderedIds.has("plan-empty"));
    view.syncPlanFile({ goal: { line: "no file here" } }, cx);
    renderedIds.clear();
    view.render(cx);
    assert.ok(renderedIds.has("plan-empty") && !renderedIds.has("plan-md"), "no path and no brief: empty, no stale plan");
    // As a poll brings it: a new object, never the old one changed in place.
    view.snapshot = { ...view.snapshot, selected: { ...view.snapshot.selected, plan: { ...view.snapshot.selected.plan, goal: { title: "Live Team", line: "Ship it" } } } };
    renderedIds.clear();
    view.render(cx);
    assert.equal(view.stSnap, view.snapshot, "a draw keeps the view it worked out");
    const kept = view.st;
    view.render(cx);
    assert.equal(view.st, kept, "and the next draw of the same poll uses it");
    assert.ok(renderedIds.has("plan-md") && !renderedIds.has("plan-empty"), "no file: the goal is shown instead");
    delete globalThis.__testPlanText;
    delete globalThis.__testReads;
    view.viewMode = "studio";

    // Open Chat action opens clickable herdr-chat dialog
    view.openMemberChat({ terminal: "t2", chatId: "c-2", provider: "codex" });
    assert.equal(openOverlays.length, 1);
    assert.equal(openOverlays[0].mod, "chat");
    assert.equal(openOverlays[0].props.chat, "c-2");

    // Send board post: the message box posts as the person through the CLI (not the swarm_post tool), so the coordinator wakes
    execCalls.length = 0;
    view.composerInput.set_value("hello team");
    view.sendBoardPost(cx);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(!execCalls.some(([, args]) => args[0] === "call" && args[1] === "swarm_post"), "not as the coordinator via swarm_post");
    const postCall = execCalls.find(([, args]) => args[0] === "post-person");
    assert.ok(postCall, "the message box runs herdr-swarm post-person");
    assert.equal(postCall[1][2], "@all hello team");

    // Council: the plan waits for approval. Banner in the Studio and the Plan tab; Approve runs the CLI `approve`, not `call`.
    {
      const savedSnap = view.snapshot;
      const gate = (stage, council) => {
        view.snapshot = { ok: true, availableProviders: ["claude"], swarms: [{ swarmId: "s-live", title: "Live Team" }], selected: {
          swarmId: "s-live", source: "herdr-swarm", readOnly: false, plan: { title: "Live Team", stage, council, coordinator: { provider: "claude", terminal: "t1" } },
          members: { w1: { name: "w1", role: "builder", provider: "codex", workspace: "worktree", terminal: "t2", status: "working" } }, posts: [], stall: null, rateLimited: [], failoverSuggestions: [] } };
      };
      gate("archive", { state: "drafting" });
      renderedIds.clear(); view.render(cx);
      assert.ok(!renderedIds.has("plan-approval"), "no banner while researching");
      gate("council", { state: "awaiting_approval", proposedAt: 1 });
      // On both: the line. Approve only where the plan can be read; the Studio takes you there.
      view.viewMode = "studio";
      renderedIds.clear();
      const studio = view.render(cx);
      assert.ok(renderedIds.has("plan-approval") && !renderedIds.has("approve-run"), "the line in the studio view, without Approve");
      assert.ok(findNode(studio, "wait-look").children.includes("Read plan"));
      findNode(studio, "wait-look").handlers.click({}, cx);
      assert.equal(view.viewMode, "plan", "Read plan opens Plan");
      renderedIds.clear();
      const plan = view.render(cx);
      assert.ok(renderedIds.has("plan-approval") && renderedIds.has("approve-run"), "banner in the plan view");
      assert.ok(findNode(plan, "approve-run").children.includes("Approve and run"));
      execCalls.length = 0;
      findNode(view.render(cx), "approve-run").handlers.click({}, cx);
      assert.equal(view.busyAction, null, "a press in the button's first second does nothing");
      const rested = () => { view.render(cx); view.onScreen.wait.at -= 1100; }; // seen for more than its second
      rested();
      const btn = findNode(view.render(cx), "approve-run");
      btn.handlers.click({}, cx);
      btn.handlers.click({}, cx);
      assert.equal(view.busyAction, "Approve plan", "busy while it runs");
      assert.ok(findNode(view.render(cx), "approve-run").children.includes("Approving…"));
      await new Promise((r) => setTimeout(r, 10));
      const approves = execCalls.filter(([, args]) => args[0] === "approve");
      assert.equal(approves.length, 1, "a double press runs it once");
      assert.deepEqual(approves[0][1], ["approve", "s-live"]);
      // a refused approval keeps the banner and shows the first error line
      gate("council", { state: "awaiting_approval", proposedAt: 1 }); // the refresh after the first call replaced the snapshot
      globalThis.__testExecFail = { code: 1, stdout: JSON.stringify({ ok: false, error: "Council is not awaiting approval\nsecond" }), stderr: "" };
      rested();
      findNode(view.render(cx), "approve-run").handlers.click({}, cx);
      await new Promise((r) => setTimeout(r, 10));
      delete globalThis.__testExecFail;
      gate("council", { state: "awaiting_approval", proposedAt: 1 });
      renderedIds.clear();
      const after = view.render(cx);
      assert.equal(findNode(after, "approve-error").children[0], "Council is not awaiting approval");
      gate("forge", { state: "approved", approvedAt: 2 });
      renderedIds.clear(); view.render(cx);
      assert.ok(!renderedIds.has("plan-approval") && !view.approveError, "approved: banner and error gone");

      view.viewMode = "studio";
      // Who can't go on shows on their own screen, and a small job's plan waits in the Keep: no Council is built.
      const hallOf = (swarmId, w1, plan = {}, posts = []) => {
        gate(plan.stage || "forge", plan.council || { state: "approved" });
        const sel = view.snapshot.selected;
        view.snapshot.selected = { ...sel, swarmId, plan: { ...sel.plan, ...plan }, members: { w1: { ...sel.members.w1, ...w1 } }, posts };
        renderedIds.clear();
        return view.render(cx);
      };
      const screenOf = (tree) => imagesIn(findNode(tree, [...renderedIds].find((id) => /^screen-smith-\d:w1$/.test(id)))).map((f) => f.split("/").pop());
      const idle = { status: "waiting", live: { state: "live", status: "idle" } };
      assert.deepEqual(screenOf(hallOf("s-marks", idle)), [], "nothing wrong: no mark");
      assert.deepEqual(screenOf(hallOf("s-marks", idle, {}, [{ seq: 1, ts: 1, from: "w1", to: ["coordinator"], kind: "blocked", text: "Which folder?" }])), ["mark-stuck.png"]);
      assert.deepEqual(screenOf(hallOf("s-marks", { status: "working", live: { state: "finished", reason: "exited" } })), ["mark-crashed.png"]);
      const signText = (tree, id) => { const out = []; const go = (n) => (typeof n === "string" ? out.push(n) : (n?.__node ?? n)?.children?.forEach(go)); go(findNode(tree, id)); return out.join(" "); };
      const asks = { stage: "council", council: { state: "awaiting_approval", proposedAt: 1 } };
      const small = hallOf("s-small", idle, { ...asks, smallJob: true });
      assert.ok(!renderedIds.has("hall-card-council"), "a small job has no Council room");
      assert.match(signText(small, "sign-keep"), /needs you/);
      const full = hallOf("s-full", idle, asks);
      assert.match(signText(full, "sign-council"), /needs you/);

      // Herdr stops a slow draw halfway. Then the house on screen is still the old one: draw it again soon, moved or not.
      {
        const make = globalThis.__testMakeEl, seen = [], cx2 = { ...cx, notify: (target) => seen.push(target ?? "panel") }, realNow = Date.now;
        let clock = realNow();
        Date.now = () => clock;
        const step = (ms) => { clock += ms; seen.length = 0; view.walk(cx2); return seen.join(" "); };
        const people = { toString: () => "people" };
        try {
          view.reduceMotion = true;
          view.viewMode = "studio";
          hallOf("s-cut", idle);
          view.people = people;
          step(300); view.renderPeople();
          assert.equal(step(300), "", "all drawn and nobody moves: nothing is drawn again");
          for (const part of ["screen-keep", "swarm-composer"]) { // cut off in the house, and after it
            globalThis.__testMakeEl = (...a) => { const el = make(...a), n = el.__node; return new Proxy(el, { get: (t, k) => (k === "id" ? (v) => { if (v === part) throw new Error("interrupted"); return t.id(v); } : t[k]) }); };
            assert.throws(() => view.render(cx), /interrupted/, part);
            globalThis.__testMakeEl = make;
            assert.equal(step(100), "", "not sooner than a quarter of a second, or a busy Mac gets busier");
            assert.equal(step(200), "panel people", part);
            view.render(cx); view.renderPeople();
            assert.equal(step(300), "", "drawn: done");
          }
          // Each try that fails waits twice as long as the one before, at most as long as the normal poll; a draw that works starts over.
          const cutAt = (kind, f) => { globalThis.__testMakeEl = (k, x) => { if (k === kind) throw new Error("interrupted"); return make(k, x); }; try { assert.throws(f, /interrupted/); } finally { globalThis.__testMakeEl = make; } };
          const waits = (kind, draw, hit) => [1, 2, 3, 4, 5, 6].map(() => { cutAt(kind, draw); let ms = 0; do ms += 50; while (!hit.test(step(50)) && ms < 9000); return ms; });
          const drawPeople = () => { view.snapshot = { ...view.snapshot }; view.renderPeople(); };
          for (const again of ["first", "after one that worked"]) {
            assert.deepEqual(waits("image", () => view.render(cx), /panel/), [250, 500, 1000, 1800, 1800, 1800], `the house, ${again}`);
            view.render(cx); drawPeople();
            assert.deepEqual(waits("image", drawPeople, /people/), [250, 500, 1000, 1800, 1800, 1800], `the people, ${again}`);
            drawPeople();
            assert.equal(step(300), "", "drawn: done");
          }
          // What somebody says fades in once (the board's 180 ms), on one line; with reduced motion it is simply there.
          const bubble = () => findNode(view.renderPeople(), "say-w1"), talk = (text) => { view.actors.get("w1").say = { label: "@rev", text, timer: 3 }; };
          view.reduceMotion = false;
          talk("@rev Ready to check");
          assert.deepEqual(bubble().ops.opacity, [0], "first drawn unseen");
          assert.match(step(50), /people/, "and then again at once");
          const shown = bubble();
          assert.deepEqual([shown.ops.opacity, shown.ops.transition], [[1], ["opacity", { duration: 180, easing: "ease-out" }]]);
          assert.deepEqual([shown.kind, shown.children.map((c) => c.__node.children[0])], ["h_flex", ["@rev", "Ready to check"]], "one line: to whom, and the words without their name again");
          view.reduceMotion = true;
          view.actors.get("w1").say = null; view.renderPeople();
          talk("@rev Ready to check");
          assert.deepEqual([bubble().ops.opacity, bubble().ops.transition], [[1], undefined]);
          view.actors.get("w1").say = null; view.renderPeople(); step(300);

          globalThis.__testMakeEl = (kind, x) => { if (kind === "image") throw new Error("interrupted"); return make(kind, x); };
          view.snapshot = { ...view.snapshot };
          assert.throws(() => view.renderPeople(), /interrupted/);
          globalThis.__testMakeEl = make;
          step(300);
          assert.match(step(300), /people/, "the same for the people's own view");
        } finally {
          Date.now = realNow;
          globalThis.__testMakeEl = make;
          view.people = null;
          view.reduceMotion = false;
        }
      }

      // Approve sends the sha of the plan text on screen, so the engine refuses a plan that changed since.
      const sha = (t) => createHash("sha256").update(t).digest("hex"), realNow = Date.now, PLAN = { planFile: "/tmp/q/plan.md" };
      let clock = realNow();
      Date.now = () => clock;
      const wait = () => new Promise((r) => setTimeout(r, 10));
      const waiting = (more = {}) => { gate("council", { state: "awaiting_approval", proposedAt: 1, planSha: sha("proposed"), ...more }); view.snapshot.selected.plan.planFile = PLAN.planFile; };
      const show = async (text, plan = PLAN) => { globalThis.__testPlanText = text; view.syncPlanFile(plan, cx); await wait(); };
      // (The poll after a press reads this stand-in's empty quest: put the plan back.)
      const press = async () => { const { planPath, planText, planFor, planSeen } = view; execCalls.length = 0; findNode(view.render(cx), "approve-run").handlers.click({}, cx); await wait(); waiting(); Object.assign(view, { planPath, planText, planFor, planSeen }); return execCalls.filter(([, a]) => a[0] === "approve").map(([, a]) => a); };
      const note = () => findNode(view.render(cx), "plan-updated");
      view.viewMode = "plan"; // where the plan can be read, and approved
      try {
        waiting();
        await show("# Another quest", { planFile: "/tmp/other/plan.md" });
        assert.deepEqual(await press(), [], "a plan of another quest is not what is approved here: Approve waits for this one");
        for (const text of ["# Plan", "\ufeff# Plan\r\n- one\r\n"]) {
          view.planFor = null; // as after another quest was shown
          await show(text);
          assert.equal(note(), null, "a plan shown for the first time is not an update");
          assert.deepEqual(await press(), [], "it has just come: a press meant for something else approves nothing");
          clock += 1100;
          assert.deepEqual(await press(), [["approve", "s-live", "--sha", sha(text)]], JSON.stringify(text));
        }
        // It changes while it waits: a note by the button, and for a second a press does nothing.
        const armed = timers.after.calls.length;
        await show("# Plan 2");
        assert.deepEqual(note().children, ["The plan was updated"]);
        assert.deepEqual(await press(), [], "a press meant for the old plan approves nothing");
        assert.ok(note(), "and the note stays");
        assert.equal(timers.after.calls.length, armed + 1, "one repaint when the button works again, no ticking");
        clock += 1100;
        assert.deepEqual(await press(), [["approve", "s-live", "--sha", sha("# Plan 2")]]);
        assert.equal(note(), null, "gone after the press");
        // Opening the plan, or scrolling it, takes the note away; the button still waits its second.
        await show("# Plan 3");
        findNode(view.render(cx), "view-plan").handlers.click({}, cx);
        assert.equal(note(), null);
        assert.deepEqual(await press(), []);
        await show("# Plan 4");
        findNode(view.render(cx), "plan-scroll").handlers.wheel({}, cx);
        assert.equal(note(), null);
        clock += 1100;
        // The engine saw a newer plan first: its words, the new plan, and the button still there.
        globalThis.__testExecFail = { code: 1, stdout: JSON.stringify({ ok: false, error: "The plan changed after you opened it. Nothing was approved: read the new version, then press Approve again." }), stderr: "" };
        await press();
        delete globalThis.__testExecFail;
        await show("# Plan 5");
        const refused = view.render(cx);
        assert.match(findNode(refused, "approve-error").children[0], /^The plan changed after you opened it/);
        assert.ok(findNode(refused, "approve-run"));
        clock += 1100;
        assert.deepEqual(await press(), [["approve", "s-live", "--sha", sha("# Plan 5")]]);
        // A file that cannot be read shows no old text, and nobody can approve what they cannot read.
        const pressed = () => { execCalls.length = 0; view.approvePlan(view.viewState(), cx); return [view.busyAction, ...execCalls.filter(([, a]) => a[0] === "approve")]; };
        const unread = () => { const tree = view.render(cx); assert.equal(findNode(tree, "approve-run"), null); assert.equal(findNode(tree, "plan-again").children[0], "Try again"); assert.deepEqual(pressed(), [null]); };
        const { promise, reject } = Promise.withResolvers();
        globalThis.__testPlanText = promise;
        view.syncPlanFile(PLAN, cx);
        reject(new Error("not UTF-8"));
        await wait();
        clock += 1100;
        assert.equal(view.planText, null);
        unread();
        // Still unreadable, and another plan is proposed: that is an update too.
        findNode(view.render(cx), "view-plan").handlers.click({}, cx); // looked at: the note about the change before is gone
        assert.equal(note(), null);
        waiting({ planSha: sha("proposed again") });
        const again = Promise.reject(new Error("not UTF-8"));
        again.catch(() => {});
        globalThis.__testPlanText = again;
        view.syncPlanFile(PLAN, cx);
        await wait();
        assert.ok(note(), "a new plan that cannot be shown still says so");
        assert.equal((view.approvePlan({ ...view.viewState(), awaitingApproval: true }, cx), view.busyAction), null, "and the button rests");
        // Another file for the same quest is an update; a late answer about the quest shown before is dropped.
        await show("# Plan 6", { planFile: "/tmp/q/plan-2.md" });
        assert.ok(note());
        const late = Promise.withResolvers();
        globalThis.__testPlanText = late.promise;
        view.syncPlanFile({ planFile: "/tmp/other/plan.md" }, cx);
        view.snapshot = { ...view.snapshot, selected: { ...view.snapshot.selected, swarmId: "s-next" } };
        late.resolve("# Late");
        await wait();
        assert.equal(view.planText, "# Plan 6");
        clock += 1100;
        waiting({ planSha: null });
        view.planPath = PLAN.planFile;
        view.planText = null; // it could not be read
        unread(); // also when no sha is known
        // While the plan is still loading Approve waits, in words too; loading always ends.
        const button = () => { const n = findNode(view.render(cx), "approve-run"); return [n.children[0], n.ops.accessibility_label[0]]; };
        const planBody = () => { const tree = view.render(cx); return findNode(tree, "plan-md-0")?.ops.text[0] ?? findNode(tree, "plan-loading")?.children[0]; };
        const READY = ["Approve and run", "Approve and run"], LOADING = ["Loading the plan…", "Loading the plan"];
        const start = (file) => { // the quest comes on screen, its plan is being read
          waiting();
          view.planFor = "s-before"; view.planText = "# The quest before"; view.planPath = file ?? PLAN.planFile;
          const read = Promise.withResolvers(), n = timers.after.calls.length;
          globalThis.__testPlanText = read.promise;
          view.syncPlanFile(PLAN, cx);
          return { ...read, giveUp: () => timers.after.calls.slice(n).filter((t) => t.ms >= 2000 && t.ms <= 5000).forEach((t) => t.fn(cx)) };
        };
        clock += 5000;
        for (const file of [undefined, "/tmp/before/plan.md"]) { // two quests may even share the file
          const read = start(file);
          assert.deepEqual(button(), LOADING);
          assert.equal(planBody(), "Loading the plan…", "not the plan of the quest before");
          assert.deepEqual(await press(), [], "nothing is approved unseen");
          read.resolve("# This quest");
          await wait();
          assert.deepEqual([button(), planBody()], [READY, "# This quest"]);
          assert.deepEqual(await press(), [], "it has just come");
          clock += 1100;
          assert.deepEqual(await press(), [["approve", "s-live", "--sha", sha("# This quest")]]);
          read.giveUp();
          assert.equal(view.planText, "# This quest", "the time limit is only for a plan that did not come");
        }
        start().reject(new Error("not UTF-8"));
        await wait();
        unread();
        assert.match(planBody(), /^\*Could not read/);
        const hung = start();
        view.syncPlanFile(PLAN, cx); // the next poll
        assert.deepEqual(button(), LOADING);
        hung.giveUp();
        unread(); // a read that hangs counts as failed
        hung.resolve("# Late but here");
        await wait();
        assert.deepEqual([planBody(), Boolean(note())], ["# Late but here", true], "it came after all: shown, with the note and the rest");
        assert.deepEqual(await press(), []);
        clock += 1100;
        assert.deepEqual(await press(), [["approve", "s-live", "--sha", sha("# Late but here")]]);
        const left = start(), gone = left.giveUp;
        view.snapshot = { ...view.snapshot, selected: { ...view.snapshot.selected, swarmId: "s-next" } };
        view.planFor = "s-next"; view.planText = "# Next";
        gone();
        assert.equal(view.planText, "# Next", "a time limit of the quest before changes nothing here");
        // A quest without a plan file has nothing to load.
        waiting();
        delete view.snapshot.selected.plan.planFile;
        view.planFor = "s-before";
        assert.deepEqual(button(), READY);

        // A small job has no Council to revise its plan.
        const words = () => { const out = []; const go = (n) => (typeof n === "string" ? out.push(n) : (n?.__node ?? n)?.children?.forEach(go)); go(findNode(view.render(cx), "plan-approval")); return out.join(" "); };
        waiting();
        assert.match(words(), /the Council will revise the plan/);
        view.snapshot = { ...view.snapshot, selected: { ...view.snapshot.selected, plan: { ...view.snapshot.selected.plan, smallJob: true } } };
        assert.match(words(), /the coordinator will revise the plan/);
      } finally {
        Date.now = realNow;
        delete globalThis.__testPlanText;
        view.planPath = view.planText = view.approveError = null;
        view.viewMode = "studio";
      }
      view.snapshot = savedSnap;
    }

  } finally {
    delete globalThis.__testVisible;
    delete globalThis.__testCommands;
    hooks.deregister();
    delete globalThis.__testMakeEl;
    delete globalThis.__testExecCalls;
    delete globalThis.__testOverlays;
    delete globalThis.__testTheme;
  }
});

test("runStudioSnapshot scopes to the chat: its folder or terminal, never the newest swarm anywhere", async () => {
  const tmp = mkTmp();
  try {
    const srv = createServer({
      appHome: tmp,
      exec: async (cmd, args) => (cmd === "hc" && args[0] === "ls" ? { code: 0, stdout: "[]", stderr: "" } : { code: 127, stdout: "", stderr: "" }),
    });
    const a = await srv.callTool("swarm_plan", { title: "A", cwd: "/tmp/proj-a", coordinator_terminal: "t11" });
    await srv.callTool("swarm_plan", { title: "B", cwd: "/tmp/proj-b" });
    assert.equal((await srv.runStudioSnapshot({ cwd: "/tmp/proj-a/sub" })).selected.swarmId, a.swarmId);
    assert.equal((await srv.runStudioSnapshot({ cwd: "/tmp/elsewhere" })).selected, null);
    assert.equal((await srv.runStudioSnapshot({ cwd: "/tmp/elsewhere", terminal: "t11" })).selected.swarmId, a.swarmId);
    assert.ok((await srv.runStudioSnapshot({})).selected, "unscoped CLI use still falls back to the newest");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("an idle worker whose latest post is kind done counts as done; a later wake-up makes it work again", () => {
  const sel = (posts, live) => ({
    plan: { coordinator: { provider: "claude" } },
    members: { scout: { role: "researcher", provider: "claude", live: { status: live, state: "live" } } },
    posts,
  });
  const done = [{ from: "scout", kind: "done", text: "finished" }];
  const idle = assignBays(sel(done, "idle")).allNodes.find((n) => n.name === "scout");
  assert.equal(idle.status, "done");
  const woken = assignBays(sel([...done, { from: "scout", kind: "message", text: "more" }], "idle")).allNodes.find((n) => n.name === "scout");
  assert.equal(woken.status, "waiting", "a newer non-done post of its own undoes it");
  const busy = assignBays(sel(done, "working")).allNodes.find((n) => n.name === "scout");
  assert.equal(busy.status, "working");
  const quiet = assignBays(sel([], "idle")).allNodes.find((n) => n.name === "scout");
  assert.equal(quiet.status, "waiting");
});

test("killed members leave the desk: Hearth if they posted done or the Quest ended, else removed", () => {
  const members = {
    a: { status: "killed", provider: "claude", role: "worker" },
    b: { status: "killed", provider: "codex", role: "worker" },
    c: { status: "active", provider: "claude", role: "worker", live: { status: "working", state: "live" } },
  };
  const posts = [{ seq: 1, from: "a", kind: "done", text: "finished", ts: 1 }];
  const out = assignBays({ plan: {}, members, posts });
  const by = Object.fromEntries(out.workers.map((w) => [w.name, w]));
  assert.equal(by.a.status, "done");
  assert.equal(by.b, undefined);
  assert.equal(by.c.status, "working");
  const ended = assignBays({ plan: {}, members: { a: members.a, b: members.b }, posts: [] });
  assert.deepEqual(ended.workers.map((w) => w.status), ["done", "done"]);
  const st = buildStudioViewState({ selected: { swarmId: "x", plan: {}, members: { a: members.a, b: members.b }, posts: [] } });
  assert.equal(st.ended, true);
  assert.equal(buildStudioViewState({ selected: { swarmId: "x", plan: {}, members, posts } }).ended, false);
});

test("plan progress: done post, killed after done, merged PR; tasks as a map", () => {
  const members = {
    a: { status: "killed" },
    b: { status: "active", live: { status: "working", state: "live" } },
    c: { status: "active", live: { status: "working", state: "live" } },
  };
  const posts = [
    { seq: 1, from: "a", kind: "done", text: "ok", ts: 1 },
    { seq: 2, from: "c", kind: "status", text: "merged https://github.com/o/r/pull/7 head abc1234def", ts: 2 },
  ];
  const selected = { plan: { tasks: { t1: { title: "One", owner: "a" }, t2: { title: "Two", owner: "@b" }, t3: "Three" } }, members, posts };
  const p = deriveProgress(selected, assignBays(selected).workers);
  assert.deepEqual(p.steps.map((s) => s.status), ["done", "working", "pending"]);
  const sel2 = { plan: { tasks: [{ title: "C", owner: "c" }] }, members, posts };
  assert.equal(deriveProgress(sel2, assignBays(sel2).workers).steps[0].status, "done");
});

test("plan progress: an idle reviewer with a review post is done; a working one is not", () => {
  const posts = [{ seq: 1, from: "rev", kind: "review", text: "ok-to-merge", ts: 1 }];
  const mk = (live) => ({ plan: { tasks: [{ title: "Review", owner: "rev" }] }, posts, members: { rev: { role: "reviewer", status: "active", live: { status: live, state: "live" } } } });
  const idle = mk("idle");
  assert.equal(deriveProgress(idle, assignBays(idle).workers).steps[0].status, "done");
  const busy = mk("working");
  assert.equal(deriveProgress(busy, assignBays(busy).workers).steps[0].status, "working");
});

test("plan progress: a message that opens '@coordinator <name> done' finishes the step; 'not done' and other kinds do not", () => {
  const members = { a: { status: "active", live: { status: "idle", state: "live" } }, b: { status: "active", live: { status: "idle", state: "live" } }, c: { status: "active", live: { status: "idle", state: "live" } } };
  const posts = [
    { seq: 1, from: "a", kind: "message", text: "@coordinator a DONE (2 commits on swarm/x)", ts: 1 },
    { seq: 2, from: "b", kind: "message", text: "@coordinator b is not done yet, still testing", ts: 2 },
    { seq: 3, from: "c", kind: "blocked", text: "@coordinator c done? need a decision", ts: 3 },
  ];
  const sel = { plan: { tasks: [{ title: "A", owner: "a" }, { title: "B", owner: "b" }, { title: "C", owner: "c" }] }, members, posts };
  assert.deepEqual(deriveProgress(sel, assignBays(sel).workers).steps.map((s) => s.status), ["done", "pending", "blocked"], "a last word of kind blocked needs attention");
});

test("proof link parses PR URL and head sha; codex null model shows default", () => {
  const posts = [{ from: "w", text: "PR https://github.com/o/r/pull/12 head: 0123456789abcdef" }, { from: "w", text: "sha: deadbeef1" }];
  assert.deepEqual(proofOf(posts, "w"), { pr: "https://github.com/o/r/pull/12", sha: "deadbee", merged: false });
  assert.equal(proofOf(posts, "nobody"), null);
  const out = assignBays({ plan: {}, members: { w: { provider: "codex", model: null, status: "active" }, v: { provider: "codex", model: "null", status: "active" } }, posts: [] });
  assert.deepEqual(out.workers.map((w) => w.model), ["default", "default"]);
  assert.equal(out.workers[0].proof, null);
});

test("string-valued task map defaults owner to the key; 'not VERIFIED' and 'not merged' do not finish", () => {
  const members = { a: { status: "active", live: { status: "working", state: "live" } }, b: { status: "active", live: { status: "working", state: "live" } }, c: { status: "active", live: { status: "working", state: "live" } } };
  const posts = [
    { seq: 1, from: "a", kind: "done", text: "ok", ts: 1 },
    { seq: 2, from: "b", kind: "review", text: "not VERIFIED, 3 findings", ts: 2 },
    { seq: 3, from: "c", kind: "status", text: "https://github.com/o/r/pull/9 not merged yet", ts: 3 },
  ];
  const selected = { plan: { tasks: { a: "do A", b: "do B", c: "do C" } }, members, posts };
  const p = deriveProgress(selected, assignBays(selected).workers);
  assert.deepEqual(p.steps.map((s) => [s.owner, s.status]), [["a", "done"], ["b", "working"], ["c", "working"]]);
  assert.equal(proofOf(posts, "c").merged, false);
  const v = [{ seq: 1, from: "b", kind: "review", text: "VERIFIED: all good", ts: 1 }];
  assert.equal(deriveProgress({ plan: { tasks: { b: "x" } }, members, posts: v }, assignBays({ plan: {}, members, posts: v }).workers).steps[0].status, "done");
});

test("questSummary and nextQuestMap: complete, no-quest and changed-only publishing", async () => {
  const { questSummary, nextQuestMap } = await import("../mod/view-state.js");
  const sel = (tasks, extra = {}) => ({ swarmId: "q1", plan: { title: "T", tasks }, members: {}, posts: [], ...extra });
  assert.equal(questSummary(null), null);
  assert.equal(questSummary(sel([], {}), []), null, "no steps: no quest");
  assert.equal(questSummary(sel([{ id: "a", title: "A", status: "done" }], { readOnly: true })), null);
  const part = questSummary(sel([{ id: "a", title: "A", owner: "x", status: "done" }, { id: "b", title: "B", status: "pending" }]));
  assert.deepEqual([part.doneCount, part.totalCount, part.complete, part.title], [1, 2, false, "T"]);
  assert.deepEqual(part.steps[0], { id: "a", title: "A", owner: "x", status: "done" });
  const full = questSummary(sel([{ id: "a", title: "A", status: "done" }]));
  assert.equal(full.planDone, true);
  // changed-only: equal summary returns null, a change returns the new map, no quest removes the key.
  assert.equal(nextQuestMap({ k: full }, "k", { ...full }), null);
  assert.equal(nextQuestMap({}, "k", null), null);
  assert.deepEqual(Object.keys(nextQuestMap({}, "k", full)), ["k"]);
  assert.deepEqual(nextQuestMap({ k: full, j: part }, "k", null), { j: part });
  assert.equal(nextQuestMap(undefined, "k", full).k, full);
});

test("fix round: via:'review' steps never make the plan complete; only the coordinator chat can complete (items 2,3)", async () => {
  const { questSummary, deriveProgress } = await import("../mod/view-state.js");
  const members = { dev: { name: "dev", role: "builder", status: "idle" }, verifier: { name: "verifier", role: "verifier", status: "idle" } };
  const nodes = [{ name: "dev", role: "builder", status: "idle" }, { name: "verifier", role: "verifier", status: "idle" }];
  const sel = (posts) => ({
    swarmId: "q1", plan: { title: "T", coordinator: { terminal: "t1" }, tasks: [{ id: "a", title: "A", owner: "dev" }, { id: "b", title: "B", owner: "verifier" }] },
    members, posts,
  });
  const reviewOnly = sel([{ from: "dev", kind: "done", text: "done" }, { from: "verifier", kind: "review", text: "1. MUST-FIX x" }]);
  assert.equal(deriveProgress(reviewOnly, nodes).steps[1].via, "review");
  assert.equal(deriveProgress(reviewOnly, nodes).steps[1].status, "done", "still shown as Done");
  const w = questSummary(reviewOnly, nodes, ["t1"]);
  assert.deepEqual([w.doneCount, w.totalCount, w.complete, w.planDone, w.reviewPending], [2, 2, false, false, true]);
  const strict = sel([{ from: "dev", kind: "done", text: "done" }, { from: "verifier", kind: "done", text: "VERIFIED" }]);
  const s = questSummary(strict, nodes, ["t1"]);
  assert.deepEqual([s.complete, s.planDone, s.reviewPending], [true, true, false]);
  // a worker chat or an unrelated chat: same look, never the button
  const other = questSummary(strict, nodes, ["t9"]);
  assert.deepEqual([other.complete, other.planDone], [false, true]);
  assert.equal(questSummary(strict, nodes, []).complete, false);
  // explicit task status counts as strict
  const explicit = questSummary({ swarmId: "q", plan: { coordinator: { terminal: "t1" }, tasks: [{ id: "a", title: "A", status: "done" }] }, members: {}, posts: [] }, [], ["t1"]);
  assert.equal(explicit.complete, true);
});

test("fix round: nextQuestMap prunes keys whose swarm is gone (item 6)", async () => {
  const { nextQuestMap } = await import("../mod/view-state.js");
  const q = (id) => ({ swarmId: id, title: id, steps: [], doneCount: 0, totalCount: 0, complete: false });
  const next = nextQuestMap({ a: q("old"), b: q("live") }, "c", q("new"), new Set(["live", "new"]));
  assert.deepEqual(Object.keys(next).sort(), ["b", "c"]);
  assert.deepEqual(Object.keys(nextQuestMap({ a: q("old"), b: q("live") }, "b", q("live"), new Set(["live"]))), ["b"], "a prune alone is a change");
  assert.equal(nextQuestMap({ b: q("live") }, "b", q("live"), new Set(["live"])), null);
});

test("real swarm_plan via the CLI: the coordinator terminal comes from members.json and enables Complete quest", async () => {
  const { execFileSync } = await import("node:child_process");
  const { questSummary } = await import("../mod/view-state.js");
  const tmp = mkTmp();
  try {
    const bin = path.resolve(import.meta.dirname, "../bin/herdr-swarm.mjs");
    const env = { ...process.env, HERDR_APP_HOME: tmp, HC_TERMINAL_ID: "t77" };
    const call = (...a) => JSON.parse(execFileSync("node", [bin, ...a], { env, encoding: "utf8", timeout: 20000 }));
    const planOut = call("call", "swarm_plan", JSON.stringify({ approval: false, swarm_id: "real1", title: "Real", cwd: tmp, tasks: { dev: "build it" } }));
    const plan = JSON.parse(fs.readFileSync(path.join(tmp, "data/herdr-swarm/real1/plan.json"), "utf8"));
    assert.equal(plan.coordinator?.terminal, undefined, "a real plan has no plan.coordinator.terminal");
    assert.ok(planOut);
    const snap = call("studio", "real1", tmp, "t77");
    assert.equal(snap.selected.coordinatorTerminal, "t77");
    const sel = { ...snap.selected, plan: { ...snap.selected.plan, stage: "keep" }, posts: [{ seq: 1, from: "dev", kind: "done", text: "done" }] };
    assert.equal(questSummary(sel, [], ["t77"]).complete, true, "coordinator chat gets the button");
    assert.equal(questSummary(sel, [], ["t5"]).complete, false, "another chat does not");
    // the index row falls back to the members coordinator terminal too
    const idx = JSON.parse(fs.readFileSync(path.join(tmp, "data/herdr-swarm/index.json"), "utf8"));
    assert.equal(idx.swarms.find((s) => s.swarmId === "real1")?.coordinatorTerminal, "t77");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("planFileOf finds the plan's markdown file", () => {
  assert.equal(planFileOf({ planFile: "/a/b.md", goal: { line: "Run /c/d.md" } }), "/a/b.md", "explicit planFile wins");
  assert.equal(planFileOf({ goal: { line: "Run /Users/me/x-plan.md phase by phase; every P0 green" } }), "/Users/me/x-plan.md");
  assert.equal(planFileOf({ goal: { line: "Follow ~/.nova/home/p/plan.md." } }), "~/.nova/home/p/plan.md");
  assert.equal(planFileOf({ goal: { line: "see docs/plan.md" } }), null, "a relative path is not trusted");
  assert.equal(planFileOf({ goal: { line: "Build the pill" } }), null);
  assert.equal(planFileOf(null), null);
});

test("planBriefMarkdown lists the goal then each brief", () => {
  assert.equal(planBriefMarkdown({ title: "T", line: "L" }, { a: " do a ", b: "" }), "# T\n\nL\n\n## @a\n\ndo a");
  assert.equal(planBriefMarkdown(null, null), "");
});

test("gateOf and questSummary: the pill sees a plan awaiting approval, even before it has steps; only the coordinator chat can approve", async () => {
  const { gateOf, questSummary, buildStudioViewState: build } = await import("../mod/view-state.js");
  assert.deepEqual(gateOf({}), { stage: "forge", council: null, awaiting: false }, "no stage runs as forge");
  assert.equal(gateOf({ stage: "council", council: { state: "drafting" } }).awaiting, false);
  assert.equal(gateOf({ stage: "council", council: { state: "awaiting_approval" } }).awaiting, true);
  const sel = { swarmId: "q1", plan: { title: "T", stage: "council", council: { state: "awaiting_approval" }, coordinator: { terminal: "t1" } }, members: {}, posts: [] };
  assert.equal(questSummary({ ...sel, plan: { ...sel.plan, stage: "forge" } }), null, "approved and no steps: no pill");
  const mine = questSummary(sel, [], ["t1"]);
  assert.deepEqual([mine.awaitingApproval, mine.canApprove, mine.totalCount], [true, true, 0]);
  assert.equal(questSummary(sel, [], ["t9"]).canApprove, false);
  assert.equal(mine.planSha, null, "no plan sha recorded");
  assert.equal(questSummary({ ...sel, plan: { ...sel.plan, council: { state: "awaiting_approval", planSha: "ab" } } }, [], ["t1"]).planSha, "ab", "the pill approves the proposed plan");
  const st = build({ availableProviders: [], swarms: [], selected: sel });
  assert.deepEqual([st.stage, st.awaitingApproval], ["council", true]);
  assert.equal(build({ availableProviders: [], swarms: [], selected: { ...sel, readOnly: true } }).awaitingApproval, false);
});

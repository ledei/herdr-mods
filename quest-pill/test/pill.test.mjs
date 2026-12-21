// Quest pill: states 1-4, step toggle, complete success/refusal, no timer left after close().
import test from "node:test";
import assert from "node:assert/strict";
import module from "node:module";

function makeEl(kind) {
  const node = { kind, id: null, children: [], handlers: {}, calls: [] };
  const proxy = new Proxy(node, {
    get(t, prop) {
      if (prop === "__node") return t;
      if (prop === "id") return (v) => { t.id = v; return proxy; };
      if (prop === "child") return (c) => { t.children.push(c); return proxy; };
      if (prop === "children") return (a) => { t.children.push(...a); return proxy; };
      if (prop === "on_click") return (fn) => { t.handlers.click = fn; return proxy; };
      if (prop === "when") return (c, fn) => (c ? fn(proxy) : proxy);
      return (...args) => { t.calls.push([prop, ...args]); return proxy; };
    },
  });
  return proxy;
}
const walk = (el, fn) => { if (!el?.__node) return; fn(el.__node); el.__node.children.forEach((c) => walk(c, fn)); };
const textOf = (el) => { const out = []; walk(el, (n) => n.children.forEach((c) => typeof c === "string" && out.push(c))); return out.join(" | "); };
const byId = (el, id) => { let hit = null; walk(el, (n) => { if (n.id === id) hit = n; }); return hit; };

const kit = `export class View {} export const div = () => globalThis.__mk("div");`;
const base = `export const h_flex = () => globalThis.__mk("h_flex"); export const v_flex = () => globalThis.__mk("v_flex");`;
const herdr = `
  export const appHome = () => "/h";
  export const focused = () => ({ tab: "tb1" });
  export const agents = () => [{ address: "t1", tab: "tb1" }];
  export const terminals = () => [{ address: "t1", cwd: "/repo" }];
  export const shared = (k) => globalThis.__shared[k];
  export const theme = () => new Proxy({}, { get: (_, k) => "#" + String(k) });
  export const exec = async (c, a, o) => { globalThis.__exec.push([c, a, o]); return globalThis.__reply; };
`;

const KEY = "t1|/repo";
const step = (id, status) => ({ id, title: `Step ${id}`, owner: "w" + id, status });
const quest = (statuses) => ({
  swarmId: "q1", title: "Auth refactor",
  steps: statuses.map((s, i) => step(i + 1, s)),
  doneCount: statuses.filter((s) => s === "done").length, totalCount: statuses.length,
  complete: statuses.every((s) => s === "done"),
});

async function setup() {
  globalThis.__mk = makeEl;
  globalThis.__exec = [];
  globalThis.__shared = {};
  const hooks = module.registerHooks({
    resolve(s, c, next) { return ["gpui-kit", "gpui-base", "herdr"].includes(s) ? { url: `test-mock:${s}`, shortCircuit: true } : next(s, c); },
    load(u, c, next) {
      const src = { "test-mock:gpui-kit": kit, "test-mock:gpui-base": base, "test-mock:herdr": herdr }[u];
      return src ? { format: "module", source: src, shortCircuit: true } : next(u, c);
    },
  });
  const { default: QuestPill } = await import(`../mod/main.js?t=${Date.now()}${Math.random()}`);
  const timers = { after: [], cancelled: 0, every: 0 };
  let notifies = 0;
  const cx = {
    notify: () => { notifies += 1; },
    spawn: (fn) => fn(cx),
    timer: {
      after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; timers.cancelled += 1; } }; timers.after.push(h); return h; },
      every: () => { timers.every += 1; return { cancel() {} }; },
    },
  };
  const view = new QuestPill();
  view.init({}, cx);
  return { view, cx, timers, hooks };
}
const flush = () => new Promise((r) => setImmediate(r));

test("state 4: no quest for this chat renders nothing", async () => {
  const { view, hooks } = await setup();
  try {
    assert.equal(textOf(view.render()), "");
    globalThis.__shared["swarm.quest"] = { "other|/x": quest(["done"]) };
    assert.equal(textOf(view.render()), "");
  } finally { hooks.deregister(); }
});

test("state 1: ongoing shows title, segments, count; tap toggles the steps list", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done", "working", "pending", "pending"]) };
    let el = view.render(cx);
    assert.match(textOf(el), /Ongoing quest \| Auth refactor \| 1\/4/);
    const segs = [0, 1, 2, 3].map((i) => byId(el, `qp-seg-${i}`));
    assert.ok(segs.every(Boolean));
    assert.equal(segs[0].calls.find((c) => c[0] === "bg")[1], "#done");
    assert.equal(segs[1].calls.find((c) => c[0] === "bg")[1], "#raised");
    assert.ok(byId(el, "qp-dot").calls.some((c) => c[0] === "loop" && c[1] === "opacity"), "dot pulses natively");
    assert.equal(byId(el, "qp-steps"), null);
    byId(el, "quest-pill").handlers.click({}, cx);
    el = view.render(cx);
    assert.ok(byId(el, "qp-steps"));
    assert.match(textOf(byId(el, "qp-steps") && { __node: byId(el, "qp-steps") }), /Step 1 \| @w1 \| Done/);
    byId(el, "quest-pill").handlers.click({}, cx);
    assert.equal(byId(view.render(cx), "qp-steps"), null);
  } finally { hooks.deregister(); }
});

test("state 2 and 3: plan complete, Complete quest runs the kill, completed holds 4 s then hides", async () => {
  const { view, cx, timers, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done", "done"]) };
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { removed: true } }), stderr: "" };
    const el = view.render(cx);
    assert.match(textOf(el), /Plan complete \| 2\/2 steps · Auth refactor \| Complete quest/);
    byId(el, "qp-complete").handlers.click({}, cx);
    await flush();
    assert.deepEqual(globalThis.__exec[0], ["/h/bin/herdr-swarm", ["call", "swarm_kill", JSON.stringify({ swarm_id: "q1", name: "all" })], { timeout: 30000 }]);
    assert.match(textOf(view.render(cx)), /Quest completed \| Auth refactor removed/);
    assert.equal(timers.after.length, 1);
    assert.equal(timers.after[0].ms, 4000);
    timers.after[0].fn(cx);
    assert.equal(textOf(view.render(cx)), "", "pill hides, even while the stale entry is still published");
  } finally { hooks.deregister(); }
});

test("refused kill keeps the pill and shows the first error line; exec failure too", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = { code: 1, stdout: JSON.stringify({ ok: false, error: "unmerged work in w1\nsecond line" }), stderr: "" };
    byId(view.render(cx), "qp-complete").handlers.click({}, cx);
    await flush();
    let el = view.render(cx);
    assert.match(textOf(el), /Plan complete/);
    assert.equal(textOf({ __node: byId(el, "qp-error") }), "unmerged work in w1");
    globalThis.__reply = Promise.reject(new Error("spawn failed"));
    globalThis.__reply.catch(() => {});
    // exec itself rejects
    view.busy = false;
    byId(el, "qp-complete").handlers.click({}, cx);
    await flush();
    el = view.render(cx);
    assert.match(textOf(el), /Plan complete/);
    assert.ok(byId(el, "qp-error"));
  } finally { hooks.deregister(); }
});

test("close() cancels the hide timer and no timer.every is ever armed", async () => {
  const { view, cx, timers, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { removed: true } }), stderr: "" };
    byId(view.render(cx), "qp-complete").handlers.click({}, cx);
    await flush();
    assert.equal(timers.after[0].cancelled, false);
    await view.close();
    assert.equal(timers.after[0].cancelled, true);
    assert.equal(timers.every, 0);
  } finally { hooks.deregister(); }
});

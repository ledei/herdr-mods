// The "Everyone is done" card: its Hide button dismisses it per quest (persisted in shared state) until a new member joins.
import test from "node:test";
import assert from "node:assert/strict";
import module from "node:module";
import { buildStudioViewState } from "../mod/view-state.js";

function makeEl(kind, arg) {
  const node = { kind, arg, id: null, children: [], handlers: {}, calls: [] };
  const proxy = new Proxy(node, {
    get(t, prop) {
      if (prop === "__node") return t;
      if (prop === "id") return (v) => { t.id = v; return proxy; };
      if (prop === "child") return (c) => { t.children.push(c); return proxy; };
      if (prop === "children") return (a) => { t.children.push(...(a || [])); return proxy; };
      if (prop === "on_click") return (fn) => { t.handlers.click = fn; return proxy; };
      if (prop === "when") return (c, fn) => (c ? fn(proxy) : proxy);
      return (...args) => { t.calls.push([prop, ...args]); return proxy; };
    },
  });
  return proxy;
}
const walk = (el, fn) => { if (!el?.__node) return; fn(el.__node); el.__node.children.forEach((c) => walk(c, fn)); };
const byId = (els, id) => { let hit = null; for (const el of els) walk(el, (n) => { if (n.id === id) hit = n; }); return hit; };

const mocks = {
  "gpui-kit": `export class View {} export const div = () => globalThis.__mk("div"); export const image = (p) => globalThis.__mk("image", p); export const svg = (p) => globalThis.__mk("svg", p);`,
  "gpui-base": `const m = () => globalThis.__mk("x"); export const h_flex = () => globalThis.__mk("h_flex"); export const v_flex = () => globalThis.__mk("v_flex");
    export const ScrollHandle = { new: () => ({}) }; export const TextView = { markdown: m }; export const Button = { new: (id) => globalThis.__mk("button").id(id) }; export const Popover = { new: m };
    export const InputState = { new: () => ({ value: () => "", set_value() {}, on() {} }) }; export const Input = { new: m };`,
  herdr: `const no = () => {}; export const appHome = () => "/h"; export const home = () => "/h"; export const window = () => ({ visible: true }); export const settings = () => ({ zoom: 1 });
    export const checking = () => false; export const closeOverlay = no; export const exec = async () => ({ code: 0, stdout: "{}", stderr: "" });
    export const focused = () => ({ terminal: "t1" }); export const agents = () => []; export const nextCommand = () => new Promise(no);
    export const notify = no; export const openOverlay = no; export const run = no; export const readTextFile = async () => null; export const writeTextFile = async () => null;
    export const shared = (k) => globalThis.__shared[k] ?? null; export const setShared = (k, v) => { globalThis.__shared[k] = v; return null; };
    export const spaces = () => []; export const terminals = () => []; export const theme = () => ({}); export const watchFolder = () => new Promise(no);`,
};

const snapshot = (names) => ({
  swarms: [], availableProviders: ["claude"],
  selected: {
    swarmId: "q1", source: "herdr-swarm", readOnly: false, plan: { title: "Q", stage: "keep" },
    members: Object.fromEntries(names.map((n) => [n, { name: n, status: "killed" }])),
    posts: names.map((n, i) => ({ seq: i + 1, from: n, kind: "done", text: "in" })),
  },
});

test("Hide dismisses the wrap-up card for this quest, survives a reload, and a new member brings it back", async () => {
  globalThis.__mk = makeEl;
  globalThis.__shared = {};
  const hooks = module.registerHooks({
    resolve: (s, c, next) => (s in mocks ? { url: `test-mock:${s}`, shortCircuit: true } : next(s, c)),
    load: (u, c, next) => (u.startsWith("test-mock:") ? { format: "module", source: mocks[u.slice(10)], shortCircuit: true } : next(u, c)),
  });
  try {
    const { default: SwarmStudio } = await import(`../mod/main.js?t=${Date.now()}`);
    const cx = { notify() {}, spawn() {}, timer: { every: () => ({ cancel() {} }), after: () => ({ cancel() {} }) } };
    const p = new SwarmStudio().palette({});
    const cards = (view, names) => {
      view.snapshot = snapshot(names);
      return view.renderNeedsYou(buildStudioViewState(view.snapshot), p);
    };
    let view = new SwarmStudio();
    let els = cards(view, ["a", "b"]);
    assert.ok(byId(els, "wrap-up"), "shown once everyone is done");
    const hide = byId(els, "wrapup-hide");
    assert.ok(hide.calls.some((c) => c[0] === "accessibility_label" && c[1] === "Hide"));
    assert.ok(hide.calls.some((c) => c[0] === "tooltip" && c[1] === "Hide"));
    hide.handlers.click({}, cx);
    assert.deepEqual(globalThis.__shared["swarm.wrapUpHidden"], { q1: { names: ["a", "b"], unmerged: [] } });
    assert.equal(byId(cards(view, ["a", "b"]), "wrap-up"), null, "gone on the next render");
    view = new SwarmStudio(); // a reload: only the shared state remains
    assert.equal(byId(cards(view, ["b", "a"]), "wrap-up"), null, "still hidden after a reload");
    assert.ok(byId(cards(view, ["a", "b", "c"]), "wrap-up"), "a new member brings it back");
  } finally {
    hooks.deregister();
    delete globalThis.__mk;
    delete globalThis.__shared;
  }
});

// A made-up Herdr around the real mod (mod/main.js): shared values, the layout and programs are the test's. Nothing here
// starts a program or reaches the person's Herdr: exec answers from `herdr.exec`, which each test sets.
import net from "node:net";
import { registerHooks } from "node:module";

export const herdr = { home: "/nowhere", shared: new Map(), layout: { id: "root", type: "row", children: [] }, exec: async () => ({ stdout: "", stderr: "", code: 0 }) };
globalThis.__herdr = herdr;
const el = new Proxy({}, { get: (_, p) => (p === "then" ? undefined : () => el) });
herdr.el = () => el;
herdr.connect = (host, port) => new Promise((ok, no) => { // Herdr's own net: read() gives the next bytes, null at the end
  const s = net.connect(port, host), got = [], waits = [];
  const push = (b) => (waits.length ? waits.shift()(b) : got.push(b));
  s.on("data", push); s.on("close", () => push(null)); s.once("error", no);
  s.once("connect", () => ok({ write: async (t) => { s.write(t); }, read: () => (got.length ? Promise.resolve(got.shift()) : new Promise((r) => waits.push(r))), close: () => s.destroy() }));
});
const saved = new Map();
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k) };
globalThis.window = { viewport_size: () => ({ width: 1200, height: 900 }) };

const COLORS = JSON.stringify(Object.fromEntries(["background", "foreground", "muted", "dim", "border", "hover", "selected", "raised", "popover", "input", "accent"].map((k) => [k, "#222222"])));
const STUBS = {
  "gpui-kit": "export class View {} export const div = __herdr.el, svg = __herdr.el;",
  "gpui-base": "export const h_flex = __herdr.el, v_flex = __herdr.el, Input = { new: __herdr.el }; export const InputState = { new: () => ({ on() {}, value: () => '', set_value() {} }) };",
  net: "export default { connect: (...a) => __herdr.connect(...a) };",
  herdr: `const h = __herdr, none = () => {};
    export const exec = (...a) => h.exec(...a), appHome = () => h.home, checking = () => false, layout = () => h.layout;
    export const shared = (k) => h.shared.get(k), setShared = (k, v) => { h.shared.set(k, v == null ? undefined : JSON.parse(JSON.stringify(v))); };
    export const theme = () => (${COLORS}), settings = () => ({ zoom: 1 }), props = () => null, run = none, closeOverlay = none;
    export const agents = () => [], terminals = () => [], spaces = () => [], panes = () => [], focused = () => null;
    export const pickFolder = async () => null, nextCommand = () => new Promise(none), readTextFile = async () => null, writeTextFile = async () => {};`,
};
registerHooks({
  resolve: (name, ctx, next) => (Object.hasOwn(STUBS, name) ? { shortCircuit: true, url: `stub:${name}` } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { shortCircuit: true, format: "module", source: STUBS[url.slice(5)] } : next(url, ctx)),
});
export const mod = await import("../../mod/main.js");

/** A copy of the mod with timers that run, and one that draws when it asks to. */
export function start(t) {
  const view = new mod.default(), timers = new Set();
  const cx = {
    focus_handle: () => ({ focus() {} }), notify: () => { queued ??= setTimeout(() => { queued = null; view.render(cx); }); },
    spawn: (fn) => { fn(cx).catch((e) => { view.errors.push(e); }); },
    timer: { every: (ms, fn) => { const i = setInterval(() => fn(cx), ms); timers.add(i); return { cancel: () => clearInterval(i) }; }, after: (ms, fn) => { const i = setTimeout(() => fn(cx), ms); timers.add(i); return { cancel: () => clearTimeout(i) }; } },
  };
  let queued = null;
  view.errors = [];
  t.after(() => { view.closed = true; view.sock?.close(); for (const i of timers) clearInterval(i); clearTimeout(queued); });
  view.init(null, cx);
  view.size = { width: 807, height: 872 };
  view.render(cx);
  return { view, cx };
}

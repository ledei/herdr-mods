// Herdr's modules, faked, so a test can run the real panel-header and drivebar.js in node. Elements record what was
// chained on them: {kind, args, calls: [[name, ...args]], kids}. `host` holds what the mod sees and what it did. A test may
// set host.onRun(name, args) (a command that does something), host.onWrite(file, text, expected) and host.options.
import { registerHooks } from "node:module";
import fs from "node:fs";
import path from "node:path";

export const host = globalThis.__herdrHost = { shared: {}, files: {}, terminals: [], spaces: [], panes: [], hc: [], runs: [], home: "/nowhere", zoom: 1, stored: {} };
globalThis.localStorage = { getItem: (k) => host.stored[k] ?? null, setItem: (k, v) => { host.stored[k] = String(v); } };

function element(kind, args = []) {
  const e = { kind, args, calls: [], kids: [] };
  const p = new Proxy(e, { get(t, name) {
    if (name in t || typeof name === "symbol") return t[name];
    if (name === "then" || name === "toJSON") return undefined;
    return (...a) => {
      if (name === "when") { if (a[0]) a[1](p); return p; }
      if (name === "child") t.kids.push(a[0]); else if (name === "children") t.kids.push(...a[0]); else t.calls.push([name, ...a]);
      return p;
    };
  } });
  return p;
}
globalThis.__herdrElement = element;
export const all = (e) => (e && typeof e === "object" ? [e, ...e.kids.flatMap(all)] : []);
export const texts = (e) => (typeof e === "string" ? [e] : e?.kids?.flatMap(texts) ?? []);
export const call = (e, name) => e.calls.find((c) => c[0] === name)?.slice(1);
export const byId = (e, id) => all(e).find((x) => call(x, "id")?.[0] === id);

const MODS = {
  "gpui-kit": `export class View {} export const div = (...a) => __herdrElement("div", a); export const svg = (...a) => __herdrElement("svg", a);`,
  "gpui-base": `export const h_flex = (...a) => __herdrElement("h_flex", a); export const v_flex = (...a) => __herdrElement("v_flex", a);`,
  herdr: `const h = globalThis.__herdrHost;
    export const shared = (k) => h.shared[k]; export const setShared = (k, v) => { h.shared[k] = v; };
    export const spaces = () => h.spaces; export const panes = () => h.panes; export const terminals = () => h.terminals;
    export const layout = () => h.layout; export const settings = () => ({ zoom: h.zoom }); export const theme = () => ({}); export const keys = () => [];
    export const run = (...a) => { h.runs.push(a); h.onRun?.(...a); }; export const layoutOptions = () => h.options ?? {}; export const notify = () => {}; export const openOverlay = () => {}; export const checking = () => false;
    export const window = () => ({ visible: true }); export const appHome = () => h.home;
    export const hc = async (args) => { h.hc.push(args); return { code: 0, stdout: "", stderr: "" }; };
    export const watchFolder = () => new Promise(() => {});
    export const readTextFile = async (f) => { if (h.unreadable?.has(f)) throw new Error("EIO"); return (f in h.files ? h.files[f] : null); }; export const writeTextFile = async (f, t, expected) => { if (h.onWrite) return h.onWrite(f, t, expected); h.files[f] = t; };
    export const exec = async (cmd, args) => (cmd === "/bin/mv" && args[0] in h.files && (h.files[args[1]] = h.files[args[0]], delete h.files[args[0]], h.unreadable?.delete(args[0])), { code: 0, stderr: "", stdout: cmd === "/bin/ls" ? [...new Set(Object.keys(h.files).filter((f) => f.startsWith(args[1] + "/")).map((f) => f.slice(args[1].length + 1).split("/")[0]))].join("\\n") : "" });`,
};
const LIB = new URL("../lib/", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec in MODS) return { url: `data:text/javascript,${encodeURIComponent(MODS[spec])}`, shortCircuit: true };
    // install.sh copies panel/lib/*.js beside each panel mod's main.js.
    if (spec.startsWith("./") && ctx.parentURL?.includes("/panel/mods/") && fs.existsSync(new URL(path.basename(spec), LIB))) return { url: new URL(path.basename(spec), LIB).href, shortCircuit: true };
    return next(spec, ctx);
  },
});

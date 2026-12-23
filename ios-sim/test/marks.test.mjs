// Marks an agent drew over the device (Overlay.swift draws them): what the mod tells the bar, and what takes them away from
// here. Runs the real main.js with Herdr's modules faked.
//   node --test ios-sim/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const env = globalThis.__simMarksEnv = { shared: {}, terminals: [] };
const HERDR = `
const env = globalThis.__simMarksEnv, none = () => null;
export const theme = () => ({}), checking = () => false, props = () => ({}), appHome = () => "/nowhere", settings = () => ({ zoom: 1 }), panes = () => [];
export const layout = () => ({ id: "panel", type: "column", children: [{ id: "panel-body", type: "stack", active: "simulator", children: [{ id: "simulator", type: "block", content: { mod: "ios-sim" } }] }] });
export const run = none, focused = none, notify = none, nextCommand = none, window = none, terminals = () => env.terminals;
export const exec = async () => ({ code: 0, stdout: "", stderr: "" }), readTextFile = async () => "1\\nsecret\\n";
export const shared = (k) => env.shared[k], setShared = (k, v) => { env.shared[k] = v; };
`;
const FAKE = {
  herdr: HERDR,
  "gpui-kit": "export class View {} export const div = () => null, svg = () => null;",
  "gpui-base": "export const v_flex = () => null, h_flex = () => null, InputState = {}, Input = {};",
  net: "export default { connect: async () => ({ write: async () => {}, read: async () => null }) };",
};
registerHooks({ resolve: (spec, ctx, next) => (spec in FAKE && ctx.parentURL?.includes("/ios-sim/mod/")
  ? { url: `data:text/javascript,${encodeURIComponent(FAKE[spec])}`, shortCircuit: true } : next(spec, ctx)) });
const { default: IosSim } = await import("../mod/main.js");

const cx = { notify() {}, spawn() {}, focus_handle: () => ({}), timer: { every() {} } };
const KEY = "simulator:A", OTHERS = { "browser:1": true, "atelier:x": true };
function copy(clear) {
  env.shared = { "panel.marks": { ...OTHERS }, "panel.clearMarks": clear };
  env.terminals = [];
  const v = new IosSim(), sent = [];
  v.init({}, cx);
  Object.assign(v, { devices: [{ udid: "A", kind: "ios", name: "iPhone", state: "Booted" }], udid: "A", sock: {}, send: (m) => sent.push(m) });
  return { v, marks: (count, by = []) => v.event({ ev: "marks", key: KEY, count, by }, cx), clears: () => { sent.length = 0; v.tick(cx); return sent.filter((m) => m.op === "marks"); } };
}
const agent = (address, more) => ({ address, state: "live", program: { name: "Claude", agent: true }, ...more });

test("the bar is told while the device has marks; the other panels' keys stay", () => {
  const { marks } = copy();
  marks(2, ["t7"]);
  assert.deepEqual(env.shared["panel.marks"], { ...OTHERS, [KEY]: true });
  marks(0);
  assert.deepEqual(env.shared["panel.marks"], OTHERS);
});

test("a helper that goes, or comes, leaves no key behind", async () => {
  const { v, marks } = copy();
  marks(1, ["t7"]);
  await v.session(cx); // its socket ends at once
  assert.deepEqual(env.shared["panel.marks"], OTHERS);
});

test("Clear marks clears once, for this tab and only when it is new", () => {
  const { clears } = copy({ tab: "simulator", at: 5 });
  assert.deepEqual(clears(), [], "pressed before this copy started");
  env.shared["panel.clearMarks"] = { tab: "browser:1", at: 6 };
  assert.deepEqual(clears(), []);
  env.shared["panel.clearMarks"] = { tab: "simulator", at: 7 };
  assert.deepEqual(clears(), [{ op: "marks", clear: true }]);
  assert.deepEqual(clears(), []);
});

test("Clear marks goes by the tab: also when nobody drives it, or the drive is of another tab", () => {
  for (const drive of [undefined, null, { mode: "own", tab: "simulator", marks: true }, { mode: "drive", tab: "browser:1" }]) {
    const { clears } = copy();
    env.shared["panel.drive"] = drive;
    env.shared["panel.clearMarks"] = { tab: "simulator", at: 7 };
    assert.deepEqual(clears(), [{ op: "marks", clear: true }], JSON.stringify(drive));
  }
});

test("an agent that ended takes its marks with it: its terminal finished, went away or is a shell again", () => {
  const ends = { finished: [agent("t7", { state: "finished" }), agent("t8")], gone: [agent("t8")], shell: [agent("t7", { program: { name: "zsh", shell: true } }), agent("t8")] };
  for (const [name, after] of Object.entries(ends)) {
    const { marks, clears } = copy();
    env.terminals = [agent("t7"), agent("t8")];
    marks(2, ["t7", "t8"]);
    assert.deepEqual(clears(), [], name);
    env.terminals = after;
    assert.deepEqual(clears(), [{ op: "marks", clear: true, from: "t7" }], name);
  }
});

test("a terminal Herdr does not list, or a list that is empty for a moment, clears nothing", () => {
  const { marks, clears } = copy();
  env.terminals = [agent("t8")];
  marks(1, ["elsewhere", "t8"]);
  assert.deepEqual(clears(), []);
  env.terminals = [];
  assert.deepEqual(clears(), []);
});

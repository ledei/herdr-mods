// What the Simulator mod tells panel-header about the device it shows (shared "simulator.tabs", panel/lib/owners.js "the
// pause"): the bar and Continue show for that device. Runs the real main.js with Herdr's modules faked.
//   node --test ios-sim/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const env = globalThis.__simTestEnv = { shared: {}, sets: 0, panel: true };
const HERDR = `
const env = globalThis.__simTestEnv, none = () => null;
export const theme = () => ({}), checking = () => false, props = () => ({}), appHome = () => "/nowhere", settings = () => ({ zoom: 1 }), panes = () => [];
export const layout = () => (env.panel ? { id: "panel", type: "column", children: [{ id: "panel-body", type: "stack", active: "simulator", children: [{ id: "simulator", type: "block", content: { mod: "ios-sim" } }] }] } : { id: "sim", type: "block", content: { mod: "ios-sim" } });
export const terminals = () => env.terminals ?? [];
export const run = none, focused = none, notify = none, nextCommand = none, window = none;
export const exec = async () => ({ code: 0, stdout: "", stderr: "" }), readTextFile = async () => null;
export const shared = (k) => env.shared[k], setShared = (k, v) => { env.shared[k] = v; env.sets++; };
`;
const FAKE = {
  herdr: HERDR,
  "gpui-kit": "export class View {} export const div = () => null, svg = () => null;",
  "gpui-base": "export const v_flex = () => null, h_flex = () => null, InputState = {}, Input = {};",
  net: "export default {};",
};
registerHooks({ resolve: (spec, ctx, next) => (spec in FAKE && ctx.parentURL?.includes("/ios-sim/mod/")
  ? { url: `data:text/javascript,${encodeURIComponent(FAKE[spec])}`, shortCircuit: true } : next(spec, ctx)) });
const { default: IosSim } = await import("../mod/main.js");

const PHONE = { udid: "A", kind: "ios", name: "iPhone", state: "Booted" };
const PIXEL = { udid: "android:Pixel_9", kind: "android", name: "Pixel 9", avd: "Pixel_9", serial: "emulator-5554", grpc: true, state: "Booted" };
const off = (d) => ({ ...d, serial: null, state: "Shutdown" });
const copy = (d, sock = {}) => Object.assign(new IosSim(), { devices: [d], udid: d.udid, sock });
const cx = { notify() {}, spawn() {} };
const keys = () => env.shared["simulator.tabs"]?.keys;
const fresh = () => { env.shared = {}; env.sets = 0; env.panel = true; };
const tick = (v) => { v.send = () => {}; v.tick(cx); };

test("the panel tab's device: its udid, or an emulator's serial; told once, not each tick", () => {
  fresh();
  const v = copy(PHONE);
  tick(v); tick(v);
  assert.deepEqual(keys(), { simulator: "simulator:A" });
  assert.equal(env.sets, 1);
  Object.assign(v, { devices: [PHONE, PIXEL], udid: PIXEL.udid });
  tick(v);
  assert.deepEqual(keys(), { simulator: "simulator:emulator-5554" });
});

test("an emulator that shut down keeps the key it had, so its pause keeps its Continue; another one gets its own", () => {
  fresh();
  const v = copy(PIXEL);
  tick(v);
  v.devices = [off(PIXEL)];
  tick(v);
  assert.deepEqual(keys(), { simulator: "simulator:emulator-5554" });
  const tv = off({ ...PIXEL, udid: "android:TV", avd: "TV" });
  Object.assign(v, { devices: [off(PIXEL), tv], udid: tv.udid });
  tick(v);
  assert.deepEqual(keys(), { simulator: "simulator:TV" }, "the id herdr-simulator gives it");
});

test("a copy that is not connected, or not in the side panel, tells nothing", () => {
  fresh();
  tick(copy(PHONE));
  tick(copy(PIXEL, null));
  assert.deepEqual(keys(), { simulator: "simulator:A" }, "what the connected copy told stays");
  fresh();
  env.panel = false;
  tick(copy(PHONE));
  assert.equal(keys(), undefined);
});

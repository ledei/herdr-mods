import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PRESET_ID,
  DEVICE_PRESETS,
  UA,
  clampDim,
  customDevice,
  deviceFromPreset,
  effectiveSize,
  fitScale,
  sanitizeSavedDevice,
  viewportOp,
} from "../mod/devices.js";

const mockEnv = {
  shared: new Map(),
  panes: [],
  spaces: [],
  focused: null,
  terminals: [],
  runs: [],
  notifications: [],
  checking: true,
  settings: { zoom: 1 },
  viewport: { width: 2294, height: 1410 },
};

globalThis.__browserTestEnv = mockEnv;

const HERDR_SRC = `
const env = globalThis.__browserTestEnv;
export const shared = (k) => env.shared.get(k);
export const setShared = (k, v) => { if (v === undefined) env.shared.delete(k); else env.shared.set(k, v); return null; };
export const panes = () => env.panes;
export const spaces = () => env.spaces;
export const focused = () => env.focused;
export const terminals = () => env.terminals;
export const run = (name, args) => { env.runs.push({ name, args }); return null; };
export const notify = (n) => { env.notifications.push(n); return "n1"; };
export const checking = () => env.checking;
export const appHome = () => "/tmp/herdr-browser-test";
export const exec = async () => ({ code: 0, stdout: "", stderr: "" });
export const theme = () => ({ background: "#111", foreground: "#eee", muted: "#888", border: "#333", accent: "#0a0", selected: "#222", hover: "#222", input: "#333", popover: "#222", dim: "#666", raised: "#1a1a1a" });
export const settings = () => env.settings;
export const layout = () => ({});
export const window = () => ({ visible: true, active: true });
export const nextCommand = () => new Promise(() => {});
export const openOverlay = () => "ov1";
`;

const GPUI_KIT_SRC = `
export class View {}
const mk = () => new Proxy(() => {}, { get: (_t, p) => p === "then" ? undefined : () => mk(), apply: () => mk() });
export const div = () => mk();
export const svg = () => mk();
`;

const GPUI_BASE_SRC = `
const mk = () => new Proxy(() => {}, { get: (_t, p) => p === "then" ? undefined : () => mk(), apply: () => mk() });
export const h_flex = () => mk();
export const v_flex = () => mk();
export const InputState = {
  new(opts = {}) {
    let val = opts.value ?? "";
    const handlers = {};
    return {
      on(ev, fn) { handlers[ev] = fn; },
      value() { return val; },
      set_value(v) { val = String(v); },
      focus() {},
      select_all() {},
      _emit(ev, cx) { handlers[ev]?.({}, cx); },
    };
  },
};
export const Input = { new: () => mk() };
`;

const FS_PROMISES_SRC = `
export * from "node:fs/promises";
import { access } from "node:fs/promises";
export async function exists(p) { try { await access(p); return true; } catch { return false; } }
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "herdr") return { shortCircuit: true, url: "herdr-browser-test://herdr" };
    if (specifier === "gpui-kit") return { shortCircuit: true, url: "herdr-browser-test://gpui-kit" };
    if (specifier === "gpui-base") return { shortCircuit: true, url: "herdr-browser-test://gpui-base" };
    if (specifier === "fs/promises") return { shortCircuit: true, url: "herdr-browser-test://fs-promises" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "herdr-browser-test://herdr") return { shortCircuit: true, format: "module", source: HERDR_SRC };
    if (url === "herdr-browser-test://gpui-kit") return { shortCircuit: true, format: "module", source: GPUI_KIT_SRC };
    if (url === "herdr-browser-test://gpui-base") return { shortCircuit: true, format: "module", source: GPUI_BASE_SRC };
    if (url === "herdr-browser-test://fs-promises") return { shortCircuit: true, format: "module", source: FS_PROMISES_SRC };
    return nextLoad(url, context);
  },
});

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => { store.clear(); },
};

globalThis.window = { viewport_size: () => mockEnv.viewport };

const { default: Browser } = await import("../mod/main.js");

function makeBrowser(already = {}) {
  store.clear();
  mockEnv.shared.clear();
  for (const [k, v] of Object.entries(already)) mockEnv.shared.set(k, v);
  mockEnv.settings = { zoom: 1 };
  mockEnv.viewport = { width: 2294, height: 1410 };
  const sent = [];
  const b = new Browser();
  const handle = { focus() {}, is_focused: () => true };
  const cx = { notify() {}, stop_propagation() {}, bind_keys() {}, focus_handle: () => handle, timer: { every() {}, after() {} }, spawn() {} };
  b.init({}, cx);
  b.nsock = {};
  b.shown = true;
  b.size = { width: 526, height: 1298 };
  b.gapR = 8;
  b.gapB = 36;
  b.nraw = (m) => sent.push(m);
  return { b, cx, sent };
}

test("devices.js presets, clamping, rotation, fitScale, viewportOp, and sanitize", () => {
  assert.equal(DEFAULT_PRESET_ID, "pixel-9");
  assert.ok(DEVICE_PRESETS.some((p) => p.id === "pixel-9" && p.width === 412 && p.height === 924));

  const px9 = deviceFromPreset(DEFAULT_PRESET_ID);
  assert.equal(px9.width, 412);
  assert.equal(px9.height, 924);
  assert.equal(px9.platform, "Android");
  assert.equal(px9.ua, UA.android);
  assert.deepEqual(effectiveSize(px9), { width: 412, height: 924 });
  assert.deepEqual(effectiveSize({ ...px9, rotated: true }), { width: 924, height: 412 });

  assert.equal(clampDim(100, 412), 240);
  assert.equal(clampDim(5000, 412), 2400);
  assert.equal(clampDim("411.6", 412), 412);
  assert.equal(clampDim("", 412), 412);
  assert.equal(clampDim("bad", 924), 924);

  assert.equal(fitScale(526, 1226, 412, 924, { fit: true }), 1);
  assert.equal(fitScale(360, 700, 412, 924, { fit: false }), 1);
  const scaled = fitScale(360, 700, 412, 924, { fit: true });
  assert.ok(scaled < 1 && scaled >= 0.25);

  assert.deepEqual(viewportOp(null, "browser:1"), { op: "viewport", id: "browser:1", off: true });
  assert.deepEqual(viewportOp({ ...px9, rotated: true }, "browser:1"), {
    op: "viewport",
    id: "browser:1",
    width: 924,
    height: 412,
    fit: true,
    ua: UA.android,
    preset: "pixel-9",
  });

  assert.equal(sanitizeSavedDevice(null), null);
  assert.equal(sanitizeSavedDevice({ id: "unknown" }), null);
  assert.equal(sanitizeSavedDevice({ id: "custom", width: -5, height: 400 }), null);
  assert.equal(sanitizeSavedDevice({ id: "iphone-16", rotated: true }).width, 393);
  assert.equal(sanitizeSavedDevice({ id: "custom", width: 100, height: 5000 }).width, 240);
});

test("Browser toggles Pixel 9 by default, switches presets, rotates, toggles fit, applies custom size, and adjusts pageRect", () => {
  const { b, cx, sent } = makeBrowser();

  const desktopRect = b.pageRect();
  assert.equal(desktopRect.y, 112);
  assert.equal(desktopRect.h, 1262);

  b.toggleDevice(cx);
  assert.equal(b.activeDevice().id, "pixel-9");
  assert.deepEqual(sent.find((m) => m.op === "viewport"), {
    op: "viewport",
    id: "browser:1",
    width: 412,
    height: 924,
    fit: true,
    ua: UA.android,
    preset: "pixel-9",
  });

  const mobileRect = b.pageRect();
  assert.equal(mobileRect.y, desktopRect.y + 32);
  assert.equal(mobileRect.h, desktopRect.h - 32);

  b.selectPreset("iphone-16", cx);
  assert.equal(b.activeDevice().id, "iphone-16");
  assert.equal(sent.at(-2).ua, UA.iphone);
  assert.equal(sent.at(-2).width, 393);

  b.rotateDevice(cx);
  assert.equal(b.activeDevice().rotated, true);
  assert.equal(sent.at(-2).width, 852);
  assert.equal(sent.at(-2).height, 393);

  b.toggleFit(cx);
  assert.equal(b.activeDevice().fit, false);
  assert.equal(sent.at(-2).fit, false);

  b.openDeviceMenu(cx);
  assert.equal(b.dialogOpen(), true);
  b.customW.set_value("380");
  b.customH.set_value("810");
  b.applyCustomDevice(cx);
  assert.equal(b.deviceMenuOpen, false);
  assert.equal(b.dialogOpen(), false);
  assert.equal(b.activeDevice().id, "custom");
  assert.equal(b.activeDevice().width, 380);
  assert.equal(b.activeDevice().height, 810);

  b.nativeKey({ name: "toggledevice" }, cx);
  assert.equal(b.activeDevice(), null);
  assert.deepEqual(sent.at(-2), { op: "viewport", id: "browser:1", off: true });
  assert.equal(b.pageRect().h, desktopRect.h);
});

test("Browser ignores device toggle on agent tabs and preserves Escape dismissal on device menu", () => {
  const { b, cx, sent } = makeBrowser();
  b.openDeviceMenu(cx);
  assert.equal(b.dialogOpen(), true);
  assert.equal(sent.some((m) => m.op === "hide"), true);

  b.handle.is_focused = () => false;
  b.key({ key: "Escape", keystroke: "escape" }, cx);
  assert.equal(b.deviceMenuOpen, false);
  assert.equal(b.dialogOpen(), false);

  b.activePanelTab = { tab: "browser-agent:t:t1:a1", group: "t:t1", webId: "a1" };
  b.toggleDevice(cx);
  assert.equal(b.activeDevice(), null);
});

test("Browser syncs dragged viewport events and prevents echo", () => {
  const { b, cx, sent } = makeBrowser();
  b.toggleDevice(cx);
  sent.length = 0;

  b.nativeEvent({ ev: "viewport", id: "browser:1", width: 390, height: 844, preset: "custom", final: false }, cx);
  assert.equal(b.activeDevice().id, "custom");
  assert.equal(b.activeDevice().width, 390);
  assert.equal(b.activeDevice().height, 844);
  assert.equal(JSON.parse(store.get("browser.tabDevices"))["browser:1"].width, 412);

  b.syncViewportFor("browser:1");
  assert.equal(sent.length, 0);

  b.nativeEvent({ ev: "viewport", id: "browser:1", width: 380, height: 820, preset: "custom", final: true }, cx);
  assert.equal(b.activeDevice().width, 380);
  assert.equal(JSON.parse(store.get("browser.tabDevices"))["browser:1"].width, 380);
});

test("Browser openRequested routes pending links into empty tab, new tab on busy tab, or cold initial tab", () => {
  const { b, cx, sent } = makeBrowser();
  b.rendered = true;
  b.groups = [{ id: "user", owner: "user", tabs: [{ id: "browser:1", url: "about:blank", title: "", active: true }] }];
  b.nativeState();

  const t1 = Date.now();
  mockEnv.shared.set("herdr-browser.open", { url: "https://example.com/a", at: t1 });
  b.openRequested();
  assert.deepEqual(sent.at(-1), { op: "go", id: "browser:1", url: "https://example.com/a" });

  b.groups[0].tabs[0].url = "https://example.com/a";
  b.nativeState();
  mockEnv.shared.set("panel.active", { browser: { tab: "browser:1", group: "user", webId: "browser:1" } });
  mockEnv.shared.set("herdr-browser.open", { url: "https://example.com/b", at: t1 + 10 });
  b.openRequested();
  const ask = mockEnv.shared.get("panel.ask");
  assert.equal(ask.op, "new");
  assert.equal(ask.id, "browser");
  assert.equal(ask.url, "https://example.com/b");

  const { b: b2, cx: cx2, sent: sent2 } = makeBrowser();
  b2.groups = [{ id: "user", owner: "user", tabs: [] }];
  mockEnv.shared.set("panel.active", { browser: { tab: "browser:1", group: "user", webId: "browser:1" } });
  mockEnv.shared.set("herdr-browser.open", { url: "https://example.com/cold", at: Date.now() });
  b2.syncPanelTabs(cx2);
  assert.deepEqual(sent2.find((m) => m.op === "tab"), { op: "tab", id: "browser:1", group: "user", url: "https://example.com/cold" });
});

test("Browser publishes the helper's id and every agent's tabs, in all chats, for the pause", () => {
  const { b, cx } = makeBrowser();
  const tab = (id) => ({ id, url: "", title: "", active: true });
  b.nativeEvent({ ev: "groups", helper: "h1", shown: "user", groups: [
    { id: "user", owner: "user", tabs: [tab("browser:1")] },
    { id: "t:t5", owner: "agent", terminal: "t5", tabs: [tab("a2"), tab("a3")] },
    { id: "t:t6", owner: "agent", terminal: "t6", tabs: [tab("a4")] },
  ] }, cx);
  const pub = mockEnv.shared.get("browser.tabs");
  assert.equal(pub.helper, "h1");
  assert.deepEqual(pub.own, ["browser-agent:t:t5:a2", "browser-agent:t:t5:a3", "browser-agent:t:t6:a4"]);
  assert.deepEqual(pub.agents, []); // none of them is in the herdr tab in front
});

test("Browser copy with no connection never overwrites what the connected copy published", () => {
  const { b: old, cx } = makeBrowser();
  const { b: live, cx: cx2 } = makeBrowser();
  const groups = (id) => [{ id: "user", owner: "user", tabs: [] }, { id: "t:t5", owner: "agent", terminal: "t5", tabs: [{ id, url: "", title: "", active: true }] }];
  const pub = () => { const p = mockEnv.shared.get("browser.tabs"); return [p.helper, p.own]; };
  old.nativeEvent({ ev: "groups", helper: "h1", shown: "user", groups: groups("a1") }, cx);
  old.nsock = null; // its helper quit; the other copy is connected to the next one
  live.nativeEvent({ ev: "groups", helper: "h2", shown: "user", groups: groups("a2") }, cx2);
  old.lastPublishedTabs = ""; // what it would publish differs: another space, herdr tab or panes
  old.publishTabs();
  assert.deepEqual(pub(), ["h2", ["browser-agent:t:t5:a2"]]);
  old.nsock = {}; // connected again: it publishes what the helper tells it
  old.nativeEvent({ ev: "groups", helper: "h2", shown: "user", groups: groups("a3") }, cx);
  assert.deepEqual(pub(), ["h2", ["browser-agent:t:t5:a3"]]);
});

test("Browser takes back the helper's id when its helper is gone, but not what another copy published", () => {
  const { b, cx } = makeBrowser();
  const helper = () => mockEnv.shared.get("browser.tabs").helper;
  b.nativeEvent({ ev: "groups", helper: "h1", shown: "user", groups: [{ id: "user", owner: "user", tabs: [] }] }, cx);
  mockEnv.shared.set("browser.tabs", { titles: {}, agents: [], helper: "h2", own: [] });
  b.forgetHelper();
  assert.equal(helper(), "h2");
  mockEnv.shared.set("browser.tabs", { titles: { a: "A" }, agents: [], helper: "h1", own: ["x"] });
  b.forgetHelper();
  assert.deepEqual(mockEnv.shared.get("browser.tabs"), { titles: { a: "A" }, agents: [] });
});

test("Browser marks the person's own address bar and reload keys, never an agent's or a link's page", () => {
  const { b, cx, sent } = makeBrowser();
  b.navigate("example.com", cx);
  b.key({ key: "r", keystroke: "cmd-r" }, cx);
  b.key({ key: "r", keystroke: "cmd-shift-r" }, cx);
  assert.deepEqual(sent.map((m) => [m.op, m.person]), [["go", true], ["reload", true], ["reloadHard", true]]);

  sent.length = 0;
  b.groups = [{ id: "user", owner: "user", tabs: [{ id: "browser:1", url: "about:blank", title: "", active: true }] }];
  mockEnv.shared.set("panel.active", { browser: { tab: "browser:1", group: "user", webId: "browser:1", openUrl: { tab: "browser:1", url: "https://example.com/agent", at: Date.now() } } });
  b.syncPanelTabs(cx);
  const go = sent.find((m) => m.op === "go");
  assert.equal(go.url, "https://example.com/agent");
  assert.equal("person" in go, false);
});

// Marks an agent drew (browser_mark): the panel's bar reads `panel.marks` and asks with `panel.clearMarks`.
const groupsWith = (user, own, terminal = "t5") => ({ ev: "groups", helper: "h1", shown: "user", groups: [
  { id: "user", owner: "user", tabs: [{ id: "browser:1", url: "http://x/", title: "X", active: true, marks: user }] },
  { id: `t:${terminal}`, owner: "agent", name: "fe", terminal, tabs: [{ id: "a3", url: "http://y/", title: "Y", active: true, marks: own }] }] });
const ownKey = "browser-agent:t:t5:a3";

test("marks: published under the tab's pause key while there are any, beside the other panels' keys", () => {
  const { b, cx } = makeBrowser();
  mockEnv.terminals = [{ address: "t5" }];
  b.nativeEvent(groupsWith(0, 0), cx);
  assert.equal(mockEnv.shared.get("panel.marks"), undefined); // nothing to say: nothing written
  mockEnv.shared.set("panel.marks", { "atelier:c": true, "browser:old": true });
  b.nativeEvent(groupsWith(2, 1), cx);
  assert.deepEqual(mockEnv.shared.get("panel.marks"), { "atelier:c": true, "browser:1": true, [ownKey]: true });
  const same = mockEnv.shared.get("panel.marks");
  b.nativeEvent(groupsWith(3, 1), cx);
  assert.equal(mockEnv.shared.get("panel.marks"), same); // written only when it changed
  b.nativeEvent(groupsWith(0, 0), cx);
  assert.deepEqual(mockEnv.shared.get("panel.marks"), { "atelier:c": true });
});

test("marks: a helper that went takes its keys along, and a copy with no helper writes nothing", () => {
  const { b, cx } = makeBrowser();
  mockEnv.terminals = [{ address: "t5" }];
  b.nativeEvent(groupsWith(1, 0), cx);
  mockEnv.shared.set("panel.marks", { ...mockEnv.shared.get("panel.marks"), "sim:u": true });
  b.nsock = null;
  b.forgetHelper();
  assert.deepEqual(mockEnv.shared.get("panel.marks"), { "sim:u": true });
  b.syncMarks();
  assert.deepEqual(mockEnv.shared.get("panel.marks"), { "sim:u": true });
});

test("marks: Clear marks reaches the tab's helper once; another panel's press and an old one do not", () => {
  const { b, cx, sent } = makeBrowser();
  mockEnv.terminals = [{ address: "t5" }];
  b.nativeEvent(groupsWith(1, 1), cx);
  const press = (tab, at) => { mockEnv.shared.set("panel.clearMarks", { tab, at }); b.syncMarks(); b.syncMarks(); return sent.splice(0).filter((m) => m.op === "clearMarks"); };
  assert.deepEqual(press("browser:1", 10), [{ op: "clearMarks", id: "browser:1" }]);
  assert.deepEqual(press(ownKey, 11), [{ op: "clearMarks", id: "a3" }]);
  mockEnv.shared.set("panel.drive", { tab: "browser:7" }); // it goes by the tab pressed on, whoever drives what
  assert.deepEqual(press(ownKey, 11.5), [{ op: "clearMarks", id: "a3" }]);
  mockEnv.shared.delete("panel.drive");
  assert.deepEqual(press("atelier:c", 12), []);
  assert.deepEqual(press("browser:1", 9), []);
  b.nsock = null; // pressed while no helper runs: not kept for the next one
  assert.deepEqual(press("browser:1", 20), []);
  b.nsock = {};
  b.syncMarks();
  assert.deepEqual(sent.filter((m) => m.op === "clearMarks"), []);
});

test("marks: a press from before this copy started is not news", () => {
  const { b, cx, sent } = makeBrowser({ "panel.clearMarks": { tab: "browser:1", at: 5 } });
  b.nativeEvent(groupsWith(1, 0), cx);
  assert.deepEqual(sent.filter((m) => m.op === "clearMarks"), []);
});

test("marks: an agent whose terminal ended loses the marks in its own tabs", () => {
  const { b, cx, sent } = makeBrowser();
  const asked = (terminals) => { mockEnv.terminals = terminals; b.nativeEvent(groupsWith(1, 1), cx); return sent.splice(0).filter((m) => m.op === "clearMarks"); };
  assert.deepEqual(asked([{ address: "t5" }]), []);
  assert.deepEqual(asked([]), []); // Herdr knows no terminal yet: not told
  assert.deepEqual(asked([{ address: "t5", state: "finished" }]), [{ op: "clearMarks", id: "a3" }]);
  assert.deepEqual(asked([{ address: "t9" }]), [{ op: "clearMarks", id: "a3" }]);
});

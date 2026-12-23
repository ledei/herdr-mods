// Switching chats: the page window must not show a tab picked for the chat before, or the person's own tab while the
// pick for this chat is on its way. Runs the real main.js with Herdr's modules faked.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const h = globalThis.__switchHost = { shared: {}, spaces: [], open: true };
const stub = (names) => names.split(" ").map((n) => `export const ${n} = () => undefined;`).join("\n");
const MODS = {
  "gpui-kit": `export class View {}\n${stub("div svg")}`,
  "gpui-base": stub("h_flex v_flex InputState Input"),
  herdr: `const h = globalThis.__switchHost; ${stub("checking notify nextCommand theme settings panes openOverlay run focused terminals appHome exec")}
    export const shared = (k) => h.shared[k]; export const setShared = (k, v) => { h.shared[k] = v; }; export const spaces = () => h.spaces; export const window = () => ({ visible: true });
    export const layout = () => ({ id: "panel", hidden: !h.open, children: [{ id: "panel-body", active: "browser", children: [{ id: "browser" }] }] });`,
  net: "export default {};", "fs/promises": stub("readFile exists"),
  "./devlog.js": "export const devlog = () => { const log = () => {}; log.error = log.watchGaps = log.flush = log; return log; };",
};
registerHooks({ resolve(spec, ctx, next) {
  if (ctx.parentURL?.includes("/browser/mod/") && spec in MODS) return { url: `data:text/javascript,${encodeURIComponent(MODS[spec])}`, shortCircuit: true };
  return next(spec, ctx);
} });
const { default: Browser } = await import("../mod/main.js");

const AGENT = { tab: "browser-agent:t:t1:a1", group: "t:t1", webId: "a1" }, MINE = { tab: "browser:1", group: "user", webId: "browser:1" };
const chat = (id) => { h.spaces = [{ id: `s-${id}`, active: true, tabs: [{ id: `c-${id}`, active: true }] }]; };
const pick = (id, browser) => { h.shared["panel.active"] = { browser, atelier: null, closed: [], space: `s-${id}`, session: `c-${id}` }; };

function panel(more = {}) {
  const v = Object.create(Browser.prototype), sent = [];
  Object.assign(v, { nsock: {}, shown: false, lastRect: "", lastCloseAt: 0, openedUrlAt: 0, createdAt: new Map(), syncedViewports: new Map(), tabDevices: {}, savedUrls: {}, live: new Map(),
    groups: [{ id: "user", owner: "user", tabs: [{ id: "browser:1", active: true }] }, { id: "t:t1", tabs: [{ id: "a1", active: true }] }],
    nativeState() {}, syncViewportFor() {}, dialogOpen: () => false, pageRect: () => ({ x: 1 }), nraw: (m) => sent.push(m.op === "show" ? `show ${m.group}` : m.op), ...more });
  return { v, sent };
}

test("back to a chat with an agent's tab: nothing shows until its pick is in, then the right tab comes first", () => {
  const { v, sent } = panel({ shownSent: "user" });
  chat("b"); pick("a", null); // the pick is still the last chat's
  v.nativeSync(); v.syncPanelTabs();
  assert.deepEqual(sent, []);
  assert.equal(v.shown, false);
  pick("b", AGENT);
  v.nativeSync();
  assert.deepEqual(sent, ["show t:t1", "rect"]);
});

test("leaving for a chat without a Browser tab does not swap the page to the person's tab", () => {
  const { v, sent } = panel({ shownSent: "t:t1", shown: true });
  chat("b"); pick("b", null);
  v.syncPanelTabs();
  h.open = false; v.syncPanelTabs(); h.open = true;
  assert.deepEqual(sent, []);
});

test("a pick that never comes holds the page for a second, no longer", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const { v, sent } = panel({ shownSent: "user" });
  chat("b"); pick("a", MINE);
  v.nativeSync();
  assert.deepEqual(sent, []);
  t.mock.timers.tick(1100);
  v.nativeSync();
  assert.deepEqual(sent, ["rect"]);
});

test("a page already on screen stays while the next chat's pick is on its way", () => {
  const { v, sent } = panel({ shownSent: "user", shown: true });
  chat("b"); pick("a", MINE);
  v.nativeSync();
  assert.ok(!sent.includes("hide") && !sent.some((x) => x.startsWith("show")));
});

test("no panel-header, or one that does not say which chat: as before", () => {
  const { v, sent } = panel({ shownSent: "t:t1" });
  chat("b"); h.shared["panel.active"] = undefined;
  v.nativeSync(); v.syncPanelTabs();
  assert.ok(sent.includes("rect") && sent.includes("show user"));
});

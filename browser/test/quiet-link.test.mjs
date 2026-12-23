// The panel's connection to herdr-web, run through the real main.js with Herdr's modules faked. Herdr's socket read gives
// up after about 30 s without data though the socket is fine. Taking that for a lost connection made the panel leave and
// come back a second later, and herdr-web shows the person's own tab while no panel is connected: that page flashed.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const h = globalThis.__quietHost = { connects: 0, reads: [], closed: 0, logs: [] };
const stub = (names) => names.split(" ").map((n) => `export const ${n} = () => undefined;`).join("\n");
const MODS = {
  "gpui-kit": `export class View {}\n${stub("div svg")}`,
  "gpui-base": stub("h_flex v_flex InputState Input"),
  herdr: `${stub("checking notify nextCommand theme settings spaces panes shared setShared openOverlay layout window run focused terminals watchFolder writeTextFile hc")}
    export const appHome = () => "/nowhere"; export const exec = async () => ({ code: 0, stdout: "", stderr: "" }); export const readTextFile = async () => null;`,
  net: `const h = globalThis.__quietHost; export default { connect: async () => { h.connects++; return {
    write: async () => {}, close: () => { h.closed++; },
    read: async () => { const r = h.reads.shift(); if (r instanceof Error) throw r; return r ?? null; } }; } };`,
  "fs/promises": `export const readFile = async () => "1234\\ntoken\\n"; export const exists = async () => true;`,
  "./devlog.js": `const h = globalThis.__quietHost; export const devlog = () => { const log = (event, data) => { h.logs.push([event, data]); }; log.error = log; log.watchGaps = () => {}; log.flush = () => {}; return log; };`,
};
registerHooks({ resolve(spec, ctx, next) {
  if (ctx.parentURL?.includes("/browser/mod/") && spec in MODS) return { url: `data:text/javascript,${encodeURIComponent(MODS[spec])}`, shortCircuit: true };
  return next(spec, ctx);
} });
const { default: Browser } = await import("../mod/main.js");

const QUIET = () => new Error("Resource temporarily unavailable (os error 35)");
const line = (m) => new TextEncoder().encode(JSON.stringify(m) + "\n");

async function session(reads) {
  Object.assign(h, { connects: 0, closed: 0, logs: [], reads });
  const v = Object.create(Browser.prototype), seen = [];
  Object.assign(v, { hpid: 1, createdAt: new Map(), syncedViewports: new Map(), live: new Map(), nativeState() {}, forgetHelper() {} });
  v.nativeEvent = (m) => { seen.push(m.ev); };
  await v.nativeSession({ notify() {} });
  return { seen, v };
}

test("a quiet half minute keeps the connection: what the helper says next still arrives on it", async () => {
  const { seen } = await session([line({ ev: "hello" }), QUIET(), QUIET(), line({ ev: "groups" }), null]);
  assert.deepEqual(seen, ["hello", "groups"]);
  assert.equal(h.connects, 1);
});

test("a message cut in two by the quiet is still one message", async () => {
  const b = line({ ev: "groups" });
  const { seen } = await session([b.slice(0, 5), QUIET(), b.slice(5), null]);
  assert.deepEqual(seen, ["groups"]);
});

test("a real read failure and the helper's own end still end the connection, and the log says which", async () => {
  const a = await session([line({ ev: "hello" }), new Error("Connection reset by peer (os error 54)"), line({ ev: "groups" })]);
  assert.deepEqual(a.seen, ["hello"]);
  assert.equal(h.closed, 1);
  assert.match(h.logs.find(([e]) => e === "link-down")[1].why, /os error 54/);
  await session([null]);
  assert.equal(h.logs.find(([e]) => e === "link-down")[1].why, "the helper closed it");
});

test("a connection the panel gave up is not read again after a quiet read", async () => {
  Object.assign(h, { connects: 0, closed: 0, logs: [], reads: [line({ ev: "hello" }), QUIET(), line({ ev: "groups" }), null] });
  const v = Object.create(Browser.prototype), seen = [];
  Object.assign(v, { hpid: 1, createdAt: new Map(), syncedViewports: new Map(), live: new Map(), nativeState() {}, forgetHelper() {} });
  v.nativeEvent = (m) => { seen.push(m.ev); v.nsock = null; v.nend(); };
  await v.nativeSession({ notify() {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seen, ["hello"]);
});

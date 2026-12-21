import test from "node:test";
import assert from "node:assert/strict";
import { flushGate } from "../../herdr-app/mods/chat/flushgate.js";

test("an error storm flushes once per window, then again after it", () => {
  let t = 1000;
  let n = 0;
  const gate = flushGate({ flush: () => { n++; } }, 10000, () => t);
  for (let i = 0; i < 50; i++) gate();
  assert.equal(n, 1);
  t += 9999; gate();
  assert.equal(n, 1);
  t += 1; gate();
  assert.equal(n, 2);
});

test("a log without flush, or one that throws, never breaks the caller", () => {
  assert.doesNotThrow(() => flushGate({})());
  assert.doesNotThrow(() => flushGate({ flush: () => { throw new Error("x"); } })());
});

// The gate with the REAL devlog.js (the chat mod's copy), a fake herdr with compare-and-swap writes and a fake clock.
import module from "node:module";
import { mock } from "node:test";

async function rig() {
  const files = new Map();
  globalThis.__fg = files;
  const src = `
    const f = globalThis.__fg;
    export const appHome = () => "/h";
    export const readTextFile = async (p) => p === "/h/data/devlog/on" ? "" : (f.has(p) ? f.get(p) : null);
    export const writeTextFile = async (p, t, exp) => { const cur = f.has(p) ? f.get(p) : null; if (cur !== exp) throw new Error("stale"); f.set(p, t); return null; };`;
  const id = `test-mock:herdr-${Math.random()}`;
  const hooks = module.registerHooks({
    resolve: (s, c, next) => (s === "herdr" ? { url: id, shortCircuit: true } : next(s, c)),
    load: (u, c, next) => (u === id ? { format: "module", source: src, shortCircuit: true } : next(u, c)),
  });
  try {
    const { devlog } = await import(`../../herdr-app/mods/chat/devlog.js?t=${Math.random()}`);
    const log = devlog("herdr-chat");
    const timers = [];
    const cx = { timer: { after: (ms, fn) => timers.push({ at: Date.now() + ms, fn }) } };
    const gate = flushGate(log);
    const settle = () => new Promise((r) => setImmediate(r));
    const file = () => files.get("/h/data/devlog/herdr-chat.log") ?? "";
    const advance = async (ms) => {
      mock.timers.tick(ms);
      for (const t of timers.splice(0).filter((x) => x.at <= Date.now())) t.fn();
      await settle();
    };
    return { log, gate, cx, timers, file, advance, settle };
  } finally { hooks.deregister(); }
}

test("real devlog: a failure in the first 10 s is written at once", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  const r = await rig();
  await r.advance(1000);
  r.log("host start failed", { code: 1 });
  r.gate(r.cx);
  await r.settle(); await r.settle();
  assert.match(r.file(), /host start failed/);
});

test("real devlog: two trouble events within 40 ms both reach the file, with one trailing write", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  const r = await rig();
  r.log("host start failed", { code: 1 });
  r.gate(r.cx);
  await r.advance(40);
  r.log("connection", { to: "failed" });
  for (let i = 0; i < 50; i++) r.gate(r.cx); // a storm: still one armed timer
  await r.settle();
  assert.equal(r.timers.length, 1);
  assert.doesNotMatch(r.file(), /to":"failed/);
  await r.advance(10000);
  assert.match(r.file(), /host start failed/);
  assert.match(r.file(), /to":"failed/);
});

test("real devlog: a write at t=0, a failure at t=3 s, then idle: the failure still reaches the file", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  const r = await rig();
  r.log("connection", { to: "connecting" });
  r.gate(r.cx);
  await r.settle(); await r.settle();
  assert.match(r.file(), /connecting/);
  await r.advance(3000);
  r.log("connection", { to: "failed" });
  r.gate(r.cx);
  await r.settle();
  assert.doesNotMatch(r.file(), /to":"failed/);
  await r.advance(7000);
  assert.match(r.file(), /to":"failed/);
});

import test from "node:test";
import assert from "node:assert/strict";
import module from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stale } from "./sync.mjs";

const here = dirname(fileURLToPath(import.meta.url));

test("every mod copy of devlog.js equals the source", () => {
  assert.deepEqual(stale(), [], "run: node devlog/sync.mjs");
});

// Loads devlog.js against a fake "herdr" host with an in-memory file system.
async function load(files, { flag = true } = {}) {
  const calls = { read: 0, write: 0 };
  globalThis.__dl = { files, calls, flag };
  const src = `
    const d = globalThis.__dl;
    export const appHome = () => "/h";
    export const readTextFile = async (p) => { d.calls.read++; if (p === "/h/data/devlog/on") return d.flag ? "" : null; return d.files.has(p) ? d.files.get(p) : null; };
    export const writeTextFile = async (p, t, exp) => { d.calls.write++; const cur = d.files.has(p) ? d.files.get(p) : null; if (cur !== exp) throw new Error("stale"); d.files.set(p, t); return null; };
  `;
  const id = `test-mock:herdr-${Math.random()}`; // module cache is per URL
  const hooks = module.registerHooks({
    resolve: (s, c, next) => (s === "herdr" ? { url: id, shortCircuit: true } : next(s, c)),
    load: (u, c, next) => (u === id ? { format: "module", source: src, shortCircuit: true } : next(u, c)),
  });
  try {
    const m = await import(`./devlog.js?t=${Math.random()}`);
    return { ...m, calls, hooks };
  } finally { hooks.deregister(); }
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("off without the flag file: no write, one read", async () => {
  const files = new Map();
  const { devlog, calls } = await load(files, { flag: false });
  const log = devlog("m");
  log("a"); log.error("x", new Error("boom")); await tick(); log("b"); await log.flush();
  assert.equal(calls.read, 1);
  assert.equal(calls.write, 0);
});

test("on: buffers, flushes in one write, formats lines, never throws", async () => {
  const files = new Map();
  const { devlog, calls } = await load(files);
  const log = devlog("m");
  log("a", { n: 1 }); await tick();
  log.error("where", new Error("boom"));
  const circular = {}; circular.me = circular;
  log("c", circular);
  assert.equal(calls.write, 0, "no write before flush");
  await log.flush();
  assert.equal(calls.write, 1);
  const text = files.get("/h/data/devlog/m.log");
  const rows = text.trim().split("\n");
  assert.equal(rows.length, 3);
  assert.match(rows[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z m a \{"n":1\}$/);
  assert.match(rows[1], / m error:where \{"message":"boom"/);
});

test("buffer cap drops oldest and counts", async () => {
  const files = new Map();
  const { devlog } = await load(files);
  const log = devlog("m");
  log("first"); await tick();
  for (let i = 0; i < 250; i++) log("e" + i);
  await log.flush();
  const rows = files.get("/h/data/devlog/m.log").trim().split("\n");
  assert.match(rows[0], / dropped \{"lines":\d+\}/);
  assert.equal(rows.length, 201);
  assert.ok(!rows.some((r) => r.includes(" first")));
});

test("rotates near 900 KB into .1", async () => {
  const files = new Map([["/h/data/devlog/m.log", "x".repeat(899_990) + "\n"]]);
  const { devlog } = await load(files);
  const log = devlog("m");
  log("a"); await tick(); log("b");
  await log.flush();
  assert.equal(files.get("/h/data/devlog/m.log.1").length, 899_991);
  assert.match(files.get("/h/data/devlog/m.log"), / m a/);
});

test("watchGaps registers one timer and logs a stall", async () => {
  const files = new Map();
  const { devlog } = await load(files);
  const log = devlog("m");
  let fn, n = 0;
  log.watchGaps({ timer: { every: (ms, f) => { n++; fn = f; } } }, 20);
  await tick();
  assert.equal(n, 1);
  await new Promise((r) => setTimeout(r, 90));
  fn();
  await log.flush();
  assert.match(files.get("/h/data/devlog/m.log"), / m stall \{"gapMs":\d+,"expectedMs":20\}/);
});

test("a broken cx does not throw", async () => {
  const { devlog } = await load(new Map());
  devlog("m").watchGaps(null);
});

test("flush right after the first log waits for the flag read", async () => {
  const files = new Map();
  const { devlog } = await load(files);
  const log = devlog("m");
  log("early");
  await log.flush();
  assert.match(files.get("/h/data/devlog/m.log"), / m early/);
});

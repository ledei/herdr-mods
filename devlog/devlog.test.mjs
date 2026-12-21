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
async function load(files, { flag = true, noExec = false } = {}) {
  const calls = { read: 0, write: 0 };
  const modes = new Map(); // path -> chmod mode set through host.exec
  globalThis.__dl = { files, calls, flag, modes, noExec };
  const src = `
    const d = globalThis.__dl;
    export const appHome = () => "/h";
    export const readTextFile = async (p) => { d.calls.read++; if (p === "/h/data/devlog/on") return d.flag ? "" : null; return d.files.has(p) ? d.files.get(p) : null; };
    export const exec = d.noExec ? undefined : async (f, a) => { if (f === "chmod") for (const p of a.slice(1)) d.modes.set(p, a[0]); return { code: 0, stdout: "", stderr: "" }; };
    export const writeTextFile = async (p, t, exp) => { d.calls.write++; const cur = d.files.has(p) ? d.files.get(p) : null; if (cur !== exp) throw new Error("stale"); d.files.set(p, t); return null; };
  `;
  const id = `test-mock:herdr-${Math.random()}`; // module cache is per URL
  const hooks = module.registerHooks({
    resolve: (s, c, next) => (s === "herdr" ? { url: id, shortCircuit: true } : next(s, c)),
    load: (u, c, next) => (u === id ? { format: "module", source: src, shortCircuit: true } : next(u, c)),
  });
  try {
    const m = await import(`./devlog.js?t=${Math.random()}`);
    return { ...m, calls, hooks, modes };
  } finally { hooks.deregister(); }
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("off without the flag file: no write, one read", async () => {
  const files = new Map();
  const { devlog, calls } = await load(files, { flag: false });
  const log = devlog("m");
  log("a"); log.error("x", new Error("boom")); await tick(); log("b"); await log.flush(true);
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
  await log.flush(true);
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
  await log.flush(true);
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
  await log.flush(true);
  assert.match(files.get("/h/data/devlog/m.log.1"), / m b$/m);
  assert.equal(files.get("/h/data/devlog/m.log"), "");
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
  await log.flush(true);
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
  await log.flush(true);
  assert.match(files.get("/h/data/devlog/m.log"), / m early/);
});

test("plain flush is rate limited to one write per 10 s; forced flush is not", async () => {
  const files = new Map();
  const { devlog, calls } = await load(files);
  const log = devlog("m");
  log("a"); await tick();
  await log.flush(true);
  const w = calls.write;
  log("b"); await log.flush(); await log.flush();
  assert.equal(calls.write, w, "error storm: no extra write inside 10 s");
  await log.flush(true);
  assert.match(files.get("/h/data/devlog/m.log"), / m b/);
});

test("buffer is capped by bytes, not characters", async () => {
  const files = new Map();
  const { devlog } = await load(files);
  const log = devlog("m");
  log("a"); await tick();
  for (let i = 0; i < 60; i++) log("big", "é".repeat(1500)); // about 3 KB each: 180 KB of bytes
  await log.flush(true);
  const text = files.get("/h/data/devlog/m.log");
  assert.ok(Buffer.byteLength(text) < 80_000);
  assert.match(text, / dropped \{"lines":\d+\}/);
});

test("a failed write is counted in dropped and reported on the next line", async () => {
  const files = new Map();
  const { devlog } = await load(files);
  const log = devlog("m");
  log("a"); await tick();
  const set = files.set.bind(files);
  files.set = () => { throw new Error("disk"); };
  log("lost1"); log("lost2");
  await log.flush(true);
  files.set = set;
  log("after");
  await log.flush(true);
  const text = files.get("/h/data/devlog/m.log");
  assert.match(text, / dropped \{"lines":3\}/); // a, lost1, lost2
  assert.ok(!text.includes("lost1"));
});

test("rotation happens after the main write: no line in both files", async () => {
  const files = new Map([["/h/data/devlog/m.log", "x".repeat(899_990) + "\n"]]);
  const { devlog } = await load(files);
  const log = devlog("m");
  log("a"); await tick();
  await log.flush(true);
  const rotated = files.get("/h/data/devlog/m.log.1");
  assert.match(rotated, / m a/);
  assert.equal(files.get("/h/data/devlog/m.log"), "");
  // multi-byte content counts by bytes
  const f2 = new Map([["/h/data/devlog/m.log", "é".repeat(450_000)]]);
  const l2 = (await load(f2)).devlog("m");
  l2("b"); await tick(); await l2.flush(true);
  assert.ok(f2.has("/h/data/devlog/m.log.1"));
});

test("devlog.js uses no Node-only globals (the mod runtime is QuickJS)", () => {
  const src = readFileSync(join(here, "devlog.js"), "utf8").replace(/\/\/.*$/gm, "");
  for (const g of ["TextEncoder", "TextDecoder", "Buffer", "process", "setTimeout", "setInterval", "setImmediate", "require(", "__dirname", "node:"]) {
    assert.ok(!src.includes(g), `devlog.js must not use ${g}`);
  }
});

test("byte length matches Buffer.byteLength for 1, 2, 3 and 4 byte chars", async () => {
  const files = new Map();
  const { devlog } = await load(files);
  const log = devlog("m");
  log("a"); await tick();
  const text = "a é € 😀 ".repeat(20);
  log("x", text);
  await log.flush(true);
  assert.ok(files.get("/h/data/devlog/m.log").includes(text));
});

test("Q3: lines are redacted before they reach the file", async () => {
  const files = new Map();
  const { devlog } = await load(files);
  const log = devlog("m");
  log("post", { text: "key sk\x5flive_51HABCDEFGHIJKLMNOPQRSTUV and OPENAI_KEY=zzzSECRETzzz1234567890", args: ["--password", "hunter2hunter2"], cookie: "Cookie: session=abcdefSECRETcookie1234567" });
  log.error("x", new Error("failed with --token tok0123456789abc"));
  await log.flush(true);
  const text = files.get("/h/data/devlog/m.log");
  for (const core of ["51HABCDEFGHIJKLMNOPQRSTUV", "zzzSECRETzzz1234567890", "hunter2hunter2", "abcdefSECRETcookie1234567", "tok0123456789abc"]) assert.ok(!text.includes(core), core);
});

test("Q3: the log file and folder are chmod 0600 / 0700 after the first write, and the rotated file too", async () => {
  const files = new Map();
  const { devlog, modes } = await load(files);
  const log = devlog("m");
  log("a"); await log.flush(true);
  assert.equal(modes.get("/h/data/devlog/m.log"), "600");
  assert.equal(modes.get("/h/data/devlog"), "700");
  files.set("/h/data/devlog/m.log", "x".repeat(899_990) + "\n");
  log("b"); await log.flush(true);
  assert.equal(modes.get("/h/data/devlog/m.log.1"), "600");
});

test("Q3: a host without exec still logs", async () => {
  const files = new Map();
  const { devlog } = await load(files, { noExec: true });
  const log = devlog("m");
  log("a"); await log.flush(true);
  assert.ok(files.get("/h/data/devlog/m.log").includes(" m a"));
});

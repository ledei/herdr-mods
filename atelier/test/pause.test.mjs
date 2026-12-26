// The pause in atelierd and the MCP server (panel/lib/owners.js, "the pause"; server/pause.mjs). A real atelierd on a
// temp home; the shell and panel-header are stand-ins, the header with the real rules of owners.js.
import { describe, it as test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { start } from "../server/atelierd.mjs";
import { canvasId } from "../server/canvas.mjs";
import { emptyOwners, applyOp, trustedAsk, resume, setAllow, take, takeBack, USE_MS } from "../../panel/lib/owners.js";

const MCP = new URL("../bin/atelier-mcp.mjs", import.meta.url).pathname;
const BOARD = '<!doctype html><html><head><script src="./support.js"></script></head><body><x-dc><div>Hi</div></x-dc></body></html>\n';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = fn(); if (v) return v; } return fn(); };

function canvasDir(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "Main.dc.html"), BOARD);
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ boards: { "Main.dc.html": { x: 0, y: 0, w: 390, h: 844 } } }));
  return dir;
}

/** What panel-header does with data/panel/: read() the new request files, Continue. */
function header(home) {
  const dir = path.join(home, "data", "panel"), ask = path.join(dir, "ask"), seen = new Set();
  let owners = emptyOwners();
  fs.mkdirSync(ask, { recursive: true });
  const save = () => fs.writeFileSync(path.join(dir, "owners.json"), JSON.stringify(owners));
  save();
  const names = () => fs.readdirSync(ask).filter((n) => n.endsWith(".json")).sort();
  const json = (n) => JSON.parse(fs.readFileSync(path.join(ask, n), "utf8"));
  return {
    read() {
      for (const n of names()) if (!seen.has(n)) { seen.add(n); owners = applyOp(owners, trustedAsk(json(n), null), { now: Date.now(), keys: {} }).owners; }
      save();
      return owners;
    },
    press(key) { const r = resume(owners, { [key]: owners.paused[key].at }, Date.now()); owners = r.owners; save(); return r.wake; },
    set(next) { owners = next(owners); save(); },
    asks: (op) => names().map((n) => ({ name: Number(n.slice(0, 14)), ...json(n) })).filter((r) => r.op === op),
  };
}

// opts go to atelierd. The stand-in shell answers from this process, which beside the other test files can take over a
// second, and a board that answers mark late counts as one that cannot say. A test that needs the answer passes markMs.
async function setup(t, opts = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-pause-")));
  const panel = header(home);
  const d = await start({ home: path.join(home, "data", "atelier"), quiet: true, ...opts });
  t.after(async () => { await d.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(d.ui + p, { method, headers: { authorization: `Bearer ${d.token}`, connection: "close", ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const mine = { "x-atelier-shell": "1" };
  // The open canvas: answers atelierd's commands as the shell and a board's bridge do. on(op, args): before the answer.
  const shell = async (canvas) => {
    const s = { ops: [], on: () => {}, stop: new AbortController(), mark: undefined }; // mark: what the board says it looks like; none: an older bridge
    const r = await fetch(`${d.ui}/__atelier/events?role=shell&canvas=${canvas}`, { headers: { authorization: `Bearer ${d.token}` }, signal: s.stop.signal });
    const say = { mark: () => ({ mark: s.mark }), play: ({ steps }) => ({ ok: true, steps: steps.map((x) => ({ do: x.do, ok: true })) }), wait: () => ({ settled: true, ms: 1, running: [] }), logs: () => ({ now: 0, console: [] }), events: () => ({ now: Date.now(), events: [] }), frames: (a) => (a.check ? { ok: true } : { frames: [] }) };
    (async () => {
      let buf = "";
      for await (const c of r.body.pipeThrough(new TextDecoderStream())) {
        buf += c;
        for (let i; (i = buf.indexOf("\n\n")) >= 0; buf = buf.slice(i + 2)) {
          const line = buf.slice(0, i);
          const ev = line.startsWith("data: ") ? JSON.parse(line.slice(6)) : null;
          if (ev?.type !== "cmd") continue;
          s.ops.push(ev.op);
          await s.on(ev.op, ev.args);
          await call("POST", "/__agent/result", { id: ev.id, result: say[ev.op]?.(ev.args) ?? {} }, mine);
        }
      }
    })().catch(() => {});
    t.after(() => s.stop.abort());
    return s;
  };
  const open = async (name) => { const dir = canvasDir(home, name), { id } = await call("POST", "/__atelier/open", { path: dir }); return { dir, id, key: `atelier:${id}` }; };
  return {
    home, d, panel, shell, open,
    agent: (p, body, by = "t7") => call("POST", `/__agent/${p}`, body, by ? { "x-herdr-terminal": by } : {}),
    look: (p, by = "t7") => call("GET", `/__agent/${p}`, undefined, { "x-herdr-terminal": by }),
    person: (p, body) => call("POST", p, body, mine),
    stepIn: (id) => call("POST", "/__atelier/stepin", { canvas: id }, mine),
  };
}
const FIVE = Array.from({ length: 5 }, () => ({ do: "click", selector: "div" }));
const move = (canvas, x) => ({ canvas, op: "move", file: "Main.dc.html", x, y: 0 });

describe("the pause", { concurrency: true }, () => { // each with its own server and home; some wait seconds

test("the person steps in during a five-step play: it stops before the next step and says how many ran", async (t) => {
  const A = await setup(t), a = await A.open("a"), shell = await A.shell(a.id);
  let waits = 0;
  shell.on = async (op) => { if (op === "wait" && ++waits === 2) await A.stepIn(a.id); };
  const r = await A.agent("play", { canvas: a.id, board: "Main.dc.html", steps: FIVE });
  assert.equal(shell.ops.filter((x) => x === "play").length, 2);
  assert.equal(r.status, 423);
  assert.match(r.error, /^Paused: the person stepped in on this canvas\. 2 of 5 steps ran, the rest did not\. Do not retry/);
  assert.equal(r.steps.length, 2);
  // Stopped before panel-header answered; then the map says it, with the agent marked refused, once.
  A.panel.read();
  const p = A.panel.read().paused[a.key];
  assert.deepEqual([p.why, p.held], ["person", [{ by: "t7", refused: true }]]);
});

test("a recording stops before its next step too", async (t) => {
  const A = await setup(t), a = await A.open("a"), shell = await A.shell(a.id);
  shell.on = async (op) => { if (op === "wait") await A.stepIn(a.id); };
  const r = await A.agent("record", { canvas: a.id, board: "Main.dc.html", seconds: 2, runner: "live", steps: FIVE });
  assert.equal(shell.ops.filter((x) => x === "play").length, 1);
  assert.equal(r.status, 423);
  assert.match(r.error, /1 of 5 steps ran/);
});

test("a paused canvas refuses every agent's changes and live actions; reads, the person and another canvas go on", async (t) => {
  const A = await setup(t), a = await A.open("a"), b = await A.open("b"), shell = await A.shell(a.id);
  assert.equal((await A.agent("board", move(a.id, 1))).status, 200);
  A.panel.read();
  await A.stepIn(a.id);
  const board = "Main.dc.html";
  const refused = { board: move(a.id, 2), edit: { expectSha: "x", edits: [] }, write: { file: board, content: "x" }, restore: {}, checkpoint: {}, asset: {}, reply: {}, comments: {}, resolve: {}, version: {}, variants: { action: "pick" },
    play: { board, steps: FIVE }, state: { board, action: "reset" }, props: { board, action: "set", values: {} }, shot: { board }, record: { board }, cmd: { op: "play" } };
  for (const [p, body] of Object.entries(refused)) for (const by of ["t7", "t8", null]) assert.equal((await A.agent(p, { ...body, canvas: a.id }, by)).status, 423, `${p} by ${by}`);
  assert.equal((await A.agent("shot", { canvas: a.id, view: true, fit: true })).status, 423, "fit moves the person's view");
  assert.equal((await A.agent("board", move(a.dir, 2))).status, 423, "named by its folder");
  assert.deepEqual(shell.ops, []);
  for (const p of ["view", "canvas", "comments", "versions"]) assert.equal((await A.look(`${p}?canvas=${a.id}`)).status, 200, p);
  const reads = { state: { board }, props: { board, action: "get" }, logs: { board }, wait: { board }, variants: { action: "list" }, cmd: { op: "tree", args: { board } } };
  for (const [p, body] of Object.entries(reads)) assert.equal((await A.agent(p, { ...body, canvas: a.id })).status, 200, p);
  // The person's own drag and variants use the agents' routes.
  assert.equal((await A.person("/__agent/board", move(a.id, 30))).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.dir, "canvas.json"), "utf8")).boards[board].x, 30);
  assert.equal((await A.agent("board", move(b.id, 5))).status, 200, "another canvas");
});

test("Continue wakes every refused agent; its first action after it is asked to look again, once", async (t) => {
  const A = await setup(t), a = await A.open("a");
  await A.agent("board", move(a.id, 1));
  await A.stepIn(a.id);
  await A.agent("board", move(a.id, 2)); // before panel-header knows of the pause
  A.panel.read();
  await A.agent("board", move(a.id, 2), "t8"); // after
  await A.agent("board", move(a.id, 2), "t8");
  A.panel.read();
  assert.equal(A.panel.asks("refused").filter((r) => r.terminal === "t8").length, 1);
  assert.deepEqual(A.panel.press(a.key).map((w) => w.by).sort(), ["t7", "t8"]);
  const again = await A.agent("board", move(a.id, 3));
  assert.equal(again.status, 423);
  assert.match(again.error, /The pause on this canvas is over.*Nothing was done.*look at it again/);
  assert.equal((await A.agent("board", move(a.id, 3))).status, 200);
  assert.equal((await A.look(`tree?canvas=${a.id}&board=Main.dc.html`, "t8")).status, 200);
  assert.equal((await A.agent("board", move(a.id, 4), "t8")).status, 200, "it looked already");
});

test("Continue during a play does not let its old steps go on", async (t) => {
  const A = await setup(t), a = await A.open("a"), shell = await A.shell(a.id);
  shell.on = async (op) => { if (op === "wait") { await A.stepIn(a.id); A.panel.read(); await A.agent("board", move(a.id, 1), "t8"); A.panel.press(a.key); } };
  const r = await A.agent("play", { canvas: a.id, board: "Main.dc.html", steps: FIVE });
  assert.equal(r.status, 423);
  assert.match(r.error, /The pause on this canvas is over.*1 of 5 steps ran/);
});

test("no way around the check between steps, or past the canvas the request acts on", async (t) => {
  const A = await setup(t), a = await A.open("a"), b = await A.open("b"), shell = await A.shell(a.id);
  const many = await A.agent("cmd", { canvas: a.id, op: "play", args: { board: "Main.dc.html", steps: FIVE } });
  assert.deepEqual([many.status, shell.ops], [400, []], "several steps in one command would run on");
  // A tool server from before the pause names no terminal: its play still ends with a pause that came and went.
  await A.agent("board", move(a.id, 1));
  shell.on = async (op) => { if (op === "wait") { await A.stepIn(a.id); A.panel.read(); A.panel.press(a.key); } };
  assert.match((await A.agent("play", { canvas: a.id, board: "Main.dc.html", steps: FIVE }, null)).error, /is over.*1 of 5 steps ran/);
  shell.on = () => {};
  await A.agent("board", move(a.id, 1), "t9");
  await A.stepIn(a.id);
  assert.equal((await A.agent(`cmd?canvas=${b.id}`, { op: "play", args: { board: "Main.dc.html", steps: FIVE.slice(0, 1) } })).status, 423);
});

test("one folder is one canvas, however its path is spelled", { skip: process.platform !== "darwin" }, async (t) => {
  const A = await setup(t), name = "M\u00e5la", a = await A.open(name), low = path.join(A.home, "m\u00e5la"), up = path.join(A.home, "M\u00c5LA");
  assert.equal(a.id, crypto.createHash("sha256").update(a.dir).digest("hex").slice(0, 12), "a known canvas keeps its id");
  const link = path.join(A.home, "link");
  fs.symlinkSync(a.dir, link);
  const spelled = [low, `${up}/`, link, path.join(A.home, name.normalize("NFD")), `/System/Volumes/Data${a.dir}`];
  for (const p of spelled) assert.equal((await A.agent("board", { ...move(a.id, 1), canvas: p })).status, 200, p);
  assert.deepEqual(Object.keys(A.d.registry.known), [a.id]);
  const old = crypto.createHash("sha256").update(low).digest("hex").slice(0, 12); // filed by an earlier version
  A.d.registry.known[old] = low;
  await A.stepIn(a.id);
  A.panel.read();
  for (const p of [...spelled, old]) assert.equal((await A.agent("board", { ...move(a.id, 2), canvas: p })).status, 423, p);
  const env = { HERDR_APP_HOME: A.home, ATELIER_HOME: path.join(A.home, "none"), HOME: A.home, HC_TERMINAL_ID: "t7" }; // no atelierd: the MCP server's own check
  for (const text of await Promise.all(spelled.map((p) => tool(env, "atelier_board", { ...move(a.id, 2), canvas: p })))) assert.match(text, /^Paused/);
});

test("many refused agents never push the pause itself out of the request files", async (t) => {
  const A = await setup(t), a = await A.open("a");
  await A.shell(a.id);
  await A.agent("board", move(a.id, 1));
  await A.stepIn(a.id);
  for (let i = 0; i < 12; i++) await A.agent("board", move(a.id, 2), `t2${i}`);
  // Unanswered requests are filed again every 2 s, the same ones: count what they name, not the files.
  assert.equal(new Set(A.panel.asks("pause").map((r) => r.at)).size, 1);
  assert.equal(new Set(A.panel.asks("refused").map((r) => r.terminal)).size, 12);
});

test("Continue before atelierd saw who was refused: that agent is still asked to look again", async (t) => {
  const A = await setup(t), a = await A.open("a");
  await A.agent("board", move(a.id, 1));
  await A.stepIn(a.id);
  A.panel.read(); // t8 is refused by its MCP server alone, which reads the map itself
  A.panel.press(a.key);
  assert.match((await A.agent("board", move(a.id, 2), "t8")).error, /is over/);
  assert.equal((await A.agent("board", move(a.id, 2), "t8")).status, 200);
});

test("with no agent using the canvas, a click pauses nothing and files nothing", async (t) => {
  const A = await setup(t), a = await A.open("a"), b = await A.open("b"), c = await A.open("c");
  await A.look(`canvas?canvas=${a.id}`); // reading is no use
  await A.agent("board", move(b.id, 1)); // nor is another canvas
  await A.stepIn(a.id);
  A.panel.set((o) => ({ ...o, uses: { [a.key]: { t9: { at: Date.now() - USE_MS - 1, by: "t9" } } } })); // nor long ago
  await A.stepIn(a.id);
  assert.deepEqual(A.panel.asks("pause"), []);
  assert.equal((await A.agent("board", move(a.id, 1))).status, 200);
  A.panel.set((o) => ({ ...o, uses: {}, tabs: { "atelier:1": { kind: "atelier", driver: "t9", owner: "user", mode: "driving-yours" } } }));
  await A.stepIn(c.id); // an agent drives the person's Atelier tab: panel-header knows which canvas that is
  assert.equal(A.panel.asks("pause").length, 1);
});

test("with no answer the stop holds and the pause is filed again; only the map ends it", async (t) => {
  const A = await setup(t), a = await A.open("a");
  await A.shell(a.id);
  await A.agent("board", move(a.id, 1));
  await A.stepIn(a.id);
  await A.agent("board", move(a.id, 2));
  await A.stepIn(a.id); // another click is no new pause
  await until(() => A.panel.asks("pause").length >= 3, 6000);
  const asks = A.panel.asks("pause");
  assert.equal(new Set(asks.map((r) => r.at)).size, 1);
  assert.equal(new Set(asks.map((r) => r.name)).size, asks.length);
  assert.ok(A.panel.asks("refused").length >= 3);
  assert.equal((await A.agent("board", move(a.id, 2))).status, 423);
  fs.rmSync(path.join(A.home, "data", "panel", "owners.json")); // a lost map ends nothing
  assert.equal((await A.agent("board", move(a.id, 2))).status, 423);
  const at = asks[0].at;
  A.panel.set((o) => ({ ...o, cleared: { [a.key]: at - 1 } })); // an earlier pause's end
  assert.equal((await A.agent("board", move(a.id, 2))).status, 423);
  A.panel.set((o) => ({ ...o, cleared: { [a.key]: at } }));
  assert.match((await A.agent("board", move(a.id, 2))).error, /is over/);
  const n = A.panel.asks("pause").length;
  await sleep(2500);
  assert.equal(A.panel.asks("pause").length, n);
});

test("closing the canvas ends a stop nobody answered; a page that loads again does not", async (t) => {
  const A = await setup(t), a = await A.open("a"), shell = await A.shell(a.id);
  await A.agent("board", move(a.id, 1));
  await A.stepIn(a.id);
  shell.stop.abort();
  const again = await A.shell(a.id);
  await sleep(4500);
  assert.equal((await A.agent("board", move(a.id, 2))).status, 423);
  again.stop.abort();
  await sleep(8500);
  assert.match((await A.agent("board", move(a.id, 2))).error, /is over/);
});

// ---------- the MCP server ----------

async function tool(env, name, args) {
  const child = spawn(process.execPath, [MCP], { env: { ...process.env, HC_TERMINAL_ID: "", ATELIER_NO_SPAWN: "1", ...env }, stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } })}\n`);
  await new Promise((r) => child.on("exit", r));
  return JSON.parse(out).result.content[0].text;
}

test("Atelier MCP: refuses on a paused canvas by itself, for any terminal or none, and files refused and used", async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-pause-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HERDR_APP_HOME: home, ATELIER_HOME: path.join(home, "data", "atelier"), HOME: home };
  const panel = header(home), dir = canvasDir(home, "a");
  const id = canvasId(dir);
  const key = `atelier:${id}`, at = Date.now();
  panel.set((o) => ({ ...o, paused: { [key]: { kind: "atelier", why: "person", at, held: [{ by: "t7" }] } } }));
  const args = { op: "move", file: "Main.dc.html", x: 1, y: 1 };
  assert.match(await tool(env, "atelier_board", { ...args, canvas: id }), /^Paused: the person stepped in on this canvas/);
  assert.deepEqual(panel.asks("refused"), []);
  assert.match(await tool({ ...env, HC_TERMINAL_ID: "t7" }, "atelier_board", { ...args, canvas: dir }), /^Paused/);
  assert.deepEqual(panel.asks("refused").map((r) => [r.key, r.terminal]), [[key, "t7"]]);
  assert.match(await tool({ ...env, HC_TERMINAL_ID: "t7" }, "atelier_canvas", { canvas: id }), /not running/, "a read is not refused");
  assert.match(await tool({ ...env, HC_TERMINAL_ID: "t7" }, "atelier_board", { ...args, canvas: "ffffffffffff" }), /not running/, "nor another canvas");
  assert.deepEqual(panel.asks("used").map((r) => [r.key, r.terminal]), [["atelier:ffffffffffff", "t7"]]);
});

test("Atelier MCP tells atelierd which agent calls", async (t) => {
  const A = await setup(t), a = await A.open("a");
  const env = { HERDR_APP_HOME: A.home, ATELIER_HOME: path.join(A.home, "data", "atelier"), HOME: A.home, HC_TERMINAL_ID: "t7" };
  await A.agent("board", move(a.id, 1), "t8");
  await A.stepIn(a.id);
  assert.match(await tool(env, "atelier_board", { canvas: a.id, op: "move", file: "Main.dc.html", x: 9, y: 0 }), /Paused: the person stepped in/); // no answer yet: atelierd's own stop
  assert.deepEqual(A.panel.asks("refused").map((r) => r.terminal), ["t7"]);
});


// ---- stuck: three tries in a row that change nothing ----

const step = (id, sel) => ({ canvas: id, board: "Main.dc.html", steps: [{ do: "click", selector: sel }] });
const save1 = (a, content) => ({ canvas: a.id, file: "Main.dc.html", content, expectSha: crypto.createHash("sha256").update(fs.readFileSync(path.join(a.dir, "Main.dc.html"))).digest("hex") });
const SLOW_MARK = { markMs: 5000 };
const plays = (shell) => shell.ops.filter((x) => x === "play").length;

test("stuck: three steps that change nothing pause the canvas, also inside one play; the bar says what it tried and Continue wakes the agent", async (t) => {
  const A = await setup(t, SLOW_MARK), a = await A.open("a"), shell = await A.shell(a.id);
  shell.mark = "same";
  const r = await A.agent("play", { canvas: a.id, board: "Main.dc.html", steps: FIVE });
  assert.equal(r.status, 423);
  assert.match(r.error, /^Paused as stuck: 3 steps, and nothing changed\. 3 of 5 steps ran, the rest did not\. Do not retry/);
  assert.equal(r.steps.length, 3);
  assert.equal(plays(shell), 3);
  assert.match((await A.agent("board", move(a.id, 9))).error, /^Paused as stuck: 3 steps, and nothing changed\. Nothing was done\./, "before panel-header answers");
  const p = A.panel.read().paused[a.key];
  assert.deepEqual([p.why, p.tried, p.held], ["stuck", "3 steps", [{ by: "t7", refused: true }]]);
  assert.deepEqual(A.panel.press(a.key).map((w) => w.by), ["t7"]);
  assert.match((await A.agent("play", step(a.id, "div"))).error, /is over/, "asked to look again");
  assert.equal((await A.agent("play", step(a.id, "div"))).status, 200, "the same step once more");
  const again = await A.agent("play", step(a.id, "div"));
  assert.equal(again.status, 423);
  assert.match(again.error, /Nothing was done\. Try something else/);
  assert.equal(plays(shell), 4);
  assert.equal(A.panel.read().paused[a.key], undefined, "no new pause");
  shell.mark = "changed";
  assert.equal((await A.agent("play", step(a.id, "div"))).status, 200, "something changed");
});

test("stuck: steps that change something pass, also slowly; a board that cannot say, a failed step or another agent's steps never pause", async (t) => {
  const run = async (name, each = () => {}, by = () => "t7") => {
    const A = await setup(t, SLOW_MARK), a = await A.open("a"), shell = await A.shell(a.id);
    shell.mark = "same";
    for (let i = 0; i < 4; i++) { await each(shell, i); assert.equal((await A.agent("play", step(a.id, "div"), by(i))).status, 200, name); }
    assert.equal(A.panel.read().paused?.[a.key], undefined, name);
  };
  await Promise.all([
    run("four scrolls", (s, i) => { s.mark = `at ${i}`; }),
    run("slow", (s, i) => { if (i === 2) s.on = async (op) => { if (op === "wait") setTimeout(() => { s.mark = "late"; }, 300); }; }),
    run("an older bridge", (s) => { s.mark = undefined; }),
    run("two agents", undefined, (i) => `t${7 + i % 2}`),
    run("no terminal", undefined, () => null)]);
});

test("stuck: edits that save the same text, moves that move nothing and steps count together; a real edit or another change starts again", async (t) => {
  const A = await setup(t, SLOW_MARK), a = await A.open("a"), shell = await A.shell(a.id);
  shell.mark = "same";
  const save = (content) => save1(a, content), same = BOARD;
  const ok = async (p, b) => { const r = await A.agent(p, b); assert.equal(r.status, 200, r.error ?? p); };
  await ok("board", move(a.id, 0)); // may rewrite canvas.json in its own form
  await ok("write", save(BOARD.replace("Hi", "Ho")));
  await ok("write", save(same)); // back to the first text: a change
  assert.equal((await A.agent("write", { ...save(same), expectSha: "nope" })).status, 409, "a failed edit does not count");
  await ok("write", save(same));
  await ok("checkpoint", { canvas: a.id, label: "a" });
  await ok("write", save(same));
  await ok("play", step(a.id, "div"));
  const r = await A.agent("write", save(same));
  assert.equal(r.status, 423);
  assert.match(r.error, /^Paused as stuck: 3 actions, and nothing changed\. The last one ran too\./);
  assert.equal(typeof r.sha, "string", "with what the edit answered");
});

test("stuck: a Take back or drives off after the third step is the answer, and nothing is paused", async (t) => {
  const driven = take(emptyOwners(), { by: "t7", name: "dev", quest: "gate", tabId: "atelier:1", kind: "atelier" }, 1).owners;
  await Promise.all([[takeBack(driven, "atelier:1", 2).owners, /took this tab back.* 1 of 5 steps ran, the rest did not\./, FIVE], [setAllow(driven, "gate", false), /turned off agent drives.* The last action ran\./]].map(async ([owners, re, steps]) => {
    const A = await setup(t, SLOW_MARK), a = await A.open("a"), shell = await A.shell(a.id), q = path.join(A.home, "data", "herdr-swarm", "gate");
    fs.mkdirSync(q, { recursive: true });
    fs.writeFileSync(path.join(q, "members.json"), JSON.stringify({ members: { dev: { name: "dev", role: "worker", terminal: "t7" } } }));
    A.panel.set(() => driven);
    shell.mark = "same";
    for (let i = 0; i < 2; i++) assert.equal((await A.agent("play", step(a.id, "div"))).status, 200);
    let waits = 0;
    shell.on = async (op) => { if (op === "wait" && ++waits === 1) setTimeout(() => A.panel.set(() => owners), 300); };
    assert.match((await A.agent("play", { ...step(a.id, "div"), ...(steps && { steps }) })).error, re);
    assert.equal(A.panel.read().paused?.[a.key], undefined);
    assert.equal((await A.agent("play", step(a.id, "div"))).status, 200, "its own canvas: it goes on");
  }));
});

test("stuck: with Atelier closed nobody could press Continue, so edits are not counted", async (t) => {
  const A = await setup(t), a = await A.open("a");
  for (let i = 0; i < 5; i++) assert.equal((await A.agent("write", save1(a, BOARD))).status, 200);
});
});

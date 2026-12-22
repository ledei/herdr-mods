// What an agent draws on the canvas (atelier_mark; server/marks.mjs): who may draw and when it goes. A real atelierd on a
// temp home; the shell is a stand-in, panel-header's map is written with owners.js's own rules. The drawing itself is in
// draw-shell.test.mjs.
import { describe, it as test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { start } from "../server/atelierd.mjs";
import { emptyOwners, take, takeBack, setAllow, pause } from "../../panel/lib/owners.js";

const MCP = new URL("../bin/atelier-mcp.mjs", import.meta.url).pathname;
const BOARD = '<!doctype html><html><head><script src="./support.js"></script></head><body><x-dc><div>Hi</div></x-dc></body></html>\n';
const M = "Main.dc.html", ID = `${M}#1:0`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (fn()) return true; return false; };

async function setup(t, { open = true } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-draw-"))), dir = path.join(home, "a"), panel = path.join(home, "data", "panel");
  fs.mkdirSync(dir); fs.mkdirSync(panel, { recursive: true });
  fs.writeFileSync(path.join(dir, M), BOARD);
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ boards: { [M]: { x: 0, y: 0, w: 390, h: 844 } } }));
  const map = (o) => { fs.writeFileSync(path.join(panel, "o.tmp"), JSON.stringify(o)); fs.renameSync(path.join(panel, "o.tmp"), path.join(panel, "owners.json")); };
  map(emptyOwners());
  const member = (name, role, terminal) => { const q = path.join(home, "data", "herdr-swarm", "gate"); fs.mkdirSync(q, { recursive: true }); fs.writeFileSync(path.join(q, "members.json"), JSON.stringify({ members: { [name]: { name, role, terminal } } })); };
  const d = await start({ home: path.join(home, "data", "atelier"), quiet: true });
  const call = async (p, body, headers = {}) => {
    const r = await fetch(d.ui + p, { method: "POST", headers: { authorization: `Bearer ${d.token}`, connection: "close", "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const { id } = await call("/__atelier/open", { path: dir });
  const mine = { "x-atelier-shell": "1" }, shell = { ops: [], drawn: [], cleared: [], mark: "same", on: () => {}, bbox: { bbox: [1, 2, 30, 40], covered: false } };
  // A shell that has the canvas open: its event stream, and answer(op, args) for each command. It answers what that gives,
  // refuses with what it throws, and says nothing while it waits. Resolves close(), which drops the stream.
  const connect = async (answer) => {
    const stop = new AbortController();
    t.after(() => stop.abort());
    const r = await fetch(`${d.ui}/__atelier/events?role=shell&canvas=${id}`, { headers: { authorization: `Bearer ${d.token}` }, signal: stop.signal });
    (async () => {
      let buf = "";
      for await (const c of r.body.pipeThrough(new TextDecoderStream())) {
        buf += c;
        for (let i; (i = buf.indexOf("\n\n")) >= 0; buf = buf.slice(i + 2)) {
          const line = buf.slice(0, i), ev = line.startsWith("data: ") ? JSON.parse(line.slice(6)) : null;
          if (ev?.type === "marks-clear") shell.cleared.push(ev.by ?? "all");
          if (ev?.type !== "cmd") continue;
          Promise.resolve().then(() => answer(ev.op, ev.args)).then((result) => ({ result }), (e) => ({ error: e.message })).then((out) => call("/__agent/result", { id: ev.id, ...out }, mine)).catch(() => {});
        }
      }
    })().catch(() => {});
    return () => stop.abort();
  };
  if (open) {
    const say = { bbox: (a) => shell.bbox && { id: a.id, ...shell.bbox }, draw: (a) => { shell.drawn.push(a); return { drawn: a.marks?.length ?? 0, marks: 1 }; }, mark: () => ({ mark: shell.mark }), play: ({ steps }) => ({ ok: true, steps: steps.map((x) => ({ do: x.do, ok: true })) }), wait: () => ({ settled: true, ms: 1, running: [] }), logs: () => ({ now: 0, console: [] }) };
    await connect(async (op, args) => { shell.ops.push(op); await shell.on(op); return say[op]?.(args) ?? {}; });
  }
  t.after(async () => { await d.close(); fs.rmSync(home, { recursive: true, force: true }); });
  return {
    home, dir, id, key: `atelier:${id}`, shell, map, member, connect,
    draw: (marks, by = "t7", more = {}) => call("/__agent/marks", { canvas: id, marks, ...more }, by ? { "x-herdr-terminal": by } : {}),
    agent: (p, body, by = "t7") => call(`/__agent/${p}`, { canvas: id, ...body }, { "x-herdr-terminal": by }),
    stepIn: () => call("/__atelier/stepin", { canvas: id }, mine),
    tool: async (args, by = "") => {
      const child = spawn(process.execPath, [MCP], { env: { ...process.env, HERDR_APP_HOME: home, ATELIER_HOME: path.join(home, "data", "atelier"), HOME: home, HC_TERMINAL_ID: by, ATELIER_NO_SPAWN: "1" }, stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (c) => { out += c; });
      child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "atelier_mark", arguments: { canvas: id, ...args } } })}\n`);
      await new Promise((r) => child.on("exit", r));
      return JSON.parse(out).result.content[0].text;
    },
  };
}
const box = { shape: "box", id: ID, text: "Here" };

describe("marks", { concurrency: true }, () => {

test("an agent in no quest draws; the shell gets each mark with its board and where its element is", async (t) => {
  const A = await setup(t);
  const text = await A.tool({ marks: [box, { shape: "arrow", board: M, x: 1, y: 2, x2: 30, y2: 40, text: "<b>x</b>\n y" }, { shape: "circle", board: M }] }, "t7");
  assert.match(text, /"drawn":3.*"seconds":30/);
  assert.equal(A.shell.drawn[0].by, "t7");
  assert.deepEqual(A.shell.drawn[0].marks, [{ shape: "box", board: M, id: ID, text: "Here", box: [1, 2, 30, 40] }, { shape: "arrow", board: M, x: 1, y: 2, x2: 30, y2: 40, text: "<b>x</b> y" }, { shape: "circle", board: M }]);
  assert.equal((await A.draw(undefined, "t7", { clear: true })).status, 200);
  assert.deepEqual(A.shell.drawn[1], { by: "t7", clear: true });
  assert.equal((await A.draw([box], null)).status, 200, "a terminal is not needed");
  assert.equal((await A.draw([{ ...box, text: "\u{20BB7}".repeat(80) }, { shape: "box", board: M, x: -100000, y: 0, width: 100000, height: 1 }])).status, 200, "80 characters, whatever they take, and the largest numbers");
});

test("what cannot be drawn is refused with the reason, and nothing is drawn", async (t) => {
  const A = await setup(t);
  for (const [marks, re] of [
    [undefined, /marks or clear/], [[], /marks or clear/], ["x", /marks or clear/], [Array(21).fill(box), /at most 20/], [[null], /mark 1/], [[{ shape: "star", id: ID }], /mark 1: shape/],
    [[box, { ...box, text: "x".repeat(81) }], /mark 2: text.*80/], [[{ ...box, text: 5 }], /text/], [[{ shape: "label", id: ID }], /label needs text/], [[{ shape: "box" }], /board/],
    [[{ shape: "box", board: "No.dc.html" }], /no board No/], [[{ shape: "box", board: "../x" }], /board/], [[{ shape: "box", board: M, id: "Other.dc.html#1:0" }], /not on/], [[{ shape: "box", id: "nope" }], /id/],
    [[{ shape: "box", board: M, x: 1, y: 2 }], /width and height/], [[{ shape: "box", board: M, x: 1, y: 2, width: 0, height: 3 }], /width and height/], [[{ shape: "box", board: M, x: 1 }], /x and y/],
    [[{ shape: "arrow", board: M, x: 1, y: 2 }], /x2 and y2/], [[{ shape: "arrow", board: M, x: 1, y: 2, x2: "9", y2: 1 }], /x2 must be a number/], [[{ ...box, color: "red" }], /color/], [[{ ...box, x: 1, y: 1 }], /id or x/],
    [[{ shape: "box", board: M, x: 1e308, y: 2, width: 3, height: 4 }], /mark 1: x must be a number within 100000/], [[{ shape: "arrow", board: M, x: 1, y: 2, x2: 3, y2: -100001 }], /y2 must be a number within 100000/],
    [[{ ...box, text: "\u{1F600}".repeat(81) }], /text is 81 characters, at most 80/],
  ]) {
    const r = await A.draw(marks);
    assert.equal(r.status, 400, JSON.stringify(marks));
    assert.match(r.error, re);
  }
  assert.equal((await A.draw([box], "t7", { clear: true })).status, 400, "both");
  A.shell.bbox = null;
  assert.match((await A.draw([box])).error, /mark 1: no element/);
  assert.equal((await A.agent("cmd", { op: "draw", args: { marks: [box] } })).status, 400, "no way past these checks");
  assert.deepEqual(A.shell.drawn, []);
});

test("with the panel closed it says so", async (t) => {
  const A = await setup(t, { open: false });
  const r = await A.draw([{ shape: "box", board: M }]);
  assert.equal(r.status, 409);
  assert.match(r.error, /not open.*nobody.*Nothing was drawn/);
});

const PLACE = [{ shape: "box", board: M }], OFF = `${M} is not on the page the person has open`;
test("with the canvas open in two views one that draws is enough; a refusal comes when both refused", async (t) => {
  const A = await setup(t, { open: false }), gate = Promise.withResolvers();
  let first = () => { throw new Error(OFF); }, second = async () => { await gate.promise; return { drawn: 1, marks: 1 }; };
  await A.connect(() => first());
  await A.connect(() => second());
  setTimeout(gate.resolve, 200);
  const r = await A.draw(PLACE);
  assert.deepEqual([r.status, r.drawn], [200, 1], r.error);
  second = first;
  const no = await A.draw(PLACE);
  assert.equal(no.status, 400);
  assert.match(no.error, /not on the page.*Nothing was drawn/);
});

test("a view that closes or is silent leaves no call hanging, and what may be drawn is not called nothing", async (t) => {
  const never = () => new Promise(() => {}), refuse = () => { throw new Error(OFF); }, MAYBE = /may be there.*atelier_shot/;
  const during = async (others) => {
    const A = await setup(t, { open: false }), asked = Promise.withResolvers();
    for (const o of others) await A.connect(o);
    const close = await A.connect(() => { asked.resolve(); return never(); });
    const answer = A.draw(PLACE), from = Date.now();
    await asked.promise;
    await sleep(100); // the others have answered
    close();
    return { ...await answer, ms: Date.now() - from };
  };
  const late = async () => {
    const A = await setup(t, { open: false });
    await A.connect(refuse);
    await A.connect(async () => { await sleep(5500); return { drawn: 1, marks: 1 }; });
    return A.draw(PLACE);
  };
  const [alone, refused, slow, silent] = await Promise.all([during([]), during([refuse]), during([async () => { await sleep(400); return { drawn: 1, marks: 1 }; }]), late()]);
  for (const r of [alone, refused, silent]) {
    assert.equal(r.status, 504, r.error);
    assert.match(r.error, MAYBE);
    assert.doesNotMatch(r.error, /Nothing was drawn/);
  }
  assert.ok(alone.ms < 3000 && refused.ms < 3000, `${alone.ms} ${refused.ms}`);
  assert.equal(slow.status, 200, "the other view still answers");
});

test("a paused agent cannot draw, also when the person steps in while the element is looked up; the pause clears what is there", async (t) => {
  const A = await setup(t);
  assert.equal((await A.draw([box])).status, 200);
  A.shell.on = async (op) => { if (op === "bbox") { A.shell.on = () => {}; await A.stepIn(); } };
  const r = await A.draw([box]);
  assert.equal(r.status, 423);
  assert.match(r.error, /^Paused: the person stepped in/);
  assert.equal(A.shell.drawn.length, 1);
  assert.deepEqual(A.shell.cleared, ["all"]);
  assert.match(await A.tool({ marks: [box] }, "t8"), /Paused/);
  assert.equal(A.shell.drawn.length, 1);
});

test("a pause that only the map knows clears too", async (t) => {
  const A = await setup(t);
  await A.draw([box]);
  A.map(pause(emptyOwners(), { key: A.key, by: "t7", why: "person", at: Date.now() }, { now: Date.now() }).owners);
  assert.ok(await until(() => A.shell.cleared.length));
});

test("drawing pauses nobody, and leaves the stuck rule's count as it was", async (t) => {
  const A = await setup(t), step = { board: M, steps: [{ do: "click", selector: "div" }] };
  for (let i = 0; i < 5; i++) assert.equal((await A.draw([box])).status, 200);
  for (let i = 0; i < 2; i++) assert.equal((await A.agent("play", step)).status, 200);
  assert.equal((await A.draw([box])).status, 200);
  assert.match((await A.agent("play", step)).error, /^Paused as stuck: 3 steps/);
  assert.equal(await until(() => A.shell.cleared.length), true, "a stuck agent's marks go too");
});

test("Take back and drives off clear that agent's marks and refuse new ones; a reviewer never draws", async (t) => {
  const driven = take(emptyOwners(), { by: "t7", name: "dev", quest: "gate", tabId: "atelier:1", kind: "atelier" }, 1).owners;
  await Promise.all([[takeBack(driven, "atelier:1", 2).owners, /took this tab back/], [setAllow(driven, "gate", false), /turned off agent drives/]].map(async ([after, re]) => {
    const A = await setup(t);
    A.member("dev", "worker", "t7");
    A.map(driven);
    assert.equal((await A.draw([box])).status, 200);
    A.map(after);
    assert.ok(await until(() => A.shell.cleared.length));
    assert.deepEqual(A.shell.cleared[0], ["t7"]);
    const r = await A.draw([box]);
    assert.equal(r.status, 423);
    assert.match(r.error, re);
    assert.match(r.error, /cannot draw on this canvas now; say it in a message instead/);
    assert.doesNotMatch(r.error, /own tab/);
    A.map(driven);
    A.shell.on = (op) => { if (op === "bbox") A.map(after); };
    assert.match((await A.draw([box])).error, re, "checked again after the wait");
    assert.equal(A.shell.drawn.length, 1);
  }));
  const A = await setup(t);
  A.member("eye", "reviewer", "t9");
  assert.match(await A.tool({ marks: [box] }, "t9"), /do not drive the Atelier canvas/);
  assert.equal((await A.draw([box], "t9")).status, 423);
  assert.deepEqual(A.shell.drawn, []);
});

test("a Take back of a Browser or Simulator tab does not stop drawing", async (t) => {
  const A = await setup(t);
  A.member("dev", "worker", "t7");
  let o = emptyOwners();
  for (const [tabId, kind] of [["browser:1", "browser"], ["simulator", "simulator"]]) o = takeBack(take(o, { by: "t7", name: "dev", quest: "gate", tabId, kind }, 1).owners ?? o, tabId, 2).owners;
  assert.ok(Object.keys(o.quests.gate.taken).length);
  A.map(o);
  const r = await A.draw([box]);
  assert.equal(r.status, 200, r.error);
  await sleep(1300); // the watch has looked
  assert.deepEqual(A.shell.cleared, []);
});

test("nothing is written into the canvas", async (t) => {
  const A = await setup(t), all = () => fs.readdirSync(A.dir, { recursive: true }).sort().map((f) => [f, fs.statSync(path.join(A.dir, f)).mtimeMs]);
  const was = all();
  await A.draw([box]);
  assert.deepEqual(all(), was);
});
});

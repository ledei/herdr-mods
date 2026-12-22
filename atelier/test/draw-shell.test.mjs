// The marks an agent draws (atelier_mark), in the real shell with real board frames, in a headless Chrome of its own:
// where they are, what takes them away, that they take no click and are in no board shot. Skipped where Chrome is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { start } from "../server/atelierd.mjs";

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TPL = '<div data-dc-tpl="1"><button data-dc-tpl="2">Tap</button><div data-dc-tpl="3"><p data-dc-tpl="4">Deep</p></div></div>';
// A board without the runtime: the same markup is template and page. The button is at 60,300 250x80; the p scrolls in a list.
const board = (tpl = TPL, top = 300) => `<!doctype html><html><head><style>body{margin:0;background:#fff}button{position:absolute;left:60px;top:${top}px;width:250px;height:80px}
[data-dc-tpl="3"]{position:absolute;left:20px;top:500px;width:300px;height:200px;overflow:auto}p{margin:100px 0 900px;height:40px}</style></head><body><x-dc></x-dc><div id="dc-root"><div data-sc-name="Main">${tpl}</div></div>
<script>window.__dcRootName = () => "Main"; window.__dcAnnotatedTemplate = () => ${JSON.stringify(tpl)}; onclick = () => { window.hits = (window.hits || 0) + 1; };</script></body></html>`;
const M = "Main.dc.html", TAP = `${M}#2:0/0`, DEEP = `${M}#4:0/1/0`;
const NATIVE = `window.__posts = []; window.__shots = []; window.webkit = { messageHandlers: { atelierShell: { postMessage(m) { __posts.push(m); if (m.type === "snapshot") { const n = document.querySelector(".amarks"); __shots.push(n ? getComputedStyle(n).visibility : "none"); setTimeout(() => window.__atelierShot(m.ref, { w: 1, h: 1 })); } } } } };
const later = setTimeout; window.setTimeout = (f, ms, ...a) => later(f, ms === 30000 && window.__soon ? 400 : ms, ...a);`;

test("marks in the shell", { skip: !fs.existsSync(CHROME), timeout: 90000 }, async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-drawn-"))), dir = path.join(home, "c"), main = path.join(dir, M);
  fs.mkdirSync(dir);
  fs.writeFileSync(main, board());
  fs.writeFileSync(path.join(dir, "Far.dc.html"), board());
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ pages: [{ id: "one", name: "One" }, { id: "two", name: "Two" }], boards: { [M]: { x: 0, y: 0, w: 390, h: 844, page: "one" }, "Far.dc.html": { x: 0, y: 0, w: 390, h: 844, page: "two" } } }));
  const d = await start({ home: path.join(home, "data", "atelier"), quiet: true });
  const post = async (p, body, h = {}) => { const r = await fetch(d.ui + p, { method: "POST", headers: { authorization: `Bearer ${d.token}`, connection: "close", "content-type": "application/json", ...h }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const { id } = await post("/__atelier/open", { path: dir });
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${home}/chrome`, "--no-first-run", "--use-mock-keychain", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  t.after(async () => { const gone = new Promise((r) => chrome.on("exit", r)); chrome.kill(); await gone; await d.close(); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const s = new WebSocket(await new Promise((r) => { let b = ""; chrome.stderr.on("data", (c) => { b += c; const m = /ws:\/\/\S+/.exec(b); if (m) r(m[0]); }); }));
  await new Promise((r) => s.addEventListener("open", r));
  let n = 0; const waits = new Map(), frames = new Map(); // frames: a board's own session, by its address
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { waits.set(++n, (m) => (m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result))); s.send(JSON.stringify({ id: n, method, params, sessionId })); });
  s.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); }
    if (m.method === "Target.attachedToTarget" && m.params.targetInfo.type === "iframe") frames.set(m.params.targetInfo.targetId, m.params.sessionId);
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const p = (m, x) => send(m, x, sessionId);
  const evIn = async (sid, e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }, sid); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed"); return r.result.value; };
  const ev = (e) => evIn(sessionId, e);
  const until = async (fn, what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (await fn()) return; assert.fail(`never: ${what}`); };
  await p("Page.enable");
  await p("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await p("Page.addScriptToEvaluateOnNewDocument", { source: NATIVE });
  await p("Emulation.setDeviceMetricsOverride", { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  await p("Page.navigate", { url: `${d.ui}/__shell/index.html#canvas=${id}` });
  await until(() => ev(`!!window.__atelierInit && __atelierInit(${JSON.stringify(d.token)})`).catch(() => false), "the shell loads");
  await until(() => ev(`document.body.dataset.state === "ready" && !!document.querySelector(".board.live")`), "the board is live", 20000);
  // The board's own page, for what the person or the prototype does in it.
  const inBoard = async (e) => { for (const sid of [...frames.values()].reverse()) { try { if (await evIn(sid, `!!document.querySelector("#dc-root")`)) return await evIn(sid, e); } catch { /* an older frame */ } } throw new Error("no board frame"); };

  const draw = (marks, by = "t7") => post("/__agent/marks", { canvas: id, marks }, { "x-herdr-terminal": by });
  const marks = () => ev(`document.querySelectorAll(".amarks [data-n]").length`);
  const none = (what) => until(async () => await marks() === 0, what);
  // What is drawn, in window px: the shape's own box (no stroke), and the board's zoom and place.
  const drawn = (i = 0) => ev(`(() => { const g = document.querySelectorAll(".amarks [data-n]")[${i}]; const q = g?.querySelector("rect, ellipse"); if (!q || getComputedStyle(g).display === "none") return null; const m = q.getScreenCTM(), b = q.getBBox(); return [m.a * b.x + m.e, m.d * b.y + m.f, b.width * m.a, b.height * m.d].map((v) => Math.round(v)); })()`);
  const at = (x, y, w, h, pad = 8) => ev(`(() => { const r = document.querySelector(".board").getBoundingClientRect(), s = r.width / 390; return [r.left + ${x} * s - ${pad}, r.top + ${y} * s - ${pad}, ${w} * s + ${2 * pad}, ${h} * s + ${2 * pad}].map((v) => Math.round(v)); })()`);
  const near = (a, b) => a && b && a.every((v, i) => Math.abs(v - b[i]) <= 1);
  const follows = async (what, ...box) => { let is, want; await until(async () => near(is = await drawn(), want = await at(...box)), what).catch((e) => { throw new Error(`${e.message}: ${is} is not ${want}`); }); };
  const mouse = async (x, y) => { for (const type of ["mousePressed", "mouseReleased"]) await p("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); };
  const box = { shape: "box", id: TAP };

  await t.test("a box, a circle, an arrow and a label are drawn, their text as text", async () => {
    const r = await draw([{ ...box, text: "<b>Here</b>" }, { shape: "circle", board: M, x: 10, y: 20, width: 100, height: 50 }, { shape: "arrow", id: DEEP, text: "Then this" }, { shape: "label", board: M, x: 5, y: 700, text: "A label" }]);
    assert.deepEqual([r.status, r.drawn, r.marks, r.seconds, r.outOfView], [200, 4, 4, 30, undefined], r.error);
    assert.equal(await marks(), 4);
    await follows("8 px around the button", 60, 300, 250, 80);
    assert.ok(near(await drawn(1), await at(10, 20, 100, 50, 0)), "at exactly the given place");
    assert.deepEqual(await ev(`[...document.querySelectorAll(".amarks .atext")].map((n) => n.textContent)`), ["<b>Here</b>", "Then this", "A label"]);
    assert.equal(await ev(`document.querySelectorAll(".amarks b").length`), 0);
    assert.deepEqual(await ev(`__posts.filter((m) => m.type === "marks").at(-1).by`), ["t7"], "the mod knows");
  });

  await t.test("more than fits on the canvas is refused as a whole", async () => {
    const r = await draw(Array(17).fill(box));
    assert.equal(r.status, 400);
    assert.match(r.error, /20.*4.*Nothing was drawn/);
    assert.equal(await marks(), 4);
  });

  await t.test("a click on a mark selects the element under it, and reaches the board while playing", async () => {
    const [x, y, w, h] = await drawn(), on = [x + w - 20, y + 8 + 6];
    await mouse(...on);
    await until(() => ev(`!!document.querySelector(".elsel")`), "the button is selected");
    await ev(`document.querySelector('[data-tool="select"]').click()`);
    await sleep(150); // Chrome sends a press to the frame it last painted as open to the pointer
    await mouse(x + w / 2, y + h / 2);
    await until(() => inBoard("window.hits === 1"), "the board got the click");
    await ev(`document.querySelector('[data-tool="select"]').click()`);
    assert.equal(await marks(), 4);
  });

  await t.test("a mark on an element follows pan, zoom, a resize in the board, scroll, and a reload", async () => {
    await post("/__agent/marks", { canvas: id, clear: true }, { "x-herdr-terminal": "t7" });
    await none("clear: true takes the agent's own away");
    await draw([box]);
    const was = await drawn();
    await p("Input.dispatchMouseEvent", { type: "mouseWheel", x: 500, y: 400, deltaX: 30, deltaY: 40 });
    await until(async () => (await drawn())[0] === was[0] - 30, "it moved with the canvas");
    await p("Input.dispatchMouseEvent", { type: "mouseWheel", x: 500, y: 400, deltaX: 0, deltaY: -30, modifiers: 2 });
    await until(async () => (await drawn())[2] !== was[2], "it grew with the zoom");
    await follows("zoomed", 60, 300, 250, 80);
    await inBoard(`document.querySelector("button").style.cssText = "width:120px;height:60px"`);
    await follows("resized", 60, 300, 120, 60);
    await post("/__agent/marks", { canvas: id, clear: true }, { "x-herdr-terminal": "t7" });
    await draw([{ shape: "box", id: DEEP }]);
    const deep = await drawn();
    await inBoard(`document.querySelector('[data-dc-tpl="3"]').scrollTop = 50`);
    await until(async () => (await drawn())?.[1] < deep[1] - 20, "it scrolled along");
    await inBoard(`document.querySelector('[data-dc-tpl="3"]').scrollTop = 600`);
    await until(async () => await drawn() === null, "hidden while scrolled out of the list");
    await inBoard(`document.querySelector('[data-dc-tpl="3"]').scrollTop = 0`);
    await until(async () => near(await drawn(), deep), "back again");
    await post("/__agent/marks", { canvas: id, clear: true }, { "x-herdr-terminal": "t7" });
    await draw([box]);
    fs.writeFileSync(main, board(TPL, 200));
    await follows("after a reload", 60, 200, 250, 80);
  });

  await t.test("it goes with its element, also when another one took its place", async () => {
    await inBoard(`document.querySelector("button").remove()`);
    await none("the element is gone");
    fs.writeFileSync(main, board());
    await until(() => inBoard(`document.querySelector("button")?.offsetTop === 300`).catch(() => false), "loaded again");
    await draw([box]);
    assert.equal(await marks(), 1);
    fs.writeFileSync(main, board(TPL.replace(">Tap<", ">Other<")));
    await none("another button at that place");
    fs.writeFileSync(main, board());
    await until(() => inBoard(`document.querySelector("button")?.textContent === "Tap"`).catch(() => false), "loaded again");
  });

  await t.test("following an element changes nothing that the stuck rule reads", async () => {
    const mark = async () => (await post("/__agent/cmd", { canvas: id, op: "mark", args: { board: M } })).result.mark;
    await ev(`window.__atelierMarksClear()`);
    const was = await mark();
    assert.match(was, /^[0-9a-f]{16}$/);
    await draw([box, { shape: "circle", id: DEEP }]);
    await sleep(200);
    assert.equal(await mark(), was);
    await ev(`window.__atelierMarksClear()`);
  });

  await t.test("a mark on a board follows its size", async () => {
    await draw([{ shape: "box", board: M }]);
    await follows("the board", 0, 0, 390, 844);
    const file = path.join(dir, "canvas.json"), was = fs.readFileSync(file, "utf8"), next = JSON.parse(was);
    next.boards[M].h = 700;
    fs.writeFileSync(file, JSON.stringify(next));
    await follows("the smaller board", 0, 0, 390, 700);
    fs.writeFileSync(file, was);
    await follows("as it was", 0, 0, 390, 844);
    await ev(`window.__atelierMarksClear()`);
  });

  await t.test("another agent's marks stay when one agent's go; the person's Clear takes all", async () => {
    await draw([box]);
    await draw([{ shape: "box", board: M }], "t8");
    await ev(`window.__atelierMarksClear(["t7"])`);
    assert.equal(await marks(), 1);
    assert.deepEqual(await ev(`__posts.filter((m) => m.type === "marks").at(-1).by`), ["t8"]);
    await ev(`window.__atelierMarksClear()`);
    assert.equal(await marks(), 0);
    assert.deepEqual(await ev(`__posts.filter((m) => m.type === "marks").at(-1).by`), []);
  });

  await t.test("a board shot is taken without them, a picture of the panel with them", async () => {
    await draw([box]);
    await ev(`document.getElementById("zoom").click()`);
    await sleep(400);
    await ev(`__shots.length = 0`);
    await post("/__agent/shot", { canvas: id, board: M });
    await post("/__agent/shot", { canvas: id, view: true });
    await post("/__agent/shot", { canvas: id, view: true, chrome: false });
    await post("/__agent/record", { canvas: id, board: M, seconds: 2 });
    const [one, view, bare, ...film] = await ev(`__shots`);
    assert.deepEqual([one, view, bare], ["hidden", "visible", "hidden"]);
    assert.ok(film.length && film.every((v) => v === "hidden"), `the film: ${film}`);
    assert.equal(await ev(`getComputedStyle(document.querySelector(".amarks")).visibility`), "visible", "they come back");
  });

  await t.test("another page takes them away, and a board that is not on the shown page is refused", async () => {
    assert.equal(await marks(), 1);
    await ev(`document.getElementById("pages").click()`);
    await until(() => ev(`!document.getElementById("pages-pop").hidden`), "the page list opens");
    await ev(`[...document.querySelectorAll("#pages-pop *")].filter((n) => /^Two/.test(n.textContent.trim())).at(-1).click()`);
    await none("the page changed");
    const r = await draw([box]);
    assert.equal(r.status, 400);
    assert.match(r.error, /page.*Nothing was drawn/);
    assert.equal(await marks(), 0);
  });

  await t.test("each goes away 30 seconds after it was drawn", async () => {
    const far = { shape: "box", board: "Far.dc.html" };
    await draw([far]);
    await ev(`window.__soon = true`); // 30 s is 0.4 s from here on
    await draw([far, far]);
    assert.equal(await marks(), 3);
    await until(async () => await marks() === 1, "the later two went");
    await sleep(500);
    assert.equal(await marks(), 1, "the first has its own 30 s");
  });
});

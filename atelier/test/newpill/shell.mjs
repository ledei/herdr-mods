// What the tests of the shell share: a made-up canvas on an atelierd of its own, in a temporary home, and the real shell in
// a headless Chrome of its own. Nothing here reaches the person's Atelier.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { start } from "../../server/atelierd.mjs";

export const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const noChrome = !fs.existsSync(CHROME);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (fn, what, ms = 6000) => { let last; for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { try { if ((last = await fn())) return last; } catch (e) { if (e?.lineClosed) throw e; last = e; } } assert.fail(`never: ${what} (last: ${last?.message ?? JSON.stringify(last)})`); };

/** A board without the runtime that answers as one: its markup is template and page, `props` its Tweaks. */
export function board({ name = "Main", body = '<button data-dc-tpl="2">Tap</button>', css = "", props = null, js = "" } = {}) {
  const tpl = `<div data-dc-tpl="1">${body}</div>`;
  return `<!doctype html><html><head><style>body{margin:0;background:#fff}${css}</style></head><body><x-dc></x-dc><div id="dc-root"><div data-sc-name="${name}">${tpl}</div></div>
<script>window.__dcRootName = () => "${name}"; window.__dcAnnotatedTemplate = () => ${JSON.stringify(tpl)};
${props ? `window.__dcRegistry = { ${name}: { propsMeta: ${JSON.stringify(props)}, propOverrides: {} } }; window.__dcSetProps = (n, p) => { __dcRegistry[n].propOverrides = p ?? {}; };` : ""}
onclick = () => { window.hits = (window.hits || 0) + 1; };${js}</script></body></html>`;
}

/** Ends the Chromes on a profile under dir and removes dir when this process is gone, also when it was killed: a shell that
 *  only waits for the end of a pipe. */
function guard(dir) {
  const g = spawn("/bin/sh", ["-c", 'cat >/dev/null; pkill -f "user-data-dir=${D:?}"; for i in 1 2 3 4 5; do rm -rf "${D:?}" 2>/dev/null && break; sleep 1; done'], { detached: true, stdio: ["pipe", "ignore", "ignore"], env: { PATH: process.env.PATH, D: dir } });
  g.unref(); g.stdin.unref();
}

/** An atelierd with one canvas. boards: {file: {x, y, w, h, page?, html?}}; pages: [{id, name}]. */
export async function serve(t, { boards, pages }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-step1-"))), dir = path.join(root, "c"), home = path.join(root, "data", "atelier");
  guard(root);
  fs.mkdirSync(dir);
  const places = {};
  const write = () => fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ ...(pages ? { pages } : {}), boards: places }));
  const s = {
    root, dir, home, d: null, id: null,
    add(list) {
      for (const [file, { html, ...at }] of Object.entries(list)) { fs.writeFileSync(path.join(dir, file), html ?? board()); places[file] = { w: 390, h: 844, ...at }; }
      write();
    },
    remove(file) { delete places[file]; write(); },
    async post(p, body, h = {}) {
      const r = await fetch(s.d.ui + p, { method: "POST", headers: { authorization: `Bearer ${s.d.token}`, connection: "close", "content-type": "application/json", ...h }, body: JSON.stringify(body) });
      return { status: r.status, ...(await r.json()) };
    },
    async view() { return (await fetch(`${s.d.ui}/__agent/view?canvas=${s.id}`, { headers: { authorization: `Bearer ${s.d.token}`, connection: "close" } })).json(); },
    async up() { s.d = await start({ home, quiet: true }); s.id = (await s.post("/__atelier/open", { path: dir })).id; },
    async restart() { await s.d.close(); await s.up(); },
  };
  s.add(boards);
  await s.up();
  t.after(async () => { await s.d.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  return s;
}

/** Runs in the shell before its own code: a stand-in for the native window, which notes what a picture would show; a line
 *  that can be cut (__cut) and a list of what was asked of the server (__asked); and a snapshot for the mark-up editor. */
export const NATIVE = `(() => {
  window.__errs = []; addEventListener("error", (e) => __errs.push(e.message)); addEventListener("unhandledrejection", (e) => __errs.push(String(e.reason?.stack ?? e.reason)));
  window.__posts = []; window.__asked = []; window.__shots = [];
  const seen = (n) => { for (; n?.nodeType === 1; n = n.parentElement) { const c = getComputedStyle(n); if (c.display === "none" || c.visibility === "hidden" || c.opacity === "0") return false; } return true; };
  window.webkit = { messageHandlers: { atelierShell: { postMessage(m) {
    __posts.push(m);
    if (m.type !== "snapshot") return;
    __shots.push({ ref: m.ref, layer: document.getElementById("layer").style.transform, pills: [...document.querySelectorAll(".npill")].filter(seen).length });
    setTimeout(() => __atelierShot(m.ref, { w: 10, h: 10 }), 20);
  } } } };
  const real = fetch, lines = [];
  window.__cut = () => lines.splice(0).forEach((c) => c.abort());
  window.fetch = (url, o = {}) => {
    __asked.push(String(url));
    if (String(url).includes("/markup/snap")) { const c = document.createElement("canvas"); c.width = c.height = 40; return Promise.resolve(Response.json({ png: c.toDataURL().split(",")[1], w: 40, h: 40, scale: 1, runner: "live-webkit" })); }
    if (!String(url).includes("/__atelier/events")) return real(url, o);
    const c = new AbortController(); lines.push(c);
    return real(url, { ...o, signal: c.signal });
  };
})();`;

/** A Chrome with an empty profile. open(server, {width, height, before}): the shell on that canvas, in a page of its own. */
export async function browser(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atelier-chrome-"));
  guard(dir);
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--use-mock-keychain", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let ended = null;
  const close = () => (ended ??= (async () => { const gone = new Promise((r) => chrome.on("exit", r)); chrome.kill(); await gone; chrome.stderr.destroy(); /* a helper of it may still hold the other end */ fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); })());
  t.after(close);
  const ws = new WebSocket(await new Promise((r) => { let b = ""; chrome.stderr.on("data", (c) => { b += c; const m = /ws:\/\/\S+/.exec(b); if (m) r(m[0]); }); }));
  await new Promise((r) => ws.addEventListener("open", r));
  let n = 0;
  const waits = new Map(), parents = new Map(); // a frame's session → its page's
  ws.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); }
    if (m.method === "Target.attachedToTarget" && m.params.targetInfo.type === "iframe") parents.set(m.params.sessionId, m.sessionId);
    if (m.method === "Target.detachedFromTarget") parents.delete(m.params.sessionId);
  });
  // A closed line answers nothing and takes every send without a word: a test would wait until its end, as for a page that hangs.
  let closed = null;
  ws.addEventListener("close", async ({ code }) => {
    if (ended) return;
    const gone = () => chrome.exitCode !== null || chrome.signalCode !== null;
    for (let i = 0; i < 10 && !gone(); i++) await sleep(20); // it may be Chrome itself that went
    closed = `the line to Chrome closed (code ${code}; Chrome ${gone() ? `ended: ${chrome.signalCode ?? chrome.exitCode}` : "runs"})`;
    for (const no of waits.values()) no({ closed });
    waits.clear();
  });
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { const cut = () => no(Object.assign(new Error(`${closed}: ${method} gets no answer`), { lineClosed: true })); if (closed) return cut(); waits.set(++n, (m) => (m.closed ? cut() : m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result))); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
  const evIn = async (sid, e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true, userGesture: true }, sid); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed"); return r.result.value; };

  async function open(server, { width = 807, height = 836, before = "" } = {}) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const p = (m, x) => send(m, x, sessionId), ev = (e) => evIn(sessionId, e);
    await p("Page.enable");
    await p("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    if (before) await p("Page.addScriptToEvaluateOnNewDocument", { source: before });
    const size = (w, h = height) => p("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await size(width);
    const load = async () => {
      await p("Page.navigate", { url: `${server.d.ui}/__shell/index.html#canvas=${server.id}` });
      await until(() => ev(`!!window.__atelierInit && __atelierInit(${JSON.stringify(server.d.token)})`), "the shell loads");
      await until(() => ev(`document.body.dataset.state === "ready" && !!document.querySelector(".board.live")`), "a board is live", 12000).catch(async (e) => { throw new Error(`${e.message}: ${await ev(`document.body.dataset.state + " " + document.getElementById("state").innerText + " " + (window.__errs ?? []).join("; ")`)}`); });
    };
    await load();
    const box = (sel) => ev(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n || getComputedStyle(n).visibility === "hidden") return null; const r = n.getBoundingClientRect(); return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom } : null; })()`);
    const mouse = (type, x, y, o = {}) => p("Input.dispatchMouseEvent", { type, x, y, ...o });
    const KEYS = { Escape: 27, Enter: 13, Tab: 9, " ": 32 };
    return {
      p, ev, box, size, load, mouse,
      shot: async (file) => fs.writeFileSync(file, Buffer.from((await p("Page.captureScreenshot", { format: "png" })).data, "base64")),
      async click(sel) { const b = await until(() => box(sel), `${sel} shows`); const x = b.x + b.w / 2, y = b.y + b.h / 2; await mouse("mouseMoved", x, y); for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, x, y, { button: "left", clickCount: 1 }); },
      async key(key, modifiers = 0) { const k = { key, code: key.length === 1 && key !== " " ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: KEYS[key] ?? key.toUpperCase().charCodeAt(0), modifiers, ...(key === "Enter" ? { text: "\r" } : key.length === 1 ? { text: key } : {}) }; await p("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k }); await p("Input.dispatchKeyEvent", { type: "keyUp", ...k, text: undefined }); },
      wheel: (x, y, deltaX, deltaY, modifiers = 0) => mouse("mouseWheel", x, y, { deltaX, deltaY, modifiers }),
      /** Runs e in that board's own page. */
      async inBoard(file, e) {
        for (const [sid, up] of [...parents].reverse()) if (up === sessionId) { try { if (await evIn(sid, `location.pathname.endsWith(${JSON.stringify(`/${file}`)}) && !!document.querySelector("#dc-root")`)) return await evIn(sid, e); } catch (e) { if (e.lineClosed) throw e; /* a frame that is gone */ } }
        throw new Error(`no frame of ${file}`);
      },
      focused: () => ev(`document.activeElement.id || document.activeElement.className || document.activeElement.tagName`),
      close: () => send("Target.closeTarget", { targetId }),
    };
  }
  return { open, close, dir };
}

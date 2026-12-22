// herdr-panel shot, with a stand-in for each part: `herdr-app shot`, panel-header's answer, and the three helpers. Each part has
// colours of its own, so a test can tell from the pixels whose drawing is where.   node --test panel/test/shot.test.mjs
import { test as plain, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { runShot, runCli } from "../bin/herdr-panel.mjs";
import { spawn, spawnSync } from "node:child_process";
import { shot as takeShot, shotDir } from "../lib/shot.mjs";
import { paint, read } from "./png.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "panel-shot-")));
process.env.TMPDIR = root;
const servers = [];
after(() => { for (const s of servers) s.close(); fs.rmSync(root, { recursive: true, force: true }); });

// Herdr's drawing: a chat, the panel's header with tab titles, the address bar, and the empty place of the page.
const CHAT = "#1040a0", TITLE = "#20b040", ADDRESS = "#c020c0", EMPTY = "#803030", BAR = "#777777", PAGE = "#ff8000", CORNER = "#00ffff", BOX = "#2b2b2b";
const W = 600, H = 400, RECT = { x: 400, y: 10, w: 200, h: 390 }, HEADER = 36, TOOLBAR = 30; // points
const AREA = { x: 400, y: 76, w: 200, h: 324 };
const REFUSED = "the user has not pointed at this tab; ask them to pick something with Select in the Browser panel (it lets agents see that tab for 15 minutes)";
const same = (a, b) => [1, 3, 5].every((k) => Math.abs(parseInt(a.slice(k, k + 2), 16) - parseInt(b.slice(k, k + 2), 16)) < 6);

/** A home with stand-ins. k: pixels per point. bar: a system title bar's height, in the window and, with `inShot`, in the picture. */
function home({ k = 1, bar = 0, inShot = bar > 0, at = {}, base } = {}) {
  const h = fs.mkdtempSync(path.join(root, "home-")), bin = path.join(h, "stub"), ask = path.join(h, "data", "panel", "ask"), place = path.join(h, "data", "panel", "place");
  for (const d of [bin, ask, place]) fs.mkdirSync(d, { recursive: true });
  const top = inShot ? bar : 0, r = (x, y, w, hh, c) => [x * k, (y + top) * k, w * k, hh * k, c];
  fs.writeFileSync(path.join(h, "base.png"), base ?? paint(W * k, (H + top) * k, [[0, 0, W * k, top * k, BAR], r(0, 0, W, H, CHAT), r(RECT.x, RECT.y, 200, HEADER, TITLE), r(400, 46, 200, TOOLBAR, ADDRESS), r(AREA.x, AREA.y, AREA.w, AREA.h, EMPTY)]));
  fs.writeFileSync(path.join(bin, "herdr-app"), `#!/bin/sh\necho x >> "$HERDR_APP_HOME/shots"\ncp "$HERDR_APP_HOME/base.png" "$2"\n`, { mode: 0o755 });
  const state = { h, bar, asked: [], at: { shown: true, panel: "browser", tab: "browser:1", rect: RECT, header: HEADER, vw: W, vh: H, titled: ["browser:1"], herdr: process.pid, changed: 1, ...at } };
  const timer = setInterval(() => {
    for (const n of fs.readdirSync(ask).filter((x) => x.endsWith(".json"))) {
      let q; try { q = JSON.parse(fs.readFileSync(path.join(ask, n), "utf8")); } catch { continue; }
      if (state.asked.includes(n)) continue;
      state.asked.push(n);
      if (q.op === "place" && state.at) fs.writeFileSync(path.join(place, `${q.ref}.json`), JSON.stringify(typeof state.at === "function" ? state.at(state.asked.length) : state.at));
    }
  }, 5);
  timer.unref();
  servers.push({ close: () => clearInterval(timer) });
  state.shot = (args = [], env = {}) => runShot(["--home", h, ...args], { PATH: `${bin}:${process.env.PATH}`, HC_TERMINAL_ID: "t9", ...env });
  return state;
}
/** A helper: answer(line, nth) is sent back for each line after the hello. */
async function helper(s, dir, file, answer) {
  const got = [];
  const server = net.createServer((c) => { let buf = ""; c.on("error", () => {}); c.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
      const m = JSON.parse(buf.slice(0, i)); got.push(m);
      const a = m.op === "hello" ? null : answer(m, got.filter((x) => x.op !== "hello").length);
      if (a) c.write(JSON.stringify({ op: "ping", ev: "ping" }) + "\n" + JSON.stringify(a) + "\n");
    }
  }); });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  servers.push(server);
  fs.mkdirSync(path.join(s.h, "data", dir), { recursive: true });
  fs.writeFileSync(path.join(s.h, "data", dir, file), `${server.address().port}\ntok\n`);
  return got;
}
// A page that is orange with a cyan square in its top left, so its place and its scale both show.
const page = (w, h) => paint(w, h, [[0, 0, w, h, PAGE], [0, 0, w / 4, w / 4, CORNER]]).toString("base64");
const spot = (s, box = AREA, more = {}) => ({ tab: s.at?.tab ?? "browser:1", changed: 1, page: { ...box, y: box.y + s.bar }, herdr: { w: W, h: H + s.bar }, ...more });
const browser = (s, answer) => helper(s, "herdr-web", `port-${process.pid}`, (m, n) => ({ ev: "res", id: m.id, ...answer(m, n) }));
const shared = (s) => browser(s, () => ({ ok: true, data: { data: page(400, 648), url: "http://localhost/", title: "x", place: spot(s) } }));
const atelier = (s, answer) => helper(s, "atelier-web", `port-${process.pid}`, (m) => ({ op: "view", ref: m.ref, ...answer }));
async function simulator(s, answer, shown = { view: true }) {
  const got = await helper(s, "ios-sim", "port", (m) => ({ ev: "view", ref: m.ref, ...answer }));
  if (shown) fs.writeFileSync(path.join(s.h, "data", "ios-sim", "shown.json"), JSON.stringify(shown));
  return got;
}
const ok = (r) => { assert.equal(r.code, 0, r.err); const o = JSON.parse(r.out); return { ...o, png: read(fs.readFileSync(o.path)) }; };

// Most of the time is waiting for answers, so they run beside each other; the one that empties the folder comes after.
const cases = [], test = (...a) => cases.push(a);

for (const [what, o] of [["a display at 1", { k: 1 }], ["a display at 2", { k: 2 }], ["a title bar in the picture, at 2", { k: 2, bar: 28 }], ["a title bar that is not in the picture", { bar: 28, inShot: false }]]) {
  test(`the page lands on its place beside Herdr's own drawing: ${what}`, async () => {
    const s = home(o); await shared(s);
    const r = ok(await s.shot()), k = o.k ?? 1;
    assert.deepEqual([r.png.w, r.png.h, r.width, r.height, r.panel, r.scale, r.missing], [200 * k, 390 * k, 200 * k, 390 * k, "browser", k, []]);
    const at = (x, y) => r.png.at(Math.floor(x * k), Math.floor(y * k));
    assert.ok(same(at(100, 10), TITLE) && same(at(100, 50), ADDRESS), "Herdr's header and toolbar");
    assert.ok(same(at(1, 65), ADDRESS) && same(at(1, 67), CORNER), `the page starts under the toolbar: ${at(1, 65)} ${at(1, 67)}`);
    assert.ok(same(at(48, 114), CORNER) && same(at(52, 114), PAGE) && same(at(48, 118), PAGE), "its corner square is 50 points wide");
    assert.ok(same(at(199, 389), PAGE));
    assert.equal(r.png.has(CHAT), 0, "no chat");
    assert.equal(r.png.has(EMPTY), 0, "no empty place left");
  });
}

test("the file is the person's only, in a folder of theirs", async () => {
  const s = home(); await shared(s);
  const r = ok(await s.shot());
  assert.equal(fs.statSync(r.path).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(r.path)).mode & 0o777, 0o700);
});

test("a tab that is not shared: one box, and no pixel of the page, its title or its address", async () => {
  for (const args of [[], ["--window"]]) {
    const s = home({ k: 2 });
    const got = await browser(s, () => ({ ok: false, error: REFUSED, data: { data: page(400, 648), place: spot(s) } })); // even if a helper sent it
    const r = ok(await s.shot(args));
    assert.deepEqual(r.missing, ["Browser tab not shared"]);
    for (const c of [PAGE, CORNER, TITLE, ADDRESS, EMPTY]) assert.equal(r.png.has(c), 0, `${args} ${c}`);
    assert.ok(r.png.has(BOX) > 0.9 * 400 * 780 && r.png.has("#ffffff") > 50, "a box with words");
    assert.equal(r.png.has(CHAT) > 0, args.length > 0);
    const xs = []; for (let x = args.length ? 800 : 0; x < r.png.w; x++) for (let y = 300; y < 500; y++) if (r.png.at(x, y) === "#ffffff") { xs.push(x % 800 % 400); break; }
    assert.ok(Math.abs(xs[0] + xs.at(-1) - 400) < 12, `the words are in the middle: ${xs[0]} to ${xs.at(-1)} of 400`);
    assert.ok(got.filter((m) => m.op === "req").every((m) => m.tool === "view"), "only through view");
    assert.ok(got.filter((m) => m.op === "hello").every((m) => m.role === "agent" && m.group === "t:t9" && !("name" in m)), "as this agent, and its tabs keep their name");
  }
});

test("a tab that stops being shared, or goes to another page, while the picture is taken is not in it", async () => {
  const s = home(); await browser(s, (_m, n) => (n % 2 ? { ok: true, data: { data: page(400, 648), url: "a", place: spot(s) } } : { ok: false, error: REFUSED }));
  const r = ok(await s.shot());
  assert.deepEqual(r.missing, ["Browser tab not shared"]);
  for (const c of [PAGE, TITLE, ADDRESS]) assert.equal(r.png.has(c), 0);
  const t = home(); await browser(t, (_m, n) => ({ ok: true, data: { data: page(400, 648), url: `a${n}`, place: spot(t) } }));
  assert.match((await t.shot()).err, /kept changing/);
});

test("the titles of other Browser tabs in the panel's header are covered; the agent's own are not", async () => {
  const s = home({ at: { titled: ["browser:1", "browser:2"] } }); await shared(s);
  const r = ok(await s.shot());
  assert.equal(r.png.has(TITLE), 0);
  assert.ok(r.png.has(ADDRESS) > 0 && r.png.has(PAGE) > 0, "the tab that is shared stays");
  assert.match(r.missing[0], /Panel tabs hidden/);
  const t = home({ at: { titled: ["browser:1", "browser-agent:t:t9:a4"] } }); await shared(t);
  assert.ok(ok(await t.shot()).png.has(TITLE) > 0);
  const u = home({ at: { panel: "prs", tab: "prs", titled: ["browser:1"] } });
  assert.equal(ok(await u.shot()).png.has(TITLE), 0, "also while another panel shows");
});

test("the page of another tab than the one the header shows: neither the page, nor that tab's title and address", async () => {
  // The helper still shows the agent's own tab, which `view` always allows; the header is on a tab nobody shared.
  const s = home(); await browser(s, () => ({ ok: true, data: { data: page(400, 648), url: "a", own: true, place: { ...spot(s), tab: "browser-agent:t:t9:a1" } } }));
  const r = ok(await s.shot());
  assert.match(r.missing[0], /changing to another tab/);
  for (const c of [PAGE, TITLE, ADDRESS]) assert.equal(r.png.has(c), 0, c);
});

test("a hidden tab never appears: a helper that says its page is not on screen gives words instead", async () => {
  const s = home(); await browser(s, () => ({ ok: false, error: "the page in the Browser panel is not on screen now" }));
  const r = ok(await s.shot());
  assert.match(r.missing[0], /^Not in this picture: the Browser page\. The page in the Browser panel is not on screen now\.$/);
  assert.equal(r.png.has(ADDRESS), 0);
  // One whose window is parked at the screen's corner, wherever Herdr is.
  const t = home(); await browser(t, () => ({ ok: true, data: { data: page(400, 648), url: "a", place: spot(t, { x: -199, y: 399, w: 200, h: 324 }) } }));
  const q = ok(await t.shot());
  assert.match(q.missing[0], /not over the panel/);
  assert.equal(q.png.has(PAGE), 0);
});

test("mobile view: the page is inset, what is around it has the window's colour, and what sticks out is cut", async () => {
  const s = home({ k: 2 }), clip = { ...AREA };
  await browser(s, () => ({ ok: true, data: { data: page(390, 600), url: "a", place: { ...spot(s, { x: 450, y: 100, w: 100, h: 200 }), clip, bg: "#445566" } } }));
  const r = ok(await s.shot()), at = (x, y) => r.png.at(x * 2, y * 2);
  assert.ok(same(at(49, 91), "#445566") && same(at(51, 91), CORNER) && same(at(74, 91), CORNER) && same(at(76, 91), PAGE), "from 50 to 150 points");
  assert.ok(same(at(100, 88), "#445566") && same(at(100, 289), PAGE) && same(at(100, 291), "#445566"));
  const t = home();
  await browser(t, () => ({ ok: true, data: { data: page(390, 600), url: "a", place: { ...spot(t, { x: 300, y: 0, w: 400, h: 500 }), clip, bg: "#445566" } } }));
  const q = ok(await t.shot());
  assert.ok(same(q.png.at(100, 10), TITLE) && same(q.png.at(100, 50), ADDRESS), "never over the toolbar");
});

test("Atelier: its page, or left out when popped out", async () => {
  const s = home({ at: { panel: "atelier", tab: "atelier:1", titled: [] } }); await atelier(s, { png: page(200, 324), place: spot(s) });
  assert.ok(ok(await s.shot()).png.has(PAGE) > 1000);
  const t = home({ at: { panel: "atelier", tab: "atelier:1", titled: [] } }); await atelier(t, { popped: true, png: page(200, 324), place: spot(t) });
  const r = ok(await t.shot());
  assert.equal(r.png.has(PAGE), 0);
  assert.match(r.missing[0], /popped out/);
  assert.ok(same(r.png.at(100, 10), TITLE) && same(r.png.at(3, 380), BOX), "Herdr's drawing stays, with a line at the foot");
});

test("Simulator: the screen where it is fitted; an older helper is never asked, as it would show the person an error", async () => {
  const s = home({ k: 2, at: { panel: "simulator", tab: "simulator", titled: [] } }); await simulator(s, { png: page(120, 240), place: spot(s, { x: 440, y: 110, w: 120, h: 240 }) });
  const r = ok(await s.shot()), at = (x, y) => r.png.at(x * 2, y * 2);
  assert.ok(same(at(39, 101), EMPTY) && same(at(41, 101), CORNER) && same(at(159, 339), PAGE) && same(at(161, 339), EMPTY));
  const t = home({ at: { panel: "simulator", tab: "simulator", titled: [] } }), got = await simulator(t, {}, { platform: "ios" });
  assert.match(ok(await t.shot()).missing[0], /older build/);
  assert.deepEqual(got, []);
  const u = home({ at: { panel: "simulator", tab: "simulator", titled: [] } });
  assert.match(ok(await u.shot()).missing[0], /no device's screen is shown/i);
});

test("an older Browser helper, one that is silent, and none at all: the picture and the answer say so", { timeout: 30000 }, async () => {
  const s = home(); await browser(s, () => ({ ok: true, data: { data: page(400, 648), url: "a" } }));
  const old = ok(await s.shot());
  assert.match(old.missing[0], /older build/);
  const o = home(); await browser(o, () => ({ ok: true, data: { data: page(400, 648), url: "a", place: { ...spot(o), changed: undefined } } }));
  assert.match(ok(await o.shot()).missing[0], /older build/, "one that cannot say when it changed");
  assert.match((await home({ at: { changed: undefined } }).shot()).err, /older build/, "the header likewise");
  assert.equal(old.png.has(PAGE), 0);
  const t = home(); await helper(t, "herdr-web", `port-${process.pid}`, () => null);
  assert.match(ok(await t.shot()).missing[0], /did not answer in time/);
  assert.match(ok(await home().shot()).missing[0], /not running/);
});

test("a page that keeps loading ends as words, not as a picture that looks whole", async () => {
  const s = home(); await browser(s, () => ({ ok: false, error: "the page is loading; call browser_view again" }));
  assert.match(ok(await s.shot()).missing[0], /loading/);
});

test("panels Herdr draws itself need no helper", async () => {
  const s = home({ at: { panel: "changes", tab: "changes", titled: [] } });
  const r = ok(await s.shot());
  assert.deepEqual([r.missing, r.png.has(BOX)], [[], 0]);
});

test("the whole window comes only with --window", async () => {
  const s = home(); await shared(s);
  const r = ok(await s.shot(["--window"]));
  assert.deepEqual([r.png.w, r.png.h], [W, H]);
  assert.ok(r.png.has(CHAT) > 0 && r.png.has(PAGE) > 0);
  for (const at of [{ shown: false }, { rect: null }]) {
    const t = home({ at });
    const q = await t.shot();
    assert.equal(q.code, 1);
    assert.equal(q.out, "");
  }
  assert.ok(ok(await home({ at: { shown: false } }).shot(["--window"])).png.has(CHAT) > 0);
  assert.match(runCli(["--help"]).out, /shot \[--window\][\s\S]*other chats/);
  assert.match((await s.shot(["--all"])).err, /Unknown argument/);
});

test("no answer from the side panel, or a picture of another window: no picture", { timeout: 20000 }, async () => {
  const s = home(); s.at = null;
  assert.match((await s.shot(["--window"])).err, /did not answer/);
  assert.equal(fs.existsSync(path.join(s.h, "shots")), false, "Herdr's drawing is not even taken");
  const t = home({ base: paint(500, 500, [[0, 0, 500, 500, CHAT]]) }); await shared(t);
  assert.match((await t.shot()).err, /another size/);
  const u = home(); await browser(u, () => ({ ok: true, data: { data: page(400, 648), url: "a", place: { ...spot(u), herdr: { w: 900, h: 700 } } } }));
  assert.match(ok(await u.shot()).missing[0], /another Herdr window/);
});

test("a panel that moves is taken again; it is reading only: nothing is filed but the question where the panel is", async () => {
  const s = home(); await shared(s);
  const still = s.at; s.at = (n) => (n === 1 ? { ...still, tab: "browser:7" } : still);
  assert.deepEqual(ok(await s.shot()).missing, []);
  assert.equal(fs.readFileSync(path.join(s.h, "shots"), "utf8").length, 4, "two tries");
  assert.deepEqual(fs.readdirSync(path.join(s.h, "data", "panel", "ask")).filter((n) => !n.startsWith(".")), []);
  assert.deepEqual(fs.readdirSync(path.join(s.h, "data")).sort(), ["herdr-web", "panel"]);
});

test("outside a quest and without a terminal it works too, as nobody's tabs", async () => {
  const s = home(), got = await shared(s);
  ok(await s.shot([], { HC_TERMINAL_ID: "" }));
  assert.equal(got[0].group, "n:herdr-panel");
});

const quest = (s, role) => { const q = path.join(s.h, "data", "herdr-swarm", "q1"); fs.mkdirSync(q, { recursive: true }); fs.writeFileSync(path.join(q, "members.json"), JSON.stringify({ coordinator: { terminal: "t1", name: "c" }, members: { r: { terminal: "t9", name: "r", role } } })); };
test("a reviewer or verifier, whom Atelier's own tools refuse, gets the reason and not the canvas; a worker gets the canvas", async () => {
  for (const role of ["reviewer", "verifier", "worker"]) {
    const s = home({ at: { panel: "atelier", tab: "atelier:1", titled: [] } }); quest(s, role); await atelier(s, { png: page(200, 324), place: spot(s) });
    const r = ok(await s.shot());
    assert.equal(r.png.has(PAGE) > 0, role === "worker", role);
    if (role !== "worker") assert.match(r.missing[0], /Not in this picture: the Atelier page\. .*(review|design)/i);
  }
});

test("a switch away and back while the picture is made does not count as no change: the time of the last change tells", async () => {
  const at = (n) => ({ shown: true, panel: "browser", tab: "browser:1", rect: RECT, header: HEADER, vw: W, vh: H, titled: ["browser:1"], herdr: process.pid, changed: n });
  // In panel-header's answer: another tab was drawn between the first two asks.
  const s = home(); await shared(s); s.at = (n) => at(n === 1 ? 1 : 2);
  assert.deepEqual(ok(await s.shot()).missing, []);
  assert.equal(fs.readFileSync(path.join(s.h, "shots"), "utf8").length, 4, "taken again");
  // In the Browser's own.
  const t = home(); await browser(t, (_m, n) => ({ ok: true, data: { data: page(400, 648), url: "a", place: { ...spot(t), changed: n === 1 ? 1 : 2 } } }));
  assert.deepEqual(ok(await t.shot()).missing, []);
  assert.equal(fs.readFileSync(path.join(t.h, "shots"), "utf8").length, 4, "taken again");
});

test("a change shortly before Herdr's drawing: it waits, as the drawn address bar can be later than the page", async () => {
  for (const where of ["header", "helper"]) {
    const s = home(), changed = Date.now(); let drawn = 0;
    if (where === "header") s.at = { ...s.at, changed };
    await browser(s, () => ({ ok: true, data: { data: page(400, 648), url: "a", place: { ...spot(s), ...(where === "helper" ? { changed } : {}) } } }));
    ok(await s.shot()); drawn = fs.statSync(path.join(s.h, "shots")).birthtimeMs;
    assert.ok(drawn - changed >= 1000, `${where}: ${drawn - changed} ms`);
  }
});

test("a time of change in the future (a clock that was set back) counts as just changed", async () => {
  const s = home({ at: { changed: Date.now() + 3600000 } }); await shared(s); const t = Date.now();
  assert.deepEqual(ok(await s.shot()).missing, []);
  const waited = fs.statSync(path.join(s.h, "shots")).birthtimeMs - t;
  assert.ok(waited >= 1000 && waited < 5000, `${waited} ms`);
});

test("the Quest panel with rows of others' Browser tabs: its body is covered, as a row has the tab's title", async () => {
  const s = home({ at: { panel: "swarm", tab: "swarm", titled: [], rows: ["browser:1"] } });
  const r = ok(await s.shot());
  assert.match(r.missing[0], /Quest panel hidden/);
  assert.deepEqual([r.png.has(ADDRESS), r.png.has(EMPTY), r.png.has(TITLE) > 0], [0, 0, true]);
  const t = home({ at: { panel: "swarm", tab: "swarm", titled: [], rows: ["browser-agent:t:t9:a1"] } });
  assert.deepEqual(ok(await t.shot()).missing, [], "the agent's own tabs are no secret to it");
});

test("nothing it writes can be read by others at any time, also not Herdr's own drawing", async () => {
  const s = home(); await shared(s); fs.chmodSync(path.join(s.h, "base.png"), 0o644);
  const seen = new Map(), dir = path.join(root, "herdr-panel-shots"); let on = true;
  const watch = (async () => { while (on) { for (const n of fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : []) try { const st = fs.lstatSync(path.join(dir, n)); if (st.isFile()) seen.set(`${path.basename(n)} ${(st.mode & 0o777).toString(8)}`, 1); } catch { /* gone */ } await new Promise((r) => setImmediate(r)); } })();
  ok(await s.shot()); on = false; await watch;
  assert.deepEqual([...seen.keys()].filter((k) => !k.endsWith(" 600")), []);
});

test("stopped by a signal it leaves nothing; what a killed one left goes at the next picture", { timeout: 20000 }, async () => {
  const cli = path.resolve(import.meta.dirname, "..", "bin", "herdr-panel.mjs");
  for (const sig of ["SIGTERM", "SIGINT", "SIGKILL"]) {
    const s = home(), tmp = path.join(s.h, "tmp"), dir = path.join(tmp, "herdr-panel-shots"); fs.mkdirSync(tmp); await shared(s);
    fs.writeFileSync(path.join(s.h, "stub", "herdr-app"), `#!/bin/sh\ncp "$HERDR_APP_HOME/base.png" "$2"\nexec sleep 3 >/dev/null 2>&1\n`);
    const env = { ...process.env, PATH: `${s.h}/stub:${process.env.PATH}`, TMPDIR: tmp, HC_TERMINAL_ID: "t9" };
    const p = spawn(process.execPath, [cli, "shot", "--home", s.h], { env, stdio: "ignore" }), gone = new Promise((r) => p.on("exit", r));
    const left = () => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : []);
    while (!left().some((n) => n.endsWith("base.png"))) await new Promise((r) => setTimeout(r, 10));
    p.kill(sig); await gone;
    if (sig === "SIGKILL") spawnSync(process.execPath, ["-e", `import(${JSON.stringify(path.resolve(import.meta.dirname, "../lib/shot.mjs"))}).then((m) => m.shotDir())`], { env });
    assert.deepEqual(left(), [], sig);
    if (sig !== "SIGKILL") assert.deepEqual(fs.readdirSync(path.join(s.h, "data", "panel", "ask")), [], "no question left either");
  }
});

test("it ends in time with a clear error, whatever hangs, and leaves nothing", async () => {
  const s = home(); await shared(s);
  fs.writeFileSync(path.join(s.h, "stub", "herdr-app"), `#!/bin/sh\necho $$ > "$HERDR_APP_HOME/pid"\nsleep 6\n`);
  const t = Date.now();
  await assert.rejects(takeShot(s.h, { env: { PATH: `${s.h}/stub:${process.env.PATH}`, HC_TERMINAL_ID: "t9" }, limit: 2000 }), /took longer than 2 seconds/);
  assert.ok(Date.now() - t < 2600, `${Date.now() - t} ms`);
  assert.deepEqual(fs.readdirSync(path.join(s.h, "data", "panel", "ask")), []);
});

test("-h is --help", () => {
  const cli = path.resolve(import.meta.dirname, "..", "bin", "herdr-panel.mjs");
  assert.match(String(spawnSync(process.execPath, [cli, "shot", "-h"]).stdout), /shot \[--window\]/);
});

describe("shot", { concurrency: 4 }, () => { for (const c of cases) plain(...c); });

plain("what the pictures were made of is gone, also when there was no picture", () => assert.deepEqual(fs.readdirSync(shotDir()).filter((n) => n.startsWith("work-")), []));

plain("the clean-up touches its own names only, and no link", () => {
  const dir = shotDir(), old = new Date(Date.now() - 7200000), away = fs.mkdtempSync(path.join(root, "away-"));
  fs.writeFileSync(path.join(away, "x"), "keep");
  for (const n of ["notes.txt", "mine-photo.png", "panel-notes.txt"]) { fs.writeFileSync(path.join(dir, n), "keep"); fs.utimesSync(path.join(dir, n), old, old); }
  fs.mkdirSync(path.join(dir, "folder")); fs.utimesSync(path.join(dir, "folder"), old, old);
  for (const n of ["work-1-link", "panel-link.png"]) { fs.symlinkSync(away, path.join(dir, n)); fs.lutimesSync(path.join(dir, n), old, old); }
  shotDir();
  const left = fs.readdirSync(dir);
  for (const n of ["notes.txt", "mine-photo.png", "panel-notes.txt", "folder", "work-1-link", "panel-link.png"]) { assert.ok(left.includes(n), n); fs.rmSync(path.join(dir, n), { recursive: true }); }
  assert.deepEqual(fs.readdirSync(away), ["x"]);
});

plain("old pictures go: after an hour, and all but the newest 20", () => {
  const dir = shotDir(), old = path.join(dir, "panel-old.png");
  for (const n of fs.readdirSync(dir)) fs.rmSync(path.join(dir, n), { recursive: true });
  fs.writeFileSync(old, "x"); fs.utimesSync(old, new Date(Date.now() - 3700000), new Date(Date.now() - 3700000));
  for (let i = 0; i < 23; i++) { const f = path.join(dir, `panel-${i}.png`), at = new Date(Date.now() - i * 1000); fs.writeFileSync(f, "x"); fs.utimesSync(f, at, at); }
  shotDir();
  const left = fs.readdirSync(dir);
  assert.equal(left.length, 20);
  assert.ok(left.includes("panel-0.png") && !left.includes("panel-22.png") && !left.includes("panel-old.png"));
});

plain("no part of it records the screen", () => {
  const repo = path.resolve(import.meta.dirname, "..", "..");
  const files = ["panel/lib/shot.mjs", "panel/lib/shot-draw.jxa", "panel/bin/herdr-panel.mjs", "browser/helpers/web/main.swift", "browser/helpers/web/agent.swift", "atelier/helpers/web/main.swift", "ios-sim/helper/Sources/herdr-sim/Overlay.swift"];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(repo, f), "utf8"), /ScreenCaptureKit|SCStream|SCScreenshot|SCShareable|CGWindowListCreateImage|CGDisplayCreateImage|CGDisplayStream|screencapture/, f);
});

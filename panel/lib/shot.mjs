// `herdr-panel shot`: one picture of the side panel as the person sees it. Herdr's own drawing (`herdr-app shot`) shows an empty
// panel where the Browser, Atelier or Simulator page is, as those are windows of their own over it. So each helper gives a
// picture of its own view and says where that is in Herdr's window, and it is drawn in there (shot-draw.jxa). No screen is
// recorded: another app can never be in it. Reading only: allowed while paused, files no use or try, and never counts as
// having looked at the page again.
// What is missing is said, in the picture and in the answer. A Browser tab goes through the Browser's own `view` rule
// (PROTOCOL.md §8); refused, the whole panel is a box, as Herdr draws that tab's title and address too.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify, isDeepStrictEqual } from "node:util";
import { writeAskFile, drive } from "./guard.mjs";

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HELPERS = { browser: "Browser", atelier: "Atelier", simulator: "Simulator" };
const OLD = "its helper is an older build; close and open the panel again after installing";
const LATE = "its helper did not answer in time";
const HOUR = 3600000, KEEP = 20, TITLE_BAR = 64;
const LIMIT = 30000; // the whole command, ms
const SETTLE = 1000; // Herdr can draw a tab's title and address this much later than the tab changed
export const NOT_SHARED = "Browser tab not shared";

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

const remove = (f) => fs.rmSync(f, { recursive: true, force: true, maxRetries: 3 });
const mine = new Set(); // what a shot under way has on disk besides its picture: a signal removes it too

/** The folder for the pictures, this person's only. Every shot removes its own kind of file only: pictures older than an hour,
 *  all but the newest 20, and what a killed shot left. It is in the temp folder, so macOS clears the rest. */
export function shotDir(now = Date.now()) {
  const dir = path.join(os.tmpdir(), "herdr-panel-shots");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid()) throw new Error(`${dir} is not a folder of yours`);
  fs.chmodSync(dir, 0o700);
  const pictures = [];
  for (const n of fs.readdirSync(dir)) try {
    const f = path.join(dir, n), at = fs.lstatSync(f), pid = Number(/^work-(\d+)-/.exec(n)?.[1]); // a link is neither a file nor a folder here
    if (/^(panel|window)-.*\.png$/.test(n) && at.isFile()) pictures.push([f, at.mtimeMs]);
    if (pid && at.isDirectory() && (!alive(pid) || now - at.mtimeMs > HOUR)) remove(f); // left by one that was killed
  } catch { /* another shot removed it */ }
  pictures.sort((a, b) => b[1] - a[1]).filter(([, at], k) => now - at > HOUR || k >= KEEP).forEach(([f]) => remove(f));
  return dir;
}

/** What panel-header says about the panel now, or null: no side panel in the layout, or an older build. */
async function askPlace(appHome, ms) {
  const ref = crypto.randomBytes(8).toString("hex"), dir = path.join(appHome, "data", "panel", "place"), file = path.join(dir, `${ref}.json`);
  try { for (const n of fs.readdirSync(dir)) if (Date.now() - fs.statSync(path.join(dir, n)).mtimeMs > 60000) fs.rmSync(path.join(dir, n), { force: true }); } catch { /* none yet */ }
  const ask = writeAskFile(appHome, { op: "place", ref, at: Date.now() });
  for (const f of [ask, file]) mine.add(f);
  try {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { const a = readJson(file); if (a) return a; }
    return null;
  } finally { for (const f of [ask, file]) { remove(f); mine.delete(f); } }
}

/** Sends `lines` to a helper and gives its first answer that `is` accepts; null when there is none in time. */
function talk(portFile, lines, is, ms) {
  let port, token;
  try { [port, token] = fs.readFileSync(portFile, "utf8").split("\n"); } catch { return Promise.resolve(null); }
  return new Promise((resolve) => {
    const s = net.connect(Number(port), "127.0.0.1"), parts = [];
    const end = (v) => { clearTimeout(timer); s.destroy(); resolve(v); }, timer = setTimeout(end, ms, null);
    s.on("error", () => end(null)).on("close", () => end(null));
    s.on("connect", () => s.write(lines(token.trim()).map((l) => JSON.stringify(l) + "\n").join("")));
    s.on("data", (d) => {
      parts.push(d);
      if (!d.includes(10)) return;
      const text = Buffer.concat(parts.splice(0)), cut = text.lastIndexOf(10) + 1;
      parts.push(text.subarray(cut));
      for (const l of text.subarray(0, cut).toString().split("\n")) {
        let m = null;
        try { m = JSON.parse(l); } catch { continue; }
        if (is(m)) return end(m);
      }
    });
  });
}

/** The live helper of the Herdr the panel is in. */
function portOf(dir, herdr) {
  let pids = [];
  try { pids = fs.readdirSync(dir).map((n) => Number(/^port-(\d+)$/.exec(n)?.[1])).filter((p) => p && alive(p)); } catch { /* never ran */ }
  const pid = pids.includes(herdr) ? herdr : pids.length === 1 ? pids[0] : null;
  return pid ? path.join(dir, `port-${pid}`) : null;
}

/** A panel's page from its helper: {png (base64), place: {page, clip?, bg?, herdr}, url?}, or {why} in plain words. */
const pageOf = {
  async browser(appHome, at, terminal, ms) {
    const port = portOf(path.join(appHome, "data", "herdr-web"), at.herdr);
    if (!port) return { why: "its helper is not running" };
    const m = await talk(port, (token) => [
      { op: "hello", token, v: 2, role: "agent", group: terminal ? `t:${terminal}` : "n:herdr-panel", terminal }, // no name: it would rename the agent's tabs
      { op: "req", id: 1, tool: "view", args: { place: true } },
    ], (r) => r.ev === "res" && r.id === 1, ms);
    if (!m) return { why: LATE };
    if (!m.ok) return /not pointed at this tab/.test(m.error) ? { why: NOT_SHARED } : { why: String(m.error), again: /loading|changed|moved/.test(m.error) };
    if (!m.data?.place?.changed) return { why: OLD };
    // `view` allowed the tab it names; the title and address in Herdr's drawing are of the header's tab. They must be one.
    return m.data.place.tab === at.tab ? { png: m.data.data, place: m.data.place, url: m.data.url } : { why: "it is changing to another tab", again: true };
  },
  async atelier(appHome, at, _terminal, ms) {
    const port = portOf(path.join(appHome, "data", "atelier-web"), at.herdr), ref = crypto.randomUUID();
    if (!port) return { why: "its helper is not running" };
    const m = await talk(port, (token) => [{ op: "hello", token }, { op: "view", ref }], (r) => r.op === "view" && r.ref === ref, ms);
    if (m?.popped) return { why: "it is popped out in a window of its own, so it is left out" };
    return m?.png ? m : { why: m?.error ?? LATE, again: /moved/.test(m?.error) }; // an older one does not know `view`: it is silent too
  },
  async simulator(appHome, _at, _terminal, ms) {
    const dir = path.join(appHome, "data", "ios-sim"), shown = readJson(path.join(dir, "shown.json")), ref = crypto.randomUUID();
    if (!shown) return { why: "no device's screen is shown" };
    if (!shown.view) return { why: OLD }; // asked, an older helper shows the person an error
    const m = await talk(path.join(dir, "port"), (token) => [{ op: "hello", token }, { op: "view", ref }], (r) => r.ev === "view" && r.ref === ref, ms);
    return m?.png ? m : { why: m?.error ?? LATE, again: Boolean(m) };
  },
};

const isBox = (r) => ["x", "y", "w", "h"].every((k) => Number.isFinite(r?.[k])) && r.w > 0 && r.h > 0;

/** Pixels per point in the base picture, and what lies above Herdr's viewport in it (a system title bar, if it has one).
 *  Null when the picture is not of a window with this viewport. */
export function scaleOf(size, at) {
  const k = size.w / at.vw, top = size.h - at.vh * k;
  return top > -2 * k && top < TITLE_BAR * k ? { k, top: Math.max(0, top) } : null;
}

/** Where a helper's page goes in the base picture: {page, clip} in its pixels. A string says why it can't be placed. The
 *  helper's points count from the top of Herdr's window, the panel's from the top of the viewport. */
export function placeOf(place, at, { k, top }) {
  const { page, clip = page, herdr } = place, bar = (herdr?.h ?? NaN) - at.vh, r = at.rect;
  if (!isBox(page) || !isBox(clip) || !(Math.abs(herdr.w - at.vw) < 2 && bar > -2 && bar < TITLE_BAR)) return "it is over another Herdr window";
  const y = clip.y - bar;
  if (clip.x < r.x - 3 || y < r.y - 3 || clip.x + clip.w > r.x + r.w + 3 || y + clip.h > r.y + r.h + 3) return "it is not over the panel now";
  const px = (b) => ({ x: b.x * k, y: top + (b.y - bar) * k, w: b.w * k, h: b.h * k });
  return { page: px(page), clip: px(clip) };
}

const pngSize = (file) => { const b = fs.readFileSync(file); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

/** One try: {spec, answer} for shot-draw.jxa, {error}, or {moved: true} when the panel changed while it was taken or its page
 *  is not ready (on the last try, that is what the picture says). `left(ms)`: at most that, within the command's time. */
async function take(appHome, { window, terminal, env, left, work, last }) {
  const at = await askPlace(appHome, left(4000));
  if (!at?.changed) return { error: "The side panel did not answer, so no picture was taken: this layout has no herdr-mods side panel, or an older build runs (install the panel again)." };
  if (!at.shown && !window) return { error: "The side panel is closed: there is nothing to take a picture of." };
  if (at.shown && !isBox(at.rect)) return { error: "Herdr's layout does not say where the side panel is, so no picture was taken." };
  const helper = at.shown && Object.hasOwn(HELPERS, at.panel) ? pageOf[at.panel] : null;
  // The page before and after Herdr's own drawing: a tab the person may not share must not slip in between.
  // No more than the panel's own tools give: Atelier's refuse a reviewer or verifier, looking included.
  const may = helper && at.panel === "atelier" ? drive(appHome, "atelier", { terminal }) : { ok: true };
  const look = async () => (may.ok ? helper?.(appHome, at, terminal, left(6000)) : { why: may.reason });
  const before = await look();
  // `changed`, from both: when the panel last showed something else. So a switch away and back is seen (they are compared
  // below), and right after one Herdr may still draw the other tab's title and address: wait that out. A time in the future
  // (the clock was set back) counts as just now.
  const calm = Math.max(at.changed, before?.place?.changed ?? 0) + SETTLE - Date.now();
  if (calm > 0) await sleep(left(Math.min(calm, SETTLE)));
  const base = path.join(work, "base.png");
  await run("herdr-app", ["shot", base], { env: { ...env, HERDR_APP_HOME: appHome, PATH: `${env.PATH ?? ""}:${path.join(os.homedir(), ".local", "bin")}` }, timeout: left(10000), killSignal: "SIGKILL" })
    .catch((e) => { throw new Error(e.killed ? "Herdr did not give its own picture in time (herdr-app shot)." : `herdr-app shot failed: ${String(e.stderr || e.message).trim()}`); });
  fs.chmodSync(base, 0o600); // the running Herdr writes it, with its own mode
  let page = before?.why ? before : await look();
  if (!isDeepStrictEqual(at, await askPlace(appHome, left(4000))) || (page?.again && !last) || (page && !page.why && !(isDeepStrictEqual(before.place, page.place) && before.url === page.url))) return { moved: true };

  const size = pngSize(base), s = scaleOf(size, at);
  if (!s) return { error: "Herdr's picture is of a window of another size than the side panel's, so the panel cannot be found in it." };
  const px = (r) => ({ x: r.x * s.k, y: s.top + r.y * s.k, w: r.w * s.k, h: r.h * s.k });
  const spec = { base, size, scale: s.k, pages: [], boxes: [], crop: window ? { x: 0, y: 0, ...size } : px(at.rect) }, missing = [];
  // Whole pixels, outwards: no half-covered edge.
  const cover = (text, b) => {
    const p = px(b), x = Math.floor(p.x), y = Math.floor(p.y);
    spec.boxes.push({ text, rect: { x, y, w: Math.ceil(p.x + p.w) - x, h: Math.ceil(p.y + p.h) - y } });
    missing.push(text);
  };
  const spot = page && !page.why ? placeOf(page.place, at, s) : null;
  if (typeof spot === "string") page = { why: spot };
  if (spot?.page) {
    const png = path.join(work, "page.png");
    fs.writeFileSync(png, Buffer.from(page.png, "base64"), { mode: 0o600 });
    spec.pages.push({ png, bg: page.place.bg, ...spot });
  } else if (page) {
    const text = page.why === NOT_SHARED ? NOT_SHARED : `Not in this picture: the ${HELPERS[at.panel]} page. ${page.why[0].toUpperCase()}${page.why.slice(1).replace(/\.$/, "")}.`;
    // The Browser's title and address are Herdr's drawing: all of the panel is covered. Else a line at its foot.
    cover(text, at.panel === "browser" ? at.rect : { ...at.rect, y: at.rect.y + at.rect.h - 40, h: 40 });
  }
  // The header draws the titles of the Browser tabs behind this one too. Only the tab `view` allowed and the agent's own may show.
  const known = (id) => (id === at.tab && at.panel === "browser" && spot?.page) || (terminal && id.startsWith(`browser-agent:t:${terminal}:`));
  if (at.shown && at.titled?.some((id) => !known(id)) && !(at.panel === "browser" && !spot?.page)) {
    cover("Panel tabs hidden: a Browser tab here is not shared", { ...at.rect, h: at.header });
  }
  // The Quest panel's Tabs view names Browser tabs by their titles; whether that view is open is not known here.
  if (at.shown && at.panel === "swarm" && at.rows?.some((id) => !known(id))) {
    cover("Quest panel hidden: it can list Browser tabs that are not shared, by their titles", { ...at.rect, y: at.rect.y + at.header, h: at.rect.h - at.header });
  }
  return { spec, answer: { panel: at.shown ? at.panel : null, scale: s.k, missing } };
}

/** Takes the picture: {ok, path, width, height, panel, scale, missing}. Throws with the reason when there is none. */
export async function shot(appHome, { window = false, env = process.env, limit = LIMIT } = {}) {
  process.umask(0o077); // whatever is written from here on, also by the programs it runs, is this person's only
  const dir = shotDir(), work = fs.mkdtempSync(path.join(dir, `work-${process.pid}-`)), end = Date.now() + limit - 200; // its parts end first and clean up
  mine.add(work);
  const stop = (_sig, n) => { mine.forEach(remove); process.exit(128 + n); }, SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];
  for (const s of SIGNALS) process.on(s, stop);
  let timer;
  const over = new Error(`The picture took longer than ${limit / 1000} seconds, so there is none. Try again in a moment.`);
  const late = new Promise((_ok, no) => { timer = setTimeout(no, limit, over); });
  try {
    return await Promise.race([late, make(appHome, { window, env, dir, work, left: (ms) => Math.max(1, Math.min(ms, end - Date.now())) })]);
  } catch (e) {
    throw Date.now() >= end ? over : e; // a part that was cut short by the limit
  } finally {
    clearTimeout(timer);
    for (const s of SIGNALS) process.off(s, stop);
    remove(work);
    mine.delete(work);
  }
}

async function make(appHome, { window, env, dir, work, left }) {
  let r = { moved: true };
  for (let i = 0; i < 4 && r.moved; i++) {
    if (i) await sleep(400);
    r = await take(appHome, { window, terminal: env.HC_TERMINAL_ID || null, env, left, work, last: i === 3 });
  }
  if (r.moved) throw new Error("The side panel kept changing while the picture was taken (a page that loads, or a panel that moves). Try again in a moment.");
  if (r.error) throw new Error(r.error);
  const spec = path.join(work, "spec.json"), drawn = path.join(work, "out.png");
  fs.writeFileSync(spec, JSON.stringify({ ...r.spec, out: drawn }), { mode: 0o600 });
  await run("/usr/bin/osascript", ["-l", "JavaScript", fileURLToPath(new URL("./shot-draw.jxa", import.meta.url)), spec], { timeout: left(10000), killSignal: "SIGKILL" });
  const file = path.join(dir, `${window ? "window" : "panel"}-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomBytes(2).toString("hex")}.png`);
  const { w, h } = pngSize(drawn);
  fs.renameSync(drawn, file);
  return { ok: true, path: file, width: w, height: h, ...r.answer };
}

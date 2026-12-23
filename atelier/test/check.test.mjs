// bin/tools/check.mjs: every planted fault is found, a clean canvas gives nothing, the canvas stays as it was, and
// the browser and the temporary folders are gone afterwards. A stand-in runtime (check/runtime.js) keeps the network
// out; one test uses the installed runtime. Skipped where Chrome is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { decodePng, encodePng } from "../server/record.mjs";
import {
  BAR, BEFORE_THE_EDGE, BELOW_FOLD, CLEAN, CLEAN_SIZES, DENSE, EXPECTED, FRAMED, LIMITS, LIMIT_SIZES, ONE_EACH, OTHER_ORIGIN, PAGE_SIDEWAYS, PICTURES, PLANTED, PRESSES, PSEUDO, SEE_THROUGH, SLIVER, SVG_PICTURE, page, writeCanvas,
} from "./check/canvases.mjs";

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const skip = fs.existsSync(CHROME) ? false : "no Chrome";
const CHECK = path.join(import.meta.dirname, "..", "bin", "tools", "check.mjs");
const STAND_IN = path.join(import.meta.dirname, "check", "runtime.js");

function folder(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "check-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

// Its own app home and temporary folder, and no terminal id: never the person's running Atelier.
function start(root, args, env = {}) {
  const tmp = fs.mkdtempSync(path.join(root, "tmp-"));
  const child = spawn(process.execPath, [CHECK, ...args], {
    env: { ...process.env, TMPDIR: tmp, HERDR_APP_HOME: path.join(root, "app"), HC_TERMINAL_ID: "", ATELIER_RUNTIME: STAND_IN, ...env },
    detached: true,
  });
  const out = { tmp, stdout: "", stderr: "", child };
  child.stdout.on("data", (d) => (out.stdout += d));
  child.stderr.on("data", (d) => (out.stderr += d));
  out.done = new Promise((r) => child.on("close", (code) => r(Object.assign(out, { code }))));
  return out;
}
const run = (root, args, env) => start(root, args, env).done;

/** Every file and folder, hidden ones too, with its content's checksum. */
function sums(dir) {
  return fs.readdirSync(dir, { recursive: true }).sort().map((f) => {
    const p = path.join(dir, f);
    return `${f} ${fs.statSync(p).isDirectory() ? "/" : crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}`;
  });
}

const processes = (needle) => spawnSync("pgrep", ["-f", "--", needle], { encoding: "utf8" }).stdout.trim();
function assertGone(r) {
  assert.deepEqual(fs.readdirSync(r.tmp).filter((f) => f.startsWith("atelier-check-run-")), [], "the run's temporary folder");
  assert.equal(processes(r.tmp), "", "processes of the run");
}
const names = (fault) => [...new Set(fault.where.map((w) => w.file.replace(".dc.html", "")))].sort();

test("every planted fault is found and a clean canvas gives none, both at once; the canvases stay as they were", { skip, timeout: 420000 }, async (t) => {
  const root = folder(t), bad = path.join(root, "planted"), good = path.join(root, "clean");
  writeCanvas(bad, PLANTED);
  writeCanvas(good, CLEAN, CLEAN_SIZES);
  const before = [sums(bad), sums(good)];
  const [a, b] = await Promise.all([run(root, [bad, "--out", path.join(root, "out-bad")]), run(root, [good, "--out", path.join(root, "out-good")])]);
  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);

  const planted = JSON.parse(fs.readFileSync(path.join(root, "out-bad", "report.json"), "utf8"));
  const lines = a.stdout.split("\n");
  const left = [...planted.faults];
  for (const [kind, boards, says] of EXPECTED) {
    const at = left.findIndex((f) => f.kind === kind && says.test(f.line));
    assert.ok(at >= 0, `${kind} on ${boards} ${says}\n${a.stdout}`);
    const [f] = left.splice(at, 1);
    assert.deepEqual(names(f), [...boards].sort(), f.line);
    assert.ok(lines.includes(f.line), "printed: " + f.line);
  }
  assert.deepEqual(left.map((f) => f.line), [], "nothing else");
  // An element's name is the one atelier_edit takes.
  const small = planted.faults.find((f) => f.kind === "button" && names(f).includes("Small1"));
  assert.match(small.where[0].id, /^Small1\.dc\.html#\d+:[\d/]+$/);
  assert.match(planted.boards.find((x) => x.file === "Small1.dc.html").sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(planted.notMeasured.map((x) => [x.file, x.reason]), [["Photo.dc.html", "over a picture"]]);
  assert.match(a.stdout, /not measured.*1 text.*over a picture/);
  // Worst first: the kinds in the order of what they cost the reader.
  const order = ["start", "error", "missing", "sideways", "text", "button", "contrast", "cut"];
  assert.deepEqual(planted.faults.map((f) => order.indexOf(f.kind)), planted.faults.map((f) => order.indexOf(f.kind)).sort((x, y) => x - y));
  assert.match(a.stdout, /only as it looks when it opens/);

  const clean = JSON.parse(fs.readFileSync(path.join(root, "out-good", "report.json"), "utf8"));
  assert.deepEqual(clean.faults.map((f) => f.line), [], b.stdout);
  assert.deepEqual(clean.notMeasured, []);
  assert.deepEqual(clean.notChecked, []);
  assert.equal(clean.boards.length, Object.keys(CLEAN).length);

  const overview = decodePng(fs.readFileSync(path.join(root, "out-bad", "overview.png")));
  assert.ok(overview.w > 500 && overview.w <= 4000 && overview.h <= 4000, `${overview.w}×${overview.h}`);
  assert.match(a.stdout, /report\.json/);
  assert.match(a.stdout, /overview\.png/);
  assert.deepEqual([sums(bad), sums(good)], before, "byte for byte");
  assertGone(a);
  assertGone(b);
});

test("--widths tries the phone boards at those widths too", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c");
  writeCanvas(dir, {
    Fixed: page('<div style="width:360px;height:20px">Ruler</div>', { css: ".root{width:360px}" }),
    Fluid: page('<div style="white-space:nowrap">A sentence that only just fits on the widest phone</div>', { css: ".root{width:100%}" }),
  });
  const r = await run(root, [dir, "--widths", "320,340,390"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /360 px wide at width 320, 340 /);
  assert.match(r.stdout, /at width 320, 340 — Fluid\.dc\.html/);
  assert.ok(!/at width 390/.test(r.stdout), r.stdout);
  // With no --out the files go to a new folder that is kept.
  const report = r.stdout.match(/^(.*report\.json)$/m)[1].replace(/^.*?(\/.*report\.json)$/, "$1");
  assert.ok(fs.existsSync(report), report);
  assertGone(r);
});

test("a board that can't be checked is listed by name, and no control code from the canvas reaches the terminal", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c");
  // An escape sequence in a console line, in a button's label and in a board's name.
  writeCanvas(dir, { A: page('<button style="width:30px;height:30px">go\u001b[2Jne\u009b\u202e</button>', { head: "<script>console.error('red \\u001b[31mnow\\u0007')</script>" }) });
  const json = JSON.parse(fs.readFileSync(path.join(dir, "canvas.json"), "utf8"));
  json.boards["Gone\u001b]0;x\u0007.dc.html"] = { x: 0, y: 0, w: 390, h: 844 };
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify(json));
  const r = await run(root, [dir, "--out", path.join(root, "out")]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Checked 1 of 2 boards/);
  assert.match(r.stdout, /^not checked  Gone.*\.dc\.html: the file is missing$/m);
  assert.match(r.stdout, /script error/);
  assert.match(r.stdout, /small button/);
  assert.deepEqual(r.stdout.match(/[^\P{Cc}\n]|\p{Bidi_Control}/gu), null, JSON.stringify(r.stdout));
});

test("it stops with one clear message: no runtime, a runtime that is named but missing, no React, --out in the canvas", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c");
  writeCanvas(dir, { A: page("<p>a</p>") });
  const before = sums(dir);

  const named = await run(root, [dir], { ATELIER_RUNTIME: path.join(root, "nowhere.js") });
  assert.equal(named.code, 1);
  assert.match(named.stderr, /ATELIER_RUNTIME.*nowhere\.js/);

  const vendored = fs.existsSync(path.join(import.meta.dirname, "..", "vendor", "runtime", "support.js"));
  if (vendored) t.diagnostic("skipped: a runtime in vendor/runtime/, so 'none found' cannot happen here");
  else {
    const none = await run(root, [dir], { ATELIER_RUNTIME: "" });
    assert.equal(none.code, 1);
    assert.match(none.stderr, /No board runtime/);
  }

  const offline = path.join(root, "offline.js");
  fs.writeFileSync(offline, `document.head.appendChild(Object.assign(document.createElement('script'), { src: 'http://127.0.0.1:1/cdn.jsdelivr.net/npm/react@18/umd/react.production.min.js' }));`);
  const net = await run(root, [dir], { ATELIER_RUNTIME: offline });
  assert.equal(net.code, 1, net.stdout);
  assert.match(net.stderr, /React.*network/);
  assertGone(net);

  const file = await run(root, [dir, "--out", offline]);
  assert.match(file.stderr, /--out is not a folder/);
  const link = path.join(root, "link");
  fs.symlinkSync(dir, link);
  for (const out of [dir, path.join(dir, "deep", "er"), link]) {
    const inside = await run(root, [dir, "--out", out]);
    assert.equal(inside.code, 1, `--out ${out} is in the canvas`);
    assert.match(inside.stderr, /inside the canvas/);
  }
  // What the message repeats can't steer the terminal.
  const odd = await run(root, [path.join(root, "no\u001b[31mfolder")]);
  assert.equal(odd.code, 1);
  assert.match(odd.stderr, /^check: .*folder/);
  assert.doesNotMatch(odd.stderr, /\u001b/, "no control code in the message");
  assert.deepEqual(sums(dir), before);
  const help = await run(root, ["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /cdn\.jsdelivr\.net/);
});

test("Ctrl-C, SIGTERM and a closed terminal take the browser and the temporary folder with them", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c");
  writeCanvas(dir, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`B${i}`, page("<p>{{ a }}</p>", { vals: { a: "b" } })])));
  const before = sums(dir);
  // Ctrl-C reaches the group or the command alone.
  for (const [signal, group, code] of [["SIGINT", true, 130], ["SIGINT", false, 130], ["SIGTERM", false, 143], ["SIGHUP", false, 129]]) {
    const out = path.join(root, `out-${signal}-${group}`), r = start(root, [dir, "--out", out]);
    t.after(() => { try { process.kill(-r.child.pid, "SIGKILL"); } catch { /* gone */ } });
    try {
      const browser = `headless=new.*user-data-dir=${r.tmp}`;
      for (let i = 0; i < 600 && !processes(browser); i++) await new Promise((ok) => setTimeout(ok, 100));
      assert.ok(processes(browser), "the browser runs: " + r.stderr);
      await new Promise((ok) => setTimeout(ok, 1500));
      process.kill(group ? -r.child.pid : r.child.pid, signal);
      await r.done;
      assert.equal(r.code, code, `${signal} ends the command with its own code ${r.stderr}`);
      assertGone(r);
      assert.ok(!fs.existsSync(out), "no half-made result");
    } finally {
      spawnSync("pkill", ["-9", "-f", "--", r.tmp]); // only what this run left
    }
  }
  assert.deepEqual(sums(dir), before);
});

test("without ATELIER_RUNTIME the runtime installed in the app's home is used", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c"), runtime = path.join(root, "app", "atelier", "vendor", "runtime", "support.js");
  writeCanvas(dir, { A: page("<p>a</p>") });
  fs.mkdirSync(path.dirname(runtime), { recursive: true });
  fs.writeFileSync(runtime, `${fs.readFileSync(STAND_IN, "utf8")}console.error("from the installed copy");\n`);
  const r = await run(root, [dir, "--out", path.join(root, "out")], { ATELIER_RUNTIME: "" });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^script error  from the installed copy /m);
});

const installed = [process.env.ATELIER_RUNTIME, path.join(process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app"), "atelier", "vendor", "runtime", "support.js")].find((f) => f && fs.existsSync(f));
test("with the installed board runtime (needs the network): filled in, clicked parts seen, ids that fit", { skip: skip || (installed ? false : "no board runtime installed"), timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c");
  writeCanvas(dir, {
    Real: `<!doctype html>
<html><head><meta charset="utf-8"><script src="./support.js"></script></head><body>
<x-dc>
<div style="width:390px;height:844px;overflow:hidden;background:#ffffff;color:#111111;font:16px sans-serif">
  <div style="width:100px;white-space:nowrap">{{ title }}</div>
  <div onClick="{{ tap }}" style="width:30px;height:30px;background:#dddddd">+</div>
  <p>{{ nobody }}</p>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props="{}">
class Component extends DCLogic {
  renderVals() { return { title: "A very long walking tour of the old town", tap: () => {} }; }
}
</script>
</body></html>`,
  });
  const r = await run(root, [dir, "--out", path.join(root, "out")], { ATELIER_RUNTIME: installed });
  if (r.code === 1 && /network/.test(r.stderr)) return t.skip("no network");
  assert.equal(r.code, 0, r.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(root, "out", "report.json"), "utf8"));
  const kinds = report.faults.map((f) => f.kind).sort();
  assert.deepEqual(kinds, ["button", "error", "text"], r.stdout);
  assert.match(r.stdout, /never filled in.*nobody/);
  assert.match(report.faults.find((f) => f.kind === "text").where[0].id, /^Real\.dc\.html#\d+:[\d/]+$/);
  assertGone(r);
});

// ---------- the gaps the first test of the check found ----------

/** Writes the canvas, checks it, and hands out its faults and unmeasured texts by board. */
async function checked(t, boards, sizes, args = []) {
  const root = folder(t), dir = path.join(root, "c"), out = path.join(root, "out");
  writeCanvas(dir, boards, sizes);
  const r = await run(root, [dir, "--out", out, ...args]);
  assert.equal(r.code, 0, r.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
  const of = (name) => report.faults.filter((x) => x.where.some((w) => w.file === `${name}.dc.html`));
  return {
    r, report, dir, of,
    kinds: (name) => of(name).map((x) => x.kind).sort(),
    line: (name, kind) => of(name).find((x) => x.kind === kind)?.line ?? "",
    unmeasured: (name) => report.notMeasured.filter((u) => u.file === `${name}.dc.html`).map((u) => u.reason),
  };
}
/** Another server, on another origin than the boards'. */
async function elsewhere(t, handler) {
  const server = http.createServer(handler);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
const PIXEL = encodePng(1, 1, Buffer.from([20, 40, 60, 255]));
const picture = (res) => { res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }); res.end(PIXEL); };

test("what a style rule says of a ::placeholder and a ::before is what counts", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, PSEUDO);
  assert.deepEqual(c.kinds("Hint"), ["contrast"], c.r.stdout);
  assert.deepEqual(c.kinds("Thinned"), ["contrast"], "the placeholder's opacity");
  assert.deepEqual(c.kinds("Readable"), [], "a dark hint in a field with pale text");
  assert.deepEqual(c.kinds("Before"), []);
  assert.deepEqual(c.unmeasured("Before"), ["over a picture"]);
});

test("a page that itself scrolls sideways is found, with its board and by how many pixels", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, PAGE_SIDEWAYS);
  for (const [name, by] of [["Block", 210], ["Picture", 310], ["Button", 250]]) {
    assert.deepEqual(c.kinds(name), ["sideways"], `${name}\n${c.r.stdout}`);
    assert.match(c.line(name, "sideways"), new RegExp(`\\b${by} px\\b`));
  }
  assert.deepEqual(c.kinds("Held"), [], "a page that can't be scrolled");
});

test("what sits below the first screen of a board that scrolls is checked too", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, BELOW_FOLD);
  assert.deepEqual(c.kinds("Grows"), ["button", "contrast", "text"], c.r.stdout);
  assert.match(c.line("Grows", "contrast"), /Pale far down/);
  assert.deepEqual(c.unmeasured("Grows"), ["over a picture"], "the text over the photo, seen where it is");
  assert.deepEqual(c.kinds("Locked"), []);
});

test("a missing CSS picture from another address is found, and names its element", { skip, timeout: 120000 }, async (t) => {
  const other = await elsewhere(t, (req, res) => (req.url === "/here.png" ? picture(res) : res.writeHead(404).end()));
  const c = await checked(t, OTHER_ORIGIN(other));
  const lines = c.of("Css").map((x) => x.line).sort();
  assert.equal(lines.length, 2, c.r.stdout);
  assert.match(lines[0], /^missing picture or file  (\S*\/)?gone-too\.png — Css\.dc\.html#\d/);
  assert.match(lines[1], /^missing picture or file  (\S*\/)?gone\.png — Css\.dc\.html#\d/);
});

test("a board removed or changed while the check runs is named, and costs no report", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c");
  let ran = 0;
  // Each board asks for a picture as it loads: that is the moment to change the canvas under the check.
  const other = await elsewhere(t, (req, res) => {
    if (req.url === "/own") { fs.appendFileSync(path.join(dir, "Own.dc.html"), "<!-- edited -->"); fs.rmSync(path.join(dir, "Removed.dc.html"), { force: true }); }
    // The second load is the one at another width: the board has been checked once by then.
    if (req.url === "/later" && ++ran === 2) { fs.appendFileSync(path.join(dir, "Later.dc.html"), "<!-- edited -->"); fs.rmSync(path.join(dir, "Done.dc.html"), { force: true }); }
    picture(res);
  });
  const asks = (what) => page(`<img src="${other}/${what}" width="10" height="10" alt=""><button style="width:20px;height:20px">b</button>`);
  // Done is too wide for another width: it is finished long before it is removed.
  writeCanvas(dir, { Own: asks("own"), Done: asks("done"), Stays: asks("stays"), Removed: asks("removed"), Later: asks("later") }, { Done: { w: 900 } });
  const r = await run(root, [dir, "--out", path.join(root, "out"), "--widths", "320"]);
  assert.equal(r.code, 0, r.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(root, "out", "report.json"), "utf8"));
  assert.deepEqual(report.notChecked.map((n) => [n.file, n.why]).sort(), [
    ["Done.dc.html", "removed during the run"], ["Later.dc.html", "changed during the run"], ["Own.dc.html", "changed during the run"], ["Removed.dc.html", "removed during the run"],
  ], r.stdout);
  assert.deepEqual(report.boards.map((b) => b.file), ["Stays.dc.html"]);
  assert.equal(report.boards[0].sha256, crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, "Stays.dc.html"))).digest("hex"));
  assert.deepEqual([...new Set(report.faults.flatMap((x) => x.where.map((w) => w.file)))], ["Stays.dc.html"]);
  assert.match(r.stdout, /Checked 1 of 5 boards/);
  assert.match(r.stdout, /^not checked  Removed\.dc\.html: removed during the run$/m);
});

test("the limits are exact: just under each is a fault, just over is none", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, LIMITS, LIMIT_SIZES);
  for (const name of Object.keys(LIMITS)) assert.deepEqual(c.kinds(name), name.includes("Bad") ? [name.startsWith("C") ? "contrast" : "button"] : [], `${name}\n${c.r.stdout}`);
  // A ratio just under its limit is never printed as the limit.
  assert.match(c.line("C45Bad", "contrast"), / 4\.4 \(needs 4\.5\)/);
  assert.match(c.line("C3Bad", "contrast"), / 2\.9 \(needs 3\)/);
});

test("boards that are only a picture are counted by themselves", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, PICTURES);
  assert.deepEqual(c.report.onlyPictures, ["Shot.dc.html", "Drawing.dc.html", "Painted.dc.html"], c.r.stdout);
  assert.match(c.r.stdout, /^3 boards are only a picture: nothing inside them can be checked\.$/m);
});

test("a press handler or a tab stop makes a button, and two links alone in a menu are two buttons", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, PRESSES);
  assert.deepEqual(c.kinds("Down"), ["button"], c.r.stdout);
  assert.deepEqual(c.kinds("Tab"), ["button"]);
  assert.deepEqual(c.kinds("NotTab"), []);
  assert.deepEqual(c.kinds("Menu"), ["button", "button"]);
  assert.deepEqual(c.kinds("Sentence"), []);
});

test("text under a see-through layer is not measured", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, SEE_THROUGH);
  assert.deepEqual(c.kinds("Veiled"), [], c.r.stdout);
  assert.deepEqual(c.unmeasured("Veiled"), ["under a see-through layer"]);
});

test("a missing picture in an SVG is one line, and what the check can't see is said with the result", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, SVG_PICTURE);
  assert.deepEqual(c.of("Inside").map((x) => x.line.replace(/ — .*/, "")), ["missing picture or file  gone-in-svg.png"], c.r.stdout);
  for (const what of [/a second or more after/, /row cut through the middle/, /half the board high/, /longer than its field/, /inside an SVG/, /CSS content/, /layer that takes presses/, /over other words/]) assert.ok(c.report.notSeen.some((x) => what.test(x)), `${what} ${c.report.notSeen}`);
  assert.match(c.r.stdout, /^Not seen: .*after.*SVG.*report\.json/m);
});

test("a canvas.json that holds nothing gives the clear message", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c");
  fs.mkdirSync(dir);
  for (const text of ["null", "7", '{"boards":{"A.dc.html":null}}']) {
    fs.writeFileSync(path.join(dir, "canvas.json"), text);
    const r = await run(root, [dir]);
    assert.equal(r.code, 1, text);
    assert.doesNotMatch(r.stderr, /TypeError|\n\s+at /, text);
    assert.match(r.stderr, /^check: /, text);
  }
});

/** A Chrome with a home folder and a download folder of its own, so a board that does save a file saves it there. */
function ownChrome(root, home, downloads) {
  const file = path.join(root, "chrome.sh"), prefs = JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } });
  fs.writeFileSync(file, `#!/bin/sh
for a in "$@"; do case "$a" in --user-data-dir=*) p="\${a#--user-data-dir=}";; esac; done
mkdir -p "$p/Default" && printf '%s' '${prefs}' > "$p/Default/Preferences" || exit 1
HOME='${home}' CFFIXED_USER_HOME='${home}' exec "${CHROME}" --use-mock-keychain --password-store=basic "$@"
`, { mode: 0o755 });
  return file;
}

test("no board can save a file by being opened: not from a link, a script or a frame; a board looks as before", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), home = path.join(root, "home"), downloads = path.join(root, "downloads");
  fs.mkdirSync(home);
  fs.mkdirSync(downloads);
  const was = process.env.CHROME;
  process.env.CHROME = ownChrome(root, home, downloads);
  const { createThumbs } = await import("../server/thumbs.mjs?own-chrome");
  if (was === undefined) delete process.env.CHROME;
  else process.env.CHROME = was;

  const mark = `check-probe-${crypto.randomBytes(6).toString("hex")}`;
  const html = (body) => `<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="dc-root"><div></div></div>${body}</body>`;
  const boards = {
    "Link.dc.html": html(`<a id="a" href="${mark}-link.bin" download="${mark}-link.bin">save</a><script>document.getElementById('a').click()</script>`),
    "Script.dc.html": html(`<script>const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['probe'])); a.download = '${mark}-script.txt'; document.body.append(a); a.click()</script>`),
    "Frame.dc.html": html(`<iframe src="${mark}-frame.bin"></iframe>`),
    "Plain.dc.html": html('<div style="width:100px;height:100px;background:#1450a0"></div>'),
  };
  const asked = [];
  const origin = await elsewhere(t, (req, res) => {
    const name = decodeURIComponent(req.url.split("/").pop());
    if (boards[name]) { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(boards[name]); }
    asked.push(name);
    res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${name}"` });
    res.end("probe");
  });
  const thumbs = createThumbs({ home: path.join(root, "data"), boards: () => origin, emit: () => {} });
  t.after(() => thumbs.close());
  const canvas = { id: "c0ffee000001", file: (f) => f, read: () => ({ obj: { boards: Object.fromEntries(Object.keys(boards).map((f) => [f, { w: 200, h: 200 }])) } }) };
  let shot;
  for (const file of Object.keys(boards)) {
    await thumbs.session(canvas, file, async ({ capture }) => {
      await new Promise((ok) => setTimeout(ok, 1500));
      if (file === "Plain.dc.html") shot = decodePng(await capture({ x: 0, y: 0, width: 200, height: 200 }));
    });
  }
  assert.ok(asked.some((n) => n.endsWith("frame.bin")), "the frame asked for its file");
  assert.deepEqual(fs.readdirSync(downloads), [], "saved to the download folder");
  const real = path.join(os.userInfo().homedir, "Downloads");
  assert.deepEqual(["link.bin", "script.txt", "frame.bin"].filter((n) => fs.existsSync(path.join(real, `${mark}-${n}`))), [], "saved to the person's Downloads");
  const px = (x, y) => [...shot.rgba.subarray((y * shot.w + x) * 4, (y * shot.w + x) * 4 + 3)];
  assert.deepEqual([px(50, 50), px(150, 150)], [[20, 80, 160], [255, 255, 255]]);
});

test("a text with only a sliver in sight doesn't stop the board from being checked", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, SLIVER);
  assert.deepEqual(c.report.notChecked, [], c.r.stdout);
  assert.match(c.line("Sliver", "contrast"), /Pale words/);
});

test("a small button stays a fault inside a box that only takes a press-down or the keyboard", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, FRAMED);
  assert.deepEqual(c.kinds("Tabbed"), ["button"], c.r.stdout);
  assert.deepEqual(c.kinds("Dragged"), ["button"]);
  assert.deepEqual(c.kinds("Soft"), []);
});

test("what lands under a fixed bar after a scroll is still checked", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, BAR);
  assert.deepEqual(c.kinds("Barred"), ["button", "button", "contrast", "contrast"], c.r.stdout);
});

test("what starts left of a page that scrolls sideways is reported too", { skip, timeout: 120000 }, async (t) => {
  const c = await checked(t, BEFORE_THE_EDGE);
  assert.deepEqual(c.kinds("Both"), ["sideways", "sideways"], c.r.stdout);
  assert.ok(c.of("Both").some((x) => /Starts before the edge.*30 px past the side/.test(x.line)), c.r.stdout);
});

test("a great deal of text that can't be measured doesn't cost the board its check", { skip, timeout: 420000 }, async (t) => {
  const c = await checked(t, DENSE);
  assert.deepEqual(c.report.notChecked, [], c.r.stdout);
  assert.match(c.line("Cut", "contrast"), /Pale words/);
});

test("a thrown error, cut off text and what a board may not reach, beside a board that hangs and one that can't be read", { skip, timeout: 420000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c"), out = path.join(root, "out");
  writeCanvas(dir, Object.fromEntries(Object.entries(ONE_EACH).map(([name, [html]]) => [name, html])));
  fs.writeFileSync(path.join(root, "outside.txt"), "not of the canvas");
  fs.symlinkSync(path.join(root, "outside.txt"), path.join(dir, "link.txt"));
  const before = sums(dir);

  const r = start(root, [dir, "--out", out]);
  let held = false;
  const late = setTimeout(() => { held = true; try { process.kill(-r.child.pid, "SIGKILL"); } catch { /* gone */ } spawnSync("pkill", ["-9", "-f", "--", r.tmp]); }, 100000);
  await r.done;
  clearTimeout(late);
  assert.ok(!held, "no report after 100 s: the board that hangs held the whole run");
  assert.equal(r.code, 0, r.stderr);

  const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
  assert.deepEqual(report.notChecked.map((n) => `${n.file}: ${n.why}`).sort(), ["Bad.dc.html: Error: this one cannot be read", "Hang.dc.html: headless step timed out"], r.stdout);
  const said = (name) => report.faults.filter((f) => f.where.some((w) => w.file === `${name}.dc.html`)).map((f) => f.line.replace(/ — .*/, "").replace(/ by \d+ px$/, " by N px")).sort();
  const wrong = Object.entries(ONE_EACH).filter(([name, [, lines]]) => said(name).join("\n") !== lines.join("\n")).map(([name]) => `${name}: ${said(name).join(" | ") || "no fault"}`);
  assert.deepEqual(wrong, [], `wrong boards: ${wrong.join("; ")}\n${r.stdout}`);
  assert.deepEqual(sums(dir), before, "byte for byte");
  assertGone(r);
});

// bin/tools/check.mjs: every planted fault is found, a clean canvas gives nothing, the canvas stays as it was, and
// the browser and the temporary folders are gone afterwards. A stand-in runtime (check/runtime.js) keeps the network
// out; one test uses the installed runtime. Skipped where Chrome is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodePng } from "../server/record.mjs";
import { CLEAN, CLEAN_SIZES, EXPECTED, PLANTED, page, writeCanvas } from "./check/canvases.mjs";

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
  for (const out of [dir, path.join(dir, "deep", "er")]) {
    const inside = await run(root, [dir, "--out", out]);
    assert.equal(inside.code, 1);
    assert.match(inside.stderr, /inside the canvas/);
  }
  assert.deepEqual(sums(dir), before);
  const help = await run(root, ["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /cdn\.jsdelivr\.net/);
});

test("Ctrl-C takes the browser and the temporary folder with it, whether it reaches the group or the command alone", { skip, timeout: 120000 }, async (t) => {
  const root = folder(t), dir = path.join(root, "c");
  writeCanvas(dir, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`B${i}`, page("<p>{{ a }}</p>", { vals: { a: "b" } })])));
  const before = sums(dir);
  for (const group of [true, false]) {
    const r = start(root, [dir, "--out", path.join(root, `out-${group}`)]);
    t.after(() => { try { process.kill(-r.child.pid, "SIGKILL"); } catch { /* gone */ } });
    const browser = `headless=new.*user-data-dir=${r.tmp}`;
    for (let i = 0; i < 600 && !processes(browser); i++) await new Promise((ok) => setTimeout(ok, 100));
    assert.ok(processes(browser), "the browser runs: " + r.stderr);
    await new Promise((ok) => setTimeout(ok, 1500));
    process.kill(group ? -r.child.pid : r.child.pid, "SIGINT");
    await r.done;
    assert.equal(r.code, 130, r.stderr);
    assertGone(r);
    assert.ok(!fs.existsSync(path.join(root, `out-${group}`)), "no half-made result");
  }
  assert.deepEqual(sums(dir), before);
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

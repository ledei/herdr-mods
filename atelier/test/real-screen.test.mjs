// The real-screen command, whole, against a made-up app in a temporary folder: its "vite" is a stand-in that copies a
// hand-written page, so this covers the settings, the refusals, the request rules, the picture and the cleanup, and not
// the app's own bundler. What reached the network is counted by a listener outside Chrome, not by the command.
import { test } from "node:test";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const skip = !fs.existsSync(CHROME);
const CLI = fileURLToPath(new URL("../bin/tools/real-screen.mjs", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Copies the story file as the page's script, after asking the command's plugins about each of its imports and reading them.
const VITE = `import cp from "node:child_process"; import fs, { readFileSync as read } from "node:fs"; import { syncBuiltinESMExports } from "node:module"; import path from "node:path";
export async function build(config) {
  const { root, envDir, cacheDir, configFile, envFile, publicDir, build: b } = config;
  fs.writeFileSync(process.env.STUB_LOG, JSON.stringify({ root, envDir, cacheDir, configFile, envFile, publicDir, outDir: b.outDir, copyPublicDir: b.copyPublicDir, vars: Object.keys(process.env).filter((k) => k.startsWith("VITE_")), envDirHas: fs.readdirSync(envDir) }));
  const entry = fs.readdirSync(root).filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("");
  const file = JSON.parse(/import \\* as \\w+ from (".*?")/.exec(entry)[1]), code = fs.readFileSync(file, "utf8");
  const ctx = { error(m) { throw new Error(m); }, resolve: async () => null };
  for (const [, id] of code.matchAll(/^\\/\\/ import "(.*?)"/gm)) for (const p of config.plugins) { await p.resolveId?.call(ctx, id, file); if (id.startsWith(".")) read(path.resolve(path.dirname(file), id)); }
  if (code.includes("// signal")) process.kill(process.pid, "SIGINT"); // handled only after the lines below have run
  if (code.includes("// signal, and the helper dies of it")) throw new Error("The service was stopped");
  if (code.includes("// signal, and again in the clean-up")) {
    const rm = fs.rmSync;
    fs.rmSync = (...a) => { process.kill(process.pid, "SIGINT"); return rm(...a); };
    await new Promise((r) => setTimeout(r, 20000));
  }
  // One thing after the other, in the order the page's first line has them. "fail" and "done" end the build ("done" when Node has heard of a signal sent before it), "late" and "reject" are errors that nobody waits for.
  const order = /^\\/\\/ order: (.*)/.exec(code)?.[1].split(", ");
  if (order) await new Promise((yes, no) => {
    const { spawn } = cp; let started = () => {}; cp.spawn = (...a) => { fs.writeFileSync(process.env.STUB_LOG + ".spawn", ""); started(); return spawn(...a); }; syncBuiltinESMExports(); // a browser is started
    const step = { done: () => setImmediate(yes), fail: () => no(new Error("the first reason")), late: () => { throw new TypeError("callback is not a function"); }, reject: () => { Promise.reject(new Error("nobody waited")); },
      alive: () => setInterval(() => {}, 1000), // Node has a reason to stay, for ever
      silence: () => {}, // and no answer, ever
      nothing: () => { throw null; }, // not even an error
      // In the clean-up: a signal that has arrived, and Node gets back to it only after any short wait is over.
      busy: () => { const rm = fs.rmSync; fs.rmSync = (...a) => { fs.rmSync = rm; setImmediate(() => { process.kill(process.pid, "SIGINT"); for (const from = Date.now(); Date.now() - from < 500;); }); return rm(...a); }; },
      "SIGTERM+SIGINT": () => { process.once("SIGTERM", () => process.kill(process.pid, "SIGINT")); process.kill(process.pid, "SIGTERM"); }, // the second when the first is known
      other: () => { fs.mkdirSync(path.dirname(process.env.PICTURE), { recursive: true }); for (const end of ["png", "json"]) fs.writeFileSync(process.env.PICTURE + "." + end, "another run's"); }, // it finishes the same story meanwhile
      blocked: () => fs.mkdirSync(process.env.PICTURE + ".png", { recursive: true }), // so the picture can't get its name
      // An error in the clean-up, near the end of the wait after it, and then perhaps the signal.
      cleanup: (then) => { const rm = fs.rmSync; fs.rmSync = (...a) => { fs.rmSync = rm; rm(...a); setTimeout(step.late, 40); if (then) setTimeout(then, 70); }; },
      again: () => { const rm = fs.rmSync; fs.rmSync = (...a) => { if (path.basename(a[0]).startsWith("real-screen-")) fs.writeSync(1, "folder\\n"); process.kill(process.pid, "SIGINT"); setImmediate(step.late); setImmediate(step.late); return rm(...a); }; }, // in every clean-up there is
      // The real one makes its folders without waiting: one that is still in the queue is made after the folder was removed.
      writes: () => { const rm = fs.rmSync; if (b.write !== false) fs.rmSync = (...a) => { rm(...a); if (path.basename(a[0]).startsWith("real-screen-")) fs.mkdirSync(path.join(b.outDir, "assets"), { recursive: true }); }; },
      undead: () => { const kill = process.kill; process.kill = (pid, s) => (pid < 0 ? true : kill.call(process, pid, s)); started = () => setImmediate(() => kill.call(process, process.pid, "SIGINT")); }, // the browser can't be ended, and the signal comes when it has started
      "cleanup+SIGINT": () => step.cleanup(() => process.kill(process.pid, "SIGINT")) };
    order.forEach((what, i) => setTimeout(() => (step[what] ? step[what]() : process.kill(process.pid, what)), 1 + 3 * i));
  });
  if (code.includes("// touches the app")) fs.writeFileSync(path.join(path.dirname(file), "new.js"), "");
  const output = [{ type: "chunk", fileName: "assets/page.js", code }, { type: "asset", fileName: "index.html", source: '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="root"><div data-story style="display:contents"></div></div><script type="module" src="/assets/page.js"></script>' },
    { type: "asset", fileName: "assets/dot.png", source: new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")) }];
  if (code.includes("// outside")) output.push({ type: "asset", fileName: /^\\/\\/ outside (.*)/.exec(code)[1], source: "x" });
  if (b.write !== false) for (const f of output) { fs.mkdirSync(path.dirname(path.join(b.outDir, f.fileName)), { recursive: true }); fs.writeFileSync(path.join(b.outDir, f.fileName), f.code ?? f.source); }
  return { output };
}`;
const show = (html, more = "") => `const at = document.querySelector("[data-story]"); at.innerHTML = ${html}; ${more}\n__realScreen.ready = true;`;
const TITLE = "`<h1 style=\"margin:20px;font:700 24px/30px Arial;color:rgb(10,20,30)\">${__realScreen.lang === 'sv' ? 'Hej' : 'Hello'}</h1><p>50<!-- -->%</p><input placeholder=\"Find\" style=\"color:rgb(1,1,1)\"><style>input::placeholder { color: rgb(9, 9, 9) }</style>`";
const PAGES = {
  good: show(TITLE + " + '<img src=\"/logo.svg\"><img src=\"/assets/dot.png\" width=\"9\"><img src=\"/api/icon/1\"><div style=\"opacity:.5\"><b style=\"opacity:.5\">Faint</b></div>' + `<i style=\"position:fixed;left:0;top:0;width:9px;height:9px;background:${__realScreen.lang === 'sv' ? 'rgb(200, 0, 0)' : 'rgb(0, 0, 200)'}\"></i>`"),
  same: show("'<p>Same</p>'"),
  api: show("'<p>Text</p>'", 'fetch("/api/people", { method: "POST" }).catch(() => {});'),
  linkout: show("'<p>Text</p><img src=\"/leak.svg\">'"),
  // Its first text changes for a second and a half.
  moment: show("'<p>0</p><p style=\"visibility:hidden\">Hidden</p><p style=\"opacity:0\">Clear</p><input value=\"Typed\" placeholder=\"Find\">'", 'let n = 0; const t = setInterval(() => { at.querySelector("p").textContent = ++n < 15 ? String(n) : "Settled"; if (n === 15) clearInterval(t); }, 100);'),
  favicon: show("'<p>Text</p>'", 'fetch("/favicon.ico");'),
  dotfile: show("'<p>Text</p>'", 'fetch("/.secret").catch(() => {});'),
  error: show("'<p>Text</p>'", 'setTimeout(() => { throw new Error("it broke"); });'),
  caught: show("'<p>Text</p>'", '__realScreen.errors.push("a part of it broke");'),
  empty: 'document.querySelector("#root").insertAdjacentHTML("beforeend", "<b>The frame</b>");\n__realScreen.ready = true;',
  blank: show("'<div style=\"height:300px;background:#fff\"></div>'"),
  slow: show("'<p>Text</p><img src=\"/api/slow\">'"),
  broken: show("'<p>Text</p><img src=\"/api/not-a-picture\">'"),
  dialog: show("'<p>Text</p>'", 'alert("sure?");'),
  popup: show("'<p>Text</p>'", 'open("http://localhost:3002/x");'),
  link: show("'<p>Text</p><a target=\"_blank\" href=\"http://localhost:3002/link\">Go</a>'", 'document.querySelector("a").click();'),
  form: show("'<p>Text</p><form target=\"_blank\" method=\"post\" action=\"http://localhost:3002/form\"></form>'", 'document.querySelector("form").submit();'),
  frame: show("'<p>Text</p><iframe></iframe>'", 'document.querySelector("iframe").contentWindow.open("http://localhost:3002/frame");'),
  prefetch: show("'<p>Text</p>'", 'document.head.append(Object.assign(document.createElement("script"), { type: "speculationrules", textContent: JSON.stringify({ prefetch: [{ urls: ["/next"], eagerness: "immediate" }] }) }));'),
  prerender: show("'<p>Text</p>'", 'document.head.append(Object.assign(document.createElement("script"), { type: "speculationrules", textContent: JSON.stringify({ prerender: [{ urls: ["/next"], eagerness: "immediate" }] }) }));'),
  helper: '// import "storybook/test"\n' + show("'<p>Text</p>'"),
  ...Object.fromEntries([["env", "../.env"], ["envlink", "../settings.txt"], ["envcase", "../.ENV"]].map(([name, file]) => [name, `// import "${file}"\n` + show("'<p>Text</p>'")])),
  touches: "// touches the app\n" + show("'<p>Text</p>'"),
  hangs: "",
  helperdies: "// signal, and the helper dies of it",
  twice: "// signal, and again in the clean-up",
};
// What happens, in this order → how it ends, and the only reason it gives.
const ORDERS = [
  ["fail, late, SIGINT", 130], ["late, fail, SIGINT", 130], ["fail, SIGINT, late", 130], ["SIGINT, fail, late", 130], ["late, SIGINT, fail", 130], ["SIGINT, late, fail", 130],
  ["fail, late, SIGTERM", 143], ["reject, SIGHUP", 129], ["fail, SIGTERM+SIGINT", 143],
  ["busy, fail", 130], ["busy, late", 130],
  ["late", 1, "callback is not a function"], ["reject", 1, "nobody waited"], ["nothing", 1, "null"],
  ["fail, late", 1, "the story can't be built: the first reason"], ["late, fail", 1, "callback is not a function"], ["cleanup, fail", 1, "the story can't be built: the first reason"],
  ["alive, late", 1, "callback is not a function"], ["alive, reject", 1, "nobody waited"], ["alive, SIGINT", 130],
  ["silence", 1, "the app's bundler or the browser stopped without an answer"], ["SIGINT", 130],
  ["late, done", 1, "callback is not a function"], ["SIGINT, done", 130], // the build goes on, but nothing new is started
];
PAGES.again = "// order: again, SIGTERM"; PAGES.undead = "// order: undead, done";
ORDERS.forEach(([order], i) => { PAGES[`order${i}`] = `// order: ${order}`; });
PAGES.outside = "// outside ../../outside.txt\n" + PAGES.same; PAGES.beside = "// outside ../built-too/outside.txt\n" + PAGES.same;
PAGES.writes = "// order: writes, SIGINT";
PAGES.lateclean = "// order: cleanup, done\n" + PAGES.same;
PAGES.lateclean2 = "// order: cleanup+SIGINT, done\n" + PAGES.same;
// Another run finishes the same story while this one builds. How this one ends then → its exit code, and whether it needs a browser to get there.
const OTHERS = [["other, SIGINT", 130], ["other, fail", 1], ["other, late", 1], ["other, cleanup, done", 1, "browser"], ["other, cleanup+SIGINT, done", 130, "browser"]];
OTHERS.forEach(([order], i) => { PAGES[`other${i}`] = `// order: ${order}\n${PAGES.same}`; });
PAGES.blocked = "// order: blocked, done\n" + PAGES.same; PAGES.takesover = "// order: other, done\n" + PAGES.same;
const SETTINGS = `export default { app: APP, defaultLang: "en", standIns: ({ method, url }) =>
  method === "GET" && url.endsWith("/api/icon/1") ? { type: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="9"/></svg>' }
  : url.endsWith("/api/slow") ? new Promise(() => {})
  : url.endsWith("/api/not-a-picture") ? { type: "image/png", body: "no" } : null };`;

function world(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "real-screen-test-"))), app = path.join(dir, "example-app"), own = path.join(dir, "own"), tmp = path.join(dir, "tmp");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  fs.mkdirSync(tmp);
  put(path.join(app, "package.json"), "{}");
  put(path.join(app, ".env"), "VITE_MARKER=marker-in-env");
  fs.symlinkSync(".env", path.join(app, "settings.txt"));
  put(path.join(app, ".gitignore"), "node_modules\n.env\n");
  put(path.join(app, "public/logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>');
  put(path.join(app, "public/.secret"), "hidden");
  put(path.join(dir, "outside.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="blue"/></svg>');
  fs.symlinkSync(path.join(dir, "outside.svg"), path.join(app, "public/leak.svg"));
  put(path.join(app, "node_modules/vite/package.json"), '{"name":"vite","type":"module","exports":"./index.js"}');
  put(path.join(app, "node_modules/vite/index.js"), VITE);
  for (const [name, code] of Object.entries(PAGES)) put(path.join(app, `src/${name}.stories.js`), code);
  const git = (...a) => execFileSync("git", ["-C", app, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" }).trim();
  git("init", "-q"); git("add", "."); git("commit", "-qm", "one");
  put(path.join(app, "src/untracked/a.js"), ""); put(path.join(app, "src/untracked/b.js"), "");
  const settings = (text = SETTINGS, name = "settings.mjs") => { put(path.join(own, name), text.replace("APP", JSON.stringify(app))); return path.join(own, name); };
  const picture = (story, size = "390x844", lang = "en") => path.join(own, "pictures", `src-${story}.stories.js-A-${size}-${lang}.png`);
  const start = (story, args = [], config = settings(), env = {}) => {
    const c = spawn(process.execPath, [CLI, "--config", config, "--story", `src/${story}.stories.js#A`, "--lang", "en", ...args], { cwd: dir, env: { ...process.env, TMPDIR: tmp, STUB_LOG: path.join(dir, "vite.json"), PICTURE: picture(story).replace(/\.png$/, ""), VITE_FROM_SHELL: "x", ...env } });
    let out = ""; c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { out += d; });
    return { c, done: new Promise((r) => c.on("close", (code) => r({ code, out }))) };
  };
  return { dir, app, own, tmp, git, put, settings, picture, start, run: (...a) => start(...a).done };
}
/** The colour at the top left of a PNG: nothing lies before it, so every way PNG has to pack a row leaves it as it is. */
function corner(png) {
  const data = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString("latin1", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  return [...zlib.inflateSync(Buffer.concat(data)).subarray(1, 4)];
}
const running = (dir) => { try { return execFileSync("pgrep", ["-f", dir], { encoding: "utf8" }).trim(); } catch { return ""; } };
function gone(w) { assert.deepEqual(fs.readdirSync(w.tmp), [], "the temporary folder is gone"); assert.equal(running(w.tmp), "", "the browser is gone"); }
/** An older picture lies there; the run is refused, says why, and leaves neither it nor anything else. */
async function refused(w, story, why, ...rest) {
  const png = w.picture(story);
  w.put(png, "older"); w.put(png.replace(/png$/, "json"), "older");
  const r = await w.run(story, ...rest);
  assert.equal(r.code, 1, `"${story}" was not refused: ${r.out}`); assert.match(r.out, /No picture/); assert.match(r.out, why);
  assert.deepEqual(fs.readdirSync(path.dirname(png)), [], "no picture is left");
  gone(w);
  return r.out;
}

test("a story is put together as Storybook does, and its helpers are refused in plain words", async () => {
  const { compose } = await import("../bin/tools/real-screen/story.mjs");
  const el = (type, props) => ({ type, props }), C = () => null;
  const file = { default: { component: C, args: { a: 1, b: 1 } }, A: { args: { b: 2 } }, B: { render: (args, { name }) => [name, args] }, Old: Object.assign((args) => args, { args: { c: 3 } }) };
  assert.deepEqual(compose(file, "A", el)(), { type: C, props: { a: 1, b: 2 } });
  assert.deepEqual(compose(file, "B", el)(), ["B", { a: 1, b: 1 }]);
  assert.deepEqual(compose(file, "Old", el)(), { a: 1, b: 1, c: 3 });
  assert.deepEqual(compose({ default: { render: (x) => x, args: { a: 1 } }, A: {} }, "A", el)(), { a: 1 });
  assert.throws(() => compose(file, "Nope", el), /no story "Nope".*A, B, Old/);
  assert.throws(() => compose({ default: {}, A: {} }, "A", el), /no component and no render/);
  assert.throws(() => compose({ A: {} }, "A", el), /default export/);
  for (const key of ["decorators", "play", "loaders", "beforeEach"]) {
    const value = key === "play" ? () => {} : [() => {}];
    assert.throws(() => compose({ default: { component: C, [key]: value }, A: {} }, "A", el), new RegExp(`file uses "${key}"`));
    assert.throws(() => compose({ default: { component: C }, A: { [key]: value } }, "A", el), new RegExp(`story uses "${key}"`));
  }
  assert.doesNotThrow(() => compose({ default: { component: C, decorators: [] }, A: {} }, "A", el));
});

test("a picture with its measurements, the app's commit and the language", { skip, timeout: 60000 }, async (t) => {
  const w = world(t), r = await w.run("good", ["--width", "320", "--height", "500", "--lang", "sv"]);
  assert.equal(r.code, 0, r.out);
  const png = w.picture("good", "320x500", "sv"), bytes = fs.readFileSync(png), json = JSON.parse(fs.readFileSync(png.replace(/png$/, "json"), "utf8"));
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [640, 1000], "twice the size, for sharp text");
  const [red, , blue] = corner(bytes);
  assert.equal(json.elements.find((e) => e.tag === "i").background, "rgb(200, 0, 0)", "the dot is red in sv and blue in en");
  assert.ok(red > 150 && blue < 100, `the picture shows the other language than its measurements: its dot is rgb(${corner(bytes)})`);
  const h1 = json.elements.find((e) => e.tag === "h1");
  assert.deepEqual({ ...h1, fontFamily: undefined }, { tag: "h1", text: "Hej", x: 20, y: 20, width: 280, height: 30, color: "rgb(10, 20, 30)", fontSize: "24px", fontWeight: "700", lineHeight: "30px", fontFamily: undefined });
  assert.ok(json.elements.some((e) => e.text === "50%"));
  assert.equal(json.elements.find((e) => e.text === "Find").color, "rgb(9, 9, 9)", "the colour you see is the placeholder's");
  assert.equal(json.elements.find((e) => e.text === "Faint").opacity, 0.25, "its own times its parent's; the h1 above has none");
  assert.equal(json.elements.filter((e) => e.tag === "img").length, 3, "a file of the app, one that the bundler made and a stand-in");
  assert.equal(json.commit, w.git("rev-parse", "HEAD")); assert.ok(r.out.includes(json.commit.slice(0, 10)));
  assert.match(r.out, /0 changed and 2 untracked files/);
  assert.match(r.out, /not the app's whole page/);
  assert.match(r.out, /1 of 4 texts differs from en/);
  gone(w);
  const v = JSON.parse(fs.readFileSync(path.join(w.dir, "vite.json"), "utf8"));
  for (const k of ["root", "envDir", "cacheDir", "outDir"]) assert.ok(v[k].startsWith(w.tmp + "/"), `${k} is temporary`);
  assert.deepEqual([v.configFile, v.envFile, v.copyPublicDir, v.vars, v.envDirHas], [false, false, false, [], []]);
  assert.match((await w.run("same", ["--lang", "sv"])).out, /no text differs from en/i);
  const icon = await w.run("favicon");
  assert.equal(icon.code, 0, icon.out); assert.match(icon.out, /favicon/);
});

test("the measurements are what the finished picture shows", { skip, timeout: 60000 }, async (t) => {
  const w = world(t), r = await w.run("moment");
  assert.equal(r.code, 0, r.out);
  const texts = JSON.parse(fs.readFileSync(w.picture("moment").replace(/png$/, "json"), "utf8")).elements.flatMap((e) => e.text ?? []), all = texts.join(", ");
  assert.ok(texts.includes("Settled"), `measured while the page still changed: ${all}`);
  assert.ok(!texts.includes("Hidden") && !texts.includes("Clear"), `text that can't be seen was measured: ${all}`);
  assert.ok(texts.includes("Typed") && !texts.includes("Find"), `a filled field was measured as its placeholder: ${all}`);
});

test("no picture, and the reason, when something is missing or wrong", { skip, timeout: 120000 }, async (t) => {
  const all = [
    ["api", /POST http:\/\/screen\.localhost\/api\/people/],
    ["dotfile", /GET http:\/\/screen\.localhost\/\.secret/],
    ["linkout", /GET http:\/\/screen\.localhost\/leak\.svg has no file/], // a link in the public folder to a file outside it
    ["error", /it broke/],
    ["caught", /a part of it broke/],
    ["empty", /empty/],
    ["blank", /one single colour/],
    ["slow", /still loading/],
    ["broken", /not-a-picture/],
    ["dialog", /sure\?/],
    ["popup", /localhost:3002\/x/],
    ["link", /opens a window: http:\/\/localhost:3002\/link/],
    ["form", /opens a window: http:\/\/localhost:3002\/form/],
    ["frame", /opens a window: http:\/\/localhost:3002\/frame/],
    ["prerender", /No picture\.\n- the page prepares another page: http:\/\/screen\.localhost\/next\s*$/], // and not that it opens a window
    ["prefetch", /the page prepares another page: http:\/\/screen\.localhost\/next/],
    ["helper", /storybook\/test/],
    ["env", /never opened/],
    ["envlink", /never opened/],
    ["envcase", /never opened/],
    ["touches", /changed while/],
  ];
  // Two at a time, each in a world of its own.
  await Promise.all([0, 1].map(async (half) => { const w = world(t); for (const [story, why] of all.filter((_, i) => i % 2 === half)) await refused(w, story, why); }));
});

test("settings and arguments that are wrong are named before anything starts", async (t) => {
  const w = world(t), bad = (text) => [[], w.settings(text)];
  await refused(w, "good", /"standins"/, ...bad('export default { app: APP, defaultLang: "en", standins: 1 };'));
  await refused(w, "good", /"app"/, ...bad('export default { app: "example-app", defaultLang: "en" };'));
  await refused(w, "good", /"defaultLang"/, ...bad("export default { app: APP };"));
  await refused(w, "good", /nope\.jsx/, ...bad('export default { app: APP, defaultLang: "en", wrapper: "./nope.jsx" };'));
  await refused(w, "good", /mine\.jsx/, ...bad('export default { app: APP, defaultLang: "en", wrappers: { "src/good.stories.js#A": "./mine.jsx" } };'));
  await refused(w, "missing", /missing\.stories\.js/);
  assert.match((await w.run("good", ["--width", "wide"])).out, /--width/);
  assert.match((await w.run("good", ["--lang", "not a language"])).out, /--lang/);
  const inside = path.join(w.app, "settings.mjs");
  fs.copyFileSync(w.settings(), inside);
  assert.match((await w.run("good", [], inside)).out, /outside the app/);
  assert.ok(!fs.existsSync(path.join(w.app, "pictures")));
  assert.match((await w.run("good", ["--help"])).out, /settings file is code/);
  assert.ok(!fs.existsSync(path.join(w.dir, "vite.json")), "nothing was built");
});

test("nothing the page tries reaches another address on this computer", { skip, timeout: 60000 }, async (t) => {
  const w = world(t), hits = new Set();
  let connections = 0; // a web socket's, say, can be opened and refused before it asks for anything
  const http1 = http.createServer((q, r) => { hits.add(q.url); r.setHeader("content-type", "text/html"); r.end(q.url === "/control" ? `<body><script type="module">${tries}</script>` : ""); });
  http1.on("connection", () => { connections++; });
  http1.on("upgrade", (q, s) => { hits.add(q.url); s.destroy(); });
  await new Promise((r) => http1.listen(0, "127.0.0.1", r));
  const udp = dgram.createSocket("udp4").on("message", () => hits.add("udp"));
  await new Promise((r) => udp.bind(0, "127.0.0.1", r));
  t.after(() => { http1.closeAllConnections(); http1.close(); udp.close(); });
  const at = `127.0.0.1:${http1.address().port}`;
  const tries = `const go = (f) => { try { Promise.resolve(f()).catch(() => {}); } catch {} }, u = "http://${at}";
    go(() => fetch(u + "/fetch")); go(() => { new Image().src = u + "/img"; }); go(() => new WebSocket("ws://${at}/ws")); go(() => new EventSource(u + "/events")); go(() => navigator.sendBeacon(u + "/beacon", "x"));
    go(() => { const f = document.createElement("iframe"); f.src = u + "/frame"; document.body.append(f); });
    go(() => new Worker(URL.createObjectURL(new Blob(['fetch("' + u + '/worker")'])))); go(() => navigator.serviceWorker.register("/sw.js")); go(() => open(u + "/popup"));
    go(async () => { const p = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }] }); p.createDataChannel("x"); await p.setLocalDescription(await p.createOffer()); });`;
  // The control: the same page in a Chrome without the rules does reach the listener, in all these ways.
  const free = spawn(CHROME, ["--headless=new", `--user-data-dir=${w.dir}/free`, "--no-first-run", "--use-mock-keychain", "--remote-debugging-port=0", "--disable-popup-blocking", `http://${at}/control`], { stdio: "ignore" });
  const ways = ["/fetch", "/img", "/ws", "/events", "/beacon", "/frame", "/worker", "/sw.js", "/popup", "udp"];
  for (let i = 0; i < 300 && !ways.every((way) => hits.has(way)); i++) await sleep(100);
  const over = new Promise((r) => free.on("exit", r)); free.kill("SIGKILL"); await over;
  for (const way of ways) assert.ok(hits.has(way), `the control reaches ${way}: ${[...hits]}`);
  assert.ok(connections > 0, "the control's connections are counted");
  hits.clear(); connections = 0;
  w.put(path.join(w.app, "src/tries.stories.js"), show("'<p>Text</p>'", tries + "\nawait new Promise((r) => setTimeout(r, 1500));"));
  const out = await refused(w, "tries", new RegExp(`GET http://${at}/fetch`));
  for (const way of [`ws://${at}/ws`, `POST http://${at}/beacon`, `${at}/popup`, "worker", at + "/'", "WebRTC"]) assert.ok(out.includes(way), `${way} is named: ${out}`);
  assert.deepEqual([...hits], []);
  assert.equal(connections, 0, "no connection was even opened");
});

test("Ctrl-C takes the browser and the temporary folder with it", { skip, timeout: 60000 }, async (t) => {
  const w = world(t), png = w.picture("hangs");
  w.put(png, "older");
  const { c, done } = w.start("hangs");
  for (let i = 0; i < 600 && c.exitCode === null && !running(w.tmp); i++) await sleep(50);
  await sleep(700); // it is busy with its profile now
  assert.ok(running(w.tmp), "the browser runs");
  c.kill("SIGINT");
  assert.equal((await done).code, 130);
  gone(w);
  assert.ok(!fs.existsSync(png));
});

// The bundler's stand-in sends these signals itself, at a known place, so no luck with the time is needed.
for (const [story, when] of [["helperdies", "that also ends the bundler's own helper, whose failure is seen first"], ["twice", "pressed again while the folder is being removed"]]) {
  test(`Ctrl-C ${when}: 130, no word about the story, nothing left`, { timeout: 60000 }, async (t) => {
    const w = world(t), r = await w.run(story);
    assert.deepEqual([r.code, r.out, fs.readdirSync(w.tmp)], [130, "", []]);
  });
}

test("a failure, a signal and an error nobody waits for end it the same way in any order", { timeout: 60000 }, async (t) => {
  // Four at a time, each in a world of its own.
  await Promise.all([0, 1, 2, 3].map(async (part) => { const w = world(t), config = w.settings(); for (const [i, [order, code, why]] of ORDERS.entries()) {
    if (i % 4 !== part) continue;
    const { c, done } = w.start(`order${i}`, [], config, { CHROME: "/usr/bin/false" }), late = setTimeout(() => c.kill("SIGKILL"), 25000); // null as its exit code: it hung
    const r = await done; clearTimeout(late);
    assert.deepEqual([order, r.code, r.out], [order, code, why ? `No picture.\n- ${why}\n` : ""]);
    gone(w); assert.ok(!fs.existsSync(path.join(w.dir, "vite.json.spawn")), `${order}: no browser is started`);
  } }));
});

test("an error that nobody caught leaves no temporary folder", { timeout: 60000 }, async (t) => {
  const w = world(t), r = await w.run(`order${ORDERS.findIndex(([order]) => order === "late")}`);
  assert.deepEqual([r.code, fs.readdirSync(w.tmp)], [1, []]);
});

test("the bundler writes nothing itself, so nothing comes back after the folder is removed", { timeout: 60000 }, async (t) => {
  const w = world(t), r = await w.run("writes");
  assert.deepEqual([r.code, r.out, fs.readdirSync(w.tmp)], [130, "", []]);
});

test("a built file whose name leads out of its folder is refused, not written", { timeout: 60000 }, async (t) => {
  const w = world(t); // no browser is needed: it is refused before one starts
  for (const story of ["outside", "beside"]) await refused(w, story, /outside\.txt.* leads out of its folder/, [], undefined, { CHROME: "/usr/bin/false" });
});

test("a second signal and more errors during the clean-up change nothing and start no other", { timeout: 60000 }, async (t) => {
  const w = world(t), r = await w.run("again");
  assert.deepEqual([r.code, r.out, fs.readdirSync(w.tmp)], [143, "folder\nfolder\n", []], "one clean-up, and one last look before the exit");
});

test("a browser that can't be ended doesn't hold up the exit", { timeout: 60000 }, async (t) => {
  const w = world(t), chrome = path.join(w.dir, "chrome"), pid = path.join(w.dir, "chrome-pid");
  w.put(chrome, `#!/bin/sh\necho $$ > "${pid}"\nexec sleep 50\n`); fs.chmodSync(chrome, 0o755); // never answers
  t.after(() => { try { process.kill(+fs.readFileSync(pid, "utf8")); } catch { /* it had not come that far */ } });
  const { c, done } = w.start("undead", [], w.settings(), { CHROME: chrome }), late = setTimeout(() => c.kill("SIGKILL"), 30000);
  const r = await done; clearTimeout(late);
  assert.ok(fs.existsSync(path.join(w.dir, "vite.json.spawn")), "the browser was started");
  assert.deepEqual([r.code, r.out, fs.readdirSync(w.tmp)], [130, "", []]);
});

test("a signal while the settings are read: nothing is built", { timeout: 60000 }, async (t) => {
  // The settings go on when the command has heard of the signal, and note every temporary folder that is made after it.
  const w = world(t), made = path.join(w.dir, "made"), config = w.settings(`import fs from "node:fs"; const mk = fs.mkdtempSync; fs.mkdtempSync = (...a) => { fs.writeFileSync(${JSON.stringify(made)}, ""); return mk(...a); };
    await new Promise((r) => { const alive = setInterval(() => {}, 1000); process.once("SIGINT", () => { clearInterval(alive); r(); }); process.kill(process.pid, "SIGINT"); });\n${SETTINGS}`);
  const r = await w.start("same", [], config, { CHROME: "/usr/bin/false" }).done;
  assert.deepEqual([r.code, r.out, fs.existsSync(made), fs.readdirSync(w.tmp)], [130, "", false, []]);
});

for (const browser of [undefined, "browser"]) {
  test(`a run that is stopped or fails leaves another run's picture alone${browser ? ", also after it has made its own" : ""}`, { skip: browser && skip, timeout: 60000 }, async (t) => {
    const w = world(t);
    for (const [i, [order, code, needs]] of OTHERS.entries()) {
      if (needs !== browser) continue;
      const png = w.picture(`other${i}`), json = png.replace(/png$/, "json");
      w.put(png, "older"); w.put(json, "older");
      const r = await w.run(`other${i}`), dir = path.dirname(png), read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "gone");
      assert.deepEqual([order, r.code, read(png), read(json), fs.readdirSync(dir).length], [order, code, "another run's", "another run's", 2]);
      for (const f of [png, json]) fs.rmSync(f);
      gone(w);
    }
  });
}

test("a finished picture takes its place whole, or not at all", { skip, timeout: 60000 }, async (t) => {
  const w = world(t), ok = await w.run("takesover"), png = w.picture("takesover"), dir = path.dirname(png);
  assert.equal(ok.code, 0, ok.out); assert.equal(fs.readFileSync(png).toString("latin1", 1, 4), "PNG"); assert.equal(JSON.parse(fs.readFileSync(png.replace(/png$/, "json"), "utf8")).story, "src/takesover.stories.js#A");
  assert.equal(fs.readdirSync(dir).length, 2, "and no file of its own is left beside it");
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
  const r = await w.run("blocked");
  assert.equal(r.code, 1, r.out); assert.match(r.out, /^No picture\.\n- /); assert.doesNotMatch(r.out, /Picture:/);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(w.picture("blocked"))], "only what was in the way");
  gone(w);
});

test("an error during the clean-up takes the finished picture back", { skip, timeout: 60000 }, async (t) => {
  const w = world(t);
  assert.match(await refused(w, "lateclean", /callback is not a function/), /^No picture/);
  const r = await w.run("lateclean2");
  assert.deepEqual([r.code, r.out, fs.readdirSync(path.join(w.own, "pictures"))], [130, "", []]);
  gone(w);
});

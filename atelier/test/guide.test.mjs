import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FILE_RE, Registry } from "../server/canvas.mjs";
import { writeReference } from "../server/reference.mjs";
import { NATIVE, board, browser, noChrome, until } from "./newpill/shell.mjs";

const REPO = path.join(import.meta.dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), "utf8");
const SKILL = read("atelier", "skill", "atelier", "SKILL.md");
const tmp = (t) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-guide-")));
  t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })); // a server may still write there
  return d;
};

const AGENTS = ["claude", "codex", "opencode"];
/** atelier-register on made-up folders only: {d, run(action) → its JSON, skill(agent) → that skill folder, copies(agent) → the kept texts}. */
function register(t) {
  const d = tmp(t);
  const dirs = { home: "data", "claude-dir": "claude", "codex-home": "codex", "opencode-dir": "opencode", "gemini-dir": "gemini" };
  const run = (action) => JSON.parse(execFileSync(process.execPath, [path.join(REPO, "atelier", "bin", "atelier-register.mjs"), action, "--no-ollama", "--json",
    ...Object.entries(dirs).flatMap(([k, v]) => [`--${k}`, path.join(d, v)])], { env: { ...process.env, HOME: d }, encoding: "utf8" }));
  const skill = (a) => path.join(d, a, "skills", "atelier"), kept = path.join(d, "data", "register");
  const copies = (a) => fs.readdirSync(kept).filter((n) => n.startsWith(`${a}-SKILL.md.bak-atelier-`)).sort().map((n) => fs.readFileSync(path.join(kept, n), "utf8"));
  return { d, run, skill, copies };
}

test("atelier-register brings the skill byte for byte; the person's own texts outlive install and uninstall", (t) => {
  const { run, skill, copies } = register(t);
  run("install");
  run("install"); // nothing changed: no copy
  for (const a of AGENTS) {
    assert.equal(fs.readFileSync(path.join(skill(a), "SKILL.md"), "utf8"), SKILL);
    assert.deepEqual(copies(a), []);
    fs.appendFileSync(path.join(skill(a), "SKILL.md"), "first change\n");
  }
  run("install");
  for (const a of AGENTS) {
    assert.equal(fs.readFileSync(path.join(skill(a), "SKILL.md"), "utf8"), SKILL);
    assert.deepEqual(copies(a), [`${SKILL}first change\n`]);
    fs.appendFileSync(path.join(skill(a), "SKILL.md"), "second change\n");
    fs.writeFileSync(path.join(skill(a), "notes.md"), "the person's own file\n");
  }
  run("uninstall");
  for (const a of AGENTS) {
    assert.deepEqual(copies(a), [`${SKILL}first change\n`, `${SKILL}second change\n`]);
    assert.deepEqual(fs.readdirSync(skill(a)), ["notes.md"]);
  }
  run("install"); // the folder that was left with only their file takes the skill again
  for (const a of AGENTS) assert.equal(fs.readFileSync(path.join(skill(a), "SKILL.md"), "utf8"), SKILL);
});

// An upgrade finds the older version's text in place. Its checksum is saved, and only a text that differs from it is the person's.
test("atelier-register copies no skill text that it wrote itself at an upgrade, and copies when no checksum was saved", (t) => {
  const { d, run, skill, copies } = register(t), stateFile = path.join(d, "data", "register", "state.json");
  const older = "the skill of an older version\n";
  /** As an older install left it: that text in place and, unless saved is false, its checksum. */
  const asOlder = (saved) => {
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    for (const a of AGENTS) {
      fs.writeFileSync(path.join(skill(a), "SKILL.md"), older);
      if (saved) state.skills[skill(a)] = createHash("sha256").update(older).digest("hex");
      else delete state.skills[skill(a)];
    }
    fs.writeFileSync(stateFile, JSON.stringify(state));
  };
  run("install");
  asOlder(true);
  run("install");
  for (const a of AGENTS) {
    assert.equal(fs.readFileSync(path.join(skill(a), "SKILL.md"), "utf8"), SKILL);
    assert.deepEqual(copies(a), [], a);
  }
  asOlder(false);
  run("install");
  for (const a of AGENTS) assert.deepEqual(copies(a), [older], a);
});

test("atelier-register uninstall copies nothing when nothing changed, and keeps the folder when it cannot copy", (t) => {
  const { run, skill, copies } = register(t);
  run("install");
  run("uninstall");
  for (const a of AGENTS) {
    assert.equal(fs.existsSync(skill(a)), false);
    assert.deepEqual(copies(a), []);
  }
  run("install");
  const file = path.join(skill("claude"), "SKILL.md");
  fs.chmodSync(file, 0); // a text that cannot be read cannot be copied
  const out = run("uninstall");
  assert.match(out.claude.skill, /^left: no copy/);
  fs.chmodSync(file, 0o600);
  assert.equal(fs.readFileSync(file, "utf8"), SKILL);
});

// The four commands: the files that hold each one's flags and words.
const APP = "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/";
const COMMANDS = {
  "Canvas check": { path: "atelier/bin/tools/check.mjs", files: ["atelier/bin/tools/check.mjs"] },
  "Real screen": { path: "atelier/bin/tools/real-screen.mjs", files: ["atelier/bin/tools/real-screen.mjs", "atelier/bin/tools/real-screen/settings.mjs", "atelier/bin/tools/real-screen/load.mjs", "atelier/bin/tools/real-screen/capture.mjs"] },
  "Panel width": { path: "bin/herdr-panel", source: "panel/bin/herdr-panel.mjs", files: ["panel/bin/herdr-panel.mjs", "panel/mods/panel-header/main.js", "panel/lib/width.js"] },
  "Move the view": { files: ["atelier/bin/tools/go.mjs", "atelier/server/go.mjs", "atelier/shell/moves.js", "atelier/shell/main.js", "panel/lib/owners.js"] },
};
function block(name) {
  const m = new RegExp(`^### ${name}\\n([\\s\\S]*?)(?=^##|(?![\\s\\S]))`, "m").exec(SKILL);
  assert.ok(m, `the skill has no "### ${name}"`);
  return m[1];
}

for (const [name, c] of Object.entries(COMMANDS)) {
  test(`${name}: the path, the flags and the quoted words in the skill are in the code`, () => {
    const text = block(name), code = c.files.map((f) => read(f)).join("\n");
    if (c.path) {
      assert.ok(text.includes(`"${APP}${c.path}"`), "typed with the app home");
      assert.ok(fs.existsSync(path.join(REPO, c.source ?? c.path)));
    }
    for (const [flag] of text.matchAll(/--[a-z][a-z-]*/g)) assert.ok(code.includes(flag) || code.includes(`${flag.slice(2)}:`), `${flag} is not in the code`);
    const quoted = [...text.replaceAll(`"${APP}${c.path}"`, "").matchAll(/"([^"\n]+)"/g)].map((m) => m[1]);
    assert.ok(quoted.length, "quotes at least one refusal");
    for (const q of quoted) assert.ok(code.includes(q), `nothing says "${q}"`);
  });
}

test("Move the view says about a move that waited what the tool says: later, or in a message", () => {
  const tool = "try again later, or say it in a message";
  assert.ok(read("atelier", "server", "go.mjs").includes(tool), "what the tool says");
  const bullets = block("Move the view").split(/^\s*- /m).map((b) => b.replace(/\s+/g, " "));
  const [waited, ...more] = bullets.filter((b) => b.includes('"waited 10 seconds"'));
  assert.deepEqual(more, []);
  assert.ok(waited?.toLowerCase().includes(tool), waited);
  assert.doesNotMatch(waited, /Don't retry/);
});

test("the words after size and the targets of atelier_go exist", () => {
  const panel = read("panel/bin/herdr-panel.mjs"), go = read("atelier/bin/tools/go.mjs");
  for (const [, w] of block("Panel width").matchAll(/`size ([a-z]+)`/g)) assert.match(panel, new RegExp(`[|(]${w}[|)]`), w);
  const targets = /Give one of ([^;]+);/.exec(block("Move the view"))[1].match(/`([a-z]+)`/g).map((w) => w.slice(1, -1));
  assert.ok(targets.length >= 7);
  for (const w of targets) assert.match(go, new RegExp(`\\b${w}: \\{`), w);
  assert.match(read("atelier/install-helpers.sh"), /put "\$here\/bin\/tools" "\$lib\/bin\/tools"/);
});

/** The reference pages as a new canvas gets them: {name} → its text. */
function referencePages(t) {
  const d = tmp(t), dir = path.join(d, "canvas");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ boards: {} }));
  const registry = new Registry(path.join(d, "data"));
  t.after(() => registry.close()); // it watches the canvas folder
  const pages = writeReference(registry.add(dir));
  return (name) => fs.readFileSync(pages.find((f) => f.endsWith(name)), "utf8");
}

test("the skill and the reference pages say main flow first", (t) => {
  const design = referencePages(t)("design.md");

  for (const text of [SKILL, design]) {
    assert.match(text, /one main flow/i);
    assert.match(text, /after the\s+person's\s+yes/);
    for (const exception of [/asked for all of it/i, /board\s+that\s+exists|existing\s+board/i, /nobody (is )?there to say yes/i]) assert.match(text, exception);
  }
  assert.equal(design.match(/^## \d+\. /gm).length, 14, "no check went away");
  assert.doesNotMatch(design, /each state has a board or a Tweak\.$/m);
  assert.doesNotMatch(design, /no state is missing and/);
  for (const n of [8, 9]) assert.match(design, new RegExp(`^## ${n}\\. .*\\n\\*\\*Once drawn\\.\\*\\*`, "m"));
});

test("a shared part is not offered while its box stays empty live, and a changed board is looked at live", (t) => {
  const format = referencePages(t)("format.md");
  assert.match(format, /Don't use `<dc-import>` for now/);
  assert.match(format, /stays an empty box in the live panel/);
  assert.match(format, /never write `<Card\/>`/);
  const check = SKILL.slice(SKILL.indexOf("## 4. Check it"), SKILL.indexOf("## 5. "));
  assert.match(check, /runner: "live"/);
  assert.match(check, /not checked live/);
});

test("the format page asks for no Play flag and says which file names a board may have", (t) => {
  const format = referencePages(t)("format.md");
  assert.match(format, /Every board has a Play button/);
  assert.match(format, /`is_interactive` may stand in a canvas from Claude Design: leave it/);
  assert.doesNotMatch(format, /it gets a Play button/);
  assert.match(format, /No spaces and no å, ä or ö/);
  const [, good] = /for example\s+`([^`]+\.dc\.html)`/.exec(format) ?? [];
  assert.match(good ?? "", FILE_RE, "the page's example");
  assert.doesNotMatch("Book service.dc.html", FILE_RE);
  assert.match(format, /The title may have them/);
});

// ---------- install-helpers.sh stops an old server (#718). Every server here is one the test started in a made-up home.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const portFile = (app) => path.join(app, "data", "atelier", "run", "atelierd.json");
const portOf = (app) => { try { return JSON.parse(fs.readFileSync(portFile(app), "utf8")); } catch { return null; } };
function filePort(app, pf) {
  fs.mkdirSync(path.dirname(portFile(app)), { recursive: true });
  fs.writeFileSync(portFile(app), JSON.stringify(pf));
}
/** The whole installer, with a stand-in for xcrun so that the native helper is not built. Async: it must not hold this process, which reaps the servers. */
async function install(t, app) {
  const stub = tmp(t);
  fs.writeFileSync(path.join(stub, "xcrun"), '#!/bin/sh\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && : > "$2"; shift; done\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${stub}:${path.dirname(process.execPath)}:/usr/bin:/bin` };
  delete env.ATELIER_RUNTIME;
  const { stdout } = await promisify(execFile)("/bin/sh", [path.join(REPO, "atelier", "install-helpers.sh"), app], { env, timeout: 60000 });
  return lines(stdout);
}
const lines = (out) => out.split("\n").filter((l) => /Atelier server/.test(l));
/** Only the installer's last part, the script that stops: the whole installer would copy everything again, and the load
 *  from that makes pause.test's 500 ms answers come too late. */
function stop(app, env = {}) {
  const script = /<<'JS' \|\| true\n([\s\S]*?)\nJS\n$/.exec(read("atelier", "install-helpers.sh"))[1];
  return new Promise((ok, no) => {
    const child = execFile(process.execPath, ["-", app], { timeout: 60000, env: { ...process.env, ...env } }, (e, out) => (e ? no(e) : ok(lines(out))));
    child.stdin.end(script);
  });
}
/** A process of the test's own. It is killed when the test ends. */
function own(t, script, env = {}, stdio = "ignore") {
  const child = spawn(process.execPath, script, { stdio, env: { ...process.env, ...env } });
  // SIGTERM first: a killed atelierd leaves its thumbnail Chrome running.
  t.after(async () => {
    child.kill("SIGTERM");
    for (let i = 0; i < 100 && child.exitCode === null && child.signalCode === null; i++) await new Promise((r) => setTimeout(r, 30));
    child.kill("SIGKILL");
  });
  return child;
}
const serverOf = (app) => path.join(app, "atelier", "server", "atelierd.mjs");
/** The parts of an install that a server runs from. Without them the stop has nothing to hold a process against. */
function installed(app) {
  for (const p of ["server", "shell", "bin/tools"]) fs.cpSync(path.join(REPO, "atelier", p), path.join(app, "atelier", p), { recursive: true });
  return app;
}
async function atelierd(t, app, script = serverOf(app)) {
  const child = own(t, [script], { ATELIER_HOME: path.join(app, "data", "atelier"), ATELIER_IDLE_MS: "600000" });
  return until(async () => { const pf = portOf(app); return pf?.pid === child.pid && (await fetch(`${pf.ui}/__atelier/ping`)).ok && pf; }, "atelierd is up");
}
/** A server that is not atelierd's own code. accepts(authorization) says whether a request gets a 200. */
async function fake(t, accepts, ping = { app: "atelierd" }) {
  const server = http.createServer((req, res) => {
    const ok = req.url === "/__atelier/ping" || accepts(req.headers.authorization);
    res.writeHead(ok ? 200 : 401).end(JSON.stringify(ping));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
/** A process that does nothing but `more`. Its pid comes once it has said that `more` ran: a signal sent before that would
 *  end a process that has not set its handler yet. */
async function sleeper(t, more = "") {
  const child = own(t, ["-e", `${more} process.stdout.write("ready"); setInterval(() => {}, 1000);`], {}, ["ignore", "pipe", "ignore"]);
  await once(child.stdout, "data");
  return child.pid;
}

test("install stops this home's server and says so; with none running it says nothing", async (t) => {
  const app = tmp(t);
  assert.deepEqual(await stop(app), []);
  const { pid } = await atelierd(t, installed(app));
  assert.deepEqual(await install(t, app), ["Stopped the old Atelier server: open canvases load again."]);
  await until(() => !alive(pid), "the server is gone");
  assert.equal(portOf(app), null);
  filePort(app, { ui: "http://127.0.0.1:9", token: "a".repeat(64), pid }); // left behind by a killed server
  assert.deepEqual(await stop(app), []);
});

test("install leaves alone what does not show that it is this home's server", async (t) => {
  const token = "a".repeat(64), theirs = await atelierd(t, installed(tmp(t)));
  const cases = {
    "another home's server": { ...theirs, token },
    "a program that takes any token": { ui: await fake(t, () => true), token, pid: await sleeper(t) },
    "another program that answers": { ui: await fake(t, (a) => a === `Bearer ${token}`, { app: "else" }), token, pid: await sleeper(t) },
    "a stale file whose process number is in use": { ui: "http://127.0.0.1:9", token, pid: await sleeper(t) },
    "a file that can't be read": {},
  };
  for (const [what, pf] of Object.entries(cases)) {
    const app = installed(tmp(t));
    filePort(app, pf);
    const said = await stop(app);
    assert.equal(said.length, 1, what);
    assert.match(said[0], /Nothing was stopped\. .*close every canvas/, what);
    if (pf.pid) assert.ok(alive(pf.pid), what);
  }
});

// The port file says which process to signal, and a file can be copied, linked or out of date. In each case the process
// it names has another home's script, or none, and has to stay.
const WRONG = {
  "a port file copied from another home": (t, mine, theirs) => fs.cpSync(portFile(theirs), portFile(mine)),
  "a link to another home's port file": (t, mine, theirs) => fs.symlinkSync(portFile(theirs), portFile(mine)),
  "a home copied while its server runs": (t, mine, theirs) => fs.cpSync(theirs, mine, { recursive: true, force: true }),
  "this home's server with another process's number": async (t, mine) => {
    const real = await atelierd(t, mine);
    filePort(mine, { ...real, pid: await sleeper(t) });
  },
  "a program that only reads this home's server script": async (t, mine) => {
    const real = await atelierd(t, mine), tail = spawn("/usr/bin/tail", ["-f", serverOf(mine)], { stdio: "ignore" });
    t.after(() => tail.kill("SIGKILL"));
    filePort(mine, { ...real, pid: tail.pid });
  },
};
for (const [what, make] of Object.entries(WRONG)) {
  test(`install signals nothing for ${what}`, async (t) => {
    const theirs = installed(tmp(t)), mine = installed(tmp(t)), running = await atelierd(t, theirs);
    fs.mkdirSync(path.dirname(portFile(mine)), { recursive: true });
    await make(t, mine, theirs);
    const named = portOf(mine).pid, said = await stop(mine);
    assert.equal(said.length, 1, said.join("\n"));
    assert.match(said[0], /Nothing was stopped\./);
    assert.ok(alive(named), "the named process");
    assert.ok(alive(running.pid), "the other home's server");
  });
}

/** This home's server, started from the script under `from` and asked to stop through `through`, two names of one home. */
async function stopsOwn(t, from, through) {
  const { pid } = await atelierd(t, from, serverOf(from));
  assert.deepEqual(await stop(through, { LC_ALL: "C" }), ["Stopped the old Atelier server: open canvases load again."]);
  await until(() => !alive(pid), "the server is gone");
}
const linked = (t, app) => { const l = path.join(tmp(t), "link"); fs.symlinkSync(app, l); return l; };
test("install stops its own server that was started through a link", async (t) => {
  const app = installed(tmp(t));
  await stopsOwn(t, linked(t, app), app);
});
test("install through a link stops its own server", async (t) => {
  const app = installed(tmp(t));
  await stopsOwn(t, app, linked(t, app));
});
test("install stops its own server in a home with spaces and å ä ö in its path", async (t) => {
  const app = installed(path.join(tmp(t), "my own hem åäö"));
  await stopsOwn(t, app, app);
});

test("install goes on when the server does not end", async (t) => {
  const app = tmp(t), token = "a".repeat(64);
  // A stand-in at this home's server script that does not end.
  fs.mkdirSync(path.dirname(serverOf(app)), { recursive: true });
  fs.writeFileSync(serverOf(app), 'process.on("SIGTERM", () => {}); process.stdout.write("ready"); setInterval(() => {}, 1000);');
  const child = own(t, [serverOf(app)], {}, ["ignore", "pipe", "ignore"]), pid = child.pid;
  await once(child.stdout, "data");
  filePort(app, { ui: await fake(t, (a) => a === `Bearer ${token}`), token, pid });
  const [said, ...more] = await stop(app);
  assert.match(said, new RegExp(`\\(process ${pid}\\) did not end within 5 seconds`));
  assert.deepEqual(more, []);
  assert.ok(alive(pid), "never forced");
});

// The open page as the mod treats it after a restart: a new document with the new token. The server before the install is
// this code too, so this shows that the installed server and view take over, not what an older version does.
test("after the stop, an open canvas loads in the installed server, where the view moves and is pictured", { skip: noChrome, timeout: 120000 }, async (t) => {
  const app = tmp(t), dir = path.join(tmp(t), "canvas");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ boards: { "Main.dc.html": { x: 0, y: 0, w: 390, h: 844 }, "Far.dc.html": { x: 2600, y: 0, w: 390, h: 844 } } }));
  for (const f of ["Main.dc.html", "Far.dc.html"]) fs.writeFileSync(path.join(dir, f), board());
  const post = async (d, p, body) => { const r = await fetch(d.ui + p, { method: "POST", headers: { authorization: `Bearer ${d.token}`, "content-type": "application/json", "x-atelier-agent": "ann" }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const chrome = await browser(t);
  const before = await atelierd(t, installed(app)), { id } = await post(before, "/__atelier/open", { path: dir });
  const view = await chrome.open({ d: before, id }, { before: NATIVE });

  assert.deepEqual(await install(t, app), ["Stopped the old Atelier server: open canvases load again."]);
  const after = await atelierd(t, app);
  await post(after, "/__atelier/open", { path: dir });
  await view.p("Page.navigate", { url: `${after.ui}/__shell/index.html?load=2#canvas=${id}` }); // ?load as the mod: the port can be the same
  await until(() => view.ev(`!!window.__atelierInit && __atelierInit(${JSON.stringify(after.token)})`), "the shell loads");
  await until(() => view.ev(`document.body.dataset.state === "ready" && !!document.querySelector(".board.live")`), "a board is live", 12000);
  const moved = await post(after, "/__agent/go", { canvas: id, board: "Far.dc.html" });
  assert.equal(moved.moved, true, JSON.stringify(moved));
  await post(after, "/__agent/shot", { canvas: id, view: true, fit: true });
  assert.equal(await view.ev("__shots.length"), 1, "the view was asked for a picture");
});

// Without the flag, a Chrome with a made-up home brings up a keychain window in front of the person. Read from the
// sources, so that no Chrome is started to find out.
test("every place in atelier/ that starts Chrome has --use-mock-keychain", () => {
  const dir = path.join(REPO, "atelier"), starts = [];
  for (const f of fs.readdirSync(dir, { recursive: true }).filter((f) => /\.(m?js|sh)$/.test(f) && !f.includes("node_modules"))) {
    const re = /(?:spawn\(CHROME,|"\$\{CHROME\}")[^;]*;?/g, text = read("atelier", f);
    for (const [start] of text.matchAll(re)) starts.push({ f, start });
    // A start spelled another way would be missed above: its flags may not stand anywhere else.
    assert.doesNotMatch(text.replace(re, ""), new RegExp("--(headless=|remote-debugging-(port|pipe))".replace("=", "=new")), `${f} starts Chrome in a way this test does not read`);
  }
  assert.ok(starts.some(({ f }) => f === path.join("server", "thumbs.mjs")) && starts.length >= 6, `found ${starts.length}`);
  assert.deepEqual(starts.filter(({ start }) => !start.includes("--use-mock-keychain")).map(({ f }) => f), []);
});

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Registry } from "../server/canvas.mjs";
import { writeReference } from "../server/reference.mjs";

const REPO = path.join(import.meta.dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), "utf8");
const SKILL = read("atelier", "skill", "atelier", "SKILL.md");
const tmp = (t) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "atelier-guide-")));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

test("atelier-register brings the skill byte for byte and keeps a copy of a changed one", (t) => {
  const d = tmp(t);
  const dirs = { home: "data", "claude-dir": "claude", "codex-home": "codex", "opencode-dir": "opencode", "gemini-dir": "gemini" };
  const run = (action) => execFileSync(process.execPath, [path.join(REPO, "atelier", "bin", "atelier-register.mjs"), action, "--no-ollama",
    ...Object.entries(dirs).flatMap(([k, v]) => [`--${k}`, path.join(d, v)])], { env: { ...process.env, HOME: d }, encoding: "utf8" });
  const folders = ["claude", "codex", "opencode"].map((a) => path.join(d, a, "skills", "atelier"));
  const copies = (f) => fs.readdirSync(f).filter((n) => n.startsWith("SKILL.md.bak-atelier-")).map((n) => fs.readFileSync(path.join(f, n), "utf8"));

  run("install");
  run("install"); // nothing changed: no copy
  for (const f of folders) {
    assert.equal(fs.readFileSync(path.join(f, "SKILL.md"), "utf8"), SKILL);
    assert.deepEqual(copies(f), []);
    fs.appendFileSync(path.join(f, "SKILL.md"), "my own line\n");
  }
  run("install");
  for (const f of folders) {
    assert.equal(fs.readFileSync(path.join(f, "SKILL.md"), "utf8"), SKILL);
    assert.deepEqual(copies(f), [`${SKILL}my own line\n`]);
  }
  run("uninstall");
  for (const f of folders) assert.equal(fs.existsSync(f), false);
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

test("the words after size and the targets of atelier_go exist", () => {
  const panel = read("panel/bin/herdr-panel.mjs"), go = read("atelier/bin/tools/go.mjs");
  for (const [, w] of block("Panel width").matchAll(/`size ([a-z]+)`/g)) assert.match(panel, new RegExp(`[|(]${w}[|)]`), w);
  const targets = /Give one of ([^;]+);/.exec(block("Move the view"))[1].match(/`([a-z]+)`/g).map((w) => w.slice(1, -1));
  assert.ok(targets.length >= 7);
  for (const w of targets) assert.match(go, new RegExp(`\\b${w}: \\{`), w);
  assert.match(read("atelier/install-helpers.sh"), /put "\$here\/bin\/tools" "\$lib\/bin\/tools"/);
});

test("the skill and the reference pages say main flow first", (t) => {
  const d = tmp(t), dir = path.join(d, "canvas");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ boards: {} }));
  const registry = new Registry(path.join(d, "data"));
  t.after(() => registry.close()); // it watches the canvas folder
  const pages = writeReference(registry.add(dir));
  const design = fs.readFileSync(pages.find((f) => f.endsWith("design.md")), "utf8");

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

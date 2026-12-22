// install.sh panel in a temp HOME: the CLI and its libs land where the CLI and the MCP gates look, and agy gets the skill link.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const REPO = path.resolve(import.meta.dirname, "..", "..");

test("install.sh panel: libs beside the CLI, and the herdr-panel skill linked for Claude, Codex and Antigravity (agy is one folder deeper)", () => {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "panel-install-"))); // the CLI compares argv[1] with its real path
  const app = path.join(h, ".config", "herdr-app");
  for (const d of [".claude/skills", ".codex/skills", ".gemini/config/skills", ".config/herdr-app/layouts", ".config/herdr-app/mods"]) fs.mkdirSync(path.join(h, d), { recursive: true });
  const r = spawnSync("sh", [path.join(REPO, "install.sh"), "panel", "--home", app, "--no-connect"], { env: { ...process.env, HOME: h, HERDR_APP_HOME: app }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const f of ["owners.js", "guard.mjs", "shot.mjs", "shot-draw.jxa"]) assert.ok(fs.existsSync(path.join(app, "lib", f)), f);
  for (const d of [".claude/skills", ".codex/skills", ".gemini/config/skills"]) {
    const link = path.join(h, d, "herdr-panel");
    assert.ok(fs.lstatSync(link).isSymbolicLink(), d);
    assert.ok(fs.existsSync(path.join(link, "SKILL.md")), `${d} link resolves to the skill`);
  }
  // the installed CLI runs from there (imports ../lib)
  const cli = spawnSync(path.join(app, "bin", "herdr-panel"), ["--help"], { env: { ...process.env, HOME: h }, encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /take <panel/);
});

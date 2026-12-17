import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../..");
const INSTALL_SH = path.join(REPO, "install.sh");

function withTemp(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-install-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runInstall(args, env) {
  return spawnSync("sh", [INSTALL_SH, ...args], {
    cwd: REPO,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
}

test("install.sh handoff --home --no-connect installs mod, executable bins, and templates without touching real HOME", () => {
  withTemp((tmp) => {
    const fakeHome = path.join(tmp, "user-home");
    const appHome = path.join(tmp, "herdr-app");
    const coreDir = path.join(tmp, "herdr-core");
    mkdirSync(fakeHome, { recursive: true });
    writeFileSync(path.join(fakeHome, ".claude.json"), '{"mcpServers":{"keep":{"command":"x"}}}\n');

    const r1 = runInstall(["handoff", "--home", appHome, "--no-connect"], {
      HOME: fakeHome,
      HERDR_CORE_CONFIG: coreDir,
    });
    assert.equal(r1.status, 0, `install failed: ${r1.stderr}\n${r1.stdout}`);
    assert.match(r1.stdout, /setup-agents\.mjs"? install --app-home/);

    // Mod files installed
    assert.equal(
      readFileSync(path.join(appHome, "mods/handoff/mod.json"), "utf8"),
      readFileSync(path.join(REPO, "handoff/mod/mod.json"), "utf8"),
    );
    assert.equal(
      readFileSync(path.join(appHome, "mods/handoff/main.js"), "utf8"),
      readFileSync(path.join(REPO, "handoff/mod/main.js"), "utf8"),
    );

    // Executable bins installed & wrapper executes cleanly
    for (const f of ["herdr-handoff", "herdr-handoff.mjs", "setup-agents.mjs", "agy-preinvocation-hook.mjs"]) {
      const p = path.join(appHome, "bin", f);
      assert.ok(existsSync(p), `missing ${p}`);
      assert.ok((statSync(p).mode & 0o111) !== 0, `expected ${p} to be executable`);
    }
    const helpOut = execFileSync(path.join(appHome, "bin/herdr-handoff"), ["--help"], {
      encoding: "utf8",
      env: { ...process.env, HOME: fakeHome },
    });
    assert.match(helpOut, /Usage:/);

    // Templates installed
    const tplDir = path.join(coreDir, "templates");
    for (const f of ["codex-coworker.md", "agy-coworker.md", "claude-coworker.md"]) {
      assert.equal(
        readFileSync(path.join(tplDir, f), "utf8"),
        readFileSync(path.join(REPO, "handoff/templates", f), "utf8"),
      );
    }

    // Canary real-home file untouched
    assert.equal(readFileSync(path.join(fakeHome, ".claude.json"), "utf8"), '{"mcpServers":{"keep":{"command":"x"}}}\n');
    assert.equal(existsSync(path.join(fakeHome, ".codex")), false);
    assert.equal(existsSync(path.join(fakeHome, ".gemini")), false);

    // Rerun with --no-connect BEFORE <mod>: idempotent, zero duplicates
    const r2 = runInstall(["--no-connect", "handoff", "--home", appHome], {
      HOME: fakeHome,
      HERDR_CORE_CONFIG: coreDir,
    });
    assert.equal(r2.status, 0, `rerun failed: ${r2.stderr}\n${r2.stdout}`);
    assert.deepEqual(readdirSync(tplDir).sort(), ["agy-coworker.md", "claude-coworker.md", "codex-coworker.md"]);
    assert.deepEqual(
      readdirSync(path.join(appHome, "bin")).sort(),
      ["agy-preinvocation-hook.mjs", "herdr-handoff", "herdr-handoff.mjs", "herdr-panel", "herdr-panel.mjs", "setup-agents.mjs"],
    );
  });
});

test("install.sh handoff preserves customized templates and skips setup-agents on non-TTY without flags", () => {
  withTemp((tmp) => {
    const fakeHome = path.join(tmp, "user-home");
    const appHome = path.join(tmp, "herdr-app");
    const coreDir = path.join(tmp, "herdr-core");
    const tplDir = path.join(coreDir, "templates");
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(tplDir, { recursive: true });
    writeFileSync(path.join(fakeHome, ".claude.json"), '{"mcpServers":{}}\n');
    writeFileSync(path.join(tplDir, "codex-coworker.md"), "# custom codex template\n");

    const r = runInstall(["handoff", "--home", appHome], {
      HOME: fakeHome,
      HERDR_CORE_CONFIG: coreDir,
    });
    assert.equal(r.status, 0, `install failed: ${r.stderr}\n${r.stdout}`);
    assert.match(r.stdout, /Kept customized template:.*codex-coworker\.md/);
    assert.equal(readFileSync(path.join(tplDir, "codex-coworker.md"), "utf8"), "# custom codex template\n");
    assert.ok(existsSync(path.join(tplDir, "agy-coworker.md")));
    assert.ok(existsSync(path.join(tplDir, "claude-coworker.md")));
    assert.equal(readFileSync(path.join(fakeHome, ".claude.json"), "utf8"), '{"mcpServers":{}}\n');
    assert.match(r.stdout, /Skipped agent MCP\/hooks setup/);
  });
});

test("install.sh --connect-agents handoff runs setup-agents against fake HOME when --connect-agents precedes <mod>", () => {
  withTemp((tmp) => {
    const fakeHome = path.join(tmp, "user-home");
    const appHome = path.join(tmp, "herdr-app");
    const coreDir = path.join(tmp, "herdr-core");
    mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
    mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    mkdirSync(path.join(fakeHome, ".gemini", "config"), { recursive: true });

    const r = runInstall(["--connect-agents", "handoff", "--home", appHome], {
      HOME: fakeHome,
      HERDR_CORE_CONFIG: coreDir,
    });
    assert.equal(r.status, 0, `install --connect-agents failed: ${r.stderr}\n${r.stdout}`);
    const claudeCfg = JSON.parse(readFileSync(path.join(fakeHome, ".claude.json"), "utf8"));
    assert.equal(claudeCfg.mcpServers["herdr-browser"].command, path.join(appHome, "bin", "herdr-browser"));
    const hooksCfg = JSON.parse(readFileSync(path.join(fakeHome, ".gemini", "config", "hooks.json"), "utf8"));
    assert.ok(hooksCfg["herdr-mods-context"]?.PreInvocation?.length);
  });
});

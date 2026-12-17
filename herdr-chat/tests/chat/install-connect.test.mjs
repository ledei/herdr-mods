import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const ROOT = join(import.meta.dirname, "..", "..");
const APP_SH = join(ROOT, "install", "app.sh");
const SETUP_AGENTS = join(ROOT, "..", "herdr-mods", "handoff", "bin", "setup-agents.mjs");

function makeFakeEnv() {
  const dir = mkdtempSync(join(tmpdir(), "hc-install-test-"));
  const home = join(dir, "home");
  const appHome = join(home, ".config", "herdr-app");
  const binDir = join(dir, "bin");
  mkdirSync(join(appHome, "mods"), { recursive: true });
  mkdirSync(join(appHome, "bin"), { recursive: true });
  mkdirSync(join(appHome, "layouts"), { recursive: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  mkdirSync(binDir, { recursive: true });

  // Fake agy, hc, herdr-app binaries
  writeFileSync(join(binDir, "agy"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(binDir, "hc"), "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'hc 0.1.23'; fi\nexit 0\n", { mode: 0o755 });
  writeFileSync(
    join(binDir, "herdr-app"),
    "#!/bin/sh\ncase \"$1\" in --version) echo 'herdr-app 0.1.21' ;; check) echo \"check passed: $2\" ;; esac\nexit 0\n",
    { mode: 0o755 },
  );
  // Fake installed herdr-mods helper
  writeFileSync(join(appHome, "bin", "herdr-browser"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  mkdirSync(join(appHome, "mods", "atelier"), { recursive: true });
  writeFileSync(join(appHome, "mods", "atelier", "mod.json"), "{}");
  if (existsSync(SETUP_AGENTS)) {
    symlinkSync(SETUP_AGENTS, join(appHome, "bin", "setup-agents.mjs"));
  }

  return {
    dir,
    home,
    appHome,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      HERDR_APP_HOME: appHome,
      HERDR_APP_BIN: join(binDir, "herdr-app"),
      PATH: `${binDir}:${process.env.PATH}`,
    },
  };
}

test("install/app.sh sets updates.check=false on clone and supports --no-connect vs --connect-mods", () => {
  const f = makeFakeEnv();
  try {
    const outNo = execFileSync(
      "bash",
      [APP_SH, "--no-layout", "--no-subagents", "--no-connect"],
      { cwd: ROOT, env: f.env, encoding: "utf8" },
    );
    assert.match(outNo, /installed mods\/chat/);
    const settings = JSON.parse(readFileSync(join(f.appHome, "data", "herdr-chat", "settings.json"), "utf8"));
    assert.equal(settings.updates.check, false);
    assert.equal(existsSync(join(f.home, ".gemini", "config", "mcp_config.json")), false);

    if (existsSync(SETUP_AGENTS)) {
      execFileSync(
        "bash",
        [APP_SH, "--no-layout", "--no-subagents", "--connect-mods"],
        { cwd: ROOT, env: f.env, encoding: "utf8" },
      );
      const mcp = JSON.parse(readFileSync(join(f.home, ".gemini", "config", "mcp_config.json"), "utf8"));
      assert.ok(mcp.mcpServers["herdr-browser"]);
      assert.ok(mcp.mcpServers.atelier);
    }
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("install/app.sh skips modifying invalid settings.json instead of clobbering it", () => {
  const f = makeFakeEnv();
  try {
    const settingsDir = join(f.appHome, "data", "herdr-chat");
    const settingsPath = join(settingsDir, "settings.json");
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(settingsPath, "{ invalid json");
    execFileSync(
      "bash",
      [APP_SH, "--no-layout", "--no-subagents", "--no-connect"],
      { cwd: ROOT, env: f.env, encoding: "utf8" },
    );
    assert.equal(readFileSync(settingsPath, "utf8"), "{ invalid json");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

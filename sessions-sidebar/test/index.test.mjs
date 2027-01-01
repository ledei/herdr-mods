import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cachePath, dedupeWithLive, indexSessions } from "../bin/lib/index.mjs";
import { runCli } from "../bin/herdr-sessions.mjs";
import { buildCliArgv } from "../mod/lib/model.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "..", "bin", "herdr-sessions.mjs");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFileWithMtime(filePath, content, mtimeMs) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  const sec = mtimeMs / 1000;
  fs.utimesSync(filePath, sec, sec);
}

function createSyntheticSessions(fakeHome, existingRepoDir, deletedWorktreeDir) {
  const baseTime = 1797500000000;

  // 1. Antigravity (agy) session with .db, Active Workspaces, metadata tags, and swarm members
  const agyId = "550e8400-e29b-41d4-a716-446655440001";
  const agyTranscript = path.join(
    fakeHome,
    ".gemini",
    "antigravity-cli",
    "brain",
    agyId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  const agyDb = path.join(fakeHome, ".gemini", "antigravity-cli", "conversations", `${agyId}.db`);
  const agySwarmMembers = path.join(
    fakeHome,
    ".gemini",
    "antigravity-cli",
    "brain",
    agyId,
    ".system_generated",
    "swarm",
    "members.json",
  );
  writeFileWithMtime(
    agyTranscript,
    [
      JSON.stringify({
        type: "SYSTEM_MESSAGE",
        content: `<user_information>\nActive Workspaces:\n- ${existingRepoDir}\nCommand Working Directory: ${existingRepoDir}\n</user_information>`,
      }),
      JSON.stringify({
        type: "USER_INPUT",
        content: `<ADDITIONAL_METADATA>\nfoo: bar\n</ADDITIONAL_METADATA>\n<USER_REQUEST>\nBuild the sidebar indexer with bounded reads\n</USER_REQUEST>`,
        created_at: "2026-12-17T10:00:00Z",
      }),
    ].join("\n") + "\n",
    baseTime + 4000,
  );
  writeFileWithMtime(agyDb, "sqlite-placeholder", baseTime + 4000);
  writeFileWithMtime(
    agySwarmMembers,
    JSON.stringify({ title: "Swarm", members: { w1: { role: "dev" }, w2: { role: "qa" }, w3: { role: "rev" } } }),
    baseTime + 4000,
  );

  // 1b. Antigravity session without .db (resumeTarget falls back to uuid)
  const agyNoDbId = "550e8400-e29b-41d4-a716-446655440002";
  const agyNoDbTranscript = path.join(
    fakeHome,
    ".gemini",
    "antigravity-cli",
    "brain",
    agyNoDbId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  writeFileWithMtime(
    agyNoDbTranscript,
    JSON.stringify({ type: "USER_INPUT", content: "Quick question without db " + "a".repeat(200) }) + "\n",
    baseTime + 1000,
  );

  // 1c. Antigravity subagent brain containing only SYSTEM_SDK (no USER_INPUT; must be skipped)
  const agySubagentId = "550e8400-e29b-41d4-a716-446655440003";
  const agySubagentTranscript = path.join(
    fakeHome,
    ".gemini",
    "antigravity-cli",
    "brain",
    agySubagentId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  writeFileWithMtime(
    agySubagentTranscript,
    JSON.stringify({ type: "SYSTEM_SDK", cwd: existingRepoDir, content: "Subagent system prompt" }) + "\n",
    baseTime + 9600,
  );

  // 2. Claude Code session with deleted worktree cwd + large middle + custom-title in tail
  const claudeId = "claude-sess-01";
  const claudeFile = path.join(fakeHome, ".claude", "projects", "-Users-test-wt", `${claudeId}.jsonl`);
  const filler = JSON.stringify({ type: "assistant", message: { content: "x".repeat(4000) } });
  const claudeLines = [
    JSON.stringify({ type: "user", cwd: deletedWorktreeDir, message: { content: "Initial claude prompt" } }),
    ...Array.from({ length: 14 }, () => filler), // > 56 KiB middle so tail read is exercised
    JSON.stringify({ type: "custom-title", customTitle: "Renamed Claude Thread" }),
  ];
  writeFileWithMtime(claudeFile, claudeLines.join("\n") + "\n", baseTime + 3000);

  // 2b. Claude subagent file (must be skipped)
  const claudeAgentFile = path.join(fakeHome, ".claude", "projects", "-Users-test-wt", "agent-sub-99.jsonl");
  writeFileWithMtime(
    claudeAgentFile,
    JSON.stringify({ type: "user", cwd: existingRepoDir, message: { content: "Subagent task" } }) + "\n",
    baseTime + 9000,
  );

  // 2c. Claude empty /private/tmp scratch session (must be skipped)
  const claudeScratchEmpty = path.join(fakeHome, ".claude", "projects", "-private-tmp-scratch", "scratch-empty.jsonl");
  writeFileWithMtime(
    claudeScratchEmpty,
    JSON.stringify({ type: "user", isMeta: true, cwd: "/private/tmp/scratch", message: { content: "<local-command-stdout>ok</local-command-stdout>" } }) + "\n",
    baseTime + 9500,
  );

  // 2d. Claude non-empty /private/tmp session (must be kept)
  const claudeScratchReal = path.join(fakeHome, ".claude", "projects", "-private-tmp-scratch", "scratch-real.jsonl");
  writeFileWithMtime(
    claudeScratchReal,
    JSON.stringify({ type: "user", cwd: "/private/tmp/scratch", message: { content: "Non-empty scratch work" } }) + "\n",
    baseTime + 500,
  );

  // 3. Codex session under YYYY/MM/DD
  const codexId = "01944c9a-aaaa-7bbb-cccc-111122223333";
  const codexFile = path.join(
    fakeHome,
    ".codex",
    "sessions",
    "2026",
    "12",
    "17",
    `rollout-2026-12-17T10-00-00-${codexId}.jsonl`,
  );
  writeFileWithMtime(
    codexFile,
    [
      JSON.stringify({ type: "session_meta", payload: { id: codexId, cwd: existingRepoDir } }),
      JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "Fix codex rollout parser" } }),
    ].join("\n") + "\n",
    baseTime + 2500,
  );

  // 4. Pi session
  const piId = "pi-session-42";
  const piFile = path.join(fakeHome, ".pi", "agent", "sessions", "--Users-test-repo--", `${piId}.jsonl`);
  writeFileWithMtime(
    piFile,
    [
      JSON.stringify({ type: "session", id: piId, cwd: existingRepoDir }),
      JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "Explore Pi adapter" }] } }),
    ].join("\n") + "\n",
    baseTime + 2000,
  );

  return { agyId, agyDb, agyNoDbId, agySubagentId, claudeId, claudeFile, codexId, codexFile, piId, piFile };
}

test("indexSessions scans agy, claude, codex, pi, sorts newest first, respects filters and bounded reads", () => {
  const fakeHome = makeTempDir("herdr-sessions-home-");
  const appHome = makeTempDir("herdr-sessions-app-");
  const repoDir = makeTempDir("herdr-sessions-repo-");
  const deletedWorktree = path.join(os.tmpdir(), `herdr-deleted-wt-${Date.now()}`);

  try {
    const fixtures = createSyntheticSessions(fakeHome, repoDir, deletedWorktree);
    const sessions = indexSessions({
      homeDir: fakeHome,
      appHome,
      defaultFolder: path.join(fakeHome, "Documents"),
    });

    // Should have 6 sessions: agy1, claude1, codex1, pi1, agy2, claudeScratchReal
    // (agent-sub-99, scratch-empty, and agySubagentId are excluded)
    assert.equal(sessions.length, 6);
    assert.equal(sessions.some((s) => s.key === `agy:${fixtures.agySubagentId}`), false);
    assert.deepEqual(
      sessions.map((s) => s.key),
      [
        `agy:${fixtures.agyId}`,
        `claude:${fixtures.claudeId}`,
        `codex:${fixtures.codexId}`,
        `pi:${fixtures.piId}`,
        `agy:${fixtures.agyNoDbId}`,
        "claude:scratch-real",
      ],
    );

    const agy = sessions[0];
    assert.equal(agy.provider, "agy");
    assert.equal(agy.title, "Build the sidebar indexer with bounded reads");
    assert.equal(agy.cwd, repoDir);
    assert.equal(agy.folderName, path.basename(repoDir));
    assert.equal(agy.cwdExists, true);
    assert.equal(agy.resumeTarget, fixtures.agyDb);
    assert.equal(agy.branchCount, 3);

    const claude = sessions[1];
    assert.equal(claude.provider, "claude");
    assert.equal(claude.title, "Renamed Claude Thread"); // extracted from tail of >56 KiB file
    assert.equal(claude.cwd, deletedWorktree);
    assert.equal(claude.folderName, path.basename(deletedWorktree));
    assert.equal(claude.cwdExists, false);
    assert.equal(claude.resumeTarget, fixtures.claudeFile);

    const codex = sessions[2];
    assert.equal(codex.provider, "codex");
    assert.equal(codex.title, "Fix codex rollout parser");
    assert.equal(codex.cwd, repoDir);
    assert.equal(codex.resumeTarget, fixtures.codexFile);

    const pi = sessions[3];
    assert.equal(pi.provider, "pi");
    assert.equal(pi.title, "Explore Pi adapter");
    assert.equal(pi.cwd, repoDir);
    assert.equal(pi.resumeTarget, fixtures.piFile);

    const agyNoDb = sessions[4];
    assert.equal(agyNoDb.resumeTarget, fixtures.agyNoDbId);
    assert.equal(agyNoDb.cwd, null);
    assert.equal(agyNoDb.folderName, "");
    assert.equal(agyNoDb.cwdExists, true);
    assert.equal(agyNoDb.title.length <= 120, true);
    assert.equal(agyNoDb.title.startsWith("Quick question without db"), true);

    // folderName is empty when cwd matches defaultFolder
    const withDefault = indexSessions({
      homeDir: fakeHome,
      appHome,
      defaultFolder: repoDir,
    });
    assert.equal(withDefault[0].folderName, "");

    // limit is respected
    const limited = indexSessions({ homeDir: fakeHome, appHome, limit: 2 });
    assert.equal(limited.length, 2);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test("indexSessions uses mtime cache with 0600 perms and refreshes cwdExists dynamically", () => {
  const fakeHome = makeTempDir("herdr-sessions-cache-home-");
  const appHome = makeTempDir("herdr-sessions-cache-app-");
  const worktreeDir = makeTempDir("herdr-sessions-wt-");

  try {
    const codexId = "01944c9a-1111-7222-8333-444455556666";
    const codexFile = path.join(fakeHome, ".codex", "sessions", "2026", "12", "17", `rollout-2026-12-17T10-00-00-${codexId}.jsonl`);
    writeFileWithMtime(
      codexFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: codexId, cwd: worktreeDir } }),
        JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "Original title" } }),
      ].join("\n") + "\n",
      1797500001000,
    );

    const stats1 = { cacheHits: 0, cacheMisses: 0 };
    const first = indexSessions({ homeDir: fakeHome, appHome, stats: stats1 });
    assert.equal(stats1.cacheMisses, 1);
    assert.equal(stats1.cacheHits, 0);
    assert.equal(first[0].cwdExists, true);

    const cPath = cachePath(appHome);
    assert.equal(fs.existsSync(cPath), true);
    assert.equal(fs.statSync(cPath).mode & 0o777, 0o600);

    // Delete worktree without touching session file mtime
    fs.rmSync(worktreeDir, { recursive: true, force: true });

    const stats2 = { cacheHits: 0, cacheMisses: 0 };
    const second = indexSessions({ homeDir: fakeHome, appHome, stats: stats2 });
    assert.equal(stats2.cacheHits, 1);
    assert.equal(stats2.cacheMisses, 0);
    assert.equal(second[0].title, "Original title");
    assert.equal(second[0].cwdExists, false);

    // Update file content & mtime -> cache miss and updated title
    writeFileWithMtime(
      codexFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: codexId, cwd: worktreeDir } }),
        JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "Updated title" } }),
      ].join("\n") + "\n",
      1797500009000,
    );
    const stats3 = { cacheHits: 0, cacheMisses: 0 };
    const third = indexSessions({ homeDir: fakeHome, appHome, stats: stats3 });
    assert.equal(stats3.cacheMisses, 1);
    assert.equal(third[0].title, "Updated title");
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
    fs.rmSync(worktreeDir, { recursive: true, force: true });
  }
});

test("dedupeWithLive matches by sessionId, resumeTarget, and chatId without duplicating closed history", () => {
  const disk = [
    { key: "agy:id-1", provider: "agy", sessionId: "id-1", title: "Disk Agy", cwd: "/repo/a", resumeTarget: "/db/id-1.db", modifiedAt: 100 },
    { key: "claude:id-2", provider: "claude", sessionId: "id-2", title: "Disk Claude", cwd: "/repo/b", resumeTarget: "/claude/id-2.jsonl", modifiedAt: 200 },
    { key: "codex:id-3", provider: "codex", sessionId: "id-3", title: "Disk Codex", cwd: "/repo/c", resumeTarget: "/codex/id-3.jsonl", modifiedAt: 300 },
    { key: "pi:id-4", provider: "pi", sessionId: "id-4", title: "Closed Pi", cwd: "/repo/d", resumeTarget: "/pi/id-4.jsonl", modifiedAt: 400 },
  ];
  const live = [
    { key: "live:t1", address: "t1", provider: "agy", sessionId: "id-1" },
    { key: "live:t2", address: "t2", provider: "claude", resumeTarget: "/claude/id-2.jsonl" },
    { key: "live:t3", address: "t3", chatId: "id-3", title: "Live Codex Override" },
  ];

  const { live: mergedLive, closed, all } = dedupeWithLive(disk, live);
  assert.equal(mergedLive.length, 3);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].key, "pi:id-4");
  assert.equal(closed[0].isLive, false);
  assert.equal(all.length, 4);

  // Live sessions inherit missing disk metadata while keeping live overrides
  assert.equal(mergedLive[0].isLive, true);
  assert.equal(mergedLive[0].title, "Disk Agy");
  assert.equal(mergedLive[0].matchedDiskKey, "agy:id-1");

  assert.equal(mergedLive[1].sessionId, "id-2");
  assert.equal(mergedLive[1].cwd, "/repo/b");

  assert.equal(mergedLive[2].title, "Live Codex Override");
  assert.equal(mergedLive[2].resumeTarget, "/codex/id-3.jsonl");
});

test("CLI end-to-end --json commands, POSIX -- separator, and check-dir", async () => {
  const fakeHome = makeTempDir("herdr-sessions-cli-home-");
  const appHome = makeTempDir("herdr-sessions-cli-app-");
  const gitRepo = makeTempDir("herdr-sessions-cli-git-");
  const plainDir = makeTempDir("herdr-sessions-cli-plain-");
  const missingDir = path.join(os.tmpdir(), `herdr-cli-missing-${Date.now()}`);

  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: gitRepo, stdio: "ignore" });
    createSyntheticSessions(fakeHome, gitRepo, missingDir);

    const runBin = (args) => {
      const out = execFileSync(process.execPath, [CLI_PATH, ...args], {
        encoding: "utf8",
        env: { ...process.env, HOME: fakeHome, HERDR_APP_HOME: appHome },
      });
      return JSON.parse(out);
    };

    // list + query
    const listed = runBin(["list", "--home", appHome, "--query", "codex", "--json"]);
    assert.equal(listed.sessions.length, 1);
    assert.equal(listed.sessions[0].provider, "codex");
    assert.equal(listed.state.version, 1);
    assert.equal(typeof listed.defaultFolder, "string");

    const key = listed.sessions[0].key;

    // pin / unpin
    const pinned = runBin(["pin", key, "--home", appHome, "--json"]);
    assert.deepEqual(pinned.state.pins, [key]);
    const unpinned = runBin(["unpin", key, "--home", appHome, "--json"]);
    assert.deepEqual(unpinned.state.pins, []);

    // folder-create / folder-move / folder-toggle
    const created = runBin(["folder-create", "Focus", "--home", appHome, "--json"]);
    assert.equal(created.folder.name, "Focus");
    const moved = runBin(["folder-move", key, created.folder.id, "--home", appHome, "--json"]);
    assert.deepEqual(moved.state.folders[0].sessionIds, [key]);
    const toggled = runBin(["folder-toggle", created.folder.id, "--home", appHome, "--json"]);
    assert.equal(toggled.folder.collapsed, true);
    const removed = runBin(["folder-move", key, "--home", appHome, "--json"]);
    assert.deepEqual(removed.state.folders[0].sessionIds, []);

    // rename with POSIX -- separator (title begins with --)
    const renamed = runBin(["rename", "--home", appHome, "--json", "--", key, "--flag-like-title"]);
    assert.equal(renamed.state.titles[key], "--flag-like-title");

    // hide / unhide
    const hidden = runBin(["hide", key, "--home", appHome, "--json"]);
    assert.deepEqual(hidden.state.hidden, [key]);
    const unhidden = runBin(["unhide", key, "--home", appHome, "--json"]);
    assert.deepEqual(unhidden.state.hidden, []);

    // set-default-folder & set-filter
    const folderSet = runBin(["set-default-folder", gitRepo, "--home", appHome, "--json"]);
    assert.equal(folderSet.state.defaultFolder, path.resolve(gitRepo));
    const filterSet = runBin(["set-filter", "all", "--home", appHome, "--json"]);
    assert.equal(filterSet.state.defaultFilter, "all");

    // check-dir: git repo, plain dir, missing dir
    const chkGit = runBin(["check-dir", gitRepo, "--json"]);
    assert.equal(chkGit.exists, true);
    assert.equal(chkGit.isGitRepo, true);
    assert.equal(chkGit.branch, "main");

    const chkPlain = runBin(["check-dir", plainDir, "--json"]);
    assert.equal(chkPlain.exists, true);
    assert.equal(chkPlain.isGitRepo, false);
    assert.equal(chkPlain.branch, null);

    const chkMissing = runBin(["check-dir", missingDir, "--json"]);
    assert.equal(chkMissing.exists, false);
    assert.equal(chkMissing.isGitRepo, false);
    assert.equal(chkMissing.branch, null);

    // Flag-like dir after -- separator never parsed as option or git flag
    const chkFlagLike = runBin(["check-dir", "--json", "--", "--not-a-git-flag"]);
    assert.equal(chkFlagLike.exists, false);
    assert.equal(chkFlagLike.isGitRepo, false);

    // Direct executable shebang invocation works
    const helpOut = execFileSync(CLI_PATH, ["--help"], { encoding: "utf8" });
    assert.equal(helpOut.includes("herdr-sessions"), true);
    assert.equal(helpOut.includes("\u2014"), false);

    // Invalid command via runCli returns exit code 2 and JSON error
    let outBuf = "";
    const code = await runCli(["unknown-cmd", "--json"], {
      appHome,
      homeDir: fakeHome,
      stdout: { write: (s) => { outBuf += s; } },
      stderr: { write: () => {} },
    });
    assert.equal(code, 2);
    const errPayload = JSON.parse(outBuf);
    assert.equal(errPayload.code, "INVALID");

    // Regression (#1): buildCliArgv puts user-entered titles/names after -- so --home=/tmp/evil and --help are stored literally
    for (const evilTitle of ["--home=/tmp/evil", "--help"]) {
      let buf = "";
      const rc = await runCli(buildCliArgv("rename", [key, evilTitle]), {
        appHome,
        homeDir: fakeHome,
        stdout: { write: (s) => { buf += s; } },
        stderr: { write: () => {} },
      });
      assert.equal(rc, 0);
      const payload = JSON.parse(buf);
      assert.equal(payload.state.titles[key], evilTitle);
    }
    assert.equal(fs.existsSync("/tmp/evil"), false);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
    fs.rmSync(gitRepo, { recursive: true, force: true });
    fs.rmSync(plainDir, { recursive: true, force: true });
  }
});

test("indexSessions skips unreadable transcript without aborting scan or caching skipped", () => {
  const fakeHome = makeTempDir("herdr-sessions-unreadable-home-");
  const appHome = makeTempDir("herdr-sessions-unreadable-app-");

  const goodFile = path.join(fakeHome, ".claude", "projects", "-Users-test-proj", "good-sess.jsonl");
  const badFile = path.join(fakeHome, ".claude", "projects", "-Users-test-proj", "bad-sess.jsonl");
  const baseTime = 1797500000000;

  try {
    writeFileWithMtime(
      goodFile,
      JSON.stringify({ type: "user", cwd: fakeHome, message: { content: "Readable session" } }) + "\n",
      baseTime + 1000,
    );
    writeFileWithMtime(
      badFile,
      JSON.stringify({ type: "user", cwd: fakeHome, message: { content: "Temporarily unreadable" } }) + "\n",
      baseTime + 2000,
    );
    fs.chmodSync(badFile, 0o000);

    // Only assert unreadable skip when not running as root (root bypasses mode 000)
    let unreadableEnforced = false;
    try {
      fs.openSync(badFile, "r");
    } catch {
      unreadableEnforced = true;
    }

    const first = indexSessions({ homeDir: fakeHome, appHome });
    assert.ok(first.some((s) => s.key === "claude:good-sess"));
    if (unreadableEnforced) {
      assert.equal(first.some((s) => s.key === "claude:bad-sess"), false);
      const cacheData = JSON.parse(fs.readFileSync(cachePath(appHome), "utf8"));
      assert.equal(Object.hasOwn(cacheData.entries, badFile), false, "unreadable file must not be cached as skipped");

      // Restoring permissions without changing mtime/size allows next scan to index it
      fs.chmodSync(badFile, 0o600);
      const second = indexSessions({ homeDir: fakeHome, appHome });
      assert.ok(second.some((s) => s.key === "claude:bad-sess" && s.title === "Temporarily unreadable"));
    }
  } finally {
    try { fs.chmodSync(badFile, 0o600); } catch {}
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
  }
});

test("extractClaudePromptText preserves <command-args> separated by newlines or <command-message>", () => {
  const fakeHome = makeTempDir("herdr-sessions-cmdargs-home-");
  const appHome = makeTempDir("herdr-sessions-cmdargs-app-");

  try {
    const file = path.join(fakeHome, ".claude", "projects", "-Users-test-proj", "cmd-args-sess.jsonl");
    writeFileWithMtime(
      file,
      JSON.stringify({
        type: "user",
        cwd: fakeHome,
        message: {
          content: "<command-name>/nova-design</command-name>\n<command-message>nova-design</command-message>\n<command-args>splash screen</command-args>",
        },
      }) + "\n",
      1797500000000,
    );
    const sessions = indexSessions({ homeDir: fakeHome, appHome });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].title, "/nova-design splash screen");
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
  }
});

test("readHeadAndTail scans past >40 KiB opening SYSTEM_MESSAGE to find USER_INPUT", () => {
  const fakeHome = makeTempDir("herdr-sessions-bighead-home-");
  const appHome = makeTempDir("herdr-sessions-bighead-app-");

  try {
    const agyId = "550e8400-e29b-41d4-a716-446655440099";
    const transcript = path.join(
      fakeHome,
      ".gemini",
      "antigravity-cli",
      "brain",
      agyId,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    const hugeSystem = JSON.stringify({
      type: "SYSTEM_MESSAGE",
      content: `<user_information>\nActive Workspaces:\n- ${fakeHome}\n</user_information>\n` + "S".repeat(45 * 1024),
    });
    const userLine = JSON.stringify({
      type: "USER_INPUT",
      content: "<USER_REQUEST>Found after giant system prompt</USER_REQUEST>",
    });
    const filler = JSON.stringify({ type: "ASSISTANT_OUTPUT", content: "A".repeat(4096) });
    writeFileWithMtime(
      transcript,
      [hugeSystem, userLine, filler, filler, filler].join("\n") + "\n",
      1797500000000,
    );

    const sessions = indexSessions({ homeDir: fakeHome, appHome });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].key, `agy:${agyId}`);
    assert.equal(sessions[0].title, "Found after giant system prompt");
    assert.equal(sessions[0].cwd, fakeHome);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
  }
});

test("scanAgyCandidates and countSwarmBranches skip symbolic links via lstatSync", () => {
  const fakeHome = makeTempDir("herdr-sessions-symlink-home-");
  const appHome = makeTempDir("herdr-sessions-symlink-app-");
  const outsideDir = makeTempDir("herdr-sessions-outside-");

  try {
    const outsideTranscript = path.join(outsideDir, "secret.jsonl");
    fs.writeFileSync(outsideTranscript, JSON.stringify({ type: "USER_INPUT", content: "Leaked outside secret" }) + "\n", "utf8");
    const outsideMembers = path.join(outsideDir, "members.json");
    fs.writeFileSync(outsideMembers, JSON.stringify({ members: { a: {}, b: {}, c: {}, d: {}, e: {} } }), "utf8");

    // 1. Symlinked transcript.jsonl must be ignored completely
    const symlinkId = "550e8400-e29b-41d4-a716-446655440077";
    const symlinkLogs = path.join(fakeHome, ".gemini", "antigravity-cli", "brain", symlinkId, ".system_generated", "logs");
    fs.mkdirSync(symlinkLogs, { recursive: true });
    fs.symlinkSync(outsideTranscript, path.join(symlinkLogs, "transcript.jsonl"));

    // 2. Real transcript with symlinked swarm/members.json must not follow members.json symlink
    const realId = "550e8400-e29b-41d4-a716-446655440078";
    const realTranscript = path.join(fakeHome, ".gemini", "antigravity-cli", "brain", realId, ".system_generated", "logs", "transcript.jsonl");
    writeFileWithMtime(realTranscript, JSON.stringify({ type: "USER_INPUT", content: "Real agy session" }) + "\n", 1797500000000);
    const realSwarm = path.join(fakeHome, ".gemini", "antigravity-cli", "brain", realId, ".system_generated", "swarm");
    fs.mkdirSync(realSwarm, { recursive: true });
    fs.symlinkSync(outsideMembers, path.join(realSwarm, "members.json"));

    const sessions = indexSessions({ homeDir: fakeHome, appHome });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].key, `agy:${realId}`);
    assert.equal(sessions[0].branchCount, 0, "symlinked members.json must be ignored");
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("install.sh safely single-quotes metacharacters in generated herdr-sessions wrapper (#5)", () => {
  const root = makeTempDir("herdr-install-quote-");
  const marker = path.join(root, "pwned");
  const trickyHome = path.join(root, `home' $(touch ${marker}) $HOME`);
  const repoRoot = path.resolve(__dirname, "..", "..");
  const installScript = path.join(repoRoot, "install.sh");

  try {
    fs.mkdirSync(trickyHome, { recursive: true });
    execFileSync("/bin/sh", [installScript, "sessions-sidebar", "--home", trickyHome], {
      encoding: "utf8",
      env: { ...process.env, HOME: root },
    });

    const wrapper = path.join(trickyHome, "bin", "herdr-sessions");
    assert.equal(fs.existsSync(wrapper), true);
    execFileSync("/bin/sh", ["-n", wrapper], { encoding: "utf8" });

    const out = execFileSync(wrapper, ["list", "--json"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: root },
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.state.version, 1);
    assert.equal(fs.existsSync(marker), false, "shell metacharacters in $home must never execute");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("indexSessions classifies subsessions (agy children, /btw, <swarm>, swarm slices) while keeping coordinator and user worktree chats visible", async () => {
  const fakeHome = makeTempDir("herdr-sub-home-");
  const appHome = makeTempDir("herdr-sub-app-");
  try {
    const brainRoot = path.join(fakeHome, ".gemini", "antigravity-cli", "brain");
    const now = Date.now();
    const writeFile = (p, c) => writeFileWithMtime(p, c, now);
    const writeAgy = (id, records) => {
      const tr = path.join(brainRoot, id, ".system_generated", "logs", "transcript.jsonl");
      writeFile(tr, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    };

    const coordId = "11111111-1111-4111-8111-111111111111";
    const workerId = "22222222-2222-4222-8222-222222222222";
    const btwId = "33333333-3333-4333-8333-333333333333";
    const sliceId = "44444444-4444-4444-8444-444444444444";
    const userWtId = "55555555-5555-4555-8555-555555555555";

    writeAgy(coordId, [
      { type: "USER_INPUT", content: "<USER_REQUEST>\n/swarm Continue the Demo run as overseer\n</USER_REQUEST>" },
    ]);
    writeFile(
      path.join(brainRoot, coordId, ".system_generated", "swarm", "members.json"),
      JSON.stringify({
        members: {
          coordinator: { conversation_id: coordId, role: "coordinator" },
          "worker-1": { conversation_id: workerId, role: "worker" },
        },
      }),
    );
    writeAgy(workerId, [
      { type: "USER_INPUT", content: "<USER_REQUEST>\nImplement worker slice\n</USER_REQUEST>" },
    ]);
    writeAgy(btwId, [
      { type: "USER_INPUT", content: "<USER_REQUEST>\nThis is a side chat (/btw) linked to the running main session below.\n</USER_REQUEST>" },
    ]);
    writeAgy(sliceId, [
      { type: "USER_INPUT", content: "<USER_REQUEST>\n/thinking high\n</USER_REQUEST>" },
      { type: "USER_INPUT", content: "<USER_REQUEST>\n/swarm Read ~/.nova/home/projects/demo/plans/K1.md\n</USER_REQUEST>" },
    ]);
    writeAgy(userWtId, [
      { type: "USER_INPUT", content: "<USER_REQUEST>\nRefactor auth middleware\n</USER_REQUEST>" },
    ]);

    // Registry maps userWtId to a user-owned ~/.herdr/worktrees/app/chat-abc folder (must NOT be hidden as subsession)
    writeFile(
      path.join(appHome, "data", "herdr-chat", "chats", "c-userwt.json"),
      JSON.stringify({
        chat: "c-userwt",
        terminal: "t99",
        cwd: path.join(fakeHome, ".herdr", "worktrees", "app", "chat-abc"),
        sessionFile: path.join(fakeHome, ".gemini", "antigravity-cli", "conversations", `${userWtId}.db`),
      }),
    );

    const sessions = indexSessions({ homeDir: fakeHome, appHome });
    const byId = new Map(sessions.map((s) => [s.sessionId, s]));

    assert.equal(Boolean(byId.get(coordId)?.isSubsession), false, "swarm coordinator stays visible");
    assert.equal(byId.get(workerId)?.isSubsession, true, "swarm worker listed in members.json is a subsession");
    assert.equal(byId.get(btwId)?.isSubsession, true, "/btw side chat is a subsession");
    assert.equal(byId.get(sliceId)?.isSubsession, true, "/thinking + /swarm Read slice is a subsession");
    assert.match(byId.get(sliceId)?.title, /^\/swarm Read/, "parseAgy skips bare /thinking setup command for title");
    assert.equal(Boolean(byId.get(userWtId)?.isSubsession), false, "user ~/.herdr/worktrees chat stays visible");
    assert.equal(byId.get(userWtId)?.terminal, "t99");
    assert.equal(byId.get(userWtId)?.chatId, "c-userwt");

    // Also verify Antigravity conversation_summaries.db metadata (parent, headless untitled, clean title, temp dir)
    let DatabaseSync = null;
    try {
      ({ DatabaseSync } = await import("node:sqlite"));
    } catch {}
    if (DatabaseSync) {
      const dbPath = path.join(fakeHome, ".gemini", "antigravity-cli", "conversation_summaries.db");
      const headlessId = "66666666-6666-4666-8666-666666666666";
      const nestedId = "77777777-7777-4777-8777-777777777777";
      writeAgy(headlessId, [
        { type: "USER_INPUT", content: "<USER_REQUEST>\nCreate security.js exporting three browser ES module functions\n</USER_REQUEST>" },
      ]);
      writeAgy(nestedId, [
        { type: "USER_INPUT", content: "<USER_REQUEST>\nChild run task\n</USER_REQUEST>" },
      ]);
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT NOT NULL DEFAULT '',
          workspace_uris TEXT NOT NULL DEFAULT '[]',
          parent_conversation_id TEXT NOT NULL DEFAULT '',
          nesting_depth INTEGER NOT NULL DEFAULT 0
        );
      `);
      const ins = db.prepare(
        "INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth) VALUES (?, ?, ?, ?, ?)",
      );
      ins.run(coordId, "Demo Recovery Overseer", JSON.stringify([`file://${fakeHome}/Documents/app`]), "", 0);
      ins.run(headlessId, "", JSON.stringify(["file:///private/var/folders/xk/tmp-eval"]), "", 0);
      ins.run(nestedId, "Nested Worker", JSON.stringify([`file://${fakeHome}`]), coordId, 1);
      db.close();

      const withDb = new Map(indexSessions({ homeDir: fakeHome, appHome }).map((s) => [s.sessionId, s]));
      assert.equal(withDb.get(coordId)?.title, "Demo Recovery Overseer");
      assert.equal(Boolean(withDb.get(coordId)?.isSubsession), false);
      assert.equal(withDb.get(headlessId)?.isSubsession, true, "untitled headless eval in conversation_summaries.db is hidden");
      assert.equal(withDb.get(nestedId)?.isSubsession, true, "nested parent conversation in conversation_summaries.db is hidden");
    }
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
  }
});

test("a Claude chat has the name Claude gave it, as in the Claude app", () => {
  const fakeHome = makeTempDir("herdr-sessions-names-home-");
  const appHome = makeTempDir("herdr-sessions-names-app-");
  try {
    const dir = path.join(fakeHome, ".claude", "projects", "-Users-test-names");
    const user = (text) => JSON.stringify({ type: "user", cwd: fakeHome, message: { content: text } });
    const ai = (aiTitle) => JSON.stringify({ type: "ai-title", aiTitle });
    const filler = (n) => Array.from({ length: n }, () => JSON.stringify({ type: "assistant", message: { content: "x".repeat(4000) } }));
    const write = (id, lines, at) => writeFileWithMtime(path.join(dir, `${id}.jsonl`), `${lines.join("\n")}\n`, at);
    const titles = () => new Map(indexSessions({ homeDir: fakeHome, appHome }).map((s) => [s.sessionId, s]));
    const at = Date.now() - 100_000;
    write("short", [user("please look at the thing"), ai("Fix the thing")], at);
    write("long", [user("please look at it"), ...filler(80), ai("Found far up"), ...filler(9)], at); // about 36 KB from the end
    write("mine", [user("hello"), JSON.stringify({ type: "custom-title", customTitle: "My own name" }), ...filler(20), ai("Not this")], at);
    write("none", [user("no name yet")], at);
    write("broken", [user("still here"), JSON.stringify({ type: "ai-title", aiTitle: 7 }), ai("  ")], at);
    write("worker", [user('<swarm id="q" member="red"> read the code'), ai("Read the code")], at);

    const first = titles();
    assert.equal(first.get("short").title, "Fix the thing");
    assert.equal(first.get("short").named, true);
    assert.equal(first.get("long").title, "Found far up");
    assert.equal(first.get("mine").title, "My own name", "a name the person chose goes first");
    assert.equal(first.get("none").title, "no name yet");
    assert.equal(first.get("none").named, undefined);
    assert.equal(first.get("broken").title, "still here");
    assert.equal(first.get("worker").isSubsession, true, "a name does not bring a helper's chat into the list");

    // A long turn pushes the name out of reach: the known one stays. A new one replaces it.
    write("short", [user("please look at the thing"), ai("Fix the thing"), ...filler(60)], at + 1000);
    assert.equal(titles().get("short").title, "Fix the thing");
    write("short", [user("please look at the thing"), ai("Fix the thing"), ...filler(60), ai("Another subject")], at + 2000);
    assert.equal(titles().get("short").title, "Another subject");
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(appHome, { recursive: true, force: true });
  }
});

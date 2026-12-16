import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildCoworkBrief,
  formatCheckpoint,
  getHcSubAgents,
  normalizeTemplateName,
  parseSessionFile,
  redactSecrets,
  resolveSessionInput,
  resolveWorktreeLocation,
  spawnCoworker,
} from "../bin/herdr-handoff.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../bin/herdr-handoff.mjs");
const TEMPLATES_DIR = path.resolve(__dirname, "../templates");

function withTempDir(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-handoff-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "herdr-handoff-test-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("redactSecrets scrubs provider keys, tokens, JWTs, PEMs, and credentials", () => {
  const raw = [
    "ANTHROPIC=sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
    "OPENAI=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    "GH=ghp_1234567890abcdefghijklmnopqrstuvwx",
    "GHPAT=github_pat_1234567890abcdefghijklmnopqrstuvwx",
    "AWS=AKIAIOSFODNN7EXAMPLE",
    "BEARER=Authorization: Bearer super_secret_bearer_token_12345",
    "JWT=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "PASS password=correcthorsebatterystaple token=my_secret_token_999",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestsecretdata\n-----END RSA PRIVATE KEY-----",
  ].join("\n");

  const scrubbed = redactSecrets(raw);
  assert.doesNotMatch(scrubbed, /sk-ant-api03/);
  assert.doesNotMatch(scrubbed, /sk-proj-/);
  assert.doesNotMatch(scrubbed, /ghp_1234/);
  assert.doesNotMatch(scrubbed, /github_pat_1234/);
  assert.doesNotMatch(scrubbed, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(scrubbed, /super_secret_bearer_token/);
  assert.doesNotMatch(scrubbed, /dozjgNryP4J3jVmNHl0w5N/);
  assert.doesNotMatch(scrubbed, /correcthorsebatterystaple/);
  assert.doesNotMatch(scrubbed, /my_secret_token_999/);
  assert.doesNotMatch(scrubbed, /MIIEowIBAAKCAQEAtestsecretdata/);

  assert.match(scrubbed, /\[REDACTED:anthropic_key\]/);
  assert.match(scrubbed, /\[REDACTED:openai_key\]/);
  assert.match(scrubbed, /\[REDACTED:github_token\]/);
  assert.match(scrubbed, /\[REDACTED:aws_key\]/);
  assert.match(scrubbed, /\[REDACTED:bearer_token\]/);
  assert.match(scrubbed, /\[REDACTED:jwt\]/);
  assert.match(scrubbed, /\[REDACTED:secret\]/);
  assert.match(scrubbed, /\[REDACTED:pem_private_key\]/);
});

test("parseSessionFile streams >32 MiB Claude JSONL without exceeding memory caps", async () => {
  await withTempDirAsync(async (tmp) => {
    const jsonlPath = path.join(tmp, "big-claude-session.jsonl");
    const stateDir = path.join(tmp, "state");
    const pad = "x".repeat(4096);
    const lines = [];
    for (let i = 0; i < 8600; i++) {
      lines.push(JSON.stringify({ type: "api-request-blob", payload: pad, seq: i }));
    }
    lines.push(JSON.stringify({
      type: "user",
      isCompactSummary: true,
      sessionId: "big-claude-session",
      cwd: tmp,
      timestamp: "2026-12-16T10:00:00Z",
      message: { role: "user", content: "Compacted summary with token sk-ant-api03-supersecretkeyvalue999" },
    }));
    lines.push(JSON.stringify({
      type: "user",
      sessionId: "big-claude-session",
      cwd: tmp,
      timestamp: "2026-12-16T10:01:00Z",
      message: { role: "user", content: "<hc>t35 k-kids-studio hit an error</hc>" },
    }));
    lines.push(JSON.stringify({
      type: "assistant",
      sessionId: "big-claude-session",
      cwd: tmp,
      timestamp: "2026-12-16T10:02:00Z",
      message: { role: "assistant", content: [{ type: "text", text: "Checked t35 and redacted." }] },
    }));

    writeFileSync(jsonlPath, `${lines.join("\n")}\n`, "utf8");
    const sizeBytes = statSync(jsonlPath).size;
    assert.ok(sizeBytes > 33 * 1024 * 1024, `expected >33 MB file, got ${sizeBytes}`);

    const session = await parseSessionFile(jsonlPath, { stateDir });
    assert.equal(session.provider, "claude");
    assert.equal(session.id, "big-claude-session");
    assert.match(session.compactSummary, /Compacted summary with token \[REDACTED:anthropic_key\]/);
    assert.doesNotMatch(session.compactSummary, /supersecretkeyvalue999/);
    assert.equal(session.recentTurns.length, 2);
    assert.deepEqual(session.mentionedTerminals, ["t35"]);

    const mdContent = readFileSync(session.transcriptPath, "utf8");
    assert.match(mdContent, /## Compaction Summary/);
    assert.match(mdContent, /Checked t35 and redacted\./);
    assert.doesNotMatch(mdContent, /supersecretkeyvalue999/);

    const xml = formatCheckpoint(session, { root: tmp, branch: "main", status: "" }, []);
    assert.match(xml, /<conversation-checkpoint id="big-claude-session" provider="claude"/);
    assert.match(xml, /<summary>/);
    assert.match(xml, new RegExp(session.transcriptPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });
});

test("Codex rollout reader parses event_msg turns and resolves session by ID", async () => {
  await withTempDirAsync(async (tmp) => {
    const fakeHome = path.join(tmp, "home");
    const sessDir = path.join(fakeHome, ".codex", "sessions", "2026", "12", "16");
    mkdirSync(sessDir, { recursive: true });
    const id = "019cb869-9970-7513-9a3f-0b9ff83d2af4";
    const rolloutPath = path.join(sessDir, `rollout-2026-12-16T11-00-00-${id}.jsonl`);
    const stateDir = path.join(tmp, "state");

    const records = [
      { type: "session_meta", timestamp: "2026-12-16T11:00:00Z", payload: { id, cwd: "/repo/app" } },
      { type: "response_item", timestamp: "2026-12-16T11:00:01Z", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "<permissions instructions>secret</permissions instructions>" }] } },
      { type: "event_msg", timestamp: "2026-12-16T11:00:02Z", payload: { type: "user_message", message: "Inspect auth.ts with key ghp_1234567890abcdefghijklmnopqrstuvwx" } },
      { type: "response_item", timestamp: "2026-12-16T11:00:02Z", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Inspect auth.ts with key ghp_1234567890abcdefghijklmnopqrstuvwx" }] } },
      { type: "event_msg", timestamp: "2026-12-16T11:00:05Z", payload: { type: "agent_message", message: "Found race in session refresh." } },
      { type: "response_item", timestamp: "2026-12-16T11:00:05Z", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Found race in session refresh." }] } },
    ];
    writeFileSync(rolloutPath, `${records.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8");

    const resolved = resolveSessionInput(id, fakeHome);
    assert.equal(resolved, rolloutPath);

    const session = await parseSessionFile(resolved, { stateDir });
    assert.equal(session.provider, "codex");
    assert.equal(session.id, id);
    assert.equal(session.cwd, "/repo/app");
    assert.equal(session.recentTurns.length, 2);
    assert.match(session.recentTurns[0].text, /\[REDACTED:github_token\]/);
    assert.equal(session.recentTurns[1].text, "Found race in session refresh.");
  });
});

test("agy brain transcript reader parses USER_INPUT and PLANNER_RESPONSE and resolves by ID", async () => {
  await withTempDirAsync(async (tmp) => {
    const fakeHome = path.join(tmp, "home");
    const id = "cbca7d51-1cae-452c-96c1-19050cabb354";
    const logsDir = path.join(fakeHome, ".gemini", "antigravity-cli", "brain", id, ".system_generated", "logs");
    mkdirSync(logsDir, { recursive: true });
    const agyPath = path.join(logsDir, "transcript.jsonl");
    const stateDir = path.join(tmp, "state");

    const records = [
      { step_index: 0, type: "SYSTEM_MESSAGE", content: "System startup", created_at: "2026-12-16T12:00:00Z" },
      { step_index: 1, type: "USER_INPUT", content: "<USER_REQUEST>\nFix layout.mjs slot guard\n</USER_REQUEST>", created_at: "2026-12-16T12:00:01Z" },
      { step_index: 2, type: "PLANNER_RESPONSE", tool_calls: [{ name: "read_file", args: {} }], created_at: "2026-12-16T12:00:02Z" },
      { step_index: 3, type: "PLANNER_RESPONSE", content: "Guarded chat-side slot cleanly.", created_at: "2026-12-16T12:00:05Z" },
    ];
    writeFileSync(agyPath, `${records.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8");

    const resolved = resolveSessionInput(id, fakeHome);
    assert.equal(resolved, agyPath);

    const session = await parseSessionFile(resolved, { stateDir });
    assert.equal(session.provider, "agy");
    assert.equal(session.id, id);
    assert.equal(session.recentTurns.length, 2);
    assert.equal(session.recentTurns[0].text, "Fix layout.mjs slot guard");
    assert.equal(session.recentTurns[1].text, "Guarded chat-side slot cleanly.");

    const md = readFileSync(session.transcriptPath, "utf8");
    assert.match(md, /\[tools\]/);
    assert.match(md, /read_file/);
  });
});

test("--brief supports reviewer, worktree (settings.json + fallback), and split modes within 18 KB cap", () => {
  withTempDir((tmp) => {
    const appHome = path.join(tmp, "herdr-app");
    mkdirSync(appHome, { recursive: true });
    writeFileSync(path.join(appHome, "settings.json"), JSON.stringify({ worktrees: { directory: path.join(tmp, "wt-root") } }), "utf8");

    const wtFromSettings = resolveWorktreeLocation("/Users/niklasnguyen/dev/herdr-mods", "codex-1", appHome);
    assert.equal(wtFromSettings.source, "settings.json");
    assert.equal(wtFromSettings.worktreePath, path.join(tmp, "wt-root", "herdr-mods", "cowork-codex-1"));

    const wtFallback = resolveWorktreeLocation("/Users/niklasnguyen/dev/herdr-mods", "codex-1", path.join(tmp, "missing-app-home"));
    assert.equal(wtFallback.source, "sibling");
    assert.equal(wtFallback.worktreePath, path.resolve("/Users/niklasnguyen/dev/herdr-mods", "..", "herdr-mods-cowork-codex-1"));

    const noisyTurns = Array.from({ length: 25 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      text: `Turn ${i}: ${"detail ".repeat(200)}`,
    }));
    const session = {
      id: "sess-1",
      provider: "claude",
      cwd: "/repo/proj",
      branch: "main",
      compactSummary: "Summary ".repeat(400),
      recentTurns: noisyTurns,
      transcriptPath: "/tmp/sess-1.md",
    };
    const git = { root: "/repo/proj", branch: "main", status: " M src/a.ts" };

    const reviewerBrief = buildCoworkBrief({ session, git, mode: "reviewer", goal: "Review diff", parentId: "t5v" });
    assert.ok(Buffer.byteLength(reviewerBrief, "utf8") <= 18 * 1024);
    assert.match(reviewerBrief, /<cowork-brief parent="t5v" mode="reviewer">/);
    assert.match(reviewerBrief, /READ-ONLY reviewer/);
    assert.match(reviewerBrief, /hc send t5v/);

    const worktreeBrief = buildCoworkBrief({ session, git, mode: "worktree", goal: "Implement T2", parentId: "t5v", worktree: wtFromSettings });
    assert.match(worktreeBrief, /mode="worktree"/);
    assert.match(worktreeBrief, /isolated git worktree/);
    assert.match(worktreeBrief, new RegExp(wtFromSettings.worktreePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    const splitBrief = buildCoworkBrief({ session, git, mode: "split", goal: "Parallel edits", parentId: "t5v", allowFiles: ["src/a.ts", "src/b.ts"] });
    assert.match(splitBrief, /mode="split"/);
    assert.match(splitBrief, /Partner MAY ONLY edit: src\/a\.ts, src\/b\.ts/);
  });
});

test("hc templates have valid frontmatter and codex uses --no-daemon", () => {
  const expected = {
    "codex-coworker.md": "codex --no-daemon",
    "agy-coworker.md": "agy",
    "claude-coworker.md": "claude",
  };
  for (const [file, expectedCmd] of Object.entries(expected)) {
    const content = readFileSync(path.join(TEMPLATES_DIR, file), "utf8");
    const fm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content);
    assert.ok(fm, `missing frontmatter in ${file}`);
    assert.match(fm[1], new RegExp(`^name: ${file.replace(".md", "")}$`, "m"));
    assert.match(fm[1], /^description: .+$/m);
    assert.match(fm[1], new RegExp(`^command: ${expectedCmd}$`, "m"));
    assert.match(fm[2], /<ownership>/);
    assert.match(fm[2], /hc send \$PARENT_ID/);
    assert.match(fm[2], /Never spawn subagents/);
  }
});

test("spawnCoworker checks first_message.sent and supports dry-run", () => {
  assert.equal(normalizeTemplateName("codex"), "codex-coworker");
  assert.equal(normalizeTemplateName("agy-coworker"), "agy-coworker");

  let called = false;
  const dry = spawnCoworker({
    template: "codex-coworker",
    workerName: "rev",
    cwd: "/repo",
    parentId: "t5v",
    brief: "<cowork-brief/>",
    mode: "reviewer",
    dryRun: true,
    execFile: () => {
      called = true;
      return "{}";
    },
  });
  assert.equal(called, false);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.args[0], "run");

  const ok = spawnCoworker({
    template: "codex-coworker",
    workerName: "rev",
    cwd: "/repo",
    parentId: "t5v",
    brief: "<cowork-brief/>",
    mode: "reviewer",
    dryRun: false,
    execFile: () => JSON.stringify({ address: "t99", first_message: { sent: true } }),
  });
  assert.equal(ok.result.address, "t99");

  assert.throws(
    () =>
      spawnCoworker({
        template: "codex-coworker",
        workerName: "rev",
        cwd: "/repo",
        parentId: "t5v",
        brief: "<cowork-brief/>",
        mode: "reviewer",
        dryRun: false,
        execFile: () => JSON.stringify({ address: "t99", first_message: { sent: false, reason: "trust_dialog" } }),
      }),
    /first_message\.sent=false.*trust_dialog.*hc read t99/,
  );
});

test("CLI --brief --dry-run runs end-to-end with zero side effects", () => {
  withTempDir((tmp) => {
    const jsonl = path.join(tmp, "mini.jsonl");
    const stateDir = path.join(tmp, "state");
    writeFileSync(
      jsonl,
      `${JSON.stringify({ type: "user", sessionId: "mini", cwd: tmp, message: { role: "user", content: "Check secret sk-ant-api03-abc1234567890" } })}\n`,
      "utf8",
    );
    const out = execFileSync(
      process.execPath,
      [CLI_PATH, jsonl, "--state-dir", stateDir, "--brief", "--to", "codex", "--mode", "reviewer", "--goal", "Review", "--parent", "t1p", "--spawn", "--dry-run"],
      { encoding: "utf8" },
    );
    assert.match(out, /<cowork-brief parent="t1p" mode="reviewer">/);
    assert.match(out, /\[REDACTED:anthropic_key\]/);
    assert.ok(existsSync(path.join(stateDir, "mini.md")));
  });
});

test("parseSessionFile sanitizes traversal IDs, enforces 0o700/0o600 permissions, and resolveSessionInput rejects traversal IDs", async () => {
  await withTempDirAsync(async (tmp) => {
    const fakeHome = path.join(tmp, "home");
    const claudeRoot = path.join(fakeHome, ".claude", "projects");
    const agyRoot = path.join(fakeHome, ".gemini", "antigravity-cli", "brain");
    const codexRoot = path.join(fakeHome, ".codex", "sessions");
    mkdirSync(claudeRoot, { recursive: true });
    mkdirSync(agyRoot, { recursive: true });
    mkdirSync(codexRoot, { recursive: true });

    // Place decoy files outside the provider roots that naive path.join would reach
    writeFileSync(path.join(fakeHome, ".claude", "evil.jsonl"), "{}\n");
    const agyEscapeLogs = path.join(fakeHome, ".gemini", "antigravity-cli", "evil", ".system_generated", "logs");
    mkdirSync(agyEscapeLogs, { recursive: true });
    writeFileSync(path.join(agyEscapeLogs, "transcript.jsonl"), "{}\n");
    writeFileSync(path.join(fakeHome, ".codex", "evil.jsonl"), "{}\n");

    for (const badId of ["../evil", "..\\evil", "../../evil", "sub/evil", "sub\\evil", ".."]) {
      assert.throws(() => resolveSessionInput(badId, fakeHome), /Session not found/);
    }

    const jsonlPath = path.join(tmp, "traversal.jsonl");
    const stateDir = path.join(tmp, "state");
    const outsideTarget = path.join(tmp, "pwned.md");
    writeFileSync(
      jsonlPath,
      `${JSON.stringify({ type: "user", sessionId: "../../pwned", cwd: tmp, message: { role: "user", content: "hello" } })}\n`,
      "utf8",
    );

    const session = await parseSessionFile(jsonlPath, { stateDir, sessionId: "../init" });
    assert.equal(existsSync(outsideTarget), false);
    assert.ok(path.resolve(session.transcriptPath).startsWith(path.resolve(stateDir) + path.sep));
    assert.equal(path.dirname(session.transcriptPath), path.resolve(stateDir));
    assert.doesNotMatch(session.id, /[\/\\]/);
    assert.equal(statSync(stateDir).mode & 0o777, 0o700);
    assert.equal(statSync(session.transcriptPath).mode & 0o777, 0o600);
  });
});

test("redactSecrets scrubs prefixed env vars, JSON keys, Authorization schemes, URL userinfo, and provider prefixes", () => {
  const raw = [
    "DB_PASSWORD=super_db_password_123",
    "ANTHROPIC_API_KEY=custom_anthropic_val_999",
    "OPENAI_API_KEY=custom_openai_val_999",
    "AUTH_TOKEN=my_env_auth_token_999",
    "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    '{"token":"json_tok_12345678","api_key":"json_key_12345678","password":"json_pwd_12345678"}',
    "Authorization: Basic dXNlcjpwYXNzd29yZA==",
    "Authorization: Token tok_header_secret_123",
    "Authorization: Digest digest_cred_secret_123",
    "Authorization: ApiKey apikey_header_secret_123",
    "URL=https://alice:s3cr3tPass@db.example.com:5432/prod",
    "SLACK=xoxb-123456789012-1234567890123-abcdef123456",
    "SLACK_USER=xoxp-123456789012-1234567890123-abcdef123456",
    "GOOGLE=AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGew",
    "STRIPE_SK=sk_live_51N9xYzAbCdEfGhIjKlMnOp",
    "STRIPE_RK=rk_live_51N9xYzAbCdEfGhIjKlMnOp",
    "GITLAB=glpat-abcdefghijklmnopqrst",
    "NPM=npm_1234567890abcdefghijklmnop",
  ].join("\n");

  const scrubbed = redactSecrets(raw);
  for (const leak of [
    "super_db_password_123",
    "custom_anthropic_val_999",
    "custom_openai_val_999",
    "my_env_auth_token_999",
    "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    "json_tok_12345678",
    "json_key_12345678",
    "json_pwd_12345678",
    "dXNlcjpwYXNzd29yZA==",
    "tok_header_secret_123",
    "digest_cred_secret_123",
    "apikey_header_secret_123",
    "s3cr3tPass",
    "xoxb-123456789012",
    "xoxp-123456789012",
    "AIzaSyDaGmWKa4JsXZ",
    "sk_live_51N9xYz",
    "rk_live_51N9xYz",
    "glpat-abcdefghij",
    "npm_1234567890ab",
  ]) {
    assert.doesNotMatch(scrubbed, new RegExp(leak.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("buildCoworkBrief bounds oversized goal and git.status within MAX_BRIEF_BYTES and getHcSubAgents avoids sibling dir matches", () => {
  const session = {
    id: "sess-big",
    provider: "claude",
    cwd: "/repo/app",
    branch: "main",
    compactSummary: "Summary ".repeat(400),
    recentTurns: [{ role: "user", text: "Turn 1" }],
    transcriptPath: "/tmp/sess-big.md",
  };
  const hugeGoal = "Implement feature: " + "goalword ".repeat(3500);
  const hugeStatus = Array.from({ length: 1200 }, (_, i) => ` M src/deeply/nested/module_${i}.ts`).join("\n");

  const brief = buildCoworkBrief({
    session,
    git: { root: "/repo/app", branch: "main", status: hugeStatus },
    mode: "reviewer",
    goal: hugeGoal,
    parentId: "t5v",
  });
  assert.ok(Buffer.byteLength(brief, "utf8") <= 18 * 1024, `expected <= 18KB, got ${Buffer.byteLength(brief, "utf8")}`);

  const matches = getHcSubAgents({
    sessionCwd: "/Users/dev/repo",
    execFile: () =>
      JSON.stringify({
        terminals: [
          { address: "t1", cwd: "/Users/dev/repo" },
          { address: "t2", cwd: "/Users/dev/repo/sub" },
          { address: "t3", cwd: "/Users/dev/repo-other" },
          { address: "t4", cwd: "/Users/dev/repo-other/sub" },
        ],
      }),
  });
  assert.deepEqual(
    matches.map((m) => m.address),
    ["t1", "t2"],
  );
});

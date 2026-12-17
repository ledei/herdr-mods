// Unit + integration tests for ephemeral `/btw` side questions (0 live API calls).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBtwPrompt, btwCommandSpec, formatBtwCard, runBtwQuery } from "../../host/btw.ts";
import { Chat } from "../../host/chat.ts";
import { Attachments } from "../../host/attachments.ts";
import { NO_TOOLS } from "../../host/tools.ts";
import type { ProviderAdapter, AdapterHost, StartOptions } from "../../host/providers/types.ts";

test("btw: buildBtwPrompt includes live state, active tools, swarm summary, and redacts secrets", () => {
  const prompt = buildBtwPrompt({
    question: "which are u working on? key sk-ant-secretvalue1234567890",
    provider: "agy",
    phase: "working",
    cwd: "/repo",
    sessionName: "ashsa swarm",
    model: { provider: "antigravity", id: "gemini-pro", name: "Gemini Pro" },
    plan: {
      steps: [
        { status: "completed", text: "Read handoff" },
        { status: "in_progress", text: "Spawn 9 workers" },
      ],
    },
    items: [
      { id: "u1", kind: "user", ts: 1, images: 0, source: "composer", text: "Run ashsa swarm with Bearer supersecrettokenvalue123" },
      { id: "t1", kind: "tool", ts: 2, toolCallId: "tc1", name: "run_command", title: "$ npm test", status: "running", args: "{}", output: "", outputTruncated: false, detail: { type: "bash", command: "npm test" } },
      { id: "th1", kind: "thinking", ts: 3, text: "Checking worker status now", streaming: true },
    ],
    swarm: {
      title: "Ashsa 9-worker swarm",
      activeCount: 2,
      totalCount: 9,
      goalTitle: "Goal",
      goalLine: "Complete all slices",
      tasks: [],
      roster: [{ name: "worker-1", role: "builder", phase: "working", workspace: "share", model: "gemini" }],
      boardAll: [],
      boardRecent: [{ seq: 4, agent: "worker-1", kind: "status", time: "now", text: "Building slice A" }],
    },
  });

  assert.match(prompt, /Provider: agy \| Phase: working/);
  assert.match(prompt, /Tool running: \$ npm test/);
  assert.match(prompt, /Thinking live: Checking worker status now/);
  assert.match(prompt, /\[~\] Spawn 9 workers/);
  assert.match(prompt, /Swarm: Ashsa 9-worker swarm \(2 active \/ 9 total\)/);
  assert.match(prompt, /#4 worker-1: Building slice A/);
  assert.match(prompt, /Side question: which are u working on\? key \[REDACTED\]/);
  assert.doesNotMatch(prompt, /sk-ant-secretvalue/);
  assert.doesNotMatch(prompt, /supersecrettokenvalue123/);
});

test("btw: btwCommandSpec matches provider CLI non-interactive isolated contracts", () => {
  const agy = btwCommandSpec("agy", "agy", "gemini-pro-orchestrator", "hello prompt");
  assert.equal(agy.stdin, null);
  assert.ok(agy.args.includes("-p") && agy.args[agy.args.indexOf("-p") + 1] === "hello prompt");
  assert.ok(agy.args.includes("--disable-slash-commands"));
  assert.ok(!agy.args.includes("--effort"));

  const claude = btwCommandSpec("claude", "claude", "opus", "hello");
  assert.equal(claude.stdin, "hello");
  assert.ok(claude.args.includes("--no-session-persistence"));
  assert.ok(claude.args.includes("--tools"));

  const codex = btwCommandSpec("codex", "codex", "gpt-5", "hello");
  assert.equal(codex.stdin, "hello");
  assert.equal(codex.args[0], "exec");
  assert.ok(codex.args.includes("--ephemeral"));
  assert.equal(codex.args.at(-1), "-");

  const pi = btwCommandSpec("pi", "pi", null, "hello");
  assert.equal(pi.stdin, "hello");
  assert.ok(pi.args.includes("--no-session"));

  assert.throws(() => btwCommandSpec("unknown", "unknown", null, "hello"), /aren't supported/);
});

test("btw: runBtwQuery executes isolated stub command via -p or stdin and handles errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hc-btw-cli-"));
  const stub = join(dir, "stub-cli.mjs");
  writeFileSync(
    stub,
    `#!/usr/bin/env node
import { readFileSync } from "node:fs";
const pIdx = process.argv.indexOf("-p");
const next = pIdx >= 0 ? process.argv[pIdx + 1] : null;
if (next === "FAIL") { process.stderr.write("bad btw\\n"); process.exit(2); }
const body = next && !next.startsWith("--") ? next : readFileSync(0, "utf8");
process.stdout.write("echo:" + body.split("\\n").pop());
`,
    { mode: 0o755 },
  );
  try {
    const res = await runBtwQuery({
      provider: "agy",
      command: stub,
      cwd: dir,
      prompt: "context\nSide question: status?",
    });
    assert.equal(res, "echo:Side question: status?");

    const resStdin = await runBtwQuery({
      provider: "claude",
      command: stub,
      cwd: dir,
      prompt: "context\nSide question: stdin works?",
    });
    assert.equal(resStdin, "echo:Side question: stdin works?");

    await assert.rejects(
      runBtwQuery({ provider: "agy", command: stub, cwd: dir, prompt: "FAIL" }),
      /bad btw/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("btw: Chat runs /btw immediately mid-turn without queuing, aborting, or calling adapter.prompt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hc-btw-chat-"));
  const attDir = join(dir, "att");
  mkdirSync(attDir, { recursive: true });
  let aborted = false;
  let prompted = false;
  let hostRef: AdapterHost | null = null;
  let resolveBtw!: (s: string) => void;
  let capturedReq: any = null;

  const adapter: ProviderAdapter = {
    id: "agy",
    name: "Antigravity",
    alive: true,
    capabilities: {
      steer: false, followUp: true, thinkingLevels: [], permissions: false, permissionModes: [],
      extensionUi: false, compact: false, compactInstructions: false, rename: false, fork: false,
      images: false, cost: false, tui: false,
    },
    tools: NO_TOOLS,
    sessions: { kind: "agent", list: async () => [] },
    async start(_s: string | null, host: AdapterHost, _opts?: StartOptions) {
      hostRef = host;
      return { hasHistory: false, streaming: false };
    },
    async dispose() {},
    kill() {},
    async prompt() { prompted = true; return { disposition: "started" }; },
    async clearQueue() { return []; },
    abort() { aborted = true; },
    answer() {},
    async history() { return []; },
    async listModels() { return []; },
    async commands() { return []; },
    async usage() { return { contextTokens: null, contextWindow: null, percent: null, cost: null }; },
    tuiCommand() { return ["agy"]; },
    async setModel() {},
    async setThinking() {},
    async setPermissionMode() {},
    async compact() {},
    async newSession() {},
    async switchSession() {},
    async setName() {},
    async forkPoints() { return []; },
    async fork() { return { text: "" }; },
  };

  const chat = new Chat({
    chat: "c-btw",
    cwd: dir,
    session: null,
    adapter,
    terminal: null,
    attachments: new Attachments(attDir),
    log() {},
    btwRunner(req) {
      capturedReq = req;
      return new Promise<string>((r) => { resolveBtw = r; });
    },
  });

  try {
    await chat.start(null);
    // Put chat into busy state (simulate active streaming turn)
    hostRef!.emit({ type: "run_started" });
    hostRef!.emit({ type: "tool_started", callId: "t1", name: "bash", args: { command: "pnpm test" } });
    assert.equal(chat.state.phase, "working");

    await assert.rejects(chat.send({ text: "/btw" }), /Usage: \/btw <question>/);

    const r = await chat.send({ text: "/btw which are u working on?" });
    assert.equal(r.disposition, "handled");
    assert.equal(aborted, false, "main turn must NOT be aborted");
    assert.equal(prompted, false, "adapter.prompt must NOT be called");
    assert.deepEqual(chat.state.queue.followUp, [], "/btw must NOT enter follow-up queue");

    const card = chat.timeline.items.find((i) => i.kind === "custom" && i.customType === "btw");
    assert.ok(card && card.kind === "custom");
    assert.equal(card.text, formatBtwCard("which are u working on?", null));
    assert.match(capturedReq.prompt, /Tool running:.*pnpm test/);

    resolveBtw("Running pnpm test right now.");
    await new Promise((res) => setTimeout(res, 10));
    const updated = chat.timeline.get(card.id);
    assert.ok(updated && updated.kind === "custom");
    assert.equal(updated.text, "**which are u working on?**\n\nRunning pnpm test right now.");
    assert.equal(chat.state.phase, "working", "main turn stays working throughout");
  } finally {
    chat.killAgent();
    rmSync(dir, { recursive: true, force: true });
  }
});

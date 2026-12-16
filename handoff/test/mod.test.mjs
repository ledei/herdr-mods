import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const mockState = {
  shared: new Map(),
  panes: [],
  spaces: [{ id: "sp1", active: true, folder: "/repo/proj" }],
  terminals: [{ address: "t1", agent: "claude", cwd: "/repo/proj", labels: { "revive.transcript": "/tmp/s1.jsonl" } }],
  focused: { space: "sp1", terminal: "t1", cwd: "/repo/proj" },
  runs: [],
  notifications: [],
  execCalls: [],
  execResult: { code: 0, stdout: "{}", stderr: "" },
  execImpl: null,
  hcImpl: async () => ({ code: 1, stdout: "", stderr: "" }),
  readTextFileImpl: async () => null,
  overlay: "ov-handoff",
  clipboard: null,
};

globalThis.__herdrHandoffModEnv = mockState;

const HERDR_SRC = `
const env = globalThis.__herdrHandoffModEnv;
export const shared = (k) => env.shared.get(k);
export const setShared = (k, v) => { if (v === undefined) env.shared.delete(k); else env.shared.set(k, v); return null; };
export const panes = () => env.panes;
export const spaces = () => env.spaces;
export const terminals = () => env.terminals;
export const focused = () => env.focused;
export const knownAgents = async () => [];
export const run = (name, args) => { env.runs.push({ name, args }); return null; };
export const notify = (n) => { env.notifications.push(n); return "n1"; };
export const checking = () => true;
export const appHome = () => "/tmp/herdr-app";
export const home = () => "/tmp/home";
export const hc = async (...a) => env.hcImpl(...a);
export const readTextFile = async (p) => env.readTextFileImpl(p);
export const exec = async (cmd, args, opts) => { env.execCalls.push({ cmd, args, opts }); return env.execImpl ? env.execImpl(cmd, args, opts) : env.execResult; };
export const theme = () => ({ foreground: "#eee", muted: "#888", border: "#333", selected: "#222", hover: "#222", popover: "#222", dim: "#666", surface: "#111" });
export const props = () => ({ overlay: env.overlay });
export const openOverlay = () => "ov1";
export const closeOverlay = (id) => { env.closedOverlay = id; return null; };
`;

const GPUI_KIT_SRC = `
export class View {}
const mk = () => new Proxy(() => {}, { get: (_t, p) => p === "then" ? undefined : () => mk(), apply: () => mk() });
export const div = () => mk();
export const svg = () => mk();
export const image = () => mk();
`;

const GPUI_BASE_SRC = `
const mk = () => new Proxy(() => {}, { get: (_t, p) => p === "then" ? undefined : () => mk(), apply: () => mk() });
export const h_flex = () => mk();
export const v_flex = () => mk();
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (["herdr", "gpui-kit", "gpui-base"].includes(specifier)) {
      return { shortCircuit: true, url: `mock:${specifier}` };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:herdr") return { shortCircuit: true, format: "module", source: HERDR_SRC };
    if (url === "mock:gpui-kit") return { shortCircuit: true, format: "module", source: GPUI_KIT_SRC };
    if (url === "mock:gpui-base") return { shortCircuit: true, format: "module", source: GPUI_BASE_SRC };
    return nextLoad(url, context);
  },
});

const { default: HandoffMenu } = await import("../mod/main.js");

function resetEnv() {
  mockState.shared.clear();
  mockState.runs = [];
  mockState.notifications = [];
  mockState.execCalls = [];
  mockState.execImpl = null;
  mockState.hcImpl = async () => ({ code: 1, stdout: "", stderr: "" });
  mockState.readTextFileImpl = async () => null;
  mockState.clipboard = null;
  mockState.closedOverlay = null;
  mockState.spaces = [{ id: "sp1", active: true, folder: "/repo/proj" }];
  mockState.terminals = [{ address: "t1", agent: "claude", cwd: "/repo/proj", labels: { "revive.transcript": "/tmp/s1.jsonl" } }];
  mockState.focused = { space: "sp1", terminal: "t1", cwd: "/repo/proj" };
}

function makeCx() {
  let resolveSpawn;
  const done = new Promise((r) => { resolveSpawn = r; });
  const cx = {
    focus_handle: () => ({ focus() {} }),
    notify() {},
    write_to_clipboard(text) { mockState.clipboard = text; },
    spawn(fn) {
      Promise.resolve(fn(cx)).then(resolveSpawn, resolveSpawn);
    },
  };
  return { cx, done };
}

test("handoff kind === 'chat' stages checkpoint for fresh herdr-chat tab and opens tab.new with mod: 'chat'", async () => {
  resetEnv();
  const now = Date.now();
  const existing = Array.from({ length: 16 }, (_, i) => ({
    id: `old-${i}`,
    chat: `c-old-${i}`,
    source: "browser",
    text: `keep-${i}`,
    images: [],
    focus: false,
    at: now - 1000,
  }));
  mockState.shared.set("herdr-chat.stage", [
    { id: "consumed-1", chat: "c-dead", text: "drop", consumed: true, at: now },
    { id: "expired-1", chat: "c-old", text: "drop", at: now - 11 * 60 * 1000 },
    ...existing,
  ]);
  mockState.execResult = {
    code: 0,
    stdout: JSON.stringify({
      id: "s1",
      provider: "codex",
      transcriptPath: "/tmp/state/s1.md",
      checkpoint: "<conversation-checkpoint>hi</conversation-checkpoint>",
    }),
    stderr: "",
  };

  const { cx, done } = makeCx();
  const menu = new HandoffMenu();
  menu.init({}, cx);
  menu.handoff(cx, "chat");
  await done;

  assert.equal(mockState.clipboard, "<conversation-checkpoint>hi</conversation-checkpoint>");
  assert.equal(mockState.execCalls.some((c) => c.cmd === "herdr-chat-host"), false);

  const staged = mockState.shared.get("herdr-chat.stage");
  assert.equal(staged.length, 16);
  assert.equal(staged[0].id, "old-1");
  const item = staged[15];
  assert.match(item.chat, /^c-[0-9a-f]{8}$/);
  assert.equal(item.source, "handoff");
  assert.equal(item.text, "<conversation-checkpoint>hi</conversation-checkpoint>");
  assert.deepEqual(item.images, []);
  assert.equal(item.focus, true);
  assert.equal(typeof item.at, "number");

  assert.equal(mockState.runs.length, 1);
  assert.deepEqual(mockState.runs[0], {
    name: "tab.new",
    args: {
      space: "sp1",
      name: "codex",
      mod: "chat",
      props: {
        chat: item.chat,
        provider: "codex",
        cwd: "/repo/proj",
      },
    },
  });
  assert.equal(mockState.closedOverlay, "ov-handoff");
});

test("handoff kind === 'agent' opens tab.new with agent argv (adding --no-daemon for codex) and task checkpoint", async () => {
  resetEnv();
  mockState.execResult = {
    code: 0,
    stdout: JSON.stringify({
      id: "s1",
      provider: "claude",
      transcriptPath: "/tmp/state/s1.md",
      checkpoint: "<conversation-checkpoint>agent-cp</conversation-checkpoint>",
    }),
    stderr: "",
  };

  const { cx, done } = makeCx();
  const menu = new HandoffMenu();
  menu.init({}, cx);
  menu.handoff(cx, "agent", { key: "codex", name: "Codex", run: ["codex"] });
  await done;

  assert.deepEqual(mockState.runs, [
    {
      name: "tab.new",
      args: {
        space: "sp1",
        folder: "/repo/proj",
        argv: ["codex", "--no-daemon"],
        task: "<conversation-checkpoint>agent-cp</conversation-checkpoint>",
      },
    },
  ]);
  assert.equal(mockState.closedOverlay, "ov-handoff");
});

test("handoff kind === 'chat' with explicit target provider overrides source provider and resolves tui-session cwd", async () => {
  resetEnv();
  mockState.terminals = [{ address: "t1p", agent: "claude-code", cwd: "/repo", labels: {} }];
  mockState.focused = { space: "sp1", terminal: "t1p", cwd: "/repo" };
  mockState.readTextFileImpl = async () => JSON.stringify({ host: "/app/bin/herdr-chat-host" });
  mockState.hcImpl = async () => ({
    code: 0,
    stdout: JSON.stringify({ pid: 100, argv: ["/bin/zsh"], foreground: { pid: 200, argv: ["claude"], cwd: "/repo/subproj" } }),
    stderr: "",
  });
  mockState.execImpl = async (cmd, args) => {
    if (args[0] === "tui-session") {
      return { code: 0, stdout: JSON.stringify({ pid: 200, group: null, session: "/tmp/claude-s9.jsonl" }), stderr: "" };
    }
    return {
      code: 0,
      stdout: JSON.stringify({
        id: "s9",
        provider: "claude",
        cwd: "/repo/subproj",
        transcriptPath: "/tmp/state/s9.md",
        checkpoint: "<conversation-checkpoint>from-t1p</conversation-checkpoint>",
      }),
      stderr: "",
    };
  };

  const { cx, done } = makeCx();
  const menu = new HandoffMenu();
  menu.init({}, cx);
  menu.handoff(cx, "chat", "agy");
  await done;

  assert.equal(mockState.execCalls[0].cmd, "/app/bin/herdr-chat-host");
  assert.equal(mockState.execCalls[0].args[0], "tui-session");
  assert.equal(mockState.execCalls[1].args[0], "/tmp/claude-s9.jsonl");
  assert.deepEqual(mockState.runs, [
    {
      name: "tab.new",
      args: {
        space: "sp1",
        name: "agy",
        mod: "chat",
        props: {
          chat: mockState.shared.get("herdr-chat.stage")[0].chat,
          provider: "agy",
          cwd: "/repo/subproj",
        },
      },
    },
  ]);
});

test("handoff kind === 'agent' appends -i for Antigravity so task prompt is accepted", async () => {
  resetEnv();
  mockState.execResult = {
    code: 0,
    stdout: JSON.stringify({
      id: "s1",
      provider: "claude",
      cwd: "/repo/proj",
      transcriptPath: "/tmp/state/s1.md",
      checkpoint: "<conversation-checkpoint>agy-cp</conversation-checkpoint>",
    }),
    stderr: "",
  };

  const { cx, done } = makeCx();
  const menu = new HandoffMenu();
  menu.init({}, cx);
  menu.handoff(cx, "agent", { key: "agy", name: "Antigravity", run: ["agy"] });
  await done;

  assert.deepEqual(mockState.runs, [
    {
      name: "tab.new",
      args: {
        space: "sp1",
        folder: "/repo/proj",
        argv: ["agy", "-i"],
        task: "<conversation-checkpoint>agy-cp</conversation-checkpoint>",
      },
    },
  ]);
  assert.equal(mockState.closedOverlay, "ov-handoff");
});

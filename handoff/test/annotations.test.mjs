import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const mockState = {
  shared: new Map(),
  panes: [],
  agents: [],
  spaces: [],
  focused: null,
  runs: [],
  notifications: [],
  checking: true,
  appHome: "/tmp/herdr-test-home",
};

const chainable = () => {
  const fn = () => {};
  return new Proxy(fn, {
    get(_t, prop) {
      if (prop === "then") return undefined;
      return () => chainable();
    },
    apply() {
      return chainable();
    },
  });
};

globalThis.__herdrTestEnv = mockState;

const HERDR_SRC = `
const env = globalThis.__herdrTestEnv;
export const shared = (k) => env.shared.get(k);
export const setShared = (k, v) => { if (v === undefined) env.shared.delete(k); else env.shared.set(k, v); return null; };
export const panes = () => env.panes;
export const agents = () => env.agents;
export const terminals = () => [];
export const spaces = () => env.spaces;
export const focused = () => env.focused;
export const run = (name, args) => { env.runs.push({ name, args }); return null; };
export const notify = (n) => { env.notifications.push(n); return "n1"; };
export const checking = () => env.checking;
export const appHome = () => env.appHome;
export const exec = async () => ({ code: 0, stdout: "", stderr: "" });
export const readTextFile = async () => null;
export const writeTextFile = async () => null;
export const theme = () => ({ background: "#111", foreground: "#eee", muted: "#888", border: "#333", accent: "#0a0", selected: "#222", hover: "#222", input: "#333", popover: "#222", dim: "#666", solid: "#0a0", solid_foreground: "#000", chrome: "#111", ansi1: "#f00", done: "#0f0", blocked: "#f00", accent_foreground: "#000" });
export const settings = () => ({});
export const layout = () => ({});
export const window = () => ({ visible: true, active: true });
export const nextCommand = () => new Promise(() => {});
export const openOverlay = () => "ov1";
export const closeOverlay = () => null;
export const pickFolder = async () => null;
export const props = () => ({});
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
export const InputState = { new: () => ({ on() {}, value: () => "", set_value() {}, focus() {} }) };
export const Input = { new: () => mk() };
`;

const FS_PROMISES_SRC = `
export * from "node:fs/promises";
import { access } from "node:fs/promises";
export async function exists(p) { try { await access(p); return true; } catch { return false; } }
`;

const NET_SRC = `
import nodeNet from "node:net";
export default {
  connect(host, port) {
    return new Promise((resolve, reject) => {
      const sock = nodeNet.connect({ host, port: Number(port) });
      const chunks = [];
      let ended = false;
      let waiter = null;
      const wake = () => {
        if (!waiter) return;
        const w = waiter;
        waiter = null;
        if (chunks.length) w.resolve(chunks.shift());
        else if (ended) w.resolve(null);
        else waiter = w;
      };
      sock.on("data", (buf) => { chunks.push(buf); wake(); });
      sock.on("end", () => { ended = true; wake(); });
      sock.on("close", () => { ended = true; wake(); });
      sock.once("connect", () => {
        resolve({
          write(data) {
            return new Promise((ok, no) => sock.write(data, (err) => (err ? no(err) : ok())));
          },
          read() {
            if (chunks.length) return Promise.resolve(chunks.shift());
            if (ended) return Promise.resolve(null);
            return new Promise((res, rej) => { waiter = { resolve: res, reject: rej }; });
          },
          close() { sock.destroy(); },
        });
      });
      sock.once("error", (err) => {
        if (waiter) { const w = waiter; waiter = null; w.reject(err); }
        reject(err);
      });
    });
  },
};
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (["herdr", "gpui-kit", "gpui-base", "fs/promises", "net"].includes(specifier)) {
      return { shortCircuit: true, url: `mock:${specifier}` };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:herdr") return { shortCircuit: true, format: "module", source: HERDR_SRC };
    if (url === "mock:gpui-kit") return { shortCircuit: true, format: "module", source: GPUI_KIT_SRC };
    if (url === "mock:gpui-base") return { shortCircuit: true, format: "module", source: GPUI_BASE_SRC };
    if (url === "mock:fs/promises") return { shortCircuit: true, format: "module", source: FS_PROMISES_SRC };
    if (url === "mock:net") return { shortCircuit: true, format: "module", source: NET_SRC };
    return nextLoad(url, context);
  },
});

const stageMod = await import("../../herdr-chat/herdr-app/mods/chat/stage.js");
const { default: Browser } = await import("../../browser/mod/main.js");
const { default: IosSim } = await import("../../ios-sim/mod/main.js");
const { setup: setupAtelierAgent } = await import("../../atelier/mod/agent.js");
const { default: Atelier, formatAtelierStage } = await import("../../atelier/mod/main.js");
const N = await import("../../atelier/mod/native.js");

function resetEnv() {
  mockState.shared.clear();
  mockState.panes = [];
  mockState.agents = [];
  mockState.spaces = [];
  mockState.focused = null;
  mockState.runs = [];
  mockState.notifications = [];
  mockState.checking = true;
  mockState.appHome = "/tmp/herdr-test-home";
}

function makeFakeChatView({ chat = "c-1", pane = "p-1" } = {}) {
  const attached = [];
  const toComposerCalls = [];
  let focusCalls = 0;
  let notifyCalls = 0;
  const chips = [];
  const composer = {
    value: "",
    chips,
    set(v) { this.value = v; },
    addChip(p, opts) { const ch = { path: p, ...opts }; chips.push(ch); return ch; },
    focus() { focusCalls++; },
  };
  const chatView = {
    chat,
    place: { pane },
    myPane: () => ({ pane }),
    composer,
    toComposer(text, images = []) {
      toComposerCalls.push({ text, images });
      const now = composer.value.replace(/\s+$/, "");
      if (text) composer.set(now.trim() ? `${now}\n\n${text}` : text);
      composer.focus();
    },
    attachImage(chip, _cx) {
      attached.push(chip);
    },
    debug: { mark() {} },
  };
  const cx = { notify() { notifyCalls++; } };
  return {
    chatView,
    cx,
    attached,
    toComposerCalls,
    get focusCalls() { return focusCalls; },
    get notifyCalls() { return notifyCalls; },
  };
}

test("stage.js: publishChatPane / unpublishChatPane manage herdr-chat.panes", () => {
  resetEnv();
  stageMod.publishChatPane("p1", { chat: "c1", terminal: "t1", provider: "claude", name: "Claude Code" });
  assert.deepEqual(mockState.shared.get("herdr-chat.panes"), {
    p1: { pane: "p1", chat: "c1", terminal: "t1", provider: "claude", name: "Claude Code" },
  });

  stageMod.publishChatPane("p2", { chat: "c2", terminal: "t2", provider: "codex", name: "Codex" });
  assert.equal(Object.keys(mockState.shared.get("herdr-chat.panes")).length, 2);

  stageMod.unpublishChatPane("p1");
  assert.deepEqual(mockState.shared.get("herdr-chat.panes"), {
    p2: { pane: "p2", chat: "c2", terminal: "t2", provider: "codex", name: "Codex" },
  });
  assert.equal(stageMod.ANNOTATION_SOURCES.has("prs"), true);
  assert.deepEqual(stageMod.deriveAttachmentMeta({ source: "prs" }, ""), { title: "PR feedback", subtitle: "Pull request" });
});

test("stage.js: consumeStagedItems deduplicates by id, strips shot noise, respects focus:false, and preserves other chats", () => {
  resetEnv();
  const mock = makeFakeChatView({ chat: "c1", pane: "p1" });

  mockState.shared.set("herdr-chat.stage", [
    {
      id: "item-1",
      pane: "p1",
      chat: "c1",
      source: "browser",
      text: '<launch-selected-element tag="button">\n  <text>Save</text>\n  <screenshot path="/tmp/shot-1.png"/>\n</launch-selected-element>',
      images: ["/tmp/shot-1.png"],
      focus: false,
      at: Date.now(),
    },
    {
      id: "item-other",
      pane: "p2",
      chat: "c2",
      source: "browser",
      text: "For p2",
      images: [],
      focus: true,
      at: Date.now(),
    },
  ]);

  const n1 = stageMod.consumeStagedItems(mock.chatView, mock.cx);
  assert.equal(n1, 1);
  assert.equal(mock.focusCalls, 0);
  assert.equal(mock.attached.length, 1);
  assert.equal(mock.attached[0].path, "/tmp/shot-1.png");
  assert.equal(mock.attached[0].pending, true);
  assert.ok(!mock.chatView.composer.value.includes("<screenshot"));
  assert.ok(mock.chatView.composer.value.includes("<text>Save</text>"));
  assert.equal(mockState.shared.get("herdr-chat.stage").length, 1);
  assert.equal(mockState.shared.get("herdr-chat.stage")[0].id, "item-other");

  // Re-staging the same item.id must NOT consume twice across re-renders
  mockState.shared.set("herdr-chat.stage", [
    { id: "item-1", pane: "p1", chat: "c1", source: "browser", text: "dup", images: ["/tmp/shot-1.png"], focus: true, at: Date.now() },
  ]);
  const n2 = stageMod.consumeStagedItems(mock.chatView, mock.cx);
  assert.equal(n2, 0);
  assert.equal(mock.toComposerCalls.length, 1);
  assert.equal(mockState.shared.get("herdr-chat.stage"), null);

  // Item with focus !== false focuses composer and matches by chat id
  mockState.shared.set("herdr-chat.stage", [
    {
      id: "item-2",
      pane: null,
      chat: "c1",
      source: "ios-sim",
      text: 'Simulator: iPhone 16, iOS 18.2\n1. Button "Continue"\n   image: /tmp/crop.png',
      images: ["/tmp/crop.png"],
      focus: true,
      at: Date.now(),
    },
  ]);
  const n3 = stageMod.consumeStagedItems(mock.chatView, mock.cx);
  assert.equal(n3, 1);
  assert.equal(mock.focusCalls, 1);
  assert.ok(!mock.chatView.composer.value.includes("image: /tmp/crop.png"));
  assert.equal(mock.attached.length, 2);
});

test("browser/mod/main.js: stages to herdr-chat when chat pane focused (preserving multiPick & focus:false), falls back to terminal.paste for raw agent", () => {
  resetEnv();
  const b = new Browser();
  b.state = { connected: true, selecting: true, pickAgent: null };
  b.multiPick = true;
  b.activePanelTab = { webId: "browser:1" };
  const tabOps = [];
  b.nraw = (op) => tabOps.push(op);
  const cx = { notify() {} };

  // 1) Focused herdr-chat pane
  mockState.shared.set("herdr-chat.panes", {
    p1: { pane: "p1", chat: "c1", terminal: "t1", provider: "claude", name: "Claude Code" },
  });
  mockState.focused = { space: "s1", tab: "tab1", pane: "p1", terminal: null, agent: null };

  b.nativeEvent({ ev: "picked", summary: "button.save", xml: "<el/>", shot: "/tmp/b1.png" }, cx);
  assert.equal(b.multiPick, true);
  assert.equal(b.state.selecting, true);
  assert.ok(tabOps.some((x) => x.op === "pick" && x.on === true));
  assert.equal(mockState.runs.length, 0);
  const staged = mockState.shared.get("herdr-chat.stage");
  assert.equal(staged.length, 1);
  assert.equal(staged[0].source, "browser");
  assert.equal(staged[0].title, "button.save");
  assert.equal(staged[0].subtitle, "Page element");
  assert.equal(staged[0].pane, "p1");
  assert.equal(staged[0].chat, "c1");
  assert.equal(staged[0].focus, false);
  assert.deepEqual(staged[0].images, ["/tmp/b1.png"]);

  // 2) Focused raw agent terminal
  mockState.runs = [];
  mockState.shared.delete("herdr-chat.stage");
  mockState.panes = [{ pane: "p2", terminal: "t2", program: { agent: true, name: "Claude" } }];
  mockState.focused = { space: "s1", tab: "tab2", pane: "p2", terminal: "t2", agent: "claude" };

  b.nativeEvent({ ev: "picked", summary: "div.card", xml: "<el2/>", shot: "/tmp/b2.png" }, cx);
  assert.deepEqual(mockState.runs, [{ name: "terminal.paste", args: undefined }]);
  assert.equal(mockState.shared.get("herdr-chat.stage"), undefined);
});

test("ios-sim/mod/main.js: target() resolves herdr-chat pane vs raw terminal, and paste() stages without terminal.paste for chat", () => {
  resetEnv();
  const sim = new IosSim();
  sim.devices = [{ udid: "u1", kind: "ios", name: "iPhone 16", runtime: "iOS 18.2", state: "Booted" }];
  sim.udid = "u1";
  sim.picks = [
    {
      el: { type: "Button", label: "Continue", id: "btn-1", frame: [10, 20, 100, 44], imagePath: "/tmp/crop-1.png" },
      note: { value: () => "Make larger" },
    },
  ];
  let clipboard = null;
  const cx = { write_to_clipboard(v) { clipboard = v; } };

  // 1) Focused herdr-chat pane
  mockState.shared.set("herdr-chat.panes", {
    p1: { pane: "p1", chat: "c1", terminal: "t1", provider: "claude", name: "Claude Code" },
  });
  mockState.focused = { space: "s1", tab: "tab1", pane: "p1", terminal: null };
  const tChat = sim.target();
  assert.deepEqual(tChat, { pane: "p1", chat: "c1", name: "claude", isChat: true });

  sim.paste(tChat, cx);
  assert.equal(clipboard, null);
  assert.deepEqual(mockState.runs, [{ name: "pane.focus", args: { pane: "p1" } }]);
  const staged = mockState.shared.get("herdr-chat.stage");
  assert.equal(staged.length, 1);
  assert.equal(staged[0].source, "ios-sim");
  assert.equal(staged[0].title, "Continue");
  assert.equal(staged[0].subtitle, "Simulator annotation");
  assert.equal(staged[0].pane, "p1");
  assert.equal(staged[0].chat, "c1");
  assert.equal(staged[0].focus, true);
  assert.deepEqual(staged[0].images, ["/tmp/crop-1.png"]);
  assert.ok(staged[0].text.includes('1. Button "Continue" (btn-1)'));
  assert.ok(staged[0].text.includes("note: Make larger"));
  assert.ok(!staged[0].text.includes("image: /tmp/crop-1.png"));

  // 2) Focused raw agent terminal
  mockState.runs = [];
  mockState.shared.delete("herdr-chat.stage");
  mockState.panes = [{ pane: "p2", terminal: "t2", program: { agent: true, key: "claude", name: "Claude Code" } }];
  mockState.focused = { space: "s1", tab: "tab2", pane: "p2", terminal: "t2" };
  const tRaw = sim.target();
  assert.deepEqual(tRaw, { pane: "p2", name: "Claude Code", isChat: false });

  sim.paste(tRaw, cx);
  assert.ok(clipboard.includes("image: /tmp/crop-1.png"));
  assert.deepEqual(mockState.runs, [
    { name: "pane.focus", args: { pane: "p2" } },
    { name: "terminal.paste", args: undefined },
  ]);
  assert.equal(mockState.shared.get("herdr-chat.stage"), undefined);
});

test("atelier/mod/agent.js & main.js: targets herdr-chat panes, stages tray items, and clears via POST /__agent/context/taken", async () => {
  resetEnv();
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), "atelier-stage-test-"));
  const takenRequests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.url === "/__atelier/ping") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ app: "atelierd" }));
        return;
      }
      if (req.url === "/__agent/context/taken") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        takenRequests.push({ auth: req.headers.authorization, body });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, ids: body.ids }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    mockState.appHome = tmpHome;
    mkdirSync(path.join(tmpHome, "data", "atelier", "run"), { recursive: true });
    writeFileSync(
      path.join(tmpHome, "data", "atelier", "run", "atelierd.json"),
      JSON.stringify({ ui: `http://127.0.0.1:${port}`, boards: `http://127.0.0.1:${port}`, token: "tok123", pid: process.pid }),
    );

    mockState.spaces = [
      { id: "s1", active: true, tabs: [{ id: "tab1", name: "Chat 1" }, { id: "tab2", name: "Shell" }] },
    ];
    mockState.panes = [
      { pane: "p-chat", tab: "tab1", mod: "chat", focused: true },
      { pane: "p-raw", tab: "tab2", terminal: "t-raw", focused: false },
    ];
    mockState.agents = [
      { address: "t-host", space: "s1", status: "idle", focused: false, tab_name: "Chat 1", program: { key: "claude", name: "Claude Code" } },
      { address: "t-raw", space: "s1", status: "working", focused: false, tab_name: "Shell", program: { key: "codex", name: "Codex" } },
    ];
    mockState.shared.set("herdr-chat.panes", {
      "p-chat": { pane: "p-chat", chat: "c-chat", terminal: "t-host", provider: "claude", name: "Claude Code" },
    });
    mockState.focused = { space: "s1", tab: "tab1", pane: "p-chat", terminal: null };

    const app = new Atelier();
    app.tabs = new Map([["atelier:1", { id: "atelier:1", canvas: { id: "cv-1", path: "/tmp/design-canvas" } }]]);
    app.settings = { recent: [] };
    app.send_ = () => {};
    setupAtelierAgent(app);

    const list = app.agent.list();
    assert.equal(list.length, 2);
    const chatEntry = list.find((a) => a.isChat);
    assert.equal(chatEntry.key, "t-host");
    assert.equal(chatEntry.pane, "p-chat");
    assert.equal(chatEntry.chat, "c-chat");
    assert.equal(chatEntry.focused, true);
    assert.equal(app.agent.target().key, "t-host");

    const spawns = [];
    const cx = {
      notify() {},
      timer: { after(_ms, fn) { const t = setTimeout(() => fn(cx), 5); return { cancel() { clearTimeout(t); } }; } },
      spawn(fn) { spawns.push(fn(cx)); },
    };

    app.sendContextToChat(
      {
        type: "send-context",
        canvas: "cv-1",
        target: { session: "t-host", pane: "p-chat", isChat: true },
        items: [
          {
            id: "tray-1",
            kind: "shot",
            board: "home.dc.html",
            files: [{ role: "png", path: "/tmp/design-canvas/.atelier/shots/shot-1.png" }],
            anchors: [{ id: "home.dc.html#4", label: "CTA" }],
          },
        ],
      },
      "atelier:1",
      cx,
    );
    await Promise.all(spawns);

    const staged = mockState.shared.get("herdr-chat.stage");
    assert.equal(staged.length, 1);
    assert.equal(staged[0].source, "atelier");
    assert.equal(staged[0].title, "home.dc.html");
    assert.equal(staged[0].subtitle, "Atelier canvas");
    assert.equal(staged[0].pane, "p-chat");
    assert.equal(staged[0].chat, "c-chat");
    assert.deepEqual(staged[0].images, ["/tmp/design-canvas/.atelier/shots/shot-1.png"]);
    assert.ok(staged[0].text.includes("home.dc.html#4 (CTA)"));
    assert.deepEqual(mockState.runs, [{ name: "pane.focus", args: { pane: "p-chat" } }]);
    assert.equal(takenRequests.length, 1);
    assert.equal(takenRequests[0].auth, "Bearer tok123");
    assert.deepEqual(takenRequests[0].body, { canvas: "cv-1", ids: ["tray-1"] });

    // Format helper sanity check
    const formatted = formatAtelierStage(
      [{ kind: "rec", board: "flow.dc.html", seconds: 5, frames: 20, files: [{ role: "filmstrip", path: "/tmp/f.png" }, { role: "events", path: "/tmp/e.json" }], anchors: [] }],
      "/tmp/my-canvas",
    );
    assert.deepEqual(formatted.images, ["/tmp/f.png"]);
    assert.ok(formatted.text.includes("Recording (5s, 20 frames) on flow.dc.html"));
    assert.ok(formatted.text.includes("/tmp/e.json"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("usage-limits.open hides Browser, IosSim, and Atelier overlays and restores on closed", () => {
  resetEnv();
  const b = new Browser();
  const sim = new IosSim();
  sim.sock = {};
  sim.udid = "u1";
  sim.attached = { udid: "u1", width: 393, height: 852 };
  sim.root = { width: 400, height: 800 };
  sim.stage = { width: 380, height: 700 };
  sim.z = 1;
  sim.bar = 46;
  sim.screenRect = () => ({ x: 100, y: 100, w: 300, h: 600, vw: 1200, vh: 900, r: 20 });

  assert.equal(b.dialogOpen(), false);
  assert.equal(sim.usageLimitsOpen(), false);
  assert.equal(sim.visible(), true);
  assert.ok(N.wanted({ connected: true, rendered: true, place: { shown: true, top: 0, right: 0 }, dialog: N.dialogOpen(mockState.shared.get("usage-limits.open")), popped: false, menu: false, rect: { x: 0, y: 0, w: 500, h: 500 } }));

  mockState.shared.set("usage-limits.open", String(Date.now()));
  assert.equal(b.dialogOpen(), true);
  assert.equal(sim.usageLimitsOpen(), true);
  assert.equal(sim.visible(), false);
  assert.equal(N.wanted({ connected: true, rendered: true, place: { shown: true, top: 0, right: 0 }, dialog: N.dialogOpen(mockState.shared.get("usage-limits.open")), popped: false, menu: false, rect: { x: 0, y: 0, w: 500, h: 500 } }), null);

  mockState.shared.set("usage-limits.open", "closed");
  assert.equal(b.dialogOpen(), false);
  assert.equal(sim.usageLimitsOpen(), false);
  assert.equal(sim.visible(), true);
  assert.ok(N.wanted({ connected: true, rendered: true, place: { shown: true, top: 0, right: 0 }, dialog: N.dialogOpen(mockState.shared.get("usage-limits.open")), popped: false, menu: false, rect: { x: 0, y: 0, w: 500, h: 500 } }));
});

test("atelier/mod/main.js: tellAgent exposes hasChatMod and sendContextToChat honors focus:false & preferChat", () => {
  resetEnv();
  mockState.spaces = [{ id: "s1", active: true, tabs: [{ id: "tab1", name: "Chat 1" }, { id: "tab2", name: "Term" }] }];
  mockState.panes = [
    { pane: "p-chat", tab: "tab1", mod: "chat", focused: false },
    { pane: "p-term", tab: "tab2", terminal: "t-raw", focused: true },
  ];
  mockState.agents = [
    { address: "t-raw", space: "s1", status: "idle", focused: true, tab_name: "Term", program: { key: "claude", name: "Claude" } },
  ];
  mockState.shared.set("herdr-chat.panes", {
    "p-chat": { pane: "p-chat", chat: "c-chat", terminal: null, provider: "agy", name: "Antigravity" },
  });

  const app = new Atelier();
  const sent = [];
  app.send_ = (op) => sent.push(op);
  app.settings = { recent: [] };
  setupAtelierAgent(app);
  app.tabs = new Map([["atelier:1", { id: "atelier:1", canvas: { id: "cv-1", path: "/tmp/design-canvas" }, sentAgent: undefined }]]);
  app.tellAgent(app.getTab("atelier:1"));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].args.agent.hasChatMod, true);

  const cx = {
    notify() {},
    timer: { after() { return { cancel() {} }; } },
    spawn() {},
  };
  app.sendContextToChat(
    {
      type: "send-context",
      canvas: "cv-1",
      target: { session: "t-raw", isChat: false },
      preferChat: true,
      focus: false,
      items: [{ id: "el-1", kind: "el", name: "#18 Hero card", board: "home.dc.html", files: [], anchors: [{ id: "home.dc.html#18", label: "Hero card" }] }],
    },
    "atelier:1",
    cx,
  );
  const staged = mockState.shared.get("herdr-chat.stage");
  assert.equal(staged.length, 1);
  assert.equal(staged[0].pane, "p-chat");
  assert.equal(staged[0].focus, false);
  assert.equal(staged[0].title, "#18 Hero card");
  assert.deepEqual(mockState.runs, []);
});

// Host task budget (gpui-kit scheduler.rs: MAX_OUTSTANDING_TASKS_PER_RUNTIME = 1024). Every chat copy shares
// one runtime; each pending cx.spawn (until its promise settles), cx.sleep, live timer and pending host call
// (readTextFile, exec, hc, nextCommand, watchFolder, WebSocket.*) holds one slot. A chat that stays open must
// hold a bounded number, however long it runs. This file runs the real chat view (main.js) on a fake clock
// with a scheduler that counts slots as Herdr does.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// ---- the fake clock and the slot-counting scheduler ------------------------------------------------------

let now = 1_800_000_000_000;
const realNow = Date.now;
Date.now = () => now;

const LIMIT = 1024;
const slots = new Map(); // id → api
let nextSlot = 1;
// Herdr refuses a task past the limit at the call itself (a RangeError thrown, not a rejected promise).
const take = (api) => {
  if (slots.size >= LIMIT) throw new RangeError(`${api} exceeded the per-runtime outstanding host task limit of ${LIMIT}`);
  const id = nextSlot++;
  slots.set(id, api);
  return id;
};
const free = (id) => slots.delete(id);
// Another mod's tasks (the runtime is the window's, shared by every mod): while it hogs, every slot that comes
// free is taken again at the next turn of the event loop. The returned function gives them all back.
let hogged = null;
const refill = () => { if (hogged) while (slots.size < LIMIT) hogged.push(take("another mod")); };
const hog = () => { hogged = []; refill(); return () => { hogged.forEach(free); hogged = null; }; };
const census = () => {
  const by = {};
  for (const api of slots.values()) by[api] = (by[api] ?? 0) + 1;
  return { total: slots.size, by };
};

const queue = []; // {at, seq, fn}
let seq = 0;
const schedule = (ms, fn) => {
  const job = { at: now + Math.max(0, ms), seq: seq++, fn, dead: false };
  queue.push(job);
  return job;
};

const flush = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setImmediate(r)); refill(); } };

async function advance(ms) {
  const until = now + ms;
  for (;;) {
    queue.sort((a, b) => a.at - b.at || a.seq - b.seq);
    const i = queue.findIndex((j) => !j.dead);
    if (i < 0 || queue[i].at > until) break;
    const [job] = queue.splice(i, 1);
    now = Math.max(now, job.at);
    job.fn();
    await flush();
  }
  now = until;
  await flush();
}

// A host call: refused at once past the limit, else one slot until its promise settles.
function hostCall(api, start) {
  const id = take(api);
  return start().finally(() => free(id));
}

function makeCx() {
  const cx = {
    notify() {},
    bind_keys() {},
    paint_path: () => globalThis.__makeEl(),
    focus_handle: () => ({ focus() {}, is_focused: () => false }),
    open_url() {},
    spawn(fn) {
      const id = take("cx.spawn(fn)");
      let done = false;
      const end = () => { if (!done) { done = true; free(id); } };
      Promise.resolve().then(() => fn(cx)).then(end, end);
      return { cancel: end, is_done: () => done };
    },
    sleep(ms = 0) {
      const id = take("cx.sleep(ms)");
      return new Promise((r) => schedule(ms, () => { free(id); r(); }));
    },
    timer: {
      every(ms, fn) {
        const id = take("cx.timer.every(ms, fn)");
        let job = null;
        let live = true;
        const tick = () => { if (!live) return; try { fn(cx); } catch {} if (live) job = schedule(ms, tick); };
        job = schedule(ms, tick);
        return { cancel() { if (live) { live = false; free(id); if (job) job.dead = true; } }, is_done: () => !live };
      },
      after(ms, fn) {
        const id = take("cx.timer.after(ms, fn)");
        let live = true;
        const job = schedule(ms, () => { if (!live) return; live = false; free(id); try { fn(cx); } catch {} });
        return { cancel() { if (live) { live = false; free(id); job.dead = true; } }, is_done: () => !live };
      },
    },
  };
  return cx;
}

// ---- herdr, gpui and websocket stubs ------------------------------------------------------------------------

function makeElement() {
  return new Proxy({}, { get: (_t, prop) => (prop === "then" ? undefined : () => makeElement()) });
}
class FakeState {
  constructor(o = {}) { this._value = o.value ?? ""; this._range = { start: 0, end: 0 }; }
  static new(o) { return new FakeState(o); }
  on() { return true; }
  set_auto_grow() {} set_rows() {} set_soft_wrap() {}
  value() { return this._value; }
  content() { return { text: this._value, tokens: [] }; }
  tokens() { return []; }
  selected_range() { return { ...this._range }; }
  set_selected_range(r) { this._range = r; }
  set_value(v) { this._value = typeof v === "string" ? v : v?.text ?? ""; }
  replace() {} replace_with_token() {} replace_range_with_token() {}
  focus() {} blur() {} release() { return true; }
}

const world = {
  files: new Map(), // path → text (readTextFile)
  terminals: [],
  panes: [],
  spaces: [],
  focused: null,
  doc: { spaces: [] },
  hostUp: false, // a host answers on the registry's wsPort
  sockets: [],
};

const H = (globalThis.__hostTasks = {
  readTextFile: (p) => hostCall("readTextFile", () => Promise.resolve(world.files.has(p) ? world.files.get(p) : null)),
  writeTextFile: (p, t) => hostCall("writeTextFile", () => Promise.resolve(world.files.set(p, t) && null)),
  exec: (cmd, args = []) => {
    // hostpane.js rpc(): `hc connect` with doc.get / doc.set
    const line = args.join(" ");
    let stdout = "";
    if (/hc connect/.test(line)) {
      const m = /"id":2,"method":"([^"]+)"/.exec(line);
      stdout = JSON.stringify({ jsonrpc: "2.0", id: 2, result: m?.[1] === "doc.get" ? { value: world.doc, version: 1 } : { version: 2 } });
    } else if (cmd === "/bin/pwd") stdout = "/h\n";
    return hostCall("exec", () => Promise.resolve({ code: 0, stdout, stderr: "" }));
  },
  hc: (args) => hostCall("hc", () => Promise.resolve({ code: 0, stdout: args?.[0] === "run" ? JSON.stringify({ address: "t-host" }) : "", stderr: "" })),
  nextCommand: () => hostCall("nextCommand", () => new Promise(() => {})), // no command comes
  watchFolder: () => {
    let resolve;
    const p = hostCall("watchFolder", () => new Promise((r) => (resolve = r)));
    return Object.assign(p, { cancel: () => resolve([]) });
  },
  wsConnect: (url) => {
    if (!world.hostUp) return hostCall("WebSocket.connect(url)", () => Promise.reject(new Error(`WebSocket connection failed: connecting to WebSocket host ${url} failed: Connection refused (os error 61)`)));
    const s = { closed: false, reads: [], inbox: [] };
    const settleReads = () => {
      while (s.reads.length && (s.inbox.length || s.closed)) {
        const r = s.reads.shift();
        if (s.inbox.length) r.resolve(s.inbox.shift());
        else r.reject(new Error("WebSocket closed by this endpoint"));
      }
    };
    const ws = {
      write(text) {
        return hostCall("WebSocket.write(data)", () => {
          if (s.closed) return Promise.reject(new Error("WebSocket connection is closed"));
          const rec = JSON.parse(text);
          if (rec.t === "hello") s.inbox.push(JSON.stringify({ t: "welcome", v: 1, host: { pid: 1 } }));
          if (rec.t === "req") s.inbox.push(JSON.stringify({ t: "res", id: rec.id, ok: true, data: {} }));
          queueMicrotask(settleReads);
          // Herdr settles an actor's reply on a 10 ms poll (scheduler.rs actor_deferred).
          return new Promise((r) => schedule(10, r));
        });
      },
      read() {
        return hostCall("WebSocket.read()", () => new Promise((resolve, reject) => { s.reads.push({ resolve, reject }); settleReads(); }));
      },
      close() {
        const p = hostCall("WebSocket.close()", () => Promise.resolve());
        s.closed = true;
        ws.closedByClient = true;
        queueMicrotask(settleReads);
        return p;
      },
      drop() { s.closed = true; settleReads(); }, // the host goes away
      push(rec) { if (!s.closed) { s.inbox.push(JSON.stringify(rec)); settleReads(); } }, // a record from the host
    };
    return hostCall("WebSocket.connect(url)", () => { world.sockets.push(ws); return Promise.resolve(ws); });
  },
  fs: (op) => hostCall(`fs.${op}`, () => Promise.resolve()),
});

const STUBS = {
  "gpui-kit": `
    export class View {}
    export const div = () => globalThis.__makeEl();
    export const svg = () => globalThis.__makeEl();
    export const image = () => globalThis.__makeEl();
    export const Background = { solid: () => ({ opacity() { return this; }, color_space() { return this; } }), stop: () => ({}), linear_gradient: () => ({ opacity() { return this; }, color_space() { return this; } }) };
    const pb = () => { const b = new Proxy({}, { get: (_t, k) => (k === "build" ? () => ({}) : () => b) }); return b; };
    export const PathBuilder = { fill: pb, stroke: pb };`,
  "gpui-base": `
    const el = () => globalThis.__makeEl();
    export const v_flex = el, h_flex = el;
    export const Popup = { new: el }, Popover = { new: el }, Input = { new: el }, Textarea = { new: el }, Slider = { new: el };
    export const SliderTrack = { new: el }, SliderIndicator = { new: el }, SliderThumb = { new: el };
    export const InputState = { new: (o) => new globalThis.__FakeState(o) };
    export const TextareaState = globalThis.__FakeState, SliderState = globalThis.__FakeState;
    export const TextView = { markdown: el, html: el };
    export const Scrollbar = { vertical: el, horizontal: el };`,
  "gpui-fps": `export const fps_monitor = () => globalThis.__makeEl();`,
  websocket: `export const WebSocket = { connect: (u) => globalThis.__hostTasks.wsConnect(u) };`,
  "fs/promises": `
    const h = globalThis.__hostTasks;
    export const mkdir = () => h.fs("mkdir"), writeFile = () => h.fs("writeFile"), unlink = () => h.fs("unlink");`,
  herdr: `
    const h = globalThis.__hostTasks, w = globalThis.__world;
    export const agents = () => [];
    export const appHome = () => "/h";
    export const checking = () => false;
    export const closeOverlay = () => {};
    export const exec = (...a) => h.exec(...a);
    export const focused = () => w.focused;
    export const hc = (...a) => h.hc(...a);
    export const home = () => "/home/u";
    export const layout = () => null;
    export const nextCommand = () => h.nextCommand();
    export const notify = () => {};
    export const openOverlay = () => null;
    export const panes = () => w.panes;
    export const pickFolder = async () => null;
    export const props = () => globalThis.__props ?? {};
    export const readTextFile = (p) => h.readTextFile(p);
    export const writeTextFile = (p, t) => h.writeTextFile(p, t);
    export const run = () => null;
    export const settings = () => ({});
    export const setShared = () => {};
    export const shared = () => undefined;
    export const spaces = () => w.spaces;
    export const terminals = () => w.terminals;
    export const theme = () => new Proxy({}, { get: () => "#888" });
    export const updates = () => ({});
    export const window = () => ({ active: true, visible: true });
    export const watchFolder = (...a) => h.watchFolder(...a);`,
};

globalThis.__makeEl = makeElement;
globalThis.__FakeState = FakeState;
globalThis.__world = world;

registerHooks({
  resolve: (s, c, next) => (s in STUBS ? { shortCircuit: true, url: `stub://${s}` } : next(s, c)),
  load: (u, c, next) => (u.startsWith("stub://") ? { shortCircuit: true, format: "module", source: STUBS[u.slice(7)] } : next(u, c)),
});

const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");

// ---- scenarios ------------------------------------------------------------------------------------------------

const CHAT = "c-probe";
const REG = `/h/data/herdr-chat/chats/${CHAT}.json`;

function reset() {
  world.files = new Map([["/h/mods/chat/config.json", JSON.stringify({ host: "/bin/herdr-chat-host", node: "/bin/node" })]]);
  world.terminals = [];
  world.panes = [];
  world.spaces = [];
  world.focused = null;
  world.doc = { spaces: [] };
  world.hostUp = false;
  world.sockets = [];
}

// The chat's pane in its tab, in panes() and the layout document.
function placeChat() {
  world.spaces = [{ id: "s1", name: "S", tabs: [{ id: "tab1", name: "T" }] }];
  world.panes = [{ pane: "p-chat", tab: "tab1", mod: "chat" }];
  world.doc = { spaces: [{ id: "s1", tabs: [{ id: "tab1", root: { id: "p-chat", content: { mod: "chat", props: { chat: CHAT } } } }] }] };
  world.focused = { pane: "p-chat", tab: "tab1" };
}

function hostRegistry() {
  world.files.set(REG, JSON.stringify({ chat: CHAT, port: 5000, wsPort: 5001, pid: 42, token: "x", terminal: "t-host" }));
  world.terminals = [{ address: "t-host", state: "live", argv: ["/bin/herdr-chat-host"], labels: { "herdr-chat.chat": CHAT, "herdr-chat.role": "host", "herdr.tab": "tab1", "herdr.space": "s1" } }];
}

async function openChat() {
  globalThis.__props = { chat: CHAT, cwd: "/proj", provider: "claude" };
  const v = new HerdrChat();
  v.firstSlot = nextSlot;
  v.init(globalThis.__props, makeCx());
  await advance(50);
  return v;
}

// Closing a copy cancels every task it started (gpui-kit: a root view's drop cancels its application generation).
async function closeChat(v) {
  v.close();
  for (const id of [...slots.keys()]) if (id >= v.firstSlot) free(id);
  await advance(1000);
}

// Slots after `warm`, then after `long` more: a chat that holds steady takes no more over time.
async function growth(v, { warm = 60_000, long = 600_000, step } = {}) {
  await advance(warm);
  const a = census();
  if (step) for (let t = 0; t < long; t += 1000) { step(t); await advance(1000); }
  else await advance(long);
  const b = census();
  return { a, b };
}

test("a chat waiting for its tab holds a steady number of host tasks", async () => {
  reset();
  const v = await openChat();
  const { a, b } = await growth(v);
  await closeChat(v);
  assert.ok(b.total <= a.total + 2, `slots grew from ${a.total} to ${b.total}: ${JSON.stringify(b.by)}`);
});

test("a connected chat holds a steady number of host tasks", async () => {
  reset();
  placeChat();
  hostRegistry();
  world.hostUp = true;
  const v = await openChat();
  const { a, b } = await growth(v);
  await closeChat(v);
  assert.ok(b.total <= a.total + 2, `slots grew from ${a.total} to ${b.total}: ${JSON.stringify(b.by)}`);
});

test("a chat whose host is down holds a steady number of host tasks", async () => {
  reset();
  placeChat();
  hostRegistry();
  world.hostUp = false;
  const v = await openChat();
  const { a, b } = await growth(v);
  await closeChat(v);
  assert.ok(b.total <= a.total + 2, `slots grew from ${a.total} to ${b.total}: ${JSON.stringify(b.by)}`);
});

test("a chat whose link drops again and again holds a steady number of host tasks", async () => {
  reset();
  placeChat();
  hostRegistry();
  world.hostUp = true;
  const v = await openChat();
  const { a, b } = await growth(v, { step: (t) => { if (t % 5000 === 0) for (const s of world.sockets) s.drop(); } });
  await closeChat(v);
  assert.ok(b.total <= a.total + 2, `slots grew from ${a.total} to ${b.total}: ${JSON.stringify(b.by)}`);
});

test("a connected chat that streams and renders holds a steady number of host tasks", async () => {
  reset();
  placeChat();
  hostRegistry();
  world.hostUp = true;
  const v = await openChat();
  let seq = 1;
  const live = () => world.sockets.at(-1);
  live().push({ t: "snapshot", seq, state: { phase: "idle", cwd: "/proj" }, items: [{ id: "u1", kind: "user", text: "hi", source: "composer" }] });
  await advance(100);
  const cx = makeCx();
  const step = (t) => {
    const phase = t % 20000 < 15000 ? "working" : "idle";
    live().push({ t: "patch", seq: ++seq, state: { phase }, upsert: [{ id: `a${Math.floor(t / 20000)}`, kind: "assistant", text: `answer ${t}`, streaming: phase === "working" }] });
    for (let i = 0; i < 5; i++) v.render(cx);
  };
  const { a, b } = await growth(v, { step });
  await closeChat(v);
  assert.ok(b.total <= a.total + 2, `slots grew from ${a.total} to ${b.total}: ${JSON.stringify(b.by)}`);
});

test("opening and closing chats gives every task back", async () => {
  reset();
  placeChat();
  hostRegistry();
  world.hostUp = true;
  const before = census().total;
  for (let i = 0; i < 20; i++) {
    const v = await openChat();
    await advance(5000);
    await closeChat(v);
  }
  assert.equal(census().total, before, JSON.stringify(census().by));
});

// 2026-12-21 07:06Z: another mod had taken the window's 1024 slots; this chat's link ended in
// "loop error: WebSocket.close() exceeded the per-runtime outstanding host task limit of 1024" and the
// chat stayed "not connected to the host" after slots came free again.
test("a chat whose link ends while the window's task limit is reached reconnects once slots are free", async () => {
  reset();
  placeChat();
  hostRegistry();
  world.hostUp = true;
  const v = await openChat();
  await advance(5000);
  assert.equal(v.conn.status, "connected");
  const first = world.sockets.at(-1);
  first.push({ t: "snapshot", seq: 1, state: { phase: "idle", cwd: "/proj" }, items: [] });
  await advance(1000);
  const release = hog();
  first.push({ t: "patch", seq: 2, state: { phase: "working" } }); // the read takes it, the one after is refused
  await advance(10_000);
  // The link ended (its next read was refused) and so was its close: the chat says so, and holds on to the socket.
  assert.equal(v.conn.status, "reconnecting", "while no task is free the chat shows Reconnecting, not Connected");
  assert.ok(!first.closedByClient);
  release();
  await advance(10_000);
  // What the person saw: "send: not connected to the host".
  const sent = await v.conn.req("send", { text: "hi" }).then(() => "ok", (e) => e.message);
  assert.equal(sent, "ok", `after the limit: status ${v.conn.status}, link ${v.conn.link ? "open" : "none"}, sockets ${world.sockets.length}`);
  assert.ok(first.closedByClient, "the link the limit ended is closed once slots are free (its socket would stay open)");
  await closeChat(v);
});

test.after(() => { Date.now = realNow; });

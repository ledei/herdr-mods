// The pin's questions (step 17) in the chat screen: pins.js, questions.js, dialogs.js and main.js drawn against a
// recording GPUI stub, with the host's records as protocol.md v3.18 gives them. The host itself: tests/host/pin-questions.test.ts.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// An element that keeps its text children, id, handlers and colours, so a test can read what is drawn and press it.
function el() {
  const node = { text: [], kids: [], on: {} };
  const proxy = new Proxy(node, {
    get(target, prop) {
      if (prop === "then") return undefined;
      if (prop === "__node") return target;
      return (...args) => {
        const add = (c) => {
          if (c == null || c === false) return;
          if (typeof c === "string" || typeof c === "number") target.text.push(String(c));
          else if (c.__node) target.kids.push(c.__node);
        };
        if (prop === "id") target.id = args[0];
        else if (prop === "bg" || prop === "tooltip") target[prop] = args[0];
        else if (String(prop).startsWith("on_")) target.on[prop] = args.at(-1);
        else if (prop === "child") add(args[0]);
        else if (prop === "children") for (const c of args[0] ?? []) add(c);
        else if (prop === "when") return args[0] ? args[1](proxy) : proxy;
        return proxy;
      };
    },
  });
  return proxy;
}
const textOf = (n) => [...n.text, ...n.kids.flatMap(textOf)].join(" | ");
const all = (n) => [n, ...n.kids.flatMap(all)];
const byId = (n, id) => all(n).find((x) => x.id === id);

class FakeTextareaState {
  constructor(opts = {}) {
    this.placeholder = opts.placeholder ?? "";
    this._value = opts.value ?? "";
    this._tokens = [];
    this._range = { start: this._value.length, end: this._value.length };
    this._handlers = new Map();
    this.focused = false;
    this.released = false;
  }
  static new(opts) { return new FakeTextareaState(opts); }
  on(ev, fn) {
    if (!this._handlers.has(ev)) this._handlers.set(ev, []);
    this._handlers.get(ev).push(fn);
    return true;
  }
  emit(ev, payload = {}, cx = { notify() {} }) {
    for (const fn of this._handlers.get(ev) ?? []) fn(payload, cx);
  }
  set_auto_grow() {}
  set_rows() {}
  set_soft_wrap() {}
  value() { return this._value; }
  content() { return { text: this._value, tokens: this._tokens.map((t) => ({ range: { ...t.range }, token: { ...t.token } })) }; }
  tokens() { return this._tokens; }
  selected_range() { return { ...this._range }; }
  set_selected_range(r) {
    this._range = {
      start: Math.max(0, Math.min(this._value.length, r.start)),
      end: Math.max(0, Math.min(this._value.length, r.end)),
    };
  }
  set_value(next) {
    if (typeof next === "string") {
      this._value = next;
      this._tokens = [];
    } else {
      this._value = next?.text ?? "";
      this._tokens = (next?.tokens ?? []).map((t) => ({ range: { ...t.range }, token: { ...t.token } }));
    }
    this.set_selected_range({ start: this._value.length, end: this._value.length });
  }
  replace(text) {
    const { start, end } = this._range;
    this._value = this._value.slice(0, start) + text + this._value.slice(end);
    const pos = start + text.length;
    this._range = { start: pos, end: pos };
    this.emit("change");
  }
  replace_with_token(token) {
    const { start, end } = this._range;
    this._value = this._value.slice(0, start) + token.text + this._value.slice(end);
    const nextEnd = start + token.text.length;
    this._tokens.push({ range: { start, end: nextEnd }, token });
    this._range = { start: nextEnd, end: nextEnd };
  }
  replace_range_with_token(range, token) {
    if (range.start < 0 || range.end > this._value.length) throw new Error("out of bounds");
    this._value = this._value.slice(0, range.start) + token.text + this._value.slice(range.end);
    const nextEnd = range.start + token.text.length;
    this._tokens.push({ range: { start: range.start, end: nextEnd }, token });
  }
  focus() { if (!this.focused) { this.focused = true; this.emit("focus"); } }
  blur() { if (this.focused) { this.focused = false; this.emit("blur"); } }
  release() { this.released = true; return true; }
}

// The kit's one-line input tells of a `set_value` too: two fields that share their text must not answer each other for ever.
class FakeInput extends FakeTextareaState {
  static new(o) { return new FakeInput(o); }
  set_value(v) { super.set_value(v); this.emit("change", {}, mkcx()); }
  type(v) { this._value = v; this.emit("change", {}, mkcx()); }
}

const STUB_EXPORTS = {
  "gpui-kit": `
    export class View {}
    export const div = () => globalThis.__makeEl();
    export const svg = () => globalThis.__makeEl();
    export const image = () => globalThis.__makeEl();
    export const Background = {
      solid: () => ({ opacity() { return this; }, color_space() { return this; } }),
      stop: () => ({}),
      linear_gradient: () => ({ opacity() { return this; }, color_space() { return this; } }),
    };
    const makePathBuilder = () => {
      const b = {
        move_to() { return b; },
        line_to() { return b; },
        curve_to() { return b; },
        cubic_bezier_to() { return b; },
        arc_to() { return b; },
        add_polygon() { return b; },
        close() { return b; },
        dash_array() { return b; },
        build() { return { __path: true }; },
      };
      return b;
    };
    export const PathBuilder = { fill: makePathBuilder, stroke: makePathBuilder };
  `,
  "gpui-base": `
    export const v_flex = () => globalThis.__makeEl();
    export const h_flex = () => globalThis.__makeEl();
    export const Popup = { new: () => globalThis.__makeEl() };
    export const Popover = { new: () => globalThis.__makeEl() };
    export const InputState = { new: (o) => globalThis.__FakeInput.new(o) };
    export const Input = { new: () => globalThis.__makeEl() };
    export const TextareaState = globalThis.__FakeTA;
    export const Textarea = { new: () => globalThis.__makeEl() };
    export const TextView = { markdown: (id, text) => globalThis.__makeEl().id(id).child(text), html: () => globalThis.__makeEl() };
    export const Scrollbar = { vertical: () => globalThis.__makeEl(), horizontal: () => globalThis.__makeEl() };
    export const SliderState = globalThis.__FakeSlider;
    export const Slider = { new: () => globalThis.__makeEl() };
    export const SliderTrack = { new: () => globalThis.__makeEl() };
    export const SliderIndicator = { new: () => globalThis.__makeEl() };
    export const SliderThumb = { new: () => globalThis.__makeEl() };
  `,
  "gpui-fps": `export const fps_monitor = () => globalThis.__makeEl();`,
  "websocket": `export class WebSocket { static connect(...a) { return globalThis.__wsConnect(...a); } }`,
  "herdr": `
    export const agents = () => [];
    export const appHome = () => globalThis.__herdrHooks.appHome();
    export const checking = () => globalThis.__herdrHooks.checking();
    export const closeOverlay = () => {};
    export const exec = (...a) => globalThis.__herdrHooks.exec(...a);
    export const focused = () => globalThis.__herdrHooks.focused();
    export const hc = (...a) => globalThis.__herdrHooks.hc(...a);
    export const home = () => globalThis.__herdrHooks.home();
    export const knownAgents = async () => [];
    export const layout = () => globalThis.__herdrHooks.layout();
    export const nextCommand = async () => new Promise(() => {});
    export const notify = () => {};
    export const openOverlay = () => null;
    export const panes = () => globalThis.__herdrHooks.panes();
    export const pickFolder = (...a) => globalThis.__herdrHooks.pickFolder(...a);
    export const props = () => globalThis.__herdrHooks.props?.() ?? {};
    export const readTextFile = (p) => globalThis.__herdrHooks.readTextFile(p);
    export const run = (...a) => globalThis.__herdrHooks.run(...a);
    export const settings = () => ({});
    export const setShared = (k, v) => globalThis.__herdrHooks.setShared(k, v);
    export const shared = (k) => globalThis.__herdrHooks.shared(k);
    export const spaces = () => globalThis.__herdrHooks.spaces();
    export const terminals = () => globalThis.__herdrHooks.terminals();
    export const theme = () => ({
      background: "#111", foreground: "#eee", muted: "#888", dim: "#666", border: "#333",
      accent: "#48f", hover: "#222", selected: "#333", raised: "#222", surface: "#181818",
      popover: "#1c1c1c", input: "#333", solid: "#48f", solid_foreground: "#fff",
      blocked: "#fa0", ansi1: "#f44", ansi2: "#4f4", ansi3: "#ff4", ansi4: "#48f",
    });
    export const updates = () => globalThis.__herdrHooks.updates?.() ?? {};
    export const window = () => ({ active: true });
    export const watchFolder = (...a) => globalThis.__herdrHooks.watchFolder(...a);
  `,
};

globalThis.__makeEl = el;
globalThis.__FakeTA = FakeTextareaState;
globalThis.__FakeInput = FakeInput;
globalThis.__FakeSlider = class { static new() { return new this(); } on() {} release() {} };
globalThis.__herdrHooks = {
  appHome: () => "/tmp/herdr-app", home: () => "/tmp/user-home", checking: () => false, readTextFile: async () => null,
  exec: async () => ({ code: 0, stdout: "", stderr: "" }), hc: async () => ({ code: 0, stdout: "", stderr: "" }),
  terminals: () => [], panes: () => [], focused: () => null, watchFolder: () => Object.assign(Promise.resolve([]), { cancel() {} }),
  layout: () => null, spaces: () => [], pickFolder: async () => null, run: () => {}, setShared: () => {}, shared: () => undefined,
};
registerHooks({
  resolve: (s, c, next) => (s in STUB_EXPORTS ? { shortCircuit: true, url: `stub://${s}` } : next(s, c)),
  load: (u, c, next) => (u.startsWith("stub://") ? { shortCircuit: true, format: "module", source: STUB_EXPORTS[u.slice(7)] } : next(u, c)),
});
const { PinCard } = await import("../../herdr-app/mods/chat/pins.js");
const { DialogCard } = await import("../../herdr-app/mods/chat/dialogs.js");
const { Composer } = await import("../../herdr-app/mods/chat/composer.js");
const { Store } = await import("../../herdr-app/mods/chat/store.js");
const { default: HerdrChat } = await import("../../herdr-app/mods/chat/main.js");

const T = { background: "#111", foreground: "#eee", muted: "#888", dim: "#666", border: "#333", input: "#444", accent: "#48f", hover: "#222", selected: "#333", raised: "#222", surface: "#181818", solid: "#eee", solid_foreground: "#111", blocked: "#f00", done: "#3b7", ansi1: "#f44" };
function mkcx() { return { notify() {}, spawn(fn) { Promise.resolve().then(() => fn(this)); }, sleep: () => new Promise((r) => setTimeout(r, 1)), timer: { every() {}, after() {} } }; }
const settle = () => new Promise((r) => setTimeout(r, 20));

const part = (id, question, labels, o = {}) => ({ id, question, options: labels.map((label) => ({ label })), multiSelect: false, allowOther: true, ...o });
let at = 0;
// One record of `pins.questions`.
const q = (id, o = {}) => ({ id, asked: "wait", kind: "questions", title: "Claude Code has a question", questions: [part("q0", `${id}?`, ["Blue", "Green"])], at: 1000 + at++, state: "waiting", earlier: false, closed: false, private: false, ...o });
const left = (id, o = {}) => q(id, { asked: "pin", state: "open", ...o });
const pinsState = (questions, o = {}) => ({ poster: "", rev: 0, edited: null, undo: false, marks: [], unseen: 0, pins: [], waiting: 0, ...(questions ? { questions } : {}), ...o });

// A chat view with the pin and the real card. `questions` is newest first, as the host sends it; `reply(op, args)`
// answers an op. `dialog`: the record the card in the chat shows.
function chat(questions, { pins = {}, dialog = null, reply } = {}) {
  const v = new HerdrChat();
  v.chat = "c-test";
  v.provider = v.lastProvider = "claude";
  v.store = new Store();
  v.store.loaded = true;
  Object.assign(v.store.state, { providerName: "Claude Code", phase: "idle", dialog, dialogsPending: dialog ? 1 : 0, pins: pinsState(questions, pins) });
  v.composer = new Composer(mkcx(), { placeholder: "Message" });
  v.pinCard = new PinCard(v);
  v.pinCard.w = 900;
  v.pinCard.h = 700;
  v.dialog = new DialogCard(() => {}, () => {});
  v.debug = { mark() {}, trace: () => null };
  v.timeline = { toBottom() {}, trace() {}, sticky: true };
  v.ops = [];
  v.logLines = [];
  v.full = new Map();
  v.expanded = new Set();
  v.flashes = [];
  v.flash = (text) => v.flashes.push(text);
  v.revealMessage = (p) => v.reqs.push(["reveal", p]);
  v.openLink = (url) => v.reqs.push(["link", url]);
  v.conn = { status: "connected", provider: "claude", hostTerminal: () => ({ address: "t1", state: "live" }), close() {} };
  v.reqs = [];
  v.req = async (op, args) => {
    v.reqs.push([op, args]);
    return (await reply?.(op, args, v)) ?? (op === "pin_answer" ? { results: args.answers.map((a) => ({ question: a.question, result: a.late || !v.asks(a.question) ? "sent" : "answered" })) } : {});
  };
  v.asks = (id) => v.store.state.pins.questions?.find((x) => x.id === id)?.state === "waiting";
  v.sync = () => v.syncQuestions?.(mkcx());
  v.set = (next, state = {}) => { Object.assign(v.store.state, { pins: pinsState(next, pins), ...state }); v.sync(); };
  v.sync();
  return v;
}
const ops = (v, name) => v.reqs.filter(([op]) => op === name).map(([, a]) => a);
const draw = (v) => v.pinCard.view(T, mkcx()).map((e) => e.__node);
const open = (v) => { v.pinCard.toggle(mkcx()); return draw(v)[0]; };
const card = (v) => draw(v)[0];
const tabOf = (v) => draw(v).at(-1);
// The number on the closed tab: {n, red} or null. The dot: the agent changed something not seen.
const number = (v) => { const b = byId(tabOf(v), "pins-count"); return b ? { n: textOf(b), red: b.bg === T.blocked } : null; };
const dot = (v) => Boolean(byId(tabOf(v), "pins-dot"));
const press = async (v, id) => { const n = byId(card(v), id); assert.ok(n, `${id} is drawn`); n.on.on_click({}, mkcx()); await settle(); };

// ---------------------------------------------------------------- the number, the dot, the tabs

test("pin questions: a pin with only questions in it is shown, its number counts the open parts, red while an agent waits", () => {
  assert.deepEqual(draw(chat([])), []);
  const two = q("a", { questions: [part("q0", "Day?", ["Mon"]), part("q1", "Who?", ["All"])] });
  assert.deepEqual(number(chat([left("b"), two])), { n: "3", red: true });
  assert.deepEqual(number(chat([left("b")])), { n: "1", red: false });
  assert.deepEqual(number(chat([q("u", { state: "answered", delivery: "undelivered" })])), { n: "1", red: false }, "not delivered is still open");
  for (const closed of [{ state: "answered", delivery: "delivered" }, { state: "answered", delivery: "sending" }, { state: "declined" }, { state: "withdrawn" }, { state: "open", earlier: true }]) {
    assert.deepEqual(draw(chat([q("c", closed)])), [], JSON.stringify(closed));
  }
  assert.equal(number(chat([], { pins: { poster: "# Goal" } })), null);
});

test("pin questions: the agent's changes give a dot, never a number; the two can stand together", () => {
  const poster = chat([], { pins: { poster: "# Goal", unseen: 2 } });
  assert.deepEqual([number(poster), dot(poster)], [null, true]);
  const both = chat([left("b")], { pins: { unseen: 1 } });
  assert.deepEqual([number(both), dot(both)], [{ n: "1", red: false }, true]);
  assert.equal(dot(chat([left("b")])), false);
});

test("pin questions: the Questions tab is there only while one is open; opening lands on it", () => {
  const none = open(chat([q("d", { state: "declined" })], { pins: { poster: "# Goal" } }));
  assert.equal(byId(none, "pins-seg-questions"), undefined);
  const v = chat([left("b")], { pins: { poster: "# Goal" } });
  const c = open(v);
  assert.match(textOf(byId(c, "pins-seg-questions")), /Questions \| 1/);
  assert.match(textOf(c), /Answer when you like\. What the agent waits for comes first\./);
  assert.match(textOf(c), /b\?/);
});

test("pin questions: a question that comes never switches an open pin; the last one gone, the tab stays until another is pressed", async () => {
  const v = chat([], { pins: { poster: "# Goal" } });
  open(v);
  v.set([left("b")]);
  assert.match(textOf(card(v)), /Goal/, "still the poster");
  assert.ok(byId(card(v), "pins-seg-questions"));
  await press(v, "pins-seg-questions");
  v.set([left("b", { state: "withdrawn" })]);
  assert.match(textOf(card(v)), /No open questions\./);
  await press(v, "pins-seg-poster");
  assert.equal(byId(card(v), "pins-seg-questions"), undefined);
  v.pinCard.close(mkcx());
  assert.match(textOf(open(v)), /Goal/);
});

test("pin questions: an older host has no Questions tab", () => {
  const v = chat(null, { pins: { poster: "# Goal" } });
  const c = open(v);
  assert.equal(byId(c, "pins-seg-questions"), undefined);
  assert.equal(number(v), null);
});

// The pin's questions (step 17) in the chat screen: pins.js, questions.js, dialogs.js and main.js drawn against a
// recording GPUI stub, with the host's records as protocol.md v3.18 gives them. The host itself: tests/host/pin-questions.test.ts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
        else if (["bg", "tooltip", "text_color", "min_h", "pr", "mr"].includes(prop)) target[prop] = args[0];
        else if (prop === "on_action") target.on[args[0]] = args[1];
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
  value() { if (this.released) throw new Error("read after release"); return this._value; }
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
}
FakeTextareaState.prototype.type = function (v) { this._value = v; this.emit("change", {}, mkcx()); };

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
    export const Input = { new: (state) => globalThis.__field(state) };
    export const TextareaState = globalThis.__FakeTA;
    export const Textarea = { new: (state) => globalThis.__field(state) };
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
globalThis.__field = (state) => { const e = el(); e.__node.state = state; return e; };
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
  v.timeline = { toBottom() {}, trace() {}, sticky: true, scale: () => 1 };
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
  v.sync = () => v.syncDialog?.();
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

// ---------------------------------------------------------------- the Questions pane

const pane = (v) => textOf(card(v));
// The text field drawn for a question's part.
const field = (v, id, k = "q0") => all(byId(card(v), `pins-other-${id}-${k}`) ?? { kids: [] }).find((n) => n.state)?.state;
const type = async (v, id, text, k = "q0") => { const f = field(v, id, k); assert.ok(f, `a field for ${id} ${k}`); f.type(text); await settle(); };
const pick = (v, id, i, k = "q0") => press(v, `pins-q-${id}-${k}-${i}`);
const sent = (v) => ops(v, "pin_answer").flatMap((a) => a.answers);
const WARN = /Claude Code no longer waits\. Your answer goes into the chat as a message\./;

test("pin questions: what the agent waits for comes first, each group oldest first, with what was asked and when", () => {
  const v = chat([
    left("new-left", { at: Date.now() }),
    q("new-wait", { at: 5000, item: "a1" }),
    q("old-wait", { at: 2000 }),
    left("old-left", { at: 1000, title: "t", questions: [part("q0", "old-left?", [], { options: [{ label: "Blue", description: "As the others", recommended: true }] })] }),
  ]);
  open(v);
  const text = pane(v);
  const order = ["The agent waits for this", "old-wait?", "new-wait?", "When you have time", "old-left?", "new-left?"].map((w) => text.indexOf(w));
  assert.ok(order.every((n, i) => n >= 0 && (!i || n > order[i - 1])), `${order}`);
  assert.match(text, /As the others/);
  assert.match(text, /Just now/);
  assert.match(text, /Asked \d\d:\d\d/);
  const has = (id) => ({ no: Boolean(byId(card(v), `pins-no-${id}`)), show: Boolean(byId(card(v), `pins-show-${id}`)) });
  assert.deepEqual(has("new-wait"), { no: true, show: true });
  assert.deepEqual(has("old-wait"), { no: true, show: false }, "nothing to scroll to");
  assert.deepEqual(has("new-left"), { no: false, show: false }, "one it never waited for has no no");
});

test("pin questions: Show in chat reveals the message before the question; a link opens through the chat's own opener", async () => {
  const v = chat([q("a", { item: "a7", questions: [part("q0", "See [the plan](https://example.com/p) ![x](https://example.com/x.png) <img src=y>", ["Yes"])] })]);
  open(v);
  await press(v, "pins-show-a");
  assert.deepEqual(v.reqs.at(-1), ["reveal", { item: "a7" }]);
  const title = byId(card(v), "pins-qt-a-q0");
  assert.doesNotMatch(textOf(title), /!\[x\]|<img/, "nothing is loaded and no HTML is read");
  title.on.on_link_click("https://example.com/p", mkcx());
  assert.deepEqual(v.reqs.at(-1), ["link", "https://example.com/p"]);
});

test("pin questions: two parts asked together are sent together, when both have an answer", async () => {
  const two = q("a", { questions: [part("q0", "Day?", ["Mon", "Fri"]), part("q1", "Who?", ["Support", "All"], { multiSelect: true })] });
  const v = chat([two]);
  open(v);
  await pick(v, "a", 0);
  await press(v, "pins-send");
  assert.deepEqual(sent(v), [], "one part has no answer yet");
  await pick(v, "a", 0, "q1");
  await type(v, "a", "Sales", "q1");
  assert.match(textOf(byId(card(v), "pins-send")), /Send 2 answers/);
  await press(v, "pins-send");
  assert.deepEqual(ops(v, "pin_answer"), [{ answers: [{ question: "a", answers: { q0: "Mon", q1: ["Support", "Sales"] } }] }]);
});

test("pin questions: one button sends all that are ready, in one op, and counts whole groups", async () => {
  const two = q("two", { questions: [part("q0", "Day?", ["Mon"]), part("q1", "Who?", ["All"])] });
  const v = chat([left("c"), left("b"), two]);
  open(v);
  assert.match(textOf(byId(card(v), "pins-send")), /Send answer/);
  await pick(v, "two", 0);
  await pick(v, "b", 1);
  assert.match(textOf(byId(card(v), "pins-send")), /Send 1 of 4 answers/, "half a group counts nothing");
  await pick(v, "two", 0, "q1");
  assert.match(textOf(byId(card(v), "pins-send")), /Send 3 of 4 answers/);
  await press(v, "pins-send");
  assert.deepEqual(ops(v, "pin_answer").map((a) => a.answers.map((x) => x.question)), [["two", "b"]]);
});

test("pin questions: a pick and own words exclude each other where one is asked", async () => {
  const v = chat([left("a")]);
  open(v);
  await pick(v, "a", 1);
  await type(v, "a", "Red");
  await press(v, "pins-send");
  assert.deepEqual(sent(v), [{ question: "a", answers: { q0: "Red" } }]);
});

test("pin questions: Pi's select, confirm, input and editor are answered in the pin, each in its own form", async () => {
  const pi = (id, kind, o) => q(id, { kind, questions: undefined, title: `${id}?`, ...o });
  const v = chat([
    pi("edit", "editor", { prefill: "draft", private: true }),
    pi("in", "input", { placeholder: "Branch name", private: true }),
    pi("yes", "confirm", { message: "It can't be undone" }),
    pi("sel", "select", { options: ["One", "Two"] }),
  ]);
  open(v);
  assert.match(pane(v), /It can't be undone/);
  assert.match(textOf(byId(card(v), "pins-send")), /Send answer/);
  await press(v, "pins-send");
  assert.deepEqual(sent(v), [], "a prefilled editor nobody touched is not an answer");
  await pick(v, "sel", 1, "v");
  await pick(v, "yes", 1, "v");
  await type(v, "in", " feature/x ", "v");
  await type(v, "edit", "draft\n  more", "v");
  await press(v, "pins-send");
  assert.deepEqual(sent(v), [{ question: "sel", value: "Two" }, { question: "yes", confirmed: false }, { question: "in", value: " feature/x " }, { question: "edit", value: "draft\n  more" }]);
});

test("pin questions: Don't answer says no; the list then says you didn't", async () => {
  const v = chat([q("a")]);
  open(v);
  await press(v, "pins-no-a");
  assert.deepEqual(ops(v, "pin_decline"), [{ question: "a" }]);
  v.set([q("a", { state: "declined", closedAt: 5000 })]);
  assert.match(pane(v), /Answered \| .*a\?.*You didn’t answer/);
});

test("pin questions: one the agent no longer waits for says the answer goes as a message, and only then is it sent late", async () => {
  const v = chat([q("w"), q("e", { state: "open", ended: "turn" })]);
  open(v);
  assert.match(textOf(byId(card(v), "pins-card-e")), WARN);
  assert.doesNotMatch(textOf(byId(card(v), "pins-card-w")), WARN);
  assert.ok(byId(card(v), "pins-no-e"), "one it has stopped waiting for can still hear no");
  await pick(v, "w", 0);
  await pick(v, "e", 0);
  await press(v, "pins-send");
  assert.deepEqual(sent(v).map((a) => [a.question, a.late ?? false]), [["w", false], ["e", true]]);
  // One left with `pin ask` was never waited for.
  const l = chat([left("l")]);
  open(l);
  assert.doesNotMatch(pane(l), WARN);
  await pick(l, "l", 0);
  await press(l, "pins-send");
  assert.equal("late" in sent(l)[0], false);
});

test("pin questions: too late just before the press: nothing goes, the words stay, the warning shows, a new press sends it late", async () => {
  const why = "Claude Code no longer waits for this answer. Sent now, it goes into the chat as a message.";
  const v = chat([q("a")], { reply: (op, args) => (op === "pin_answer" ? { results: [{ question: "a", result: args.answers[0].late ? "sent" : "too_late", why }] } : {}) });
  open(v);
  await type(v, "a", "my own words");
  await press(v, "pins-send");
  assert.equal(field(v, "a").value(), "my own words");
  assert.match(textOf(byId(card(v), "pins-card-a")), WARN);
  assert.ok(pane(v).includes(why));
  assert.equal(sent(v).length, 1, "it was not sent again by itself");
  await press(v, "pins-send");
  assert.deepEqual(sent(v).at(-1), { question: "a", answers: { q0: "my own words" }, late: true });
});

test("pin questions: what each result does to the typed words", async () => {
  for (const [result, keeps] of [["earlier", true], ["undelivered", true], ["closed", false]]) {
    const v = chat([left("a")], { reply: (op) => (op === "pin_answer" ? { results: [{ question: "a", result, why: `why ${result}` }] } : {}) });
    open(v);
    await type(v, "a", "kept?");
    await press(v, "pins-send");
    assert.equal(field(v, "a").value(), keeps ? "kept?" : "", result);
    assert.ok(pane(v).includes(`why ${result}`) || v.flashes.includes(`why ${result}`), `${result}: says why`);
  }
});

test("pin questions: an op that fails keeps the words and says why, for an answer and for Don't answer", async () => {
  const v = chat([q("a")], { reply: () => { throw new Error("the pins file can't be written"); } });
  open(v);
  await type(v, "a", "still here");
  await press(v, "pins-send");
  assert.equal(field(v, "a").value(), "still here");
  assert.match(pane(v), /the pins file can't be written/);
  await press(v, "pins-no-a");
  assert.match(pane(v), /the pins file can't be written/);
  assert.equal(field(v, "a").value(), "still here");
});

test("pin questions: two presses before the host answers send once", async () => {
  let done;
  const v = chat([left("a")], { reply: (op) => (op === "pin_answer" ? new Promise((r) => { done = r; }) : {}) });
  open(v);
  await pick(v, "a", 0);
  byId(card(v), "pins-send").on.on_click({}, mkcx());
  byId(card(v), "pins-send").on.on_click({}, mkcx());
  await settle();
  assert.equal(sent(v).length, 1);
  done({ results: [{ question: "a", result: "sent" }] });
});

test("pin questions: the answered list holds the newest five, with what each became", () => {
  const done = (id, o) => q(id, { state: "answered", delivery: "delivered", closedAt: o.closedAt, answer: { answers: { q0: `${id}-answer` } }, ...o });
  const v = chat([
    left("o"),
    done("sending", { closedAt: undefined, delivery: "sending" }),
    q("gone", { state: "withdrawn", closedAt: 900 }),
    done("secret", { closedAt: 800, private: true, answer: undefined }),
    done("edited", { closedAt: 700, answer: undefined }),
    done("five", { closedAt: 600 }),
    done("six", { closedAt: 100 }),
  ]);
  open(v);
  const text = pane(v);
  assert.match(text, /sending-answer.*On its way\./);
  assert.match(text, /gone\?.*Not needed any more/);
  assert.match(text, /secret\?.*Answered\. Your answer isn’t saved here\./);
  assert.match(text, /edited\?.*Answered with your edited message\./);
  assert.match(text, /five-answer/);
  assert.doesNotMatch(text, /six-answer/);
  const change = (id) => Boolean(byId(card(v), `pins-change-${id}`));
  assert.deepEqual(["sending", "gone", "secret", "edited", "five"].map(change), [false, false, true, true, true]);
});

test("pin questions: one from another conversation says so, takes no answer and is not counted", () => {
  const v = chat([left("b"), left("e", { earlier: true })]);
  open(v);
  assert.match(textOf(byId(card(v), "pins-card-e")), /Asked in another conversation\. Open that one to answer\./);
  assert.equal(byId(card(v), "pins-q-e-q0-0"), undefined);
  assert.equal(field(v, "e"), undefined);
  assert.match(textOf(byId(card(v), "pins-seg-questions")), /Questions \| 1/);
});

test("pin questions: Change opens a question again with the old answer, and sends it as a change", async () => {
  const v = chat([q("a", { state: "answered", delivery: "delivered", closedAt: 5, answer: { answers: { q0: "Green" } } })], { pins: { poster: "# Goal" } });
  open(v);
  v.pinCard.tab = "questions"; // where the person was when its last question closed
  await press(v, "pins-change-a");
  assert.match(textOf(byId(card(v), "pins-card-a")), WARN, "the agent waited for it once: it goes as a message");
  assert.match(textOf(byId(card(v), "pins-seg-questions")), /Questions \| 1/);
  await press(v, "pins-send");
  assert.deepEqual(sent(v), [{ question: "a", change: true, late: true, answers: { q0: "Green" } }]);
});

test("pin questions: Change left as it was is forgotten when the pin closes; a changed one is kept", async () => {
  const rec = left("a", { state: "answered", delivery: "delivered", closedAt: 5, answer: { answers: { q0: "my words" } } });
  const v = chat([rec], { pins: { poster: "# Goal" } });
  open(v);
  v.pinCard.tab = "questions";
  await press(v, "pins-change-a");
  v.pinCard.close(mkcx());
  assert.equal(number(v), null);
  open(v);
  v.pinCard.tab = "questions";
  await press(v, "pins-change-a");
  await type(v, "a", "other words");
  v.pinCard.close(mkcx());
  assert.deepEqual(number(v), { n: "1", red: false });
  open(v);
  assert.equal(field(v, "a").value(), "other words");
});

test("pin questions: not delivered has Send again when the answer is kept, else the form again", async () => {
  const un = (id, o) => q(id, { state: "answered", delivery: "undelivered", ...o });
  const v = chat([un("p", { private: true }), un("ed", {}), un("k", { answer: { answers: { q0: "Green" } } })]);
  open(v);
  assert.match(textOf(byId(card(v), "pins-card-k")), /Green.*Not delivered\./);
  assert.match(textOf(byId(card(v), "pins-card-k")), WARN);
  assert.equal(field(v, "k"), undefined);
  for (const id of ["p", "ed"]) {
    assert.equal(byId(card(v), `pins-again-${id}`), undefined, id);
    assert.ok(field(v, id), `${id}: the form again`);
    assert.match(textOf(byId(card(v), `pins-card-${id}`)), /Not delivered\./);
    assert.ok(byId(card(v), `pins-no-${id}`));
  }
  await press(v, "pins-again-k");
  assert.deepEqual(sent(v), [{ question: "k", again: true, late: true }]);
});

test("pin questions: a private answer is warned about, goes only in pin_answer and is cleared after", async () => {
  const v = chat([q("p", { kind: "input", questions: undefined, private: true, state: "open", ended: "restart" })]);
  open(v);
  assert.match(textOf(byId(card(v), "pins-card-p")), /no longer waits.*Don’t type a password: it would be visible there\./);
  await type(v, "p", "hunter2", "v");
  const f = field(v, "p", "v");
  measured(v);
  await press(v, "pins-send");
  assert.deepEqual(sent(v), [{ question: "p", late: true, value: "hunter2" }]);
  assert.equal(f.value(), "");
  assert.doesNotMatch(JSON.stringify([v.flashes, v.logLines, v.reqs.filter(([op]) => op !== "pin_answer")]), /hunter2/);
});

test("pin questions: half-typed words stay through a closed pin, another question and a redraw, until the question leaves", async () => {
  const v = chat([left("a")]);
  open(v);
  await type(v, "a", "half a sent");
  const f = field(v, "a");
  v.pinCard.close(mkcx());
  v.set([left("b"), left("a")], { dialog: null });
  open(v);
  assert.equal(field(v, "a").value(), "half a sent");
  v.set([left("b")]);
  assert.equal(f.released, true);
});

// ---------------------------------------------------------------- the card in the chat

// The record the card shows for a kept question, as the host makes it: the same id.
const dlg = (rec) => ({ id: rec.id, method: rec.kind, title: rec.title, ...(rec.kind === "questions" ? { questions: rec.questions } : { options: rec.options, prefill: rec.prefill }) });
const inChat = (v) => v.dialogView(T, { expanded: new Set(), openLink() {} }).__node;
const chatField = (v, k = "q0") => (k === "v" ? all(inChat(v)).find((n) => n.state)?.state : all(byId(inChat(v), `dlg-other-${k}`)).find((n) => n.state)?.state);
const hit = async (v, id) => { const n = byId(inChat(v), id); assert.ok(n, `${id} is on the card`); n.on.on_click({}, mkcx()); await settle(); };
// The chat drawn on the screen. The timeline's rows are not: a card scrolled out of view is such a row.
const redraw = (v) => {
  v.updater ??= { bar: () => null, dump: () => ({}), cfg: {} };
  v.prefs ??= { hiddenStatuses: [], widgetsOpen: {} };
  for (const k of ["groups", "groupAnims", "groupH", "codeViews", "outputViews", "codeSel", "copiedAt", "svgSizes", "queueCollapsed"]) v[k] ??= new Map();
  v.localBtwCards ??= [];
  Object.assign(v.timeline, { view: () => el(), rowsAt: () => 0, top: 0, viewH: 400, shown: 0 });
  v.renderChat(mkcx());
};
// The person presses a key after seeing the screen.
const act = async (v, name) => { redraw(v); v.action(name, mkcx()); await settle(); };
const asked = (rec, o = {}) => { const v = chat([rec], { dialog: dlg(rec), ...o }); v.composer.askCard = rec.kind === "questions" ? "questions" : null; return v; };


test("pin questions: each line of an agent's words is a text of its own, so no line can turn another into a picture", () => {
  const words = "Which one?\n    ![a](http://example.invalid/a.png)\nand `this\n![b](http://example.invalid/b.png) ` too\n    code\r![c](http://example.invalid/c.png)\r\nend";
  const v = chat([left("x", { questions: [part("q0", words, ["A"])] })]);
  const texts = all(open(v)).filter((n) => String(n.id ?? "").startsWith("pins-qt-x-q0")).map(textOf);
  assert.ok(texts.length >= 3, texts.join(" / "));
  for (const text of texts) {
    assert.doesNotMatch(text, /[\r\n]/);
    if (!/^(\t| {4})/.test(text)) assert.doesNotMatch(text, /(?<!&#33;)!\[/);
  }
});

test("pin questions: a private question says who asks and what each field is, also once answered", () => {
  const form = { private: true, title: "vault: Sign in to go on", questions: [part("key", "Paste it here", [], { header: "API key" })] };
  const v = chat([left("s", form), left("p", { title: "Claude Code has a question" })]);
  const c = open(v);
  assert.match(textOf(byId(c, "pins-card-s")), /vault: Sign in to go on.*API key.*Paste it here/s);
  assert.doesNotMatch(textOf(byId(c, "pins-card-p")), /Claude Code has a question/);
  v.set([left("s", { ...form, state: "declined" })]);
  assert.match(textOf(byId(card(v), "pins-done-s")), /vault: Sign in to go on/);
});
test("pin questions: the card in the chat and the one in the pin are the same question, pick and words", async () => {
  const v = asked(q("a"));
  open(v);
  await pick(v, "a", 1);
  await hit(v, "dlg-submit");
  assert.deepEqual(ops(v, "pin_answer"), [{ answers: [{ question: "a", answers: { q0: "Green" } }] }], "the card sends what the pin picked, through pin_answer");
  assert.deepEqual(ops(v, "dialog_answer"), []);
  const w = asked(q("b"));
  open(w);
  chatField(w).type("from the chat");
  assert.equal(field(w, "b").value(), "from the chat");
  field(w, "b").type("from the pin");
  assert.equal(chatField(w).value(), "from the pin");
  await hit(w, "dlg-q-q0-0");
  assert.equal(field(w, "b").value(), "", "a pick in the chat clears the words in the pin too");
});

test("pin questions: Pi's cards share their words with the pin and answer through pin_answer", async () => {
  const pi = (id, kind, o) => q(id, { kind, questions: undefined, title: `${id}?`, ...o });
  const input = asked(pi("in", "input", { private: true }));
  open(input);
  field(input, "in", "v").type("from the pin");
  assert.equal(chatField(input, "v").value(), "from the pin");
  await hit(input, "dlg-submit");
  assert.deepEqual(sent(input), [{ question: "in", value: "from the pin" }]);
  const sel = asked(pi("s", "select", { options: ["One", "Two"] }));
  await hit(sel, "dlg-opt-1");
  assert.deepEqual(sent(sel), [{ question: "s", value: "Two" }]);
  const yes = asked(pi("y", "confirm", {}));
  await hit(yes, "dlg-no");
  assert.deepEqual(sent(yes), [{ question: "y", confirmed: false }]);
});

test("pin questions: a text question takes the keyboard, but not from where the person types", () => {
  const ask = (id, kind = "input") => q(id, { kind, questions: undefined, title: `${id}?` });
  const comes = (v, rec, kept) => v.set([...kept, rec], { dialog: dlg(rec) });
  const fresh = (o) => {
    const v = chat([left("a")], { pins: { poster: "# Goal" }, ...o });
    v.toComposer = 0;
    v.dialog.focusComposer = () => v.toComposer++;
    return v;
  };
  for (const kind of ["input", "editor"]) {
    const idle = fresh();
    comes(idle, ask("port", kind), [left("a")]);
    assert.equal(idle.dialog.field.focused, true, `${kind}: nobody types`);
    idle.set([left("a")], { dialog: null });
    assert.equal(idle.toComposer, 1, "and gives it back");

    for (const [where, start] of [
      ["an answer in the pin", (v) => { open(v); field(v, "a").focus(); }],
      ["the poster's editor", (v) => { open(v); v.pinCard.tab = "poster"; v.pinCard.edit(mkcx()); }],
      ["a message", (v) => { v.composer.set("half a mess"); v.composer.focus(); }],
    ]) {
      const v = fresh();
      start(v);
      comes(v, ask("port", kind), [left("a")]);
      assert.equal(v.dialog.field.focused, false, `${kind}: ${where}`);
      v.set([left("a")], { dialog: null });
      assert.equal(v.toComposer, where === "a message" ? 1 : 0, `${kind} gone: ${where}`);
    }
    // The window went to the back in the middle of a sentence: every field is blurred, and the words wait there.
    for (const [where, start] of [
      ["an answer in the pin", (v) => { open(v); const f = field(v, "a"); f.focus(); f.type("half an ans"); f.blur(); }],
      ["a message", (v) => { v.composer.ta.focus(); v.composer.set("half a mess"); v.composer.ta.blur(); }],
    ]) {
      const v = fresh();
      start(v);
      comes(v, ask("port", kind), [left("a")]);
      assert.equal(v.dialog.field.focused, false, `${kind}, away from the window: ${where}`);
      v.focusInput();
      assert.equal(v.dialog.field.focused, false, `${kind}, back on the tab: ${where}`);
    }
    // Back on this tab, the keyboard goes to the half-written message too.
    const back = fresh();
    back.composer.set("half a mess");
    comes(back, ask("port", kind), [left("a")]);
    back.focusInput();
    assert.deepEqual([back.dialog.field.focused, back.composer.ta.focused], [false, true], `${kind}: back on the tab`);
    const shut = fresh();
    open(shut);
    field(shut, "a").focus();
    shut.pinCard.close(mkcx());
    comes(shut, ask("port", kind), [left("a")]);
    assert.equal(shut.dialog.field.focused, true, "the pin is closed: nobody types there");
  }
});

test("pin questions: a question that goes while its answer is being typed gives the next one no keyboard; an answered one does", async () => {
  const ask = (id, kind) => q(id, { kind, questions: undefined, title: `${id}?` });
  const plain = (id, method) => ({ id, method, title: `${id}?` }); // a question the pin doesn't keep
  for (const kind of ["input", "editor"]) {
    for (const [what, first, next, state] of [
      ["kept in the pin", ask("port", kind), ask("host", kind), (r) => ({ dialog: dlg(r) })],
      ["not kept", plain("port", kind), plain("host", kind), (r) => ({ dialog: r })],
    ]) {
      const kept = (...r) => (what === "not kept" ? [] : r);
      for (const answer of [false, true]) {
        const v = chat([]);
        v.toComposer = 0;
        v.dialog.focusComposer = () => v.toComposer++;
        v.set(kept(first), state(first));
        v.dialog.field.type("half");
        if (answer) v.answer("submit", null, mkcx());
        v.set(kept(next, { ...first, state: answer ? "answered" : "open" }), state(next));
        assert.equal(v.dialog.id, "host");
        assert.deepEqual([v.dialog.field.focused, v.toComposer], answer ? [true, 0] : [false, 1], `${kind}, ${what}, answered: ${answer}`);
      }
    }
    // It left the pin's list too: its field can't be read any more.
    const gone = chat([]);
    const port = ask("port", kind);
    gone.set([port], { dialog: dlg(port) });
    gone.dialog.field.type("half");
    const host = ask("host", kind);
    gone.set([host], { dialog: dlg(host) });
    assert.equal(gone.dialog.field.focused, false, `${kind}: left the list`);
    // The same question, known to the pin a moment later: still the one being answered.
    const late = chat([]);
    late.set([], { dialog: dlg(port) });
    late.dialog.field.type("h");
    late.set([port], { dialog: dlg(port) });
    assert.deepEqual([late.dialog.id, late.dialog.field.focused], ["port", true], `${kind}: the same question`);
  }
});

test("pin questions: an answer cut off is remembered until the person answers or sends something", async () => {
  const ask = (id, o = {}) => q(id, { kind: "input", questions: undefined, title: `${id}?`, ...o });
  const open1 = (r) => ({ ...r, state: "open" });
  const ways = [["a text question", ask("port"), (v) => v.dialog.field.type("half")],
    ["own words on a questions card", q("port"), (v) => { chatField(v).focus(); chatField(v).type("half"); chatField(v).blur(); }]];
  for (const [what, port, write] of ways) {
    const cut = () => {
      const v = chat([port], { dialog: dlg(port) });
      v.composer.ta.blur();
      write(v);
      v.set([open1(port)], { dialog: null }); // it timed out: the host says so at once, the next one comes later
      return v;
    };
    const host = ask("host");
    const next = (v) => { v.set([open1(port), host], { dialog: dlg(host) }); return v.dialog.field.focused; };
    assert.equal(next(cut()), false, `${what}: the next one waits for a click`);

    // Another tab and back is no click. Words in the new field mean that it was clicked.
    const away = cut();
    next(away);
    away.focusInput();
    assert.deepEqual([away.dialog.field.focused, away.composer.ta.focused], [false, true], `${what}: back on the tab it still waits`);
    away.dialog.field.type("bo");
    away.focusInput();
    assert.equal(away.dialog.field.focused, true, `${what}: back on the tab, its own words go on`);

    const sent = cut();
    sent.composer.set("never mind");
    sent.send(mkcx());
    sent.composer.set("");
    assert.equal(next(sent), true, `${what}: a message was sent`);

    const answered = cut();
    next(answered);
    answered.dialog.field.type("box");
    answered.answer("submit", null, mkcx());
    const third = ask("third");
    answered.set([open1(port), third], { dialog: dlg(third) });
    assert.equal(answered.dialog.field.focused, true, `${what}: the next one was answered`);

    // Return at the end of the cut-off answer allows nothing.
    const allow = cut();
    allow.set([open1(port)], { dialog: gate("p") });
    allow.composer.askCard = "permission";
    await act(allow, "herdrchat_enter");
    assert.equal(ops(allow, "dialog_answer").length, 0, `${what}: the first Return is swallowed`);
    await act(allow, "herdrchat_enter");
    assert.equal(ops(allow, "dialog_answer").length, 1, `${what}: the second one is meant`);

    // So do its digits and spaces: they go on in the message box, and its Return sends them there.
    const digits = cut();
    digits.set([open1(port)], { dialog: gate("p") });
    digits.composer.askCard = "permission";
    for (const key of ["digit_1", "space", "digit_2"]) await act(digits, `herdrchat_${key}`);
    assert.deepEqual([ops(digits, "dialog_answer").length, digits.composer.value], [0, "1 2"], `${what}: digits allow nothing and are not lost`);
  }
  // Answered in the pin, the card's words are no cut-off answer.
  const port = ask("port");
  const pinned = chat([port], { dialog: dlg(port) });
  open(pinned);
  await type(pinned, "port", "8080", "v");
  await press(pinned, "pins-send");
  pinned.pinCard.close(mkcx());
  const host = ask("host");
  pinned.set([{ ...port, state: "answered" }, host], { dialog: dlg(host) });
  assert.equal(pinned.dialog.field.focused, true, "answered in the pin");
});

test("pin questions: words typed in the card are the card's, with the pin open on Questions too", () => {
  const ask = (id) => q(id, { kind: "input", questions: undefined, title: `${id}?` });
  const start = () => {
    const port = ask("port");
    const v = chat([port], { dialog: dlg(port) });
    v.toComposer = 0;
    v.dialog.focusComposer = () => v.toComposer++;
    open(v);
    return { v, port };
  };
  const out = ({ v, port }) => v.set([{ ...port, state: "open" }], { dialog: null }); // it timed out

  const back = start();
  back.v.dialog.field.type("half an ans");
  back.v.dialog.field.blur(); // to another Herdr tab
  back.v.focusInput();
  assert.deepEqual([back.v.dialog.field.focused, back.v.composer.ta.focused], [true, false], "back on the tab: the answer goes on");

  const same = start();
  same.v.dialog.field.blur();
  field(same.v, "port", "v").focus();
  field(same.v, "port", "v").type("half an ans");
  field(same.v, "port", "v").blur();
  same.v.focusInput();
  assert.equal(same.v.dialog.field.focused, true, "typed in the pin for this very question: the card's field says it too");

  const gone = start();
  gone.v.dialog.field.type("half");
  out(gone);
  assert.equal(gone.v.toComposer, 1, "it went: the keyboard is not left on a field that is not drawn");

  // The poster's editor left open, or a half-written message: the keyboard was in the card all the same.
  const editor = start();
  editor.v.pinCard.tab = "poster";
  editor.v.pinCard.edit(mkcx());
  editor.v.dialog.field.blur();
  editor.v.dialog.field.focus();
  out(editor);
  assert.equal(editor.v.toComposer, 1, "the poster's editor is open");

  // Typing in the pin's field for that same question: the keyboard stays there.
  const pinned = start();
  pinned.v.dialog.field.blur();
  field(pinned.v, "port", "v").focus();
  field(pinned.v, "port", "v").type("half");
  out(pinned);
  assert.equal(pinned.v.toComposer, 0, "in the pin's field");

  const draft = start();
  draft.v.composer.set("half a mess");
  draft.v.set([draft.port, ask("host")], { dialog: dlg(ask("host")) });
  assert.deepEqual([draft.v.dialog.field.focused, draft.v.toComposer], [false, 1], "the next one, and a message half-written");
});

test("pin questions: an answer being changed in the pin keeps the keyboard", async () => {
  const done = left("a", { kind: "input", questions: undefined, title: "a?", state: "answered", delivery: "delivered", answer: { value: "old" } });
  const port = q("port", { kind: "input", questions: undefined, title: "port?" });
  for (const [what, write, takes] of [
    ["only pressed Change", () => {}, true],
    ["typing there", (f) => { f.focus(); f.type("old and ne"); }, false],
    ["typed, and away from the window", (f) => { f.focus(); f.type("old and ne"); f.blur(); }, false],
  ]) {
    const v = chat([left("b"), done]);
    open(v);
    await press(v, "pins-change-a");
    write(field(v, "a", "v"));
    v.set([left("b"), done, port], { dialog: dlg(port) });
    assert.equal(v.dialog.field.focused, takes, what);
  }
});

test("pin questions: the cross and Esc close the card there only, and never say no", async () => {
  const input = () => q("in", { kind: "input", questions: undefined });
  for (const [how, rec, close] of [
    ["the cross", q("a"), (v) => hit(v, "dlg-cancel")],
    ["Esc in the composer", q("a"), (v) => act(v, "herdrchat_escape")],
    ["Esc in the card's field", input(), async (v) => { byId(inChat(v), "dlg-field").on.herdrchat_dialog_escape({}, mkcx()); await settle(); }],
  ]) {
    const v = asked(rec);
    await close(v);
    assert.equal(ops(v, "pin_close").length, 1, how);
    assert.deepEqual([ops(v, "dialog_answer"), ops(v, "pin_decline"), ops(v, "pin_answer")], [[], [], []], how);
  }
  const v = asked(q("a"));
  assert.equal(byId(inChat(v), "dlg-cancel").tooltip, "Answer later in the pin");
  assert.match(textOf(inChat(v)), /Esc closes/);
  assert.doesNotMatch(textOf(inChat(v)), /Esc cancels/);
});

test("pin questions: once closed, Esc is Stop again and the keys answer nothing", async () => {
  const rec = q("a");
  const v = asked(rec);
  await act(v, "herdrchat_escape");
  v.set([{ ...rec, closed: true }], { dialog: null, dialogsPending: 1, phase: "working" });
  v.composer.askCard = null;
  v.reqs.length = 0;
  v.abort = () => v.reqs.push(["abort"]);
  v.send = () => {};
  await act(v, "herdrchat_digit_1");
  await act(v, "herdrchat_up");
  await act(v, "herdrchat_enter");
  assert.deepEqual(v.reqs, []);
  await act(v, "herdrchat_escape");
  assert.deepEqual(v.reqs, [["abort"]]);
  assert.equal(number(v)?.n, "1", "it still waits in the pin");
});

test("pin questions: a permission card that comes after a closed question shows without counting it, and Esc denies", async () => {
  const perm = { id: "p1", method: "permission", title: "Run it?", choices: [{ id: "ok", label: "Allow once", kind: "allow" }, { id: "no", label: "Deny", kind: "deny" }] };
  const v = chat([q("a", { closed: true })], { dialog: perm });
  v.store.state.dialogsPending = 2;
  assert.equal(v.pendingDialogs(), 1);
  v.composer.askCard = "permission";
  await act(v, "herdrchat_escape");
  assert.deepEqual(ops(v, "dialog_answer"), [{ dialog: "p1", choice: "no" }]);
  assert.deepEqual(ops(v, "pin_close"), []);
});

test("pin questions: a question the pin doesn't keep, or an older host, is answered and cancelled as before", async () => {
  for (const questions of [null, [left("other")]]) {
    const rec = q("adapter-1");
    const v = chat(questions, { dialog: dlg(rec) });
    v.composer.askCard = "questions";
    await hit(v, "dlg-q-q0-0");
    await hit(v, "dlg-submit");
    await act(v, "herdrchat_escape");
    assert.deepEqual(ops(v, "dialog_answer"), [{ dialog: "adapter-1", answers: { q0: "Blue" } }, { dialog: "adapter-1", cancelled: true }]);
    assert.deepEqual([ops(v, "pin_close"), ops(v, "pin_answer")], [[], []]);
    assert.equal(byId(inChat(v), "dlg-cancel").tooltip, undefined);
    assert.match(textOf(inChat(v)), /Esc cancels/);
  }
});

test("pin questions: half-typed words on the card stay through the cross, another question's card and a too late", async () => {
  const a = q("a"), b = q("b");
  const v = asked(a, { reply: (op) => (op === "pin_answer" ? { results: [{ question: "a", result: "too_late", why: "no longer waits" }] } : {}) });
  chatField(v).type("half a sentence");
  await hit(v, "dlg-cancel");
  v.set([b, { ...a, closed: true }], { dialog: dlg(b), dialogsPending: 2 });
  assert.equal(chatField(v).value(), "", "the next card has its own");
  v.set([b, a], { dialog: dlg(a), dialogsPending: 2 });
  assert.equal(chatField(v).value(), "half a sentence");
  await hit(v, "dlg-submit");
  assert.deepEqual(v.flashes, ["no longer waits"]);
  v.set([b, { ...a, state: "open", ended: "turn" }], { dialog: dlg(b), dialogsPending: 1 });
  open(v);
  assert.equal(field(v, "a").value(), "half a sentence");
});

test("pin questions: a private answer typed on the card is in no debug dump", async () => {
  const v = asked(q("p", { kind: "input", questions: undefined, private: true }));
  chatField(v, "v").type("hunter2");
  assert.doesNotMatch(JSON.stringify(v.dialogDump()), /hunter2/);
  await hit(v, "dlg-submit");
  assert.doesNotMatch(JSON.stringify([v.lastAnswer, v.logLines, v.flashes]), /hunter2/);
  assert.equal(chatField(v, "v").value(), "");
});

test("pin questions: the card in the chat never sends late, so no private answer goes into a message from there", async () => {
  const v = asked(q("p", { kind: "input", questions: undefined, private: true }), { reply: (op) => (op === "pin_answer" ? { results: [{ question: "p", result: "too_late", why: "no longer waits" }] } : {}) });
  chatField(v, "v").type("hunter2");
  await hit(v, "dlg-submit");
  await hit(v, "dlg-submit"); // after the too late
  assert.deepEqual(sent(v), [{ question: "p", value: "hunter2" }, { question: "p", value: "hunter2" }]);
});

// ---------------------------------------------------------------- an answer edited back from the queue

const one = (id, question) => left(id, { state: "answered", delivery: "undelivered", questions: [part("q0", question, ["Blue"])] });
// A chat whose queue gives `rows` back, one per edit.
function queued(questions, rows, fail = 0) {
  const v = chat(questions, { reply: (op) => {
    if (op === "queue_edit") return rows.shift();
    if (op === "send" && fail-- > 0) throw new Error("no link");
    return undefined;
  } });
  v.edit = async (message) => { v.queueRow("edit", message, mkcx()); await settle(); };
  v.sendNow = async (text) => { if (text !== undefined) v.composer.set(text); v.send(mkcx()); await settle(); };
  v.sentQuestions = () => ops(v, "send").map((a) => a.questions);
  return v;
}
const back = (text, ...questions) => ({ text, images: [], questions });

test("pin questions: an answer edited back from the queue is sent as that question's answer", async () => {
  const v = queued([one("x", "Which  colour,\nthen?")], [back('Answer to your question "Which colour, then?": Blue', "x")]);
  await v.edit("m1");
  await v.sendNow(v.composer.value.replace("Blue", "Green"));
  assert.deepEqual(v.sentQuestions(), [["x"]]);
});

test("pin questions: two edited answers go with both questions", async () => {
  const v = queued([one("x", "A?"), one("y", "B?")], [back('Answer to your question "A?": Blue', "x"), back('Answer to your question "B?": Blue', "y")]);
  await v.edit("m1");
  await v.edit("m2");
  await v.sendNow();
  assert.deepEqual(v.sentQuestions(), [["x", "y"]]);
});

test("pin questions: a question whose words the person took out is not marked answered", async () => {
  const text = 'Answers to your questions:\n- "A?": Blue\n- "B?": Green';
  const two = left("g", { state: "answered", delivery: "undelivered", questions: [part("q0", "C?", ["1"]), part("q1", "D?", ["2"])] });
  const v = queued([one("x", "A?"), one("y", "B?"), two], [back(`${text}\n- "C?": 1\n- "D?": 2`, "x", "y", "g")]);
  await v.edit("m1");
  await v.sendNow(v.composer.value.replace('\n- "B?": Green', "").replace('\n- "D?": 2', ""));
  assert.deepEqual(v.sentQuestions(), [["x"]], "g has only one of its two parts left");
});

test("pin questions: an emptied composer, a command and another message answer nothing", async () => {
  for (const next of ["How are you?", "/foo \"A?\": Blue"]) {
    const v = queued([one("x", "A?")], [back('Answer to your question "A?": Blue', "x")]);
    await v.edit("m1");
    v.composer.clear();
    await v.sendNow(next);
    assert.deepEqual(v.sentQuestions(), [undefined], next);
  }
});

test("pin questions: Pi's question is known by its title and message; a failed send keeps the questions", async () => {
  const input = left("i", { kind: "input", title: "Token", message: "for  the\nserver", questions: undefined, state: "answered", delivery: "undelivered" });
  const v = queued([input], [back('Answer to your question "Token for the server": abc', "i")], 1);
  await v.edit("m1");
  await v.sendNow();
  await v.sendNow();
  assert.deepEqual(v.sentQuestions(), [["i"], ["i"]]);
});

// ---------------------------------------------------------------- colours and room (panel-lead, #1346)

test("pin questions: the dot is the number's blue, and the warning that nobody waits is no red", () => {
  const v = chat([left("e", { asked: "wait", ended: "stopped" })], { pins: { unseen: 1 } });
  assert.equal(byId(tabOf(v), "pins-dot").bg, T.accent);
  const warning = all(open(v)).find((n) => n.text.some((s) => /no longer waits/.test(s)));
  assert.equal(warning.text_color, T.foreground);
});

test("pin questions: the list's scroll bar has room beside the fields", () => {
  const scroll = byId(open(chat([left("b")])), "pins-questions");
  assert.ok(scroll.pr >= 10, `pr ${scroll.pr}`);
});

// Every box between the card and its list must give way (min-height 0), or a low chat pushes it out of the card.
const chain = (n, id) => (n.id === id ? [n] : n.kids.map((k) => chain(k, id)).find((c) => c.length)?.concat(n) ?? []);
const gives = (card, id) => chain(card, id).reverse().slice(1).map((n) => n.min_h);

test("pin questions: in a low chat, the poster and the pinned messages give way, as the questions do", async () => {
  const pins = { poster: "# Goal\n- [ ] one", pins: [{ id: "p1", text: "note", author: "You", by: "you" }] };
  const v = chat([left("b")], { pins });
  const all0 = (c, id) => { const path = gives(c, id); assert.ok(path.length >= 3, `${id} is drawn`); assert.deepEqual(path, path.map(() => 0), id); };
  all0(open(v), "pins-questions");
  await press(v, "pins-seg-poster");
  all0(card(v), "pins-poster-scroll");
  await press(v, "pins-seg-messages");
  all0(card(v), "pins-list");
});

// ---------------------------------------------------------------- the sign that this screen shows questions

// With the mod.json this screen is installed with, as the host reads it from the app home: a made-up one.
test("pin questions: with this screen installed, an agent hears of `pin ask` and can leave a question", async () => {
  const { startHost } = await import("../host/harness.ts");
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pin-sign-")));
  mkdirSync(join(home, "mods", "chat"), { recursive: true });
  copyFileSync(new URL("../../herdr-app/mods/chat/mod.json", import.meta.url), join(home, "mods", "chat", "mod.json"));
  const h = await startHost({ name: "pin-sign-pi", speed: 5, env: { HERDR_APP_HOME: home } });
  try {
    await h.client.waitFor((x) => x.state.phase === "idle", 10_000);
    await h.client.req("send", { text: "hello" });
    await h.client.waitFor((x) => x.items.some((i) => i.kind === "assistant" && !i.streaming), 5000);
    assert.match(h.piCommands().find((c) => c.type === "prompt").message, /^hello\n\n<chat-note>The person sees a Pinned /, "the start note");
    const out = execFileSync(fileURLToPath(new URL("../../bin/herdr-chat", import.meta.url)), ["pin", "ask", "Tea or coffee?"], {
      env: { ...process.env, HERDR_CHAT_ID: h.chat, HERDR_CHAT_STATE_DIR: h.stateDir, HERDR_CHAT_NODE: process.execPath }, encoding: "utf8",
    });
    assert.match(out, /q-[0-9a-f]+/);
  } finally {
    await h.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- gaps bite.mjs showed

test("pin questions: the card's count of dialogs leaves out only questions closed there", () => {
  const v = chat([left("x"), q("a"), q("b")]);
  v.store.state.dialogsPending = 2;
  assert.equal(v.pendingDialogs(), 2, "two waiting, none closed");
});

test("pin questions: Change brings the person's own words back into the field", async () => {
  const v = chat([left("b"), left("a", { state: "answered", delivery: "delivered", answer: { answers: { q0: "Red, please" } } })]);
  open(v);
  await press(v, "pins-change-a");
  assert.equal(field(v, "a").value(), "Red, please");
});

test("pin questions: an older host's text card keeps its words through a redraw", () => {
  const rec = { id: "d1", kind: "input", title: "Name?" };
  const v = chat(null, { dialog: dlg(rec) });
  chatField(v, "v").type("half");
  v.set(null); // the host tells of something else
  assert.equal(chatField(v, "v").value(), "half");
});

test("pin questions: an editor's field takes several lines, an input's one", () => {
  const pi = (id, kind) => left(id, { kind, questions: undefined, title: `${id}?` });
  const v = chat([pi("in", "input"), pi("edit", "editor")]);
  open(v);
  assert.equal(field(v, "in", "v").constructor, FakeInput);
  assert.equal(field(v, "edit", "v").constructor, FakeTextareaState);
});

test("pin questions: a card with one option says 1 chooses", () => {
  const rec = q("a", { questions: [part("q0", "Go?", ["Yes"])] });
  assert.match(textOf(inChat(asked(rec))), /1 chooses/);
});

// ---------------------------------------------------------------- a private answer goes only with its warning in view

// What the kit reports once it has laid the card out: the head of the card, and the warning above Send.
const measured = (v) => {
  for (const [id, height] of [["pins-head", 104], ["pins-warn", 57]]) byId(card(v), id)?.on.on_size_change?.({ width: 306, height }, mkcx());
};
const enterIn = async (v, id, k = "q0") => { byId(card(v), `pins-other-${id}-${k}`).on.herdrchat_dialog_enter({}, mkcx()); await settle(); };
// A sign-in form the agent has stopped waiting for.
const secret = (id, o = {}) => q(id, { private: true, state: "open", ended: "turn", questions: [part("host", "Host?", []), part("pw", "Password?", [])], ...o });
const fill = async (v, id) => { await type(v, id, "db1", "host"); await type(v, id, "hunter2", "pw"); };
const parentOf = (n, id) => all(n).find((x) => x.kids.some((k) => k.id === id));

test("pin questions: a private late answer is warned about above Send, outside what scrolls, once Send would send it", async () => {
  const v = chat([secret("s")]);
  open(v);
  assert.equal(byId(card(v), "pins-warn"), undefined, "nothing to send yet");
  await fill(v, "s");
  const c = card(v), line = byId(c, "pins-warn");
  assert.match(textOf(line ?? { text: [], kids: [] }), /Claude Code no longer waits\. Your answer goes into the chat as a message\. Don’t type a password: it would be visible there\./);
  assert.equal(byId(byId(c, "pins-questions"), "pins-warn"), undefined, "it does not scroll away");
  const ids = parentOf(c, "pins-send").kids.map((k) => k.id);
  assert.equal(ids.indexOf("pins-warn"), ids.indexOf("pins-send") - 1, "right above the button");
  assert.match(textOf(byId(c, "pins-card-s")), /Don’t type a password/, "and in the question, as before");
});

test("pin questions: a late answer that is not private, or a private one still waited for, puts no line above Send", async () => {
  for (const o of [{ private: false }, { state: "waiting", ended: undefined }]) {
    const v = chat([secret("s", o)]);
    open(v);
    await fill(v, "s");
    assert.equal(byId(card(v), "pins-warn"), undefined, JSON.stringify(o));
    await press(v, "pins-send");
    assert.equal(sent(v).length, 1, JSON.stringify(o));
  }
});

test("pin questions: a private late answer goes by neither the button nor Enter until the line is on screen", async () => {
  const v = chat([secret("s")]);
  open(v);
  await fill(v, "s"); // drawn, not yet laid out
  await press(v, "pins-send");
  await enterIn(v, "s", "pw");
  assert.deepEqual(sent(v), []);
  measured(v);
  await enterIn(v, "s", "pw");
  assert.deepEqual(sent(v), [{ question: "s", late: true, answers: { host: "db1", pw: "hunter2" } }]);
});

test("pin questions: Enter typed before the line was drawn sends no password", async () => {
  const v = chat([secret("s")]);
  open(v);
  measured(v);
  const before = byId(card(v), "pins-other-s-pw"); // drawn with nothing ready, so with no line above Send
  await fill(v, "s");
  before.on.herdrchat_dialog_enter({}, mkcx());
  await settle();
  assert.deepEqual(sent(v), []);
});

test("pin questions: in a window too low for the line and the button, a private late answer is not sent at all", async () => {
  const v = chat([secret("s"), left("b")]);
  v.pinCard.h = 240;
  open(v);
  await fill(v, "s");
  measured(v);
  await press(v, "pins-send");
  await enterIn(v, "s", "pw");
  assert.deepEqual(sent(v), []);
  assert.equal(byId(card(v), "pins-warn"), undefined);
  await pick(v, "b", 0); // another one still goes
  assert.equal(textOf(byId(card(v), "pins-send")), "Send 1 of 3 answers");
  await press(v, "pins-send");
  assert.deepEqual(sent(v).map((x) => x.question), ["b"]);
  v.pinCard.h = 700; // room again
  measured(v);
  await press(v, "pins-send");
  assert.equal(sent(v).at(-1).question, "s");
});

test("pin questions: the line and the button fit a window of just their height, and not one a px lower", async () => {
  for (const [h, n] of [[287, 1], [286, 0]]) { // 24 round the card, 34 inside it, 104 of head, 12, then 12 + 57 + 8 + 36
    const v = chat([secret("s")]);
    v.pinCard.h = h;
    open(v);
    await fill(v, "s");
    measured(v);
    assert.equal(Boolean(byId(card(v), "pins-warn")), n === 1, `${h}`);
    await press(v, "pins-send");
    assert.equal(sent(v).length, n, `${h}`);
  }
});

// ---------------------------------------------------------------- Enter in the chat sends what was picked or typed

test("pin questions: a pick in the pin, then Enter in the empty composer, sends that pick", async () => {
  const v = asked(q("a"));
  open(v);
  await pick(v, "a", 1);
  await act(v, "herdrchat_enter");
  assert.deepEqual(sent(v), [{ question: "a", answers: { q0: "Green" } }]);
});

test("pin questions: words typed in the pin, then Enter in the empty composer, are what is sent", async () => {
  const v = asked(q("a"));
  open(v);
  await type(v, "a", "neither, use red");
  await act(v, "herdrchat_enter");
  assert.deepEqual(sent(v), [{ question: "a", answers: { q0: "neither, use red" } }]);
});

test("pin questions: two parts picked in the pin, then Enter, send both picks", async () => {
  const v = asked(q("a", { questions: [part("q0", "One?", ["Blue", "Green"]), part("q1", "Two?", ["Yes", "No"])] }));
  open(v);
  await pick(v, "a", 1, "q0");
  await pick(v, "a", 1, "q1");
  await act(v, "herdrchat_enter");
  assert.deepEqual(sent(v), [{ question: "a", answers: { q0: "Green", q1: "No" } }]);
});

test("pin questions: words erased or ticks taken back in the pin, Enter in the chat sends nothing the person did not choose", async () => {
  const many = q("m", { questions: [part("q0", "Which?", ["Unit", "Lint"], { multiSelect: true })] });
  const v = asked(many);
  open(v);
  await pick(v, "m", 0);
  await pick(v, "m", 0); // unticked
  await act(v, "herdrchat_enter");
  assert.deepEqual(sent(v), []);
  const w = asked(q("a"));
  open(w);
  await type(w, "a", "red");
  await type(w, "a", "");
  await act(w, "herdrchat_enter");
  assert.deepEqual(sent(w), []);
});

test("pin questions: arrows after a pick in the pin, then Enter, send what the cursor stands on", async () => {
  const v = asked(q("a"));
  open(v);
  await pick(v, "a", 1);
  await act(v, "herdrchat_up");
  await act(v, "herdrchat_enter");
  assert.deepEqual(sent(v), [{ question: "a", answers: { q0: "Blue" } }]);
});

const piAsked = (rec) => { const v = chat([rec], { dialog: dlg(rec) }); v.composer.dialogKeys = true; return v; };

test("pin questions: Pi's confirm: No picked in the pin shows on the card, and Enter in the composer says no", async () => {
  const v = piAsked(q("y", { kind: "confirm", questions: undefined, title: "Delete it?" }));
  open(v);
  await pick(v, "y", 1, "v");
  assert.deepEqual([byId(inChat(v), "dlg-no").bg, byId(inChat(v), "dlg-yes").bg], [T.solid, T.raised]);
  await act(v, "herdrchat_enter");
  assert.deepEqual(sent(v), [{ question: "y", confirmed: false }]);
});

test("pin questions: Pi's select: the pick in the pin shows on the card, and Enter in the composer sends it", async () => {
  const v = piAsked(q("s", { kind: "select", questions: undefined, title: "Which?", options: ["One", "Two", "Three"] }));
  open(v);
  await pick(v, "s", 1, "v");
  assert.equal(byId(inChat(v), "dlg-opt-1").bg, T.raised);
  assert.notEqual(byId(inChat(v), "dlg-opt-0").bg, T.raised);
  await act(v, "herdrchat_down"); // the arrows still move from there
  await act(v, "herdrchat_enter");
  assert.deepEqual(sent(v), [{ question: "s", value: "Three" }]);
  const w = piAsked(q("t", { kind: "select", questions: undefined, title: "Which?", options: ["One", "Two"] }));
  open(w);
  await pick(w, "t", 1, "v");
  await act(w, "herdrchat_enter");
  assert.deepEqual(sent(w), [{ question: "t", value: "Two" }]);
});

// ---------------------------------------------------------------- the dot, and a press on a card that has gone

test("pin questions: the dot stays while only the Questions tab was seen; the poster on screen takes it", async () => {
  const v = chat([left("b")], { pins: { poster: "Goal: new", unseen: 1, marks: ["Goal: new"] } });
  open(v);
  assert.equal(v.pinCard.tab, "questions");
  assert.deepEqual(ops(v, "pin_seen"), [], "opening on Questions says the poster was seen");
  v.pinCard.close(mkcx());
  assert.equal(dot(v), true);
  open(v);
  await press(v, "pins-seg-poster");
  assert.equal(ops(v, "pin_seen").length, 1);
  assert.deepEqual(v.pinCard.marks, ["Goal: new"], "with the marks");
  Object.assign(v.store.state.pins, { unseen: 0, marks: [] }); // the host has cleared them
  await press(v, "pins-seg-questions");
  await press(v, "pins-seg-poster");
  assert.equal(ops(v, "pin_seen").length, 1);
  assert.deepEqual(v.pinCard.marks, ["Goal: new"], "they stay while the card is open");
});

test("pin questions: a count with no lines to mark is seen too, once the poster is on screen", () => {
  const v = chat([], { pins: { poster: "Goal", unseen: 2 } }); // pinned messages count, and mark nothing
  open(v);
  assert.equal(ops(v, "pin_seen").length, 1);
});

test("pin questions: a press on the card of A, when B has taken its place, answers nothing", async () => {
  const a = q("a"), b = q("b");
  const v = asked(a);
  await hit(v, "dlg-q-q0-1");
  const submit = byId(inChat(v), "dlg-submit"); // drawn for A
  v.set([b, { ...a, state: "open", ended: "turn" }], { dialog: dlg(b), dialogsPending: 1 });
  submit.on.on_click({}, mkcx());
  await settle();
  assert.deepEqual(sent(v), []);
});

test("pin questions: a press on Allow of a permission that has gone allows nothing", async () => {
  const perm = (id) => ({ id, method: "permission", title: `Run ${id}?`, choices: [{ id: "allow", label: "Allow once", kind: "allow" }, { id: "deny", label: "Deny", kind: "deny" }] });
  const v = chat([], { dialog: perm("p1") });
  const allow = byId(inChat(v), "dlg-choice-allow");
  v.set([], { dialog: perm("p2") });
  allow.on.on_click({}, mkcx());
  await settle();
  assert.deepEqual(ops(v, "dialog_answer"), []);
  await hit(v, "dlg-choice-allow"); // the card that is drawn now answers
  assert.deepEqual(ops(v, "dialog_answer"), [{ dialog: "p2", choice: "allow" }]);
});

// ---------------------------------------------------------------- a key counts for the dialog on the screen

const gate = (id) => ({ id, method: "permission", title: `Run ${id}?`, choices: [{ id: "allow", label: "Allow once", kind: "allow" }, { id: "deny", label: "Deny", kind: "deny" }] });
const answered = (v) => ops(v, "dialog_answer");
// Keys pressed with no new draw.
const blind = async (v, ...keys) => { for (const k of keys) { v.action(`herdrchat_${k}`, mkcx()); await settle(); } };

test("pin questions: permission B in place of A before the redraw gets no Enter, 1 or Esc; drawn, it does", async () => {
  const v = chat([], { dialog: gate("A") });
  v.composer.askCard = "permission"; // as afterState sets it from the state
  redraw(v);
  v.set([], { dialog: gate("B"), phase: "working" });
  await blind(v, "enter", "digit_1", "escape");
  assert.deepEqual(v.reqs, []);
  redraw(v);
  await blind(v, "enter");
  assert.deepEqual(answered(v), [{ dialog: "B", choice: "allow" }]);
});

test("pin questions: a card that came, or went, since the draw: Esc neither denies nor stops the agent", async () => {
  const v = chat([], { pins: {} });
  v.store.state.phase = "working";
  redraw(v);
  v.set([], { dialog: gate("B") });
  await blind(v, "escape");
  assert.deepEqual(v.reqs, [], "B, not on the screen yet");
  redraw(v);
  v.set([], { dialog: null }); // answered somewhere else
  await blind(v, "escape");
  assert.deepEqual(v.reqs, [], "B, still on the screen");
  redraw(v);
  await blind(v, "escape");
  assert.deepEqual(v.reqs.map(([op]) => op), ["abort"]);
});

test("pin questions: Esc with words in the box denies no card that is not drawn, and still closes an open pin", async () => {
  const v = chat([left("b")], { dialog: gate("A") });
  redraw(v);
  v.set([left("b")], { dialog: gate("B") });
  v.composer.set("wait");
  await blind(v, "escape");
  assert.deepEqual(answered(v), []);
  open(v);
  await blind(v, "escape");
  assert.equal(v.pinCard.open, false);
  redraw(v);
  await blind(v, "escape");
  assert.deepEqual(answered(v), [{ dialog: "B", cancelled: true }]);
});

test("pin questions: with the pin open and the box empty, Esc still denies and closes no card that is not drawn", async () => {
  const p = chat([], { dialog: gate("A") });
  p.composer.askCard = "permission";
  redraw(p);
  open(p);
  p.set([], { dialog: gate("B") });
  await blind(p, "escape");
  assert.deepEqual(p.reqs.filter(([op]) => op !== "pin_seen"), [], "a permission card");
  const a = q("a"), b = q("b");
  const v = asked(a);
  redraw(v);
  open(v);
  v.set([b, a], { dialog: dlg(b) });
  await blind(v, "escape");
  assert.deepEqual(v.reqs.filter(([op]) => op !== "pin_seen"), [], "a questions card");
});

test("pin questions: a questions card in place of another takes no digit, Space, arrow or Enter before it is drawn", async () => {
  const many = (id) => q(id, { questions: [part("q0", `${id}?`, ["Blue", "Green"], { multiSelect: true })] });
  const a = many("a"), b = many("b");
  const v = asked(a);
  v.store.items.push({ id: "u1", kind: "user", text: "ask" }); // the card is a row of the timeline, scrolled away
  redraw(v);
  v.set([b, a], { dialog: dlg(b) });
  const picks = () => JSON.stringify([v.dialog.form.debugState(), v.dialog.form.cur]);
  const before = picks();
  for (const key of ["down", "space", "digit_2", "up", "enter"]) {
    await blind(v, key);
    assert.equal(picks(), before, `${key} moved or picked`);
  }
  assert.deepEqual(sent(v), []);
  redraw(v);
  await blind(v, "digit_2", "enter");
  assert.deepEqual(sent(v), [{ question: "b", answers: { q0: ["Green"] } }]);
});

for (const [method, o, expect] of [["select", { options: ["Blue", "Green"] }, { value: "Green" }], ["confirm", {}, { confirmed: false }]]) {
  test(`pin questions: ${method} in place of another card takes no arrow or Enter before it is drawn`, async () => {
    const card = (id) => ({ id, method, title: `${id}?`, ...o });
    const v = chat([], { dialog: card("A") });
    v.composer.dialogKeys = true; // as afterState sets it from the state
    redraw(v);
    v.set([], { dialog: card("B") });
    await blind(v, "down", "enter");
    assert.equal(v.dialog.sel, 0, "nothing moved");
    assert.deepEqual(answered(v), []);
    redraw(v);
    await blind(v, "down", "enter");
    assert.deepEqual(answered(v), [{ dialog: "B", ...expect }]);
  });
}

// ---------------------------------------------------------------- what planted faults showed no test looked at

test("pin questions: a new state from the host gives the pin's questions their fields and options", () => {
  const v = chat([]);
  Object.assign(v.store.state, { pins: pinsState([left("b")]) });
  v.afterState(mkcx());
  const c = open(v);
  assert.ok(byId(c, "pins-q-b-q0-0"));
  assert.ok(field(v, "b"));
});

test("pin questions: after a send that failed, the question can be answered again", async () => {
  let n = 0;
  const v = chat([left("b")], { reply: (op) => { if (op === "pin_answer" && !n++) throw new Error("no room"); } });
  open(v);
  await pick(v, "b", 0);
  await press(v, "pins-send");
  await press(v, "pins-send");
  assert.equal(ops(v, "pin_answer").length, 2);
});

test("pin questions: Enter in the pin's field sends an answer nobody waits for as late", async () => {
  const v = chat([q("b", { state: "open", ended: "turn" })]);
  open(v);
  await type(v, "b", "red");
  await enterIn(v, "b");
  assert.deepEqual(sent(v), [{ question: "b", late: true, answers: { q0: "red" } }]);
});

test("pin questions: typed words are there when an answer on its way is then not delivered", async () => {
  const rec = q("b");
  const v = chat([rec]);
  open(v);
  await type(v, "b", "red");
  v.set([{ ...rec, state: "answered", delivery: "sending" }]);
  v.set([{ ...rec, state: "answered", delivery: "undelivered" }]);
  assert.equal(field(v, "b").value(), "red");
});

test("pin questions: after the cross the pin's field still works", async () => {
  const rec = q("a");
  const v = asked(rec);
  await hit(v, "dlg-cancel");
  v.set([{ ...rec, closed: true }], { dialog: null, dialogsPending: 1 });
  open(v);
  assert.equal(field(v, "a").released, false);
  await type(v, "a", "red");
  await press(v, "pins-send");
  assert.deepEqual(sent(v), [{ question: "a", answers: { q0: "red" } }]);
});

test("pin questions: of two sent together, the second one's too late is told", async () => {
  const gone = "Claude Code no longer waits.";
  const v = chat([q("a"), q("b")], { reply: (op) => (op === "pin_answer" ? { results: [{ question: "a", result: "answered" }, { question: "b", result: "too_late", why: gone }] } : undefined) });
  open(v);
  await pick(v, "a", 0);
  await pick(v, "b", 0);
  await press(v, "pins-send");
  assert.ok(v.flashes.includes(gone));
  assert.match(textOf(byId(card(v), "pins-card-b")), WARN);
});

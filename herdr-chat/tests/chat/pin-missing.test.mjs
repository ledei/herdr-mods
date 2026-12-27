// Step 19, s5.21: the five faults of step 17 that no test noticed (#1433). The code was right; these hold it so.
// The stand-ins above the tests are pin-questions.test.mjs's own: a test file cannot be imported without running its tests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
const q = (id, o = {}) => ({ id, asked: "wait", kind: "questions", title: "Claude Code has a question", questions: [part("q0", `${id}?`, ["Blue", "Green"])], at: 1000 + at++, state: "waiting", earlier: false, closed: false, private: false, ...o });
const left = (id, o = {}) => q(id, { asked: "pin", state: "open", ...o });
const pinsState = (questions, o = {}) => ({ poster: "", rev: 0, edited: null, undo: false, marks: [], unseen: 0, pins: [], waiting: 0, ...(questions ? { questions } : {}), ...o });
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
const number = (v) => { const b = byId(tabOf(v), "pins-count"); return b ? { n: textOf(b), red: b.bg === T.blocked } : null; };
const dot = (v) => Boolean(byId(tabOf(v), "pins-dot"));
const press = async (v, id) => { const n = byId(card(v), id); assert.ok(n, `${id} is drawn`); n.on.on_click({}, mkcx()); await settle(); };
const pane = (v) => textOf(card(v));
const field = (v, id, k = "q0") => all(byId(card(v), `pins-other-${id}-${k}`) ?? { kids: [] }).find((n) => n.state)?.state;
const type = async (v, id, text, k = "q0") => { const f = field(v, id, k); assert.ok(f, `a field for ${id} ${k}`); f.type(text); await settle(); };
const pick = (v, id, i, k = "q0") => press(v, `pins-q-${id}-${k}-${i}`);
const sent = (v) => ops(v, "pin_answer").flatMap((a) => a.answers);
const WARN = /Claude Code no longer waits\. Your answer goes into the chat as a message\./;
const dlg = (rec) => ({ id: rec.id, method: rec.kind, title: rec.title, ...(rec.kind === "questions" ? { questions: rec.questions } : { options: rec.options, prefill: rec.prefill }) });
const inChat = (v) => v.dialogView(T, { expanded: new Set(), openLink() {} }).__node;
const chatField = (v, k = "q0") => (k === "v" ? all(inChat(v)).find((n) => n.state)?.state : all(byId(inChat(v), `dlg-other-${k}`)).find((n) => n.state)?.state);
const hit = async (v, id) => { const n = byId(inChat(v), id); assert.ok(n, `${id} is on the card`); n.on.on_click({}, mkcx()); await settle(); };
const redraw = (v) => {
  v.updater ??= { bar: () => null, dump: () => ({}), cfg: {} };
  v.prefs ??= { hiddenStatuses: [], widgetsOpen: {} };
  for (const k of ["groups", "groupAnims", "groupH", "codeViews", "outputViews", "codeSel", "copiedAt", "svgSizes", "queueCollapsed"]) v[k] ??= new Map();
  v.localBtwCards ??= [];
  Object.assign(v.timeline, { view: () => el(), rowsAt: () => 0, top: 0, viewH: 400, shown: 0 });
  v.renderChat(mkcx());
};
const act = async (v, name) => { redraw(v); v.action(name, mkcx()); await settle(); };
const asked = (rec, o = {}) => { const v = chat([rec], { dialog: dlg(rec), ...o }); v.composer.askCard = rec.kind === "questions" ? "questions" : null; return v; };
const one = (id, question) => left(id, { state: "answered", delivery: "undelivered", questions: [part("q0", question, ["Blue"])] });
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
const chain = (n, id) => (n.id === id ? [n] : n.kids.map((k) => chain(k, id)).find((c) => c.length)?.concat(n) ?? []);
const gives = (card, id) => chain(card, id).reverse().slice(1).map((n) => n.min_h);
const measured = (v) => {
  for (const [id, height] of [["pins-head", 104], ["pins-warn", 57]]) byId(card(v), id)?.on.on_size_change?.({ width: 306, height }, mkcx());
};
const enterIn = async (v, id, k = "q0") => { byId(card(v), `pins-other-${id}-${k}`).on.herdrchat_dialog_enter({}, mkcx()); await settle(); };
const secret = (id, o = {}) => q(id, { private: true, state: "open", ended: "turn", questions: [part("host", "Host?", []), part("pw", "Password?", [])], ...o });
const fill = async (v, id) => { await type(v, id, "db1", "host"); await type(v, id, "hunter2", "pw"); };
const parentOf = (n, id) => all(n).find((x) => x.kids.some((k) => k.id === id));
const piAsked = (rec) => { const v = chat([rec], { dialog: dlg(rec) }); v.composer.dialogKeys = true; return v; };
const gate = (id) => ({ id, method: "permission", title: `Run ${id}?`, choices: [{ id: "allow", label: "Allow once", kind: "allow" }, { id: "deny", label: "Deny", kind: "deny" }] });
const answered = (v) => ops(v, "dialog_answer");
const blind = async (v, ...keys) => { for (const k of keys) { v.action(`herdrchat_${k}`, mkcx()); await settle(); } };

const tooLate = (o = {}) => chat([secret("s", { state: "waiting", ended: undefined })], { reply: (op, a) => (op === "pin_answer" && !a.answers[0].late ? { results: [{ question: "s", result: "too_late", why: "gone" }] } : undefined), ...o });

test("pin missing: Send, right after the host said 'too late', shows the line first and sends nothing", async () => {
  const v = tooLate(); open(v); await fill(v, "s");
  await press(v, "pins-send"); // the host: too late. The record still says waiting.
  assert.equal(sent(v).length, 1); assert.equal(sent(v)[0].late, undefined);
  await press(v, "pins-send"); // line drawn, not measured
  assert.ok(byId(card(v), "pins-warn"), "the line stands above Send");
  assert.equal(sent(v).length, 1, "a late private answer went with no line measured on the screen");
});
test("pin missing: Enter in the field, right after 'too late', sends nothing before the line is on the screen", async () => {
  const v = tooLate(); open(v); await fill(v, "s");
  await enterIn(v, "s", "pw"); assert.equal(sent(v).length, 1);
  await enterIn(v, "s", "pw");
  assert.equal(sent(v).length, 1, "Enter sent it late before the line was on the screen");
});
test("pin missing: larger text: the line is measured again, and nothing goes while it doesn't fit", async () => {
  const v = chat([secret("s")]); v.pinCard.h = 300; open(v); await fill(v, "s"); measured(v);
  assert.ok(byId(card(v), "pins-warn"));
  byId(card(v), "pins-warn").on.on_size_change({ width: 306, height: 95 }, mkcx()); // larger text: more lines
  await press(v, "pins-send"); await enterIn(v, "s", "pw");
  assert.deepEqual(sent(v), [], "sent though the line no longer fits");
});
test("pin missing: a pick in part two of the pin, then Enter, leaves part one's answer as picked", async () => {
  const v = asked(q("a", { questions: [part("q0", "One?", ["Blue", "Green"]), part("q1", "Two?", ["Yes", "No"])] }));
  open(v); await pick(v, "a", 0, "q0"); await pick(v, "a", 1, "q1");
  await act(v, "herdrchat_enter");
  assert.deepEqual(sent(v), [{ question: "a", answers: { q0: "Blue", q1: "No" } }]);
});
test("pin missing: a press on a question card in the chat's list never answers the next question", async () => {
  const a = q("a"), b = q("b");
  const v = asked(a);
  v.store.items.push({ id: "u1", kind: "user", text: "ask" });
  redraw(v); let rows; v.timeline.view = (r) => { rows = r; return el(); }; v.renderChat(mkcx());
  const row = rows.find((r) => r.id === "inline-dlg-a"); assert.ok(row, "drawn in the chat's list");
  const drawn = row.render().__node;
  byId(drawn, "dlg-q-q0-1").on.on_click({}, mkcx());
  const submit = byId(row.render().__node, "dlg-submit");
  v.set([b, a], { dialog: dlg(b) });
  open(v); await pick(v, "b", 0); // B has something to send
  submit.on.on_click({}, mkcx()); await settle();
  assert.deepEqual(sent(v), [], "a press on A's card answered B");
});

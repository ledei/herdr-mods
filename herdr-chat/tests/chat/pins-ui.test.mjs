// The Pinned card (herdr-app/mods/chat/pins.js) drawn against a recording GPUI stub:
// what each of the board's four states says, and the editor's saves.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// An element that keeps its text children, id and handlers, so a test can read what a state says and press it.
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
        else if (prop === "selectable") target.selectable = args[0];
        else if (String(prop).startsWith("on_")) target.on[prop] = args.at(-1);
        else if (prop === "child") add(args[0]);
        else if (prop === "children") for (const c of args[0] ?? []) add(c);
        else if (prop === "when" && args[0]) return args[1](proxy);
        return proxy;
      };
    },
  });
  return proxy;
}
const textOf = (n) => [...n.text, ...n.kids.flatMap(textOf)].join(" | ");
const all = (n) => [n, ...n.kids.flatMap(all)];
const byId = (n, id) => all(n).find((x) => x.id === id);

class FakeTA {
  constructor(o = {}) { this.v = o.value ?? ""; this.h = []; this.released = false; }
  static new(o) { return new FakeTA(o); }
  on(ev, fn) { if (ev === "change") this.h.push(fn); return true; }
  type(v, cx) { this.v = v; for (const f of this.h) f({}, cx); }
  value() { return this.v; }
  set_value(v) { this.v = v; for (const f of this.h) f({}, cx()); }
  set_auto_grow() {}
  focus() {}
  blur() {}
  release() { this.released = true; return true; }
}

const STUBS = {
  "gpui-kit": "export const div = () => globalThis.__el(); export const svg = () => globalThis.__el(); export const image = () => globalThis.__el();",
  "gpui-base": "export const v_flex = () => globalThis.__el(); export const h_flex = () => globalThis.__el(); export const TextareaState = globalThis.__TA; export const Scrollbar = { vertical: () => globalThis.__el() }; export const Textarea = { new: () => globalThis.__el() }; export const TextView = { markdown: (id, text) => globalThis.__el().id(id).child(text) };",
  herdr: "export const appHome = () => '/tmp'; export const settings = () => ({});",
};
globalThis.__el = el;
globalThis.__TA = FakeTA;
registerHooks({
  resolve: (s, c, next) => (s in STUBS ? { shortCircuit: true, url: `stub://${s}` } : next(s, c)),
  load: (u, c, next) => (u.startsWith("stub://") ? { shortCircuit: true, format: "module", source: STUBS[u.slice(7)] } : next(u, c)),
});
const { PinCard } = await import("../../herdr-app/mods/chat/pins.js");
const { holdChatText, prose } = await import("../../herdr-app/mods/chat/rich.js");

const T = { background: "#111", foreground: "#eee", muted: "#888", dim: "#666", border: "#333", input: "#444", accent: "#48f", hover: "#222", raised: "#222", surface: "#181818", solid: "#eee", solid_foreground: "#111", blocked: "#fa0", done: "#3b7" };
const cx = () => ({ notify() {}, spawn(fn) { return Promise.resolve().then(() => fn(this)); }, sleep: () => new Promise((r) => setTimeout(r, 1)) });
const settle = () => new Promise((r) => setTimeout(r, 30));

function view(pins) {
  const reqs = [];
  const v = {
    store: { state: { pins } },
    providerName: () => "Claude Code",
    flash: (m) => reqs.push(["flash", m]),
    revealMessage: (p) => reqs.push(["reveal", p.id]),
    markTyping: () => reqs.push(["typing"]),
    req: async (op, args) => {
      reqs.push([op, args]);
      if (op === "pin_poster") return { ...v.store.state.pins, poster: args.text, rev: v.store.state.pins.rev + 1 };
      return v.store.state.pins;
    },
  };
  const card = new PinCard(v);
  card.w = 560;
  card.h = 600;
  return { v, card, reqs };
}
const state = (o = {}) => ({ poster: "", rev: 0, edited: null, undo: false, marks: [], unseen: 0, pins: [], waiting: 0, ...o });
const draw = (card) => card.view(T, cx()).map((e) => e.__node);

test("pins ui: the tab stays hidden with nothing pinned; a key opens the card anyway", () => {
  const { card } = view(state());
  assert.deepEqual(draw(card), []);
  card.toggle(cx(), { key: true });
  const [c, tab] = draw(card);
  assert.match(textOf(c), /Pinned \| You and Claude Code both edit this\. Claude Code reads it before each turn\./);
  assert.match(textOf(c), /Nothing here yet/);
  assert.ok(tab, "the joined tab");
  card.close(cx());
  assert.equal(draw(card).length, 1, "closed, the key keeps the tab for this chat");
});

test("pins ui: closed, the tab counts the agent's changes; an older host shows nothing", () => {
  assert.deepEqual(draw(view(null).card), []);
  const { card } = view(state({ poster: "# Goal", unseen: 2 }));
  const [tab] = draw(card);
  assert.match(textOf(tab), /\b2\b/);
});

test("pins ui: open, the poster with the agent's lines marked, its edit in the footer with Undo; seen goes to the host", async () => {
  const poster = "## Goal\nApproval gate\n## Next\n- [x] Stage and gate\n- [ ] Approval banner";
  const { card, reqs } = view(state({ poster, rev: 3, marks: ["- [ ] Approval banner"], unseen: 1, undo: true, edited: { by: "agent", at: Date.now() - 70_000, lines: 2 } }));
  card.toggle(cx());
  assert.deepEqual(card.marks, ["- [ ] Approval banner"], "the marks are kept before seen clears them");
  await settle();
  assert.ok(reqs.some(([op]) => op === "pin_seen"));
  const text = textOf(draw(card)[0]);
  for (const s of ["Goal", "Approval gate", "Stage and gate", "Approval banner", "Claude Code edited 2 lines · 1 min ago", "Undo", "Poster", "Messages"]) assert.ok(text.includes(s), s);
});

test("pins ui: editing saves as you type from the rev it started at, and Done sends the last keystrokes", async () => {
  const { card, reqs } = view(state({ poster: "a", rev: 4 }));
  card.toggle(cx(), { key: true });
  card.edit(cx());
  assert.match(textOf(draw(card)[0]), /Markdown · saves as you type \| Done/);
  card.ta.type("a\nb", cx());
  card.ta.type("a\nbc", cx());
  card.done(cx());
  await settle();
  const saves = reqs.filter(([op]) => op === "pin_poster").map(([, a]) => a);
  assert.equal(saves[0].rev, 4);
  assert.equal(saves.at(-1).text, "a\nbc", "the last text after Done");
  assert.ok(reqs.some(([op]) => op === "typing"), "typing in the poster counts for panel.typing");
  assert.equal(card.ta, null);
});

test("pins ui: Messages lists who pinned what, with Unpin; a click scrolls to the message", async () => {
  const at = new Date(2026, 11, 21, 14, 20).getTime();
  const { card, reqs } = view(state({ pins: [{ id: "p-1", text: "The view covers all three.", author: "Claude Code", by: "you", at, ts: 1, item: "a1" }] }));
  card.toggle(cx());
  card.tab = "messages";
  const text = textOf(draw(card)[0]);
  assert.match(text, /Claude Code · pinned by you · 14:20 \| Unpin/);
  assert.match(text, /The view covers all three\./);
  assert.match(text, /A click on a pin scrolls the chat to that message\./);
  card.v.revealMessage(card.pins.pins[0]);
  assert.deepEqual(reqs.at(-1), ["reveal", "p-1"]);
});

// ---------------------------------------------------------------- presses, marking, the mouse

const press = () => { const e = { stopped: 0 }; e.cx = { ...cx(), stop_propagation: () => { e.stopped++; } }; return e; };
const views = (n) => all(n).filter((x) => x.selectable !== undefined);

/** A card on a host that answers `pin_check` when the test says so. */
function held(poster, rev = 3) {
  const open = view(state({ poster, rev }));
  const waiting = [];
  open.v.req = (op, args) => { open.reqs.push([op, args]); return op === "pin_check" ? new Promise((answer) => waiting.push(answer)) : Promise.resolve(open.v.store.state.pins); };
  open.card.toggle(cx(), { key: true });
  const checks = () => open.reqs.filter(([op]) => op === "pin_check").map(([, a]) => a);
  const box = (line) => { byId(draw(open.card)[0], `pins-box-${line}`).on.on_click({}, cx()); };
  const answer = async (line, next, poster) => {
    if (poster !== undefined) open.v.store.state.pins = { ...open.v.store.state.pins, poster, rev: next };
    waiting.shift()({ ...open.v.store.state.pins, line });
    await settle();
  };
  return { ...open, checks, box, answer };
}

test("pins ui: a press on a box sends its own message with the line, the version and the wanted state; no editor", async () => {
  const c = held("## Next\n- [ ] one\n- [x] two");
  c.box(1);
  await settle();
  assert.deepEqual(c.checks(), [{ line: 1, rev: 3, done: true }]);
  await c.answer(1, 4, "## Next\n- [x] one\n- [x] two");
  c.box(2);
  await settle();
  assert.deepEqual(c.checks()[1], { line: 2, rev: 4, done: false });
  assert.equal(c.card.ta, null);
});

test("pins ui: two quick presses on one box go one after another, the second from where the first left the line", async () => {
  const c = held("- [ ] one");
  c.box(0);
  c.box(0);
  await settle();
  assert.equal(c.checks().length, 1, "one at a time");
  await c.answer(0, 5, "## New\n- [x] one");
  assert.deepEqual(c.checks()[1], { line: 0, rev: 5, done: false });
  await c.answer(1, 6, "## New\n- [ ] one");
  assert.deepEqual(c.reqs.filter(([op]) => op === "flash"), [], "the second is not refused");
});

test("pins ui: a refused press says so, and a second press on that box is not sent", async () => {
  const c = held("- [ ] one\n- [ ] two");
  c.box(0);
  c.box(0);
  c.box(1);
  await settle();
  await c.answer(null, 4, "- [ ] one today\n- [ ] two");
  assert.match(c.reqs.find(([op]) => op === "flash")[1], /that line changed/);
  assert.match(textOf(draw(c.card)[0]), /one today/, "you see the new line");
  assert.deepEqual(c.checks().map((a) => a.line), [0, 1], "the other box's press still goes");
});

test("pins ui: a press on text opens no editor; the Edit button does, also on an empty poster", () => {
  const { card } = view(state({ poster: "plain\n- [ ] one\n- item", rev: 1 }));
  card.toggle(cx(), { key: true });
  let [c] = draw(card);
  const poster = byId(c, "pins-poster");
  for (const n of all(poster)) if (!n.id?.startsWith("pins-box-")) assert.equal(n.on.on_click, undefined, `no press on ${n.id ?? "the poster"}`);
  byId(c, "pins-edit").on.on_click({}, cx());
  assert.ok(card.ta);
  const empty = view(state()).card;
  empty.toggle(cx(), { key: true });
  [c] = draw(empty);
  assert.match(textOf(c), /Press Edit to write/);
  assert.ok(byId(c, "pins-edit"));
});

test("pins ui: the card and its tab keep the wheel and the press from the chat under them", () => {
  const { card } = view(state({ poster: "a" }));
  card.toggle(cx(), { key: true });
  for (const n of draw(card)) {
    for (const handler of ["on_scroll_wheel", "on_mouse_down"]) {
      const e = press();
      n.on[handler]({}, e.cx);
      assert.equal(e.stopped, 1, `${n.id} ${handler}`);
    }
  }
});

test("pins ui: a marking stays one side's after the release, until the next press on the other; a click gives both back", () => {
  const { v, card } = view(state({ poster: "- [ ] one" }));
  v.redrawText = () => {};
  card.toggle(cx(), { key: true });
  const at = (x, y, click_count = 1) => ({ position: { x, y }, click_count });
  const pinMarkable = () => views(draw(card)[0]).every((x) => x.selectable);
  const down = (e) => draw(card)[0].on.on_mouse_down(e, press().cx);
  const downOutside = (e) => draw(card)[0].on.on_mouse_down_out(e, cx());

  down(at(975, 347));
  card.release(cx(), at(1100, 447));
  assert.equal(card.holds, true, "a drag in the card: the chat stays out, or its lines join the marking now");
  down(at(975, 347));
  card.release(cx(), at(975, 347));
  assert.deepEqual([card.holds, pinMarkable()], [false, true], "a click gives both back");
  down(at(975, 347, 2));
  card.release(cx(), at(975, 347, 2));
  assert.equal(card.holds, true, "a double click marks a word too");

  downOutside(at(400, 300));
  card.release(cx(), at(600, 420));
  assert.deepEqual([card.holds, pinMarkable()], [false, false], "a drag from the chat: the card stays out");
  downOutside(at(400, 300));
  card.release(cx(), at(401, 301));
  assert.equal(pinMarkable(), true, "a press outside, and both can be marked again");

  down(at(975, 347));
  card.release(cx(), at(1100, 447));
  card.close(cx());
  assert.deepEqual([card.side, card.holds], [null, false], "Esc leaves nothing held");
});

test("pins ui: while the button is down only the side it went down in can be marked; a release with no marking gives both back", () => {
  const { v, card } = view(state({ poster: "# Goal\n**bold**\n- [ ] one\n```\ncode\n```" }));
  let redraws = 0;
  v.redrawText = () => { redraws++; };
  card.toggle(cx(), { key: true });
  const pinText = () => [...new Set(views(draw(card)[0]).map((x) => x.selectable))];
  const down = () => draw(card)[0].on.on_mouse_down({}, press().cx);
  const downOutside = () => draw(card)[0].on.on_mouse_down_out({}, cx());
  assert.equal(views(draw(card)[0]).length, 4, "heading, text, the box's text and the code are each markable text");
  assert.deepEqual([card.holds, pinText()], [false, [true]], "at rest both can be marked: a press finds its text");
  down();
  assert.deepEqual([card.holds, pinText(), redraws], [true, [true], 1], "a drag in the card takes no chat line");
  card.release(cx());
  assert.deepEqual([card.holds, redraws], [false, 2], "released: the chat can be marked again");
  downOutside();
  assert.deepEqual([card.holds, pinText(), redraws], [false, [false], 2], "a drag from the chat takes no pin line");
  card.release(cx());
  assert.deepEqual(pinText(), [true]);
  down();
  card.close(cx());
  assert.deepEqual([card.side, card.holds], [null, false], "Esc with the button down leaves nothing held");
});

test("pins ui: while the card holds the marking, the chat's text takes no part in it", () => {
  const selectable = () => prose("m", "text").__node.selectable;
  holdChatText(true);
  assert.equal(selectable(), false);
  holdChatText(false);
  assert.equal(selectable(), true);
});

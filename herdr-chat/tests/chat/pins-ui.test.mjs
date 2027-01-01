// The Pinned card (herdr-app/mods/chat/pins.js) drawn against a recording GPUI stub:
// what each of the board's four states says, and the editor's saves.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
        else if (["pt", "pb", "mt", "mb"].includes(prop)) (target.pad ??= {})[prop] = args[0];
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
  "gpui-kit": "export const div = () => globalThis.__el(); export const svg = () => globalThis.__el(); export const image = () => globalThis.__el(); export class View {}",
  "gpui-base": "export const v_flex = () => globalThis.__el(); export const h_flex = () => globalThis.__el(); export const TextareaState = globalThis.__TA; export const Scrollbar = { vertical: () => globalThis.__el() }; export const InputState = globalThis.__TA; export const Input = { new: () => globalThis.__el() }; export const Textarea = { new: () => globalThis.__el() }; export const TextView = { markdown: (id, text) => globalThis.__el().id(id).child(text) };",
  herdr: "export const appHome = () => '/tmp'; export const settings = () => ({}); export const theme = () => globalThis.__theme;",
};
globalThis.__el = el;
globalThis.__TA = FakeTA;
registerHooks({
  resolve: (s, c, next) => (s in STUBS ? { shortCircuit: true, url: `stub://${s}` } : next(s, c)),
  load: (u, c, next) => (u.startsWith("stub://") ? { shortCircuit: true, format: "module", source: STUBS[u.slice(7)] } : next(u, c)),
});
const { PinCard } = await import("../../herdr-app/mods/chat/pins.js");
const { holdChatText, prose } = await import("../../herdr-app/mods/chat/rich.js");
const { CodeView, OutputView, owners } = await import("../../herdr-app/mods/chat/codeview.js");
const { PinBoard } = await import("../../host/pins.ts");

const T = { background: "#111", foreground: "#eee", muted: "#888", dim: "#666", border: "#333", input: "#444", accent: "#48f", hover: "#222", raised: "#222", surface: "#181818", solid: "#eee", solid_foreground: "#111", blocked: "#fa0", done: "#3b7" };
globalThis.__theme = T;
const cx = () => ({ notify() {}, spawn(fn) { return Promise.resolve().then(() => fn(this)); }, sleep: () => new Promise((r) => setTimeout(r, 1)) });
const settle = () => new Promise((r) => setTimeout(r, 30));

// `spanning`: an app (Herdr 0.1.16) whose text marking runs across every view on screen.
function view(pins, { spanning = true } = {}) {
  const reqs = [];
  const v = {
    store: { state: { pins } },
    providerName: () => "Claude Code",
    spanningMarking: () => spanning,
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

test("pins ui: closed, the agent's changes give a dot, not a number; an older host shows nothing", () => {
  assert.deepEqual(draw(view(null).card), []);
  const { card } = view(state({ poster: "# Goal", unseen: 2 }));
  const [tab] = draw(card);
  assert.ok(byId(tab, "pins-dot"));
  assert.doesNotMatch(textOf(tab), /\d/);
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

test("pins ui: Done after a save that failed sends the words again; while it still fails, Edit brings them back", async () => {
  const { v, card, reqs } = view(state({ poster: "a", rev: 3 }));
  const req = v.req;
  const cant = async () => { throw new Error("no room"); };
  v.req = cant;
  card.toggle(cx());
  card.edit(cx());
  card.ta.type("a\nmine", cx());
  await settle();
  card.done(cx());
  await settle();
  card.edit(cx());
  assert.equal(card.ta.value(), "a\nmine", "not the older poster");
  v.req = req;
  card.done(cx());
  await settle();
  assert.deepEqual(reqs.filter(([op]) => op === "pin_poster").map(([, a]) => a), [{ text: "a\nmine", rev: 3 }]);
});

test("pins ui: a second press on Done, which lands on Edit, goes on from the words not saved yet", async () => {
  const { v, card, reqs } = view(state({ poster: "a", rev: 3 }));
  let rev = 3;
  v.req = async (op, args) => { reqs.push([op, args]); await new Promise((r) => setTimeout(r, 15)); return { poster: args.text, rev: ++rev }; };
  card.toggle(cx());
  card.edit(cx());
  card.ta.type("ab", cx());
  await new Promise((r) => setTimeout(r, 5));
  card.ta.type("abc", cx()); // waits for the save on its way
  card.done(cx());
  card.edit(cx());
  assert.equal(card.ta.value(), "abc");
  await settle();
  await settle();
  card.done(cx());
  await settle();
  assert.equal(reqs.filter(([op]) => op === "pin_poster").at(-1)[1].text, "abc");
  // Just saved, and the host's new poster not here yet: still the words.
  card.edit(cx());
  card.ta.type("abcd", { ...cx(), spawn(fn) { return Promise.resolve().then(() => fn(this)); }, sleep: () => new Promise((r) => setTimeout(r, 60)) });
  await new Promise((r) => setTimeout(r, 30));
  card.done(cx());
  card.edit(cx());
  assert.equal(card.ta.value(), "abcd");
  card.done(cx());
  await new Promise((r) => setTimeout(r, 80));
  // A poster that began again (its file was broken) is what Edit opens, not the old words.
  v.store.state.pins = state({ poster: "new", rev: 1 });
  card.edit(cx());
  assert.equal(card.ta.value(), "new");
  card.done(cx());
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
// The text that can be marked: not the empty view under the card, which is only there for the copy key.
const views = (n) => all(n).filter((x) => x.selectable !== undefined && x.id !== "pins-blank");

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

test("pins ui: a press that fails with an error isn't drawn as saved, and the next press on that box is sent", async () => {
  const open = view(state({ poster: "- [ ] one", rev: 3 }));
  open.v.req = (op, args) => { open.reqs.push([op, args]); return op === "pin_check" ? Promise.reject(new Error("host gone")) : Promise.resolve(open.v.store.state.pins); };
  open.card.toggle(cx(), { key: true });
  const box = () => byId(draw(open.card)[0], "pins-box-0");
  const press = async () => { box().on.on_click({}, cx()); await settle(); };
  await press();
  assert.equal(all(box()).length > 2, false, "a press that failed is not drawn as saved"); // a checked box draws its tick
  await press();
  assert.deepEqual(open.reqs.filter(([op]) => op === "pin_check").map(([, a]) => a.done), [true, true], "the next press is sent");
});

// A card on the real board: `answer` handles the oldest press and replies, `arrive` brings the poster as it is
// now, which the host sends after its replies (chat.ts flush), in its own time.
function hosted(poster) {
  const board = new PinBoard(join(mkdtempSync(join(tmpdir(), "pins-ui-")), "p.json"));
  board.write("you", poster, 0);
  const open = view(state(board.view()));
  const waiting = [];
  open.v.req = (op, a) => (op !== "pin_check" ? Promise.resolve(open.v.store.state.pins)
    : new Promise((reply) => waiting.push(() => { const line = board.check(a.line, a.rev, a.done); reply({ ...board.view(), line }); })));
  open.card.toggle(cx(), { key: true });
  const boxes = () => all(draw(open.card)[0]).filter((n) => n.id?.startsWith("pins-box-"));
  const click = (i) => boxes()[i].on.on_click({}, cx());
  const shown = () => boxes().map((n) => all(n).length > 2); // a checked box draws its tick
  const done = () => board.view().poster.split("\n").filter((l) => /^- \[/.test(l)).map((l) => l.startsWith("- [x]"));
  const tick = () => new Promise((r) => setImmediate(r));
  const answer = async () => { await tick(); waiting.shift()?.(); await tick(); };
  const arrive = () => { open.v.store.state.pins = board.view(); };
  return { ...open, board, click, shown, done, waiting, tick, answer, arrive, flashes: () => open.reqs.filter(([op]) => op === "flash") };
}

test("pins ui: a third press finds the second, still on its way, after the first answer moved the rev", async () => {
  const c = hosted("- [ ] one");
  c.click(0);
  c.click(0);
  await c.answer();
  c.arrive();
  c.click(0);
  await c.answer();
  await c.answer();
  c.arrive();
  assert.deepEqual([c.done(), c.shown(), c.flashes()], [[true], [true], []]);
});

test("pins ui: a press after the answer and before the new poster starts from the answer", async () => {
  const c = hosted("- [ ] one");
  c.click(0);
  await c.answer();
  assert.deepEqual(c.shown(), [true], "it stays ticked until the poster says so too");
  c.click(0);
  await c.answer();
  c.arrive();
  assert.deepEqual([c.done(), c.shown(), c.flashes()], [[false], [false], []]);
});

test("pins ui: 2 to 8 presses at any pace, on one box or two, end as the person last chose", async () => {
  let seed = 7;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let trial = 0; trial < 200; trial++) {
    const boxes = 1 + (trial % 2);
    const twins = trial % 8 >= 6; // two boxes with the same words
    const c = hosted(twins && boxes === 2 ? "- [ ] same\n- [ ] same" : "- [ ] one\n- [ ] two");
    const want = [false, false];
    const steps = [];
    let left = 2 + rand(7), answered = false;
    while (left || c.waiting.length || answered) {
      const can = [left && "press", c.waiting.length && "answer", answered && "arrive"].filter(Boolean);
      const step = can[rand(can.length)];
      steps.push(step);
      if (step === "press") {
        const i = boxes === 1 ? 0 : rand(2);
        want[i] = !want[i];
        c.click(i);
        left--;
        await c.tick();
        assert.deepEqual(c.shown(), want, `trial ${trial}: ${steps}`);
      } else if (step === "answer") {
        await c.answer();
        answered = true;
      } else {
        c.arrive();
        answered = false;
      }
    }
    assert.deepEqual([c.done(), c.shown(), c.flashes()], [want, want, []], `trial ${trial}: ${steps}`);
  }
});

test("pins ui: a box somebody else changed still says so, with presses on their way", async () => {
  const c = hosted("- [ ] one");
  c.click(0);
  c.click(0);
  await c.tick();
  c.board.write("agent", "- [ ] one, today", c.board.view().rev);
  await c.answer();
  c.arrive();
  assert.match(c.flashes()[0][1], /that line changed/);
  c.click(0);
  await c.answer();
  c.arrive();
  assert.deepEqual([c.board.view().poster, c.shown(), c.flashes().length], ["- [x] one, today", [true], 1]);
});

// The copy key reaches a marking only when the press was in a text view (Herdr 0.1.21).
test("pins ui: a drag can start in the space between the poster's lines, or beside them", () => {
  const { card } = view(state({ poster: "## Goal\ntext\n\n- [ ] one\n- [ ] two\n- a\n- b\n## Next\n- c", rev: 1 }));
  card.toggle(cx(), { key: true });
  const drawn = draw(card)[0];
  const lines = all(drawn).filter((n) => n.id?.startsWith("pins-t-"));
  // Each line's view reaches up over the space above it (the first: the poster's padding), the last down too,
  assert.deepEqual(lines.map((n) => n.pad?.pt), [10, 1, 10, 5, 3, 1, 7, 1]);
  assert.equal(lines.at(-1).pad?.pb, 10);
  // and takes the same back as margin, so no line moves.
  for (const { id, pad = {} } of lines) assert.deepEqual([pad.mt || 0, pad.mb || 0], [-pad.pt || 0, -pad.pb || 0], id);
  assert.equal(byId(drawn, "pins-blank")?.selectable, false, "under the card, for the key only: it takes no part in a marking");
  card.edit(cx());
  assert.equal(byId(draw(card)[0], "pins-blank"), undefined, "not under the editor");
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

/** A card with a box, and the pointer on it: `move` is one move of the pointer, `down`/`downOutside` a press. */
function marking(app) {
  const open = view(state({ poster: "# Goal\n**bold**\n- [ ] one\n```\ncode\n```" }), app);
  const redraws = { n: 0 };
  open.v.redrawText = () => { redraws.n++; };
  open.card.toggle(cx(), { key: true });
  const [CARD, TAB] = [0, 1];
  return {
    ...open, redraws, CARD, TAB,
    // The card and its tab see a move over them first, the chat's root after them (main.js).
    move: (on) => { if (on !== undefined) draw(open.card)[on].on.on_mouse_move({}, cx()); open.card.moved(cx()); },
    down: (e = {}) => draw(open.card)[CARD].on.on_mouse_down(e, press().cx),
    downOutside: (e = {}) => draw(open.card)[CARD].on.on_mouse_down_out(e, cx()),
    pinText: () => [...new Set(views(draw(open.card)[CARD]).map((x) => x.selectable))],
  };
}
const at = (x, y, click_count = 1) => ({ position: { x, y }, click_count });

test("pins ui: the chat's text is out of the marking while the pointer is on the card or its tab", () => {
  const { card, redraws, move, down, pinText, CARD, TAB } = marking();
  assert.equal(views(draw(card)[CARD]).length, 4, "heading, text, the box's text and the code are each markable text");
  assert.deepEqual([card.holds, pinText()], [false, [true]]);
  move(CARD);
  assert.deepEqual([card.holds, pinText(), redraws.n], [true, [true], 1], "out before the press, or the drag takes the chat's lines");
  move(CARD);
  assert.equal(redraws.n, 1, "another move there redraws nothing");
  move();
  assert.deepEqual([card.holds, redraws.n], [false, 2], "the pointer left: back, with no press in between");
  move(TAB);
  assert.equal(card.holds, true, "the tab too");
  move();
  down();
  assert.equal(card.holds, true, "a press with no move seen before it, too");
  card.close(cx());
  assert.deepEqual([card.down, card.holds], [null, false], "Esc with the button down leaves nothing held");
});

test("pins ui: a drag keeps what it started with; after one from the chat the card stays out until the pointer comes back", () => {
  const { card, move, down, downOutside, pinText, CARD } = marking();
  move(CARD);
  down(at(975, 347));
  move();
  assert.equal(card.holds, true, "still down: the chat doesn't come into this marking");
  card.release(cx(), at(700, 300));
  assert.deepEqual([card.holds, pinText()], [false, [true]], "a drag right after, on either side, finds its text");

  downOutside(at(400, 300));
  assert.deepEqual(pinText(), [false], "a drag from the chat takes no pin line");
  move(CARD);
  assert.equal(card.holds, false, "still down: the chat stays in its own marking");
  card.release(cx(), at(1100, 420));
  assert.deepEqual([card.holds, pinText()], [false, [false]], "ended on the card: the card stays out of that marking");
  move(CARD);
  assert.deepEqual(pinText(), [false], "moving about on it changes nothing");
  move();
  move(CARD);
  assert.deepEqual([card.holds, pinText()], [true, [true]], "onto the card again: its text can be marked");

  move();
  downOutside(at(400, 300));
  card.release(cx(), at(401, 301));
  assert.deepEqual(pinText(), [true], "a click outside left no marking");
  downOutside(at(400, 300, 2));
  card.release(cx(), at(400, 300, 2));
  assert.deepEqual(pinText(), [false], "a double click marks a word");
});

test("pins ui: while the card holds the marking, the chat's text takes no part in it", () => {
  const selectable = () => prose("m", "text").__node.selectable;
  holdChatText(true);
  assert.equal(selectable(), false);
  holdChatText(false);
  assert.equal(selectable(), true);
});

// Herdr 0.1.21 marks each side by itself, but a press on the card goes to chat text lying under it unless
// that text is already out. Taking it out loses a marking made in it, so a marked chat stays.
const marked = { text: "some words" };

test("pins ui: a newer app takes the chat out while the pointer is on the card, so a press beside its lines is the card's", () => {
  const { card, redraws, move, CARD, TAB } = marking({ spanning: false });
  move(CARD);
  assert.deepEqual([card.holds, redraws.n], [true, 1], "out before the press, or the drag from beside the lines copies nothing");
  move();
  assert.deepEqual([card.holds, redraws.n], [false, 2]);
  move(TAB);
  assert.equal(card.holds, true, "the tab too");
});

test("pins ui: a newer app leaves a marked chat in through a visit to the card; a press on the card takes it out", () => {
  const { card, redraws, move, down, downOutside, pinText, CARD, TAB } = marking({ spanning: false });
  const visit = () => { move(); move(CARD); return card.holds; };
  card.chatMark("md-1", marked);
  move(CARD);
  move(TAB);
  assert.deepEqual([card.holds, redraws.n], [false, 0], "a marking in the chat stays through a visit to the pin");
  card.chatMark("md-2", marked);
  card.chatMark("md-1", null);
  assert.equal(visit(), false, "one of two messages is still marked");
  card.chatMark("md-2", null);
  assert.equal(visit(), true, "nothing marked any more");
  move();
  card.chatMark("md-2", marked);
  move(CARD);
  down(at(975, 347));
  assert.deepEqual([card.holds, pinText()], [true, [true]], "the chat's text under the card stays out of this drag");
  card.release(cx(), at(1100, 420));
  assert.equal(card.holds, true, "the press cleared the chat's marking, even if its view never said so");
  move();
  downOutside(at(400, 300));
  assert.deepEqual([card.holds, pinText()], [false, [false]], "a drag from the chat takes no pin line");
  move(CARD);
  assert.equal(card.holds, false, "still down: the chat stays in its own marking");
  card.release(cx(), at(1100, 420));
  move();
  move(CARD);
  assert.deepEqual(pinText(), [true], "onto the card: its text can be marked");
});

test("pins ui: the chat's own text views tell the card what is marked; the card's do not", () => {
  const { card, move, CARD } = marking({ spanning: false });
  holdChatText(false, card.chatMark);
  const chat = prose("m", "text").__node, own = prose("pins-t-9", "text", null, true).__node;
  holdChatText(false);
  assert.equal(own.on.on_selection_change, undefined);
  chat.on.on_selection_change(marked);
  move(CARD);
  assert.equal(card.holds, false);
});

test("pins ui: a newer app gets the card's press and not its release; the tab keeps both", () => {
  const { card, move, downOutside, CARD, TAB } = marking({ spanning: false });
  const handle = (i, name) => {
    const e = press();
    draw(card)[i].on[name](at(975, 347), e.cx);
    return e.stopped;
  };
  move(CARD);
  assert.equal(handle(CARD, "on_mouse_down"), 0, "the press goes on, or the card's text can't be marked");
  assert.equal(handle(CARD, "on_mouse_up"), 1, "the release stops: the chat under the card gets no click");
  downOutside(at(400, 300));
  assert.equal(handle(CARD, "on_mouse_up"), 0, "a drag from the chat ends as it would anywhere");
  assert.equal(handle(TAB, "on_mouse_down"), 1, "the tab has no text to mark, and it moves as it opens");
  assert.equal(handle(CARD, "on_scroll_wheel"), 1);
});

// A chat's code card and tool output (codeview.js) lying under `card`. `drag` is a press in their lines
// and a move on: the kit hands both to the lines too when the card does not stop the press.
function linesUnder(card) {
  owners.set("c1", { pinCard: card, codeSel: new Map() });
  return [[CodeView, { code: "alpha\nbeta", lang: "text" }], [OutputView, { lines: [[{ text: "alpha" }], [{ text: "beta" }]] }]].map(([View, props]) => {
    const view = new View();
    const c = { ...cx(), focus_handle: () => ({ focus() {} }) };
    view.init({ owner: "c1", key: "k", ...props }, c);
    const on = (name, e) => all(view.render(c).__node).find((n) => n.on.on_mouse_down && n.on.on_mouse_move).on[name](e, c);
    const drag = () => {
      on("on_mouse_down", { local_position: { x: 0, y: 0 }, click_count: 1 });
      on("on_mouse_move", { local_position: { x: 500, y: 500 } });
      on("on_mouse_up", {});
    };
    return { drag, marked: () => view.select.selected(["alpha", "beta"]) };
  });
}

test("pins ui: a press the card has taken marks nothing in the code or output under it", () => {
  const { card, down, downOutside } = marking({ spanning: false });
  const under = linesUnder(card);
  const dragBoth = () => under.map((u) => (u.drag(), u.marked()));
  const BOTH = ["alpha\nbeta", "alpha\nbeta"];
  downOutside(at(400, 300));
  assert.deepEqual(dragBoth(), BOTH, "off the card they mark as ever");
  down(at(975, 347));
  assert.deepEqual(dragBoth(), [null, null], "what was marked there is gone too: the press was elsewhere");
  downOutside(at(400, 300));
  assert.deepEqual(dragBoth(), BOTH, "the next press off the card marks again");
  down(at(975, 347));
  card.close(cx());
  assert.deepEqual(dragBoth(), BOTH, "a closed card takes no press");
});

// Two chats side by side share rich.js: a kept text view (codeview.js) draws again by itself, after whichever chat drew last.
test("pins ui: a chat's kept text takes its own card's marking, not that of the chat drawn last", () => {
  const [held, free] = [marking({ spanning: false }), marking({ spanning: false })];
  held.move(held.CARD);
  owners.set("held", { pinCard: held.card });
  owners.set("free", { pinCard: free.card });
  const keptText = (owner) => {
    const view = new CodeView();
    const c = { ...cx(), focus_handle: () => ({ focus() {} }) };
    view.init({ owner, key: "a1:0", id: "md-1", markdown: "hi" }, c);
    return all(view.render(c).__node).find((n) => n.selectable !== undefined);
  };
  holdChatText(false);
  assert.equal(keptText("held").selectable, false, "its card holds its text out");
  holdChatText(true);
  const text = keptText("free");
  assert.equal(text.selectable, true, "the other chat's text stays markable");
  text.on.on_selection_change?.({ text: "hi" });
  assert.deepEqual([held.card.chatMarks.size, free.card.chatMarks.size], [0, 1], "what is marked in it is told to its own card");
  holdChatText(false);
});

// A new poster can be in the state and not on the screen yet. The press is then about what was drawn.
/** A card on the real store: `beta` is its box as drawn, then `next` comes from the agent and is not drawn. */
function undrawn(next) {
  const board = new PinBoard(join(mkdtempSync(join(tmpdir(), "pins-drawn-")), "p.json"));
  board.write("you", "- [ ] alpha\n- [ ] beta\n- [ ] gamma", 0);
  const o = view(board.view());
  o.v.req = async (op, a) => { o.reqs.push([op, a]); return op === "pin_check" ? { line: board.check(a.line, a.rev, a.done), ...board.view() } : board.view(); };
  o.card.toggle(cx(), { key: true });
  const beta = byId(draw(o.card)[0], "pins-box-1");
  board.typingAt = -Infinity;
  if (next) { board.write("agent", next, board.view().rev); o.v.store.state.pins = board.view(); }
  return { ...o, board, press: async () => { beta.on.on_click({}, cx()); await settle(); }, flashes: () => o.reqs.filter(([op]) => op === "flash").map(([, m]) => m) };
}

test("a press on a box while the agent's new poster is in and not drawn: the box that was pressed is checked", async () => {
  const o = undrawn("- [ ] new\n- [ ] alpha\n- [ ] beta\n- [ ] gamma");
  await o.press();
  assert.equal(o.board.view().poster, "- [ ] new\n- [ ] alpha\n- [x] beta\n- [ ] gamma");
  assert.deepEqual(o.flashes(), []);
});

test("a press on a line the agent just rewrote, not drawn yet, checks nothing and says so", async () => {
  const o = undrawn("- [ ] alpha\n- [ ] not beta\n- [ ] gamma");
  await o.press();
  assert.equal(o.board.view().poster, "- [ ] alpha\n- [ ] not beta\n- [ ] gamma");
  assert.deepEqual(o.flashes(), ["Not checked: that line changed. Here it is now."]);
});

test("a second press on your own box before the new poster is drawn takes the check back", async () => {
  const o = undrawn();
  await o.press();
  assert.match(o.board.view().poster, /\[x\] beta/);
  const again = byId(draw(o.card)[0], "pins-box-1"); // drawn with the press, before the host's poster is in
  o.v.store.state.pins = o.board.view();
  again.on.on_click({}, cx()); await settle();
  assert.match(o.board.view().poster, /\[ \] beta/);
  assert.deepEqual(o.flashes(), []);
});

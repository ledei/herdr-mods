// The Pinned card (herdr-app/mods/chat/pins.js) drawn against a recording GPUI stub:
// what each of the board's four states says, and the editor's saves.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// An element that keeps its text children, so a test can read what a state says.
function el() {
  const node = { text: [], kids: [] };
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
        if (prop === "child") add(args[0]);
        else if (prop === "children") for (const c of args[0] ?? []) add(c);
        else if (prop === "when" && args[0]) return args[1](proxy);
        return proxy;
      };
    },
  });
  return proxy;
}
const textOf = (n) => [...n.text, ...n.kids.flatMap(textOf)].join(" | ");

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
  "gpui-base": "export const v_flex = () => globalThis.__el(); export const h_flex = () => globalThis.__el(); export const TextareaState = globalThis.__TA; export const Scrollbar = { vertical: () => globalThis.__el() }; export const Textarea = { new: () => globalThis.__el() };",
  herdr: "export const appHome = () => '/tmp'; export const settings = () => ({});",
};
globalThis.__el = el;
globalThis.__TA = FakeTA;
registerHooks({
  resolve: (s, c, next) => (s in STUBS ? { shortCircuit: true, url: `stub://${s}` } : next(s, c)),
  load: (u, c, next) => (u.startsWith("stub://") ? { shortCircuit: true, format: "module", source: STUBS[u.slice(7)] } : next(u, c)),
});
const { PinCard } = await import("../../herdr-app/mods/chat/pins.js");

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

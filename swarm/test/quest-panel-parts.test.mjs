// Step 15: ask about a part of the plan, the table "Who does what", one Atelier tab for a canvas, small text, and what stops
// an approval. The engine's half runs on a made-up quest in a temporary home; the panel's half on stand-ins for the kit.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { switchText } from "../lib/decisions.mjs";
import { drawingOf, tableOf } from "../lib/diagram.mjs";
import { layout } from "../lib/diagram/layout.mjs";
import { updateMembers } from "../lib/store.mjs";
import { planText, setup } from "./fake/side-run.mjs";

// ---- The table's rows, from the engine ----

const TEAM = ["size: large", "build (builder): claude opus high, because it builds", "ui (builder): codex default default, because it draws", "check (tester): agy gemini-4-neon-high high, because it tries it", "review (reviewer): claude sonnet high, because it reads all of it", "read (researcher): claude sonnet low, because it only reads", "tests: @check 1, 2, 3"];
const STEPS = [{ id: 1 }, { id: 2, owner: "ui" }, { id: 3, after: "Step 1, Step 2" }];
const planWith = (agents, steps = STEPS) => planText({ steps }).replace(/## Agents\n[^]*?\n\n/, `## Agents\n${agents.map((a) => `- ${a}`).join("\n").replace("- tests:", "tests:")}\n\n`);
const made = async (agents = TEAM, steps) => { const s = setup(); s.write(planWith(agents, steps)); return s.approve(); };
const tableIn = async (s) => (await s.srv.runStudioSnapshot({ swarm_id: s.id })).selected.whoDoesWhat;
const said = (cells) => cells.map((c) => [c.maker, c.model, c.effort].join(" ").trim());
/** Changes what is saved about one agent. */
const record = (s, name, change) => updateMembers(s.appHome, s.id, (d) => { Object.assign(d.members[name], change); });
/** What the drawing's file says it draws. */
const drawn = async (s) => JSON.parse(/^ *const D = (.*);$/m.exec(fs.readFileSync(path.join((await s.srv.diagram(s.id)).canvas, "Who.dc.html"), "utf8"))[1]);

test("table: each step with who builds it and who checks it, in the order they run, and who looks at all of it last", async () => {
  const { rows } = await tableIn(await made());
  assert.deepEqual(rows.map((r) => r.group ?? [r.id, r.name, said(r.builds), said(r.checks)]), [
    "First, at the same time",
    ["1", "part-1", ["claude Opus high"], ["agy Gemini 4 Neon high"]],
    ["2", "part-2", ["codex Default model"], ["agy Gemini 4 Neon high"]],
    "Then",
    ["3", "part-3", ["claude Opus high"], ["agy Gemini 4 Neon high"]],
    "Last",
    [null, "Everything together", [], ["claude Sonnet high"]],
  ]);
});

test("table: steps that follow each other one by one stand under one heading; a ring of steps does not hang it", () => {
  const line = { role: "builder", provider: "claude", model: "opus", effort: "high", by: "plan" };
  const groups = (afters) => {
    const ids = afters.map((_, i) => String(i + 1));
    return tableOf(drawingOf({ planNow: { steps: ids.map((id, i) => ({ id, after: afters[i], builders: ["build"], testers: [] })), lines: { build: line }, waiting: [] }, steps: ids.map((id) => ({ id, title: `S${id}`, owner: "" })) })).rows.map((r) => r.group ?? r.id);
  };
  assert.deepEqual(groups([[], ["1"], ["2"]]), ["First", "1", "Then", "2", "3"]);
  assert.deepEqual(groups([[], ["1"], ["1"], ["2", "3"]]), ["First", "1", "Then, at the same time", "2", "3", "Then", "4"]);
  assert.deepEqual(groups([["2"], ["1"]]).filter((x) => /^\d$/.test(x)).sort(), ["1", "2"]);
  // Twenty-six steps that each wait for all before them: every way through them is not walked.
  assert.equal(groups(Array.from({ length: 26 }, (_, i) => Array.from({ length: i }, (_x, j) => String(j + 1)))).length, 28);
});

test("table: what an agent runs now, what the ended ones ran last, and what waits, all as the drawing has it", async () => {
  const s = await made();
  await s.add("build", { step: "1" });
  record(s, "build", { provider: "codex", model: "default", effort: "default" }); // as a switch leaves it
  await s.add("ui", { step: "2" });
  s.status("ui", "working");
  const person_post = (await s.make("t77").personPost(s.id, switchText([{ agent: "ui", maker: "claude", model: "opus", effort: "high", why: "it is hard" }]), { terminal: "t77", to: ["coordinator"] })).seq;
  await s.call("swarm_switch", { name: "ui", provider: "claude", model: "opus", effort: "high", person_post });
  const same = async () => { const table = await tableIn(s); assert.deepEqual(table, tableOf(await drawn(s))); return table.rows; };
  const rows = await same(), ui = rows.find((r) => r.id === "2").builds;
  assert.deepEqual([said(ui), ui[0].waits], [["codex Default model"], ["Waits to switch to Claude · Opus · high when its turn ends."]]);
  const board = fs.readFileSync(path.join((await s.srv.diagram(s.id)).canvas, "Who.dc.html"), "utf8");
  assert.ok(board.includes("when its turn ends") && layout(await drawn(s), () => 0).boxes.some((x) => x.rows.some((r) => r.cls === "wait" && ui[0].waits[0].startsWith(r.text))), "the words are the drawing's");
  assert.equal(rows.find((r) => r.id === "1").builds[0].maker, "codex", "not the plan's line");
  await s.post("build", "It is in.");
  await s.call("swarm_kill", { name: "build", force: true });
  assert.equal((await same()).find((r) => r.id === "1").builds[0].maker, "codex", "ended: what it ran last");
});

test("table: a fault in it never takes the quest off the panel", async () => {
  const s = await made();
  await s.add("build", { step: "1" });
  record(s, "build", { model: 5 }); // a record no reader of it expects
  const { selected } = await s.srv.runStudioSnapshot({ swarm_id: s.id });
  assert.equal(selected?.swarmId, s.id);
  assert.ok(selected.planNow.steps.length);
  assert.ok(selected.whoDoesWhat.error);
});

test("table: a plan file that is gone is an error, never 'it doesn't say'; before there are steps there are no rows", async () => {
  const s = setup(); // not approved yet: later the engine has a copy of its own
  await s.start();
  fs.rmSync(s.planFile);
  const { selected } = await s.srv.runStudioSnapshot({ swarm_id: s.id });
  assert.ok(selected.planNow.error);
  assert.deepEqual(selected.whoDoesWhat, { error: selected.planNow.error });
  assert.deepEqual(tableOf(drawingOf({ planNow: { steps: [], lines: { critic: { role: "reviewer", provider: "claude", model: "opus", effort: "high", by: "plan" } }, waiting: [] } })), { rows: [] });
});

test("table: asking for it changes nothing in the drawing, and asks hc nothing more", async () => {
  const s = await made();
  await s.add("build", { step: "1" });
  const file = path.join((await s.srv.diagram(s.id)).canvas, "Who.dc.html"), was = fs.readFileSync(file);
  s.calls.length = 0;
  await tableIn(s);
  assert.equal(s.calls.filter((c) => c[0] === "hc" && c[1] === "ls").length, 2, "as before the table was there");
  assert.ok(was.equals(fs.readFileSync(file)));
});

// ---- The panel, on stand-ins for the kit and Herdr that remember what was drawn ----

const HANDLERS = { on_click: "click", on_mouse_down: "down", on_window_mouse_up: "up", on_scroll_wheel: "wheel", on_key_down: "key", on_open_change: "open", on_selection_change: "marked" };
function makeEl(kind, arg) {
  const node = { kind, arg, id: null, children: [], on: {}, ops: {}, lit: [] };
  const el = new Proxy(node, {
    get(t, prop) {
      if (prop === "__node") return t;
      if (kind === "markdown" && globalThis.__oldKit && ["on_selection_change", "highlight_range"].includes(prop)) return undefined;
      if (prop === "id") return (v) => { t.id = v; return el; };
      if (prop === "child") return (c) => { t.children.push(c); return el; };
      if (prop === "children" || prop === "content" || prop === "trigger") return (a) => { t.children.push(...[a].flat()); return el; };
      if (prop === "when") return (c, fn) => (c ? fn(el) : el);
      if (prop === "highlight_range") return (from, to) => { t.lit.push(arg.slice(from, to)); return el; };
      if (HANDLERS[prop]) return (...a) => { t.on[HANDLERS[prop]] = a.at(-1); return el; };
      return (...a) => { t.ops[prop] = a; return el; };
    },
  });
  return el;
}
const walk = (x, fn) => { const n = x?.__node ?? x; if (!n?.children) return; fn(n); n.children.forEach((c) => walk(c, fn)); };
const all = (tree, ok) => { const hits = []; walk(tree, (n) => { if (ok(n)) hits.push(n); }); return hits; };
const byId = (tree, id) => all(tree, (n) => n.id === id).at(-1) ?? null;
const textOf = (n) => (n ? n.children.map((c) => (typeof c === "string" ? c : textOf(c?.__node ?? c))).filter(Boolean).join(" ") : "");
const views = (tree, id = "plan-md") => all(byId(tree, id), (n) => n.kind === "markdown");

const mocks = {
  "gpui-kit": `export class View {} export const div = () => globalThis.__mk("div"); export const image = (p) => globalThis.__mk("image", p); export const svg = (p) => globalThis.__mk("svg", p);`,
  "gpui-base": `export const h_flex = () => globalThis.__mk("h_flex"); export const v_flex = () => globalThis.__mk("v_flex");
    export const ScrollHandle = { new: () => ({ scroll_to_item() {}, offset: () => ({ y: 0 }), content_size: () => ({ height: 0 }), viewport_size: () => ({ height: 0 }) }) };
    export const TextView = { markdown: (id, text) => globalThis.__mk("markdown", text).id(id) }; export const Button = { new: (id) => globalThis.__mk("button").id(id) }; export const Popover = { new: (id) => globalThis.__mk("popover").id(id) };
    export const InputState = { new: () => { let v = ""; return { value: () => v, set_value: (x) => { v = x; }, focus: () => { globalThis.__typing++; }, on(what, fn) { this[what] = fn; } }; } }; export const Input = { new: (s) => globalThis.__mk("input", s) };`,
  herdr: `const no = () => {}; export const appHome = () => "/h"; export const home = () => "/h"; export const window = () => ({ visible: true }); export const settings = () => ({ zoom: 1 });
    export const checking = () => false; export const closeOverlay = no; export const exec = (cmd, args) => globalThis.__exec(cmd, args);
    export const focused = () => ({ terminal: "t1", tab: "a" }); export const agents = () => [{ address: "t1", tab: "a" }]; export const nextCommand = () => new Promise(no);
    export const notify = (n) => { globalThis.__toasts.push(n); }; export const layout = () => globalThis.__layout; export const openOverlay = no; export const run = no; export const readTextFile = (p) => globalThis.__read(p); export const writeTextFile = async () => {};
    export const shared = (k) => globalThis.__shared[k] ?? null; export const setShared = (k, v) => { globalThis.__shared[k] = v; globalThis.__onShared?.(k, v); return null; };
    export const spaces = () => []; export const terminals = () => []; export const theme = () => ({}); export const watchFolder = () => new Promise(no);`,
};
const realNow = Date.now;
let clock = realNow(), SwarmStudio, view_, state, chat, hooks, timers = [], ran = [], reply = null, shown = null;
const rest = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const cx = {
  notify() {}, spawn: (fn) => { fn(cx); },
  timer: { every: () => ({ cancel() {} }), after: (ms, fn) => { const t = { at: clock + ms, fn, cancel() { t.gone = true; } }; timers.push(t); return t; } },
};
/** Time passes for the panel: timers that are due run, in order. */
async function pass(ms) {
  const until = clock + ms;
  for (let due; (due = timers.filter((t) => !t.gone && t.at <= until).sort((a, b) => a.at - b.at)[0]);) { due.gone = true; clock = Math.max(clock, due.at); due.fn(cx); await rest(); }
  clock = until;
}
before(async () => {
  globalThis.__mk = makeEl;
  globalThis.__exec = async (cmd, args) => { ran.push([path.basename(cmd), ...args]); return (await reply?.(args, cmd)) ?? { code: 0, stdout: args[0] === "studio" ? JSON.stringify(shown ?? {}) : "{}", stderr: "" }; };
  hooks = module.registerHooks({
    resolve: (s, c, next) => (s in mocks ? { url: `test-mock:${s}`, shortCircuit: true } : next(s, c)),
    load: (u, c, next) => (u.startsWith("test-mock:") ? { format: "module", source: mocks[u.slice(10)], shortCircuit: true } : next(u, c)),
  });
  ({ default: SwarmStudio } = await import(`../mod/main.js?parts=${realNow()}`));
  [view_, chat, state] = await Promise.all(["designs-view", "chat-state", "view-state"].map((f) => import(`../mod/${f}.js`)));
});
after(() => { Date.now = realNow; hooks.deregister(); });
beforeEach(() => {
  [timers, ran, reply, shown] = [[], [], null, null];
  Object.assign(globalThis, { __shared: {}, __onShared: null, __typing: 0, __oldKit: false, __layout: null, __toasts: [], __read: async () => null });
});

const PLAN_FILE = "/tmp/q/plan.md";
const PLAN = "# Dark mode\n\n## Goal\n\nYou can switch it, and @build knows how.\n\n## Steps\n\n### Step 1: Colours\n\nEvery colour gets a **dark** partner.\n\n### Step 2: The switch\n\nThree choices: Light, Dark and Automatic.\n\n```\n## not a heading\n```\n\n## Risks\n\n- It flashes, see #12 no longer.\n";
const agent = (role, more = {}) => ({ role, provider: "claude", workspace: "worktree", terminal: "t2", status: "waiting", live: { state: "live", status: "idle" }, ...more });
const quest = ({ id = "q1", plan = {}, ...more } = {}) => ({
  ok: true, availableProviders: ["claude"], swarms: [{ swarmId: "q1", title: "Dark mode" }, { swarmId: "q2", title: "Other" }],
  selected: { swarmId: id, source: "herdr-swarm", readOnly: false, members: { build: agent("builder") }, posts: [], stall: null, rateLimited: [], failoverSuggestions: [], ...more,
    plan: { title: "Dark mode", stage: "council", coordinator: { provider: "claude", terminal: "t1" }, planFile: PLAN_FILE, council: { state: "awaiting_approval", proposedAt: 1 }, ...plan } },
});
/** Everything is built, and this report waits for the person. */
const reported = (text) => quest({ planSteps: [{ id: 1, title: "The colours", workers: ["build"] }], plan: { stage: "keep", council: null },
  posts: [{ seq: 1, ts: 1, from: "build", to: ["coordinator"], kind: "done", text: "In." }, { seq: 2, ts: 2, from: "coordinator", to: [], kind: "report", text }] });
const says = (text) => { globalThis.__read = async (p) => { if (text instanceof Error) throw text; return p === PLAN_FILE ? text : null; }; };
async function open(snapshot = quest(), { text = PLAN, tab = "plan" } = {}) {
  Date.now = () => clock;
  const view = new SwarmStudio();
  says(text);
  shown = snapshot;
  view.init({}, cx);
  await rest();
  view.viewMode = tab;
  view.render(cx);
  await pass(1100); // a button that decides has rested
  ran = [];
  return view;
}
async function poll(view, snapshot = shown, text) {
  if (text !== undefined) says(text);
  shown = snapshot;
  view.polling = false;
  view.refresh(cx);
  await rest();
  view.render(cx);
  await pass(1100);
}
const tree = (view) => view.render(cx);
const press = async (view, id) => { const n = byId(tree(view), id); assert.ok(n, `there is a ${id}`); const at = n.on.click ? n : all(n, (x) => x.on.click)[0]; at.on.click({}, cx); await rest(); };
const type = (view, words) => view.composerInput.set_value(words);
const posts = () => ran.filter((a) => a.includes("post-person")).map((a) => a.slice(1));
const REFUSED = { code: 1, stdout: JSON.stringify({ ok: false, error: "No" }), stderr: "" };
/** Marks from the first of `words` to the last, as the kit says it: each view its own piece, in the order of the text. */
function mark(view, from, to = from, at = { x: 90, y: 120 }) {
  const a = PLAN.indexOf(from), b = PLAN.indexOf(to) + to.length;
  let start = 0;
  for (const v of views(tree(view))) {
    start = PLAN.indexOf(v.arg, start);
    const s = Math.max(a, start), e = Math.min(b, start + v.arg.length);
    if (s < e && PLAN.slice(s, e).trim()) v.on.marked?.({ text: PLAN.slice(s, e).replace(/[#*]/g, "").trim(), range: { start: s - start, end: e - start }, position: at }, cx);
    start += v.arg.length;
  }
}
const ask = async (view, words, to) => { mark(view, words, to); await press(view, "mark-add"); };

test("small text: the plan is cut at its headings into exact pieces of the source, and code is not cut", () => {
  for (const text of [PLAN, PLAN.replaceAll("\n", "\r\n"), "", "no heading", "~~~\n# a\n```\n# b\n~~~\n# c", "#tag\n####### seven\n## x ##\n", "- a\n  ```sh\n  # note\n  ```\n### End"]) {
    const parts = view_.partsOf(text);
    assert.equal(parts.map((p) => p.text).join(""), text);
    assert.ok(parts.every((p) => text.slice(p.at, p.at + p.text.length) === p.text));
  }
  const heads = (t) => view_.partsOf(t).filter((p) => p.level).map((p) => p.text.trim());
  assert.deepEqual(heads(PLAN), ["# Dark mode", "## Goal", "## Steps", "### Step 1: Colours", "### Step 2: The switch", "## Risks"]);
  assert.deepEqual(heads("~~~\n# a\n```\n# b\n~~~\n# c"), ["# c"]);
  assert.deepEqual(view_.sectionsOf(PLAN, view_.partsOf(PLAN)).map((s) => s.head), ["Goal", "Step 1: Colours", "Step 2: The switch", "Risks"], "a heading with nothing under it is no part to ask about");
});

test("small text: 13 px with lines of 1.55, and headings that come out at 14 and 13 px as the kit draws them; the report too", async () => {
  const view = await open(), md = byId(tree(view), "plan-md");
  assert.deepEqual([md.ops.text_size, md.ops.line_height], [[13], [1.55]]);
  const of = (words) => all(md, (n) => n.children.some((c) => (c?.__node ?? c)?.arg?.startsWith?.(words)))[0].ops.text_size[0];
  assert.deepEqual([of("## Goal") * 20 / 15, of("### Step 1") * 17 / 15].map((n) => +n.toFixed(2)), [14, 13]);
  assert.equal(views(tree(view)).map((v) => v.arg).join("").replace(/\s/g, ""), PLAN.replace(/\s/g, ""), "all of it is drawn");
  const report = byId(tree(await open(reported("## What was built\n\nIt works."))), "report-md");
  assert.equal(report?.ops.text_size[0], 13);
});

test("ask: marking words gives two choices; Explain this goes to the coordinator alone, and what they typed stays", async () => {
  const view = await open();
  type(view, "half a thought");
  mark(view, "@build knows");
  assert.equal(textOf(byId(tree(view), "mark-menu")), "Explain this Add to message");
  await press(view, "mark-explain");
  assert.deepEqual(posts(), [["post-person", "q1", "--to", "coordinator", 'About "Goal" in the plan:\n> @build knows\n\nExplain this']]);
  assert.equal(view.composerInput.value(), "half a thought");
  assert.equal(byId(tree(view), "mark-menu"), null);
  assert.equal(byId(tree(view), "quotes"), null);
});

test("ask: a marking over several parts is one quote, and it is lit in the plan", async () => {
  const view = await open();
  await ask(view, "Every colour", "Three choices");
  assert.match(textOf(byId(tree(view), "quotes")), /^Step 1: Colours, to Step 2 Every colour gets a dark partner\. Step 2: The switch Three choices/);
  assert.deepEqual(views(tree(view)).flatMap((v) => v.lit).map((x) => x.trim()), ["Every colour gets a **dark** partner.", "### Step 2: The switch", "Three choices"]);
});

test("ask: two places under one heading are two quotes, and the same place twice is one", async () => {
  const view = await open();
  for (const words of ["Three choices", "choices", "Three choices"]) await ask(view, words);
  type(view, "are these the same?");
  view.sendBoardPost(cx);
  await rest();
  const about = 'About "Step 2: The switch" in the plan:\n> ';
  assert.equal(posts()[0].at(-1), `${about}Three choices\n\n${about}choices\n\nare these the same?`);
});

test("ask: with a quote the message goes to the coordinator alone, also when they type a name or chose one; without it all is as before", async () => {
  const view = await open();
  const line = () => textOf(byId(tree(view), "comp-wakes"));
  view.chip = "build";
  assert.equal(line(), "Wakes @build");
  await ask(view, "Three choices");
  assert.ok(globalThis.__typing, "they can type at once");
  assert.deepEqual([line(), byId(tree(view), "comp-chip")], ["Goes to @coordinator", null]);
  type(view, "@build why three?");
  view.sendBoardPost(cx);
  await rest();
  assert.deepEqual(posts(), [["post-person", "q1", "--to", "coordinator", 'About "Step 2: The switch" in the plan:\n> Three choices\n\n@build why three?']]);
  assert.deepEqual([view.composerInput.value(), byId(tree(view), "quotes"), line()], ["", null, "Wakes @build"]);
  ran = [];
  type(view, "go on");
  view.sendBoardPost(cx);
  await rest();
  assert.deepEqual(posts(), [["post-person", "q1", "@build go on"]]);
});

test("ask: with a quote a name is only a word: no list of agents comes, and Enter sends", async () => {
  const view = await open();
  const typed = async (words) => { type(view, words); view.composerInput.change({}, cx); return byId(tree(view), "mention-list"); };
  assert.ok(await typed("why @bu"), "as before");
  await ask(view, "Three choices");
  assert.equal(await typed("why @bu"), null);
  view.composerInput.submit({}, cx);
  await rest();
  assert.match(posts()[0]?.at(-1) ?? "", /\n\nwhy @bu$/);
});

test("ask: only a quote and no words asks to explain it, and the cross takes it away", async () => {
  const view = await open();
  await ask(view, "Three choices");
  await press(view, "quote-off-0");
  view.sendBoardPost(cx);
  await rest();
  assert.deepEqual([posts(), byId(tree(view), "quotes")], [[], null]);
  await ask(view, "Three choices");
  view.sendBoardPost(cx);
  await rest();
  assert.match(posts()[0].at(-1), /\n\nExplain this$/);
});

test("ask: a send that fails gives the quote back with the words, and neither is lost when they wrote on", async () => {
  const view = await open();
  let answer;
  reply = (a) => (a[0] === "post-person" ? new Promise((r) => { answer = r; }) : null);
  await ask(view, "Three choices");
  type(view, "why?");
  view.sendBoardPost(cx);
  await rest();
  answer(REFUSED);
  await rest();
  assert.deepEqual([view.composerInput.value(), textOf(byId(tree(view), "quotes"))], ["why?", "Step 2: The switch Three choices"]);
  view.sendBoardPost(cx);
  await rest();
  type(view, "@build go on");
  answer(REFUSED);
  await rest();
  assert.deepEqual([view.composerInput.value(), byId(tree(view), "quotes")], ["@build go on", null], "what they write now goes where it went");
  assert.match(textOf(byId(tree(view), "not-sent")), /^Not sent why\?/);
  await press(view, "not-sent-back");
  assert.deepEqual([view.composerInput.value(), textOf(byId(tree(view), "quotes"))], ["why? @build go on", "Step 2: The switch Three choices"]);
});

test("ask: Explain this waits for a send that is under way, and one that fails keeps the quote", async () => {
  const view = await open();
  let answer;
  reply = (a) => (a[0] === "post-person" ? new Promise((r) => { answer = r; }) : null);
  mark(view, "Three choices");
  await press(view, "mark-explain");
  mark(view, "It flashes");
  await press(view, "mark-explain");
  assert.equal(posts().length, 1);
  assert.ok(byId(tree(view), "mark-menu"), "the second one is still there to press");
  answer(REFUSED);
  await rest();
  assert.equal(textOf(byId(tree(view), "quotes")), "Step 2: The switch Three choices");
});

test("ask: each quest has its own quotes, and a quest that is only read here has nothing to ask with", async () => {
  const view = await open();
  await ask(view, "Three choices");
  await poll(view, quest({ id: "q2" }));
  assert.equal(byId(tree(view), "quotes"), null);
  await poll(view, quest());
  assert.ok(byId(tree(view), "quotes"));
  const far = await open(quest({ source: "agy-native", readOnly: true, canPost: true }));
  assert.equal(byId(tree(far), "ask-about"), null);
  mark(far, "Three choices");
  assert.equal(byId(tree(far), "mark-menu"), null);
});

test("ask: a quoted line of the plan is never the person's answer or their switch", async () => {
  const { answeredQuestion, switchesIn, besideSwitches, unclearAnswer } = await import("../lib/decisions.mjs");
  const question = { seq: 12, ts: 1, from: "coordinator", kind: "decision", decision: { kind: "ask", what: "x", why: "y", default: "z", adds: true } };
  const said = (words, typed, head = "Risks") => ({ seq: 13, as_person: true, from: "user", text: chat.quoteText([{ head, text: words }], typed) });
  const none = (p) => { assert.equal(unclearAnswer(p, [question, p]), null, p.text); assert.throws(() => answeredQuestion({ answers: 12, person_post: 13 }, [question, p]), /does not answer it/, p.text); };
  for (const words of ["see #12 no longer", "#12 yes", "a\n#12: no.\nb", "#12, **no**"]) none(said(words, "why?"));
  none(said("ends in #12", "no idea what this means"));
  none(said("x", "why?", "Step 2: #12 yes"));
  assert.equal(answeredQuestion({ answers: 12, person_post: 13 }, ((p) => [question, p])(said("see #12 no longer", "#12 yes"))).approved, true, "their own answer under it counts");
  const switches = said("@coordinator\nswitch @build: claude opus high.\r\nswitch @build: anyone.", "why?");
  assert.deepEqual([switchesIn(switches.text), besideSwitches(switches.text)], [[], switches.text]);
});

test("ask: when the plan changes the quote is found again, or says that its words changed", async () => {
  const view = await open(quest({ planNow: { version: { n: 2, asked: [], read: [] }, steps: [], lines: {}, waiting: [], designReady: null } }));
  await ask(view, "Three choices");
  mark(view, "It flashes");
  const more = PLAN.replace("## Goal", "## New\n\nMore.\n\n## Goal");
  await poll(view, shown, more);
  assert.equal(byId(tree(view), "mark-menu"), null, "a marking of the old text is gone");
  assert.deepEqual(views(tree(view)).flatMap((v) => v.lit), ["Three choices"]);
  await poll(view, quest({ planNow: { ...shown.selected.planNow, version: { n: 3, asked: [], read: [] } } }), PLAN.replace("Three choices", "Two choices"));
  assert.equal(textOf(byId(tree(view), "quotes")), "Step 2: The switch Changed in version 3");
  view.sendBoardPost(cx);
  await rest();
  assert.match(posts()[0].at(-1), /> Three choices\n/, "it still says what they read");
});

test("ask: a part can be picked from a list, and that is what is left on a Herdr that tells no markings", async () => {
  globalThis.__oldKit = true;
  const view = await open();
  await press(view, "ask-about-2");
  assert.equal(textOf(byId(tree(view), "quotes")).slice(0, 34), "Step 2: The switch Three choices: ");
});

test("ask: the line over the plan says that it can be marked, and only where it can", async () => {
  const line = (view) => textOf(byId(tree(view), "plan-approval"));
  const MARK = /To change something, mark it in the plan or write below\./, WRITE = /To change something, write below\./;
  const view = await open();
  assert.match(line(view), MARK);
  view.viewMode = "studio";
  assert.match(line(view), MARK, "Read plan leads there");
  view.viewMode = "plan";
  view.widthPt = 200; // the two choices would not fit
  assert.match(line(view), WRITE);
  assert.match(line(await open(quest(), { text: null })), /^(?!.*mark it)/, "a plan that cannot be read");
  globalThis.__oldKit = true;
  assert.match(line(await open()), WRITE, "a Herdr that tells no markings");
});

/** B is picked, and its snapshot is here; its plan is still being read. */
async function toQuestB(view) {
  globalThis.__read = (p) => (p === PLAN_FILE ? Promise.resolve(PLAN) : new Promise(() => {}));
  view.pinSwarm("q2");
  shown = quest({ id: "q2", plan: { planFile: "/tmp/q2/plan.md" } });
  view.polling = false;
  view.refresh(cx);
  await rest();
  assert.equal(view.viewState().swarmId, "q2");
}

test("ask: marked words never go to another quest: the two choices go when another quest is shown", async () => {
  const view = await open();
  mark(view, "@build knows");
  assert.ok(byId(tree(view), "mark-menu"));
  await toQuestB(view);
  assert.equal(byId(tree(view), "mark-menu"), null, "its plan is not here yet");
  assert.equal(view.marks.size, 0);
  const away = await open(); // the same with another tab in front meanwhile
  mark(away, "@build knows");
  away.viewMode = "studio";
  await toQuestB(away);
  tree(away);
  away.viewMode = "plan";
  assert.equal(byId(tree(away), "mark-menu"), null);
});

test("ask: a press on the menu's edge chooses nothing, and the menu closes with its marking; a press on a choice counts though it ends the marking", async () => {
  const drop = (view) => { for (const v of views(tree(view))) v.on.marked?.(null, cx); };
  const down = (view) => byId(tree(view), "mark-menu").on.down({}, cx);
  const up = (view) => byId(tree(view), "plan-stage-wrap").on.up({ position: { x: 0, y: 0 } }, cx);
  let view = await open();
  mark(view, "@build knows");
  down(view); up(view);
  await pass(100);
  assert.ok(byId(tree(view), "mark-menu"), "the words are still marked");
  drop(view); // a click elsewhere
  assert.equal(byId(tree(view), "mark-menu"), null);
  view = await open();
  mark(view, "@build knows");
  down(view); drop(view); up(view); // the press on the edge itself ended the marking
  await pass(100);
  assert.equal(byId(tree(view), "mark-menu"), null);
  view = await open();
  mark(view, "@build knows");
  down(view); drop(view); up(view);
  await press(view, "mark-explain"); // the click comes with the release
  await pass(100);
  assert.equal(posts().length, 1);
});

test("ask: Escape closes the two choices, and no other key does", async () => {
  const view = await open();
  mark(view, "@build knows");
  const key = (k) => byId(tree(view), "plan-stage-wrap").on.key({ key: k }, cx);
  for (const k of ["a", "enter", "shift"]) key(k);
  assert.ok(byId(tree(view), "mark-menu"));
  key("escape");
  assert.equal(byId(tree(view), "mark-menu"), null);
});

test("ask: a quote added while a send fails stays, and so do the quotes above the box when another part is explained", async () => {
  let view = await open();
  let answer;
  reply = (a) => (a[0] === "post-person" ? new Promise((r) => { answer = r; }) : null);
  const quoted = () => view.quotes.get("q1")?.map((q) => q.src);
  await ask(view, "Three choices");
  view.sendBoardPost(cx);
  await rest();
  view.unmark(); // as the kit does at the next press
  await ask(view, "@build knows");
  answer(REFUSED);
  await rest();
  assert.deepEqual([quoted(), view.notSent.get("q1").quotes.map((q) => q.src)], [["@build knows"], ["Three choices"]]);
  reply = null;
  view = await open();
  await ask(view, "Three choices");
  view.unmark();
  mark(view, "@build knows");
  await press(view, "mark-explain");
  assert.deepEqual([posts().length, quoted()], [1, ["Three choices"]]);
});

test("ask: to have something explained is no wish to change the plan", () => {
  const wrote = (text) => state.buildStudioViewState(quest({ posts: [{ seq: 5, ts: 9, from: "user", as_person: true, to: ["coordinator"], text }] })).waits.wrote;
  assert.equal(wrote(chat.quoteText([{ head: "Goal", text: "x" }], "")), false);
  assert.equal(wrote(chat.quoteText([{ head: "Goal", text: "x" }], "make it two")), true);
});

test("approve: nothing is approved or completed over a quote, or over words that could not be sent", async () => {
  const over = { "a quote": ["Send it", (v) => ask(v, "Three choices")], "held words": ["Put back", (v) => { v.notSent.set("q1", { text: "first", quotes: [] }); }], "typed words": ["Send it", (v) => type(v, "wait")] };
  for (const [what, [button, put]] of Object.entries(over)) {
    const view = await open();
    await put(view);
    await press(view, "approve-run");
    assert.deepEqual(ran.filter((a) => a.includes("approve")), [], what);
    assert.match(textOf(byId(tree(view), "plan-approval")), new RegExp(`Your message is not sent yet .* Approve without it ${button}$`), what);
    await pass(1100);
    if (button === "Put back") {
      await press(view, "wait-back");
      assert.deepEqual([view.composerInput.value(), view.notSent.size, posts().length], ["first", 0, 0], "it is in the box, and they send it");
    }
    tree(view);
    await pass(1100);
    await press(view, "wait-anyway");
    assert.equal(ran.filter((a) => a.includes("approve")).length, 1, `${what}: they chose that`);
  }
});

test("approve: Complete stops the same way", async () => {
  const view = await open(reported("Done."));
  view.notSent.set("q1", { text: "wait, one more", quotes: [] });
  await press(view, "complete-quest");
  assert.deepEqual(ran.filter((a) => /kill|complete|close/.test(a.join(" "))), []);
  assert.match(textOf(byId(tree(view), "wait-line")), /or the quest ends without it\. Complete without it Put back$/);
});

const COPY_FAILED = { code: 1, stdout: JSON.stringify({ ok: false, error: "The copy failed", noRecord: true }), stderr: "" };
const kills = () => ran.filter((a) => a.includes("swarm_kill")).map((a) => JSON.parse(a.at(-1)));
/** Words of theirs that are not sent, each kind with the button that brings it on. */
const UNSENT = [["typed", (v) => type(v, "one more"), "Send it"], ["quoted", (v) => v.quotes.set("q1", [{ src: "x", head: "Goal", first: "Goal", text: "x" }]), "Send it"], ["held", (v) => v.notSent.set("q1", { text: "one more", quotes: [] }), "Put back"]];

test("approve: Complete without saving stops over words that are not sent, and then does what they chose", async () => {
  for (const [what, write, button] of UNSENT) {
    const view = await open(reported("Done."));
    reply = (a) => (a[1] === "swarm_kill" ? COPY_FAILED : null);
    for (const id of ["complete-quest", "complete-yes"]) { await press(view, id); tree(view); await pass(1100); }
    reply = null; ran = [];
    write(view);
    await press(view, "close-without-saving");
    assert.deepEqual(kills(), [], what);
    assert.match(textOf(byId(tree(view), "wait-line")), new RegExp(`Your message is not sent yet .* the quest ends without it\\. Complete without it ${button}$`), what);
    await press(view, "wait-anyway");
    assert.deepEqual(kills(), [], "it rests first");
    await pass(1100);
    await press(view, "wait-anyway");
    assert.deepEqual(kills(), [{ swarm_id: "q1", name: "all", withoutRecord: true }], `${what}: not the copy again, which fails again`);
  }
});

/** Everyone is done, in a quest from before the stages: the wrap-up card with "Stop everyone". `failed`: the card of a close that was refused. */
const ended = async (failed) => {
  const view = await open(quest({ plan: { stage: undefined, council: null }, members: { build: agent("builder", { status: "done" }) }, planSteps: [{ id: 1, title: "The colours", workers: ["build"], status: "done" }], posts: [{ seq: 1, ts: 1, from: "build", to: ["coordinator"], kind: "done", text: "In." }] }));
  if (failed) view.notClosed = { swarmId: "q1", text: "The copy failed", noRecord: true };
  await settled(view);
  return view;
};
const settled = async (view) => { tree(view); await pass(1100); };

for (const [id, label, failed, extra] of [["close-without-saving", "Close without saving", true, { withoutRecord: true }], ["close-again", "Try again", true, {}], ["wrapup-stop", "Stop everyone", false, {}]]) {
  test(`approve: "${label}" on its card doesn't close the quest over words that are not sent`, async () => {
    for (const [what, write, button] of UNSENT) {
      const view = await ended(failed);
      write(view);
      await settled(view);
      await press(view, id);
      assert.deepEqual(kills(), [], what);
      assert.match(textOf(byId(tree(view), "close-unsent")), new RegExp(`^Your message is not sent yet Send it first, or the quest ends without it\\. Close without it ${button}$`), what);
      assert.equal(byId(tree(view), id), null, "one card, not two");
      await press(view, "close-anyway");
      assert.deepEqual(kills(), [], "it rests first");
      await pass(1100);
      await press(view, "close-anyway");
      assert.deepEqual(kills(), [{ swarm_id: "q1", name: "all", ...extra }], what);
    }
    const view = await ended(failed);
    await press(view, id);
    assert.equal(kills().length, 1, "nothing unsent, as before");
  });
}

test("approve: Send it and Put back on the card do that, and close nothing", async () => {
  let view = await ended(true);
  type(view, "one more");
  await press(view, "close-again");
  await settled(view);
  await press(view, "close-send");
  assert.deepEqual([posts().length, kills(), byId(tree(view), "close-unsent")], [1, [], null]);
  assert.ok(byId(tree(view), "close-again"), "the card is back");
  view = await ended(true);
  view.notSent.set("q1", { text: "one more", quotes: [] });
  await settled(view);
  await press(view, "close-again");
  await settled(view);
  await press(view, "close-back");
  assert.deepEqual([view.composerInput.value(), kills()], ["one more", []]);
});

test("approve: going on without the words never goes round: when the copy fails, closing without saving ends it", async () => {
  const view = await ended(false);
  reply = (a) => (a[1] === "swarm_kill" && !a.at(-1).includes("withoutRecord") ? COPY_FAILED : null);
  type(view, "one more");
  for (const id of ["wrapup-stop", "close-anyway", "close-again", "close-anyway", "close-without-saving", "close-anyway"]) { await press(view, id); await settled(view); }
  assert.deepEqual(kills().map((k) => Boolean(k.withoutRecord)), [false, false, true]);
  assert.equal(view.closeFailed("q1"), undefined, "closed");
});

// ---- A second press: what comes under the pointer after a press rests first ----

const BOXES = ["wait-line", "plan-approval", "close-unsent", "not-closed", "wrap-up"];
/** The buttons that stand where the pressed one stood, in their order: those of the line, or of the card. */
const buttonsIn = (view, boxes = BOXES) => { const box = boxes.map((id) => byId(tree(view), id)).find(Boolean); return box ? all(box, (n) => n.on.click && !/hide$/.test(n.id ?? "")) : []; };
const LINE = BOXES.slice(0, 2), CARD = BOXES.slice(2);
/** What the line or the card says, with its buttons. */
const standing = (view, boxes) => boxes.map((id) => textOf(byId(tree(view), id))).join("|");
const click = async (node) => { node?.on.click({}, cx); await rest(); };
/** One more press on every button that stands there now. */
const pressAll = async (view, boxes) => { for (const id of buttonsIn(view, boxes).map((n) => n.id)) { const n = buttonsIn(view, boxes).find((x) => x.id === id); if (n) await click(n); } };
/** Time passes, and the panel is drawn before and after: a button rests from the first draw it is in. */
const drawnFor = async (view, ms) => { tree(view); clock += ms; tree(view); };
const engine = () => ran.filter((a) => ["approve", "post-person", "call", "answer-dialog"].includes(a[1])).map((a) => a.slice(1));
/**
 * Presses `id`, whose call takes `took` ms and then answers `answer`, and presses again on everything in its place: 0.1, 0.3, 0.6
 * and 0.9 s after the press, just as the call ends (on what was drawn while it ran), and 0, 0.1, 0.3, 0.6 and 0.9 s after that.
 * Nothing but the first press may count. Then, when a second has passed, the buttons work.
 */
async function secondPress(make, id, { boxes, took = [100, 2000], answer = null, what = id } = {}) {
  const at = [100, 300, 600, 900];
  const tries = took.flatMap((ms) => [...at.map((t) => ({ ms, t })), { ms, t: ms, gap: true }, ...[0, ...at].map((t) => ({ ms, t: ms + t }))]);
  for (const { ms, t, gap } of tries) {
    const view = await make(), said = `${what}, a call of ${ms} ms, the second press after ${t} ms${gap ? " and before the next draw" : ""}`;
    let end = null;
    reply = (a) => (a[0] === "studio" || end ? null : new Promise((r) => { end = r; }));
    ran = [];
    await press(view, id);
    const first = engine();
    const over = async () => { const done = end; if (!done) return; end = () => {}; done(answer ?? { code: 0, stdout: "{}", stderr: "" }); await rest(); };
    await drawnFor(view, Math.min(t, ms));
    if (t >= ms && !gap) { await over(); await drawnFor(view, t - ms); }
    if (gap) { const old = buttonsIn(view, boxes); await over(); for (const n of old) await click(n); }
    else {
      const stood = standing(view, boxes);
      await pressAll(view, boxes);
      assert.equal(standing(view, boxes), stood, `${said}: nothing else is asked either`);
    }
    assert.deepEqual(engine(), first, said);
  }
}
const unsentOn = (make, write, id) => async () => { const view = await make(); write(view); await settled(view); await press(view, id); await settled(view); return view; };
const [TYPED, , HELD] = UNSENT.map(([, write]) => write);
/** The line after a close whose copy failed. */
const lineFailed = async () => { const view = await open(reported("Done.")); view.notClosed = { swarmId: "q1", text: "The copy failed", noRecord: true }; await settled(view); return view; };
const DESIGNED = quest({ plan: { council: { state: "drafting" } }, planNow: { version: null, steps: [], lines: {}, waiting: [], designReady: { title: "The page", board: "P.dc.html", canvas: "/c", picture: "/p.png", question: 7 } } });

/** Every place that asks about words that are not sent: how it comes, the press that asked, where its buttons stand, and the press that answers when that one asks first. */
const PLACES = {
  "the plan line": [() => open(), "approve-run", LINE],
  "the design line": [() => open(DESIGNED), "approve-design", LINE],
  "the report line": [() => open(reported("Done.")), "complete-quest", LINE, "complete-yes"],
  "the line after a failed save": [lineFailed, "close-without-saving", LINE],
  "the card Everyone is done": [() => ended(false), "wrapup-stop", CARD],
  "the card Not closed, Try again": [() => ended(true), "close-again", CARD],
  "the card Not closed, Close without saving": [() => ended(true), "close-without-saving", CARD],
};
for (const [what, [make, button, boxes, sure]] of Object.entries(PLACES)) {
  const [send, back, anyway] = boxes === LINE ? ["wait-send", "wait-back", "wait-anyway"] : ["close-send", "close-back", "close-anyway"];
  test(`second press: "Send it" on ${what} sends, and nothing else happens`, async () => {
    await secondPress(unsentOn(make, TYPED, button), send, { boxes, what });
    await secondPress(unsentOn(make, TYPED, button), send, { boxes, what: `${what}, a send that fails`, answer: REFUSED, took: [2000] });
  });
  test(`second press: "Put back" on ${what} puts the words back, and does not send them`, async () => {
    for (const ms of [0, 100, 300, 600, 900]) {
      const view = await unsentOn(make, HELD, button)();
      ran = [];
      await press(view, back);
      await drawnFor(view, ms);
      await pressAll(view, boxes);
      assert.deepEqual([engine(), view.composerInput.value()], [[], "one more"], `${ms} ms`);
      await settled(view);
      await press(view, send);
      assert.equal(posts().length, 1, "it works when it has rested");
    }
  });
  test(`second press: going on without the words on ${what} does it once, also when it fails`, async () => {
    await secondPress(unsentOn(make, TYPED, button), anyway, { boxes, what, answer: COPY_FAILED });
  });
  test(`second press: the button on ${what} itself, with words that are not sent and with none`, async () => {
    for (const write of [TYPED, HELD]) {
      const view = await make();
      write(view);
      await settled(view);
      ran = [];
      const text = view.composerInput.value();
      await press(view, button);
      for (const ms of [0, 100, 300, 400]) { await drawnFor(view, ms); await pressAll(view, boxes); }
      assert.deepEqual([engine(), view.composerInput.value(), view.notSent.size], [[], text, write === HELD ? 1 : 0], "none of the choices is taken");
    }
    const asked = async () => { const view = await make(); await press(view, button); await settled(view); return view; };
    await secondPress(sure ? asked : make, sure ?? button, { boxes, what, answer: COPY_FAILED });
  });
}

test("second press: when a second has passed after the send, one press closes, as before", async () => {
  for (const [failed, asked, id, extra] of [[false, "wrapup-stop", "wrapup-stop", {}], [true, "close-again", "close-without-saving", { withoutRecord: true }]]) {
    const view = await unsentOn(() => ended(failed), TYPED, asked)();
    await press(view, "close-send");
    await settled(view);
    await press(view, id);
    assert.deepEqual([posts().length, kills()], [1, [{ swarm_id: "q1", name: "all", ...extra }]]);
  }
});

test("second press: a card that comes or changes rests, in the drawing and in the press", async () => {
  const dim = (view) => buttonsIn(view, CARD).map((n) => (n.ops.opacity?.[0] ?? 1) < 1);
  const view = await ended(false);
  assert.deepEqual(dim(view), [false]);
  view.notClosed = { swarmId: "q1", text: "The copy failed", noRecord: false };
  const comes = async (n) => { assert.deepEqual(dim(view), Array(n).fill(true)); await pressAll(view, CARD); assert.deepEqual(kills(), []); await settled(view); assert.deepEqual(dim(view), Array(n).fill(false)); };
  await comes(1);
  view.notClosed = { ...view.notClosed, noRecord: true }; // "Try again" moves to the left
  await comes(2);
  view.notClosed = { ...view.notClosed, text: "Another reason" };
  await comes(2);
  view.notClosed = null; // as after its cross
  await comes(1);
});

test("second press: a row over the message box that goes moves the cards down: they rest", async () => {
  const chosen = (v) => { v.chip = "build"; }, choosing = (v) => { v.mentionQ = ""; };
  for (const [write, id] of [[UNSENT[1][1], "quote-off-0"], [HELD, "not-sent-back"], [chosen, "comp-chip"], [choosing, "mention-build"]]) {
    for (const ms of [0, 100, 300, 600, 900]) {
      const view = await ended(false);
      write(view);
      await settled(view);
      await press(view, id);
      await drawnFor(view, ms);
      await press(view, "wrapup-stop");
      assert.deepEqual([kills(), byId(tree(view), "close-unsent")], [[], null], `${id}, ${ms} ms`);
    }
    const asks = { id: "d-1", method: "permission", title: "Run a command?", detail: "npm test", choices: [{ id: "yes", kind: "allow" }] };
    const view = await open(quest({ members: { build: agent("builder", { status: "blocked", live: { state: "live", status: "blocked" }, chatId: "c-1", dialog: asks }) } }));
    write(view);
    await settled(view);
    await press(view, id);
    await press(view, "ans-allow-build");
    assert.deepEqual(engine(), [], `${id}: Allow stands above the box`);
    await settled(view);
    await press(view, "ans-allow-build");
    assert.equal(engine().length, 1);
  }
});

test("second press: a notice over the line that goes moves the line up: it rests", async () => {
  const stalled = reported("Done."), calm = reported("Done.");
  stalled.selected = { ...stalled.selected, stall: { stalled: true, reason: "Nobody works" } };
  const view = await open(stalled);
  await press(view, "alert-action");
  await settled(view);
  shown = calm; view.polling = false; view.refresh(cx); await rest();
  ran = [];
  await press(view, "complete-quest");
  assert.match(textOf(byId(tree(view), "wait-line")), /^Ready for your review/, "it does not even ask");
  await settled(view);
  await press(view, "complete-quest");
  await settled(view);
  await press(view, "complete-yes");
  assert.equal(kills().length, 1);
});

test("second press: Try again on a plan that couldn't be opened never approves it", async () => {
  const view = await open(quest(), { text: new Error("not UTF-8") });
  says(PLAN);
  await press(view, "plan-again");
  for (const ms of [0, 100, 300, 400]) { await drawnFor(view, ms); await pressAll(view, LINE); }
  assert.deepEqual(engine(), []);
});

test("second press: the arrow in the box and Explain this send once", async () => {
  const view = await open();
  type(view, "one more");
  tree(view);
  await press(view, "comp-send");
  await press(view, "comp-send");
  assert.equal(posts().length, 1);
  mark(view, "Three choices");
  const explain = byId(tree(view), "mark-explain");
  await click(explain);
  assert.equal(posts().length, 2);
  await press(view, "comp-send");
  assert.deepEqual([posts().length, byId(tree(view), "mark-explain")], [2, null]);
});

test("the card of an agent that asks is dim while a call runs, for a press does nothing then", async () => {
  for (const members of [{ a: asks("1", "npm test") }, { a: spent() }]) {
    const view = await open(crew(members)), dim = () => cardAsks(view).map((n) => (n.ops.opacity?.[0] ?? 1) < 1), n = dim().length;
    assert.deepEqual(dim(), Array(n).fill(false));
    let end = null;
    reply = (a) => (a[0] === "post-person" ? new Promise((r) => { end = r; }) : null);
    type(view, "one more");
    view.sendBoardPost(cx);
    await rest();
    await drawnFor(view, 2000);
    assert.deepEqual(dim(), Array(n).fill(true));
    ran = [];
    for (const b of cardAsks(view)) await click(b);
    assert.deepEqual(engine(), []);
    end({ code: 0, stdout: "{}", stderr: "" });
    await rest();
    await settled(view);
    assert.deepEqual(dim(), Array(n).fill(false));
  }
});

// The card of an agent that asks: Allow, Deny, Deny and stop, and Continue with for one that is out of quota.
const QUESTION = { method: "permission", title: "Run a command?", choices: [["yes", "allow"], ["no", "deny"], ["stop", "deny"]].map(([id, kind]) => ({ id, kind })) };
const asks = (id, detail) => agent("builder", { status: "blocked", live: { state: "live", status: "blocked" }, chatId: `c-${id}`, dialog: { id: `d-${id}`, detail, ...QUESTION } });
const spent = () => agent("builder", { rateLimit: { message: "Out of quota" }, status: "rate_limited" });
const crew = (members) => ({ ...quest({ members }), availableProviders: ["claude", "codex"] });
const cardAsks = (view) => { const n = all(tree(view), (x) => /^(needs|quota)-[^-]+$/.test(x.id ?? ""))[0]; return n ? all(n, (x) => x.kind === "button" && /^(ans|quota)-/.test(x.id ?? "")) : []; };
const ASKED = {
  "the same agent's next question": [{ a: asks("1", "npm test") }, { a: asks("2", "git push --force") }],
  "another agent's question": [{ a: asks("1", "npm test"), b: asks("2", "git push --force") }, { a: agent("builder"), b: asks("2", "git push --force") }],
  "the next agent that is out of quota": [{ a: asks("1", "npm test"), b: spent() }, { a: agent("builder"), b: spent() }],
  "the next one out of quota, after Continue with": [{ a: spent(), b: spent() }, { a: agent("builder", { provider: "codex" }), b: spent() }],
  "a question, after Continue with": [{ a: spent() }, { a: agent("builder", { provider: "codex" }), b: asks("2", "git push --force") }],
};
for (const [what, [first, next]] of Object.entries(ASKED)) {
  test(`second press: an answer on the card of an agent that asks never answers ${what}`, async () => {
    const ids = first.a.dialog ? ["ans-allow-a", "ans-deny-a", "ans-stop-a"] : ["quota-a-codex"], answered = [];
    for (const id of ids) for (const took of [100, 4000]) for (const later of [null, 0, 100, 300, 600, 900]) {
      const view = await open(crew(first)), said = `${id}, an answer that takes ${took} ms, the second press ${later === null ? "before the next draw" : `${later} ms after it`}`;
      let end = null;
      reply = (a) => (a[0] === "studio" || end ? null : new Promise((r) => { end = r; }));
      ran = [];
      await press(view, id);
      assert.equal(engine().length, 1, said);
      shown = crew(next); view.polling = false; view.refresh(cx); await rest(); // the next one comes while the answer is on its way
      await drawnFor(view, took);
      const old = cardAsks(view);
      assert.ok(old.length, "the next one has the card");
      const over = end; end = () => {};
      over({ code: 0, stdout: "{}", stderr: "" });
      await rest();
      if (later === null) for (const n of old) await click(n);
      else { await drawnFor(view, later); for (const n of cardAsks(view)) await click(n); }
      if (engine().length !== 1) { answered.push(said); continue; }
      await settled(view);
      await click(cardAsks(view)[0]);
      assert.equal(engine().length, 2, `${said}: it works when it has rested`);
    }
    assert.deepEqual(answered, []);
  });
}

test("without saving: it is only for the line they pressed it on, and is forgotten with it", async () => {
  const asked = async () => { const view = await unsentOn(lineFailed, TYPED, "close-without-saving")(); assert.ok(byId(tree(view), "wait-anyway")); return view; };
  const forge = quest({ planSteps: [{ id: 1, title: "The colours", workers: ["build"] }], plan: { stage: "forge", council: null } }), second = reported("## Second report\n\nAll good now.");
  const gone = {
    "Explain this sent the quest back to work": async (v) => { v.designSel = "#plan"; await settled(v); mark(v, "@build knows"); await press(v, "mark-explain"); await poll(v, forge); await poll(v, second); v.designSel = null; },
    "another message was sent, and the panel was not drawn meanwhile": async (v) => { v.sendBoardPost(cx, { src: "x", head: "Goal", first: "Goal", text: "x" }); await rest(); },
    "a new report, and nobody saw the quest at work": async (v) => { await poll(v, second); },
    "they looked at the plan": async (v) => { v.designSel = "#plan"; await settled(v); v.designSel = null; },
    "they looked at another quest": async (v) => { await poll(v, quest({ id: "q2" })); await poll(v, reported("Done.")); },
    "the failed save was forgotten": async (v) => { v.forgetNotClosed("q1"); },
  };
  for (const [what, happens] of Object.entries(gone)) {
    const view = await asked();
    await happens(view);
    await settled(view);
    assert.equal(view.composerInput.value(), "one more", what);
    assert.equal(byId(tree(view), "wait-anyway"), null, `${what}: nobody asked on this line`);
    ran = [];
    await press(view, "complete-quest");
    await settled(view);
    await press(view, "wait-anyway");
    assert.deepEqual(kills(), [{ swarm_id: "q1", name: "all" }], `${what}: with the records`);
  }
});

test("going on without the words is only for the card and the plan they pressed it on", async () => {
  const card = await unsentOn(() => ended(false), TYPED, "wrapup-stop")(), done = shown;
  await poll(card, quest({ plan: { stage: undefined, council: null }, planSteps: [{ id: 1, title: "The colours", workers: ["build"] }] }));
  await poll(card, done);
  assert.deepEqual([byId(tree(card), "close-unsent"), Boolean(byId(tree(card), "wrapup-stop"))], [null, true], "it went and came again: not asked yet");
  const plan = await unsentOn(() => open(), TYPED, "approve-run")();
  await poll(plan, quest(), PLAN.replace("Three choices", "Two choices"));
  assert.equal(byId(tree(plan), "wait-anyway"), null, "they said it about the plan before this one");
});

test("#1418: a send that fails after they picked another quest does not come back in that quest's box", async () => {
  const view = await open();
  let answer;
  reply = (a) => (a[0] === "post-person" ? new Promise((r) => { answer = r; }) : null);
  await ask(view, "Three choices");
  type(view, "for the first");
  view.sendBoardPost(cx);
  await rest();
  view.pinSwarm("q2"); // picked, and its first answer is not here yet
  answer(REFUSED);
  await rest();
  assert.deepEqual([view.composerInput.value(), view.notSent.get("q1").text, view.notSent.get("q1").quotes.length], ["", "for the first", 1]);
});

// ---- The table and the drawing ----

const ROWS = { rows: [{ group: "First, at the same time" }, { id: "1", name: "Colours", builds: [{ names: ["build"], maker: "claude", model: "Sonnet", effort: "medium", waits: ["Waits to switch to Opus · high when its turn ends."] }], checks: [{ names: ["check"], maker: "codex", model: "Default model", effort: "", waits: [] }] }, { group: "Last" }, { id: null, name: "Everything together", builds: [], checks: [{ names: ["review"], maker: "agy", model: "Gemini 4 Neon", effort: "high", waits: [] }] }] };

test("table: who does what beside the plan, with the makers' signs and the words from the engine; it approves nothing", async () => {
  const view = await open(quest({ whoDoesWhat: ROWS }));
  await press(view, "doc-who");
  const t = byId(tree(view), "who-table");
  assert.equal(textOf(t), "Which agent does each step, its model, and how hard it thinks. Step Builds it Checks it First, at the same time 1 Colours Sonnet medium Default model Builds it Waits to switch to Opus · high when its turn ends. Last Everything together – Gemini 4 Neon high");
  assert.deepEqual(all(t, (n) => n.kind === "image").map((n) => path.basename(n.arg)), ["claude.svg", "codex.svg", "agy.svg"]);
  assert.deepEqual([byId(tree(view), "approve-run"), byId(tree(view), "ask-about")], [null, null]);
  assert.match(textOf(byId(tree(view), "plan-approval")), /Read plan$/);
  await press(view, "wait-look");
  assert.ok(byId(tree(view), "plan-md") && byId(tree(view), "approve-run"));
});

test("table: it says when the plan names nobody, and a plan that cannot be read is an error", async () => {
  const shownAs = async (whoDoesWhat) => { const view = await open(quest({ whoDoesWhat })); await press(view, "doc-who"); return byId(tree(view), "who-table"); };
  assert.equal(textOf(await shownAs({ rows: [] })), "The plan doesn't say who does what yet.");
  const bad = await shownAs({ error: "The plan file is not there." });
  assert.match(textOf(bad), /could not be read now: The plan file is not there\./);
  assert.ok(all(bad, (n) => n.ops.role?.[0] === "alert").length);
  assert.equal(byId(tree(await open(quest())), "doc-who"), null, "an engine from before the table");
});

const keyOf = (dir) => `atelier:${createHash("sha256").update(dir).digest("hex").slice(0, 12)}`;
/** The side panel: `tabs` are open here, each with the canvas it shows; `elsewhere` in another space. */
function sidePanel({ tabs = {}, elsewhere = {}, active = null } = {}) {
  const asks = [], publish = (tab, more) => { globalThis.__shared["panel.active"] = { space: "s1", atelier: tab ? { tab, ...more } : null }; };
  const keys = () => { globalThis.__shared["atelier.tabs"] = { titles: {}, keys: Object.fromEntries(Object.entries({ ...tabs, ...elsewhere }).filter(([, c]) => c).map(([t, c]) => [t, keyOf(c)])) }; };
  globalThis.__onShared = (k, v) => {
    if (k !== "panel.ask") return;
    asks.push(v);
    if (v.op === "select" && v.id in tabs) publish(v.id);
    if (v.op === "new") { const id = `atelier:${10 + asks.length}`; tabs[id] = null; publish(id, { openCanvas: { tab: id, path: v.canvas, at: v.at } }); } // its canvas is still loading
  };
  publish(active);
  keys();
  return { asks, loaded: (tab, canvas) => { tabs[tab] = canvas; keys(); } };
}
const settle = async () => { for (let i = 0; i < 30; i++) { await pass(100); await rest(); } };
const inBox = (canvas) => (a, cmd) => (a[0] === "diagram" ? { code: 0, stdout: JSON.stringify({ ok: true, data: { canvas } }), stderr: "" } : cmd === "/bin/sh" ? { code: 0, stdout: `${a.at(-1)}\n`, stderr: "" } : null);

test("diagram: it is made and opened in a tab of its own; pressed again it is the same tab, also while its canvas still loads", async () => {
  const view = await open(quest({ whoDoesWhat: ROWS }));
  const side = sidePanel({ tabs: { "atelier:1": "/their/own" }, active: "atelier:1" });
  reply = inBox("/h/q1/drawing");
  await press(view, "doc-who");
  await press(view, "open-diagram");
  await settle();
  assert.deepEqual(ran.filter((a) => a.includes("diagram")).map((a) => a.slice(1)), [["diagram", "q1"]]);
  assert.deepEqual(side.asks.map((a) => [a.op, a.id, a.canvas]), [["new", "atelier", "/h/q1/drawing"]], "their own tab stays as it is");
  await press(view, "open-diagram");
  await settle();
  assert.deepEqual(side.asks.slice(1).map((a) => [a.op, a.id]), [["select", "atelier:11"]]);
  side.loaded("atelier:11", "/somewhere/else"); // they opened another canvas in that tab
  await press(view, "open-diagram");
  await settle();
  assert.deepEqual(side.asks.slice(2).map((a) => a.op), ["new"]);
  view.openCanvas("/c/mode", cx); // the drawing still loads in front: that tab is no answer to another canvas
  await settle();
  assert.deepEqual(side.asks.slice(3).map((a) => [a.op, a.canvas]), [["new", "/c/mode"]]);
});

test("diagram: while it is made Send and Approve go on working, and a second press does not start it twice", async () => {
  const view = await open(quest({ whoDoesWhat: ROWS }));
  const side = sidePanel();
  let made;
  reply = (a, cmd) => (a[0] === "diagram" ? new Promise((r) => { made = r; }) : inBox("")(a, cmd));
  await press(view, "doc-who");
  await press(view, "open-diagram");
  await press(view, "open-diagram");
  assert.equal(ran.filter((a) => a.includes("diagram")).length, 1);
  assert.equal(view.busyAction, null);
  type(view, "hello");
  view.sendBoardPost(cx);
  await rest();
  assert.equal(posts().length, 1);
  made(REFUSED);
  await settle();
  assert.deepEqual(side.asks, []);
  assert.match(view.lastError, /No/);
  await press(view, "open-diagram");
  assert.equal(ran.filter((a) => a.includes("diagram")).length, 2, "and it can be tried again");
});

const DESIGN = { slug: "a", title: "Dark mode switch", canvas: "/c/mode", board: "SettingsThemePicker.dc.html", sha: "1234567890", approvedAt: "2026-01-05T10:00:00Z" };
test("design: Open in Atelier shows the tab that has it, never one from another space, and says beside it which board it is", async () => {
  const view = await open();
  view.designs = [DESIGN];
  view.designsFor = "q1";
  view.designSel = "a";
  reply = inBox("");
  const row = all(tree(view), (n) => n.id === "design-open")[0];
  assert.equal(textOf(row), "SettingsThemePicker Open in Atelier", "the name shares its room with nothing but the button");
  let side = sidePanel({ tabs: { "atelier:1": "/their/own", "atelier:2": "/c/mode" }, active: "atelier:1" });
  await press(view, "open-atelier");
  await settle();
  assert.deepEqual(side.asks.map((a) => [a.op, a.id]), [["select", "atelier:2"]]);
  side = sidePanel({ tabs: { "atelier:1": "/their/own" }, elsewhere: { "atelier:7": "/c/mode" }, active: "atelier:1" });
  await press(view, "open-atelier");
  await settle();
  assert.deepEqual(side.asks.map((a) => [a.op, a.canvas ?? a.id]), [["select", "atelier:7"], ["new", "/c/mode"]]);
});

test("Atelier: a side panel without it says so for both buttons; one where it is only slow says nothing", async () => {
  const panel = (...ids) => ({ id: "root", children: [{ id: "panel", children: [{ id: "panel-body", children: ids.map((id) => ({ id })) }] }] });
  for (const [what, tree_, said] of [["none", panel("files", "swarm"), 1], ["no side panel", { id: "root", children: [] }, 1], ["slow", panel("files", "swarm", "atelier"), 0], ["a Herdr that tells no layout", null, 0]]) {
    for (const button of ["open-diagram", "open-atelier"]) {
      const view = await open(quest({ whoDoesWhat: ROWS }));
      Object.assign(view, { designs: [DESIGN], designsFor: "q1", designSel: button === "open-atelier" ? "a" : "#who" });
      Object.assign(globalThis, { __layout: tree_, __toasts: [] });
      reply = inBox("/h/q1/drawing");
      await press(view, button); // nobody answers the ask
      await settle();
      assert.deepEqual(globalThis.__toasts.map((t) => [t.title, t.body]), said ? [["Atelier can't be shown", "This side panel has no Atelier tab."]] : [], `${what}, ${button}`);
    }
  }
});

test("diagram: when it can't be made it says why, in words", async () => {
  for (const [answer, why] of [[{ code: 1, stdout: JSON.stringify({ ok: false, error: "The plan file is not there." }), stderr: "" }, "The plan file is not there."],
    [{ code: 0, stdout: "{}", stderr: "" }, "No drawing came back."], [{ code: 3, stdout: "", stderr: "" }, "The quest tool stopped (exit 3)."]]) {
    const view = await open(quest({ whoDoesWhat: ROWS }));
    globalThis.__toasts = [];
    await press(view, "doc-who");
    reply = (a) => (a[0] === "diagram" ? answer : null);
    await press(view, "open-diagram");
    await settle();
    assert.deepEqual(globalThis.__toasts.map((t) => [t.title, t.body]), [["The diagram could not be made", why]]);
    assert.equal(textOf(byId(tree(view), "open-diagram")), "Diagram", "it can be pressed again");
  }
});

test("Atelier: no tab is opened for a person who went to another space meanwhile", async () => {
  const view = await open();
  const side = sidePanel({ tabs: { "atelier:1": "/their/own" }, elsewhere: { "atelier:7": "/c/mode" }, active: "atelier:1" });
  reply = inBox("");
  view.openCanvas("/c/mode", cx);
  await pass(300);
  await rest();
  assert.equal(side.asks.length, 1, "the saved tab is tried");
  globalThis.__shared["panel.active"] = { space: "s2", atelier: null };
  await settle();
  assert.deepEqual(side.asks.map((a) => a.op), ["select"]);
});

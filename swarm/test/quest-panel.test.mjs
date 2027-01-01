// The Quest panel's head, the line about what waits for you, and the line above the chat: what they say at each stage, and
// when a button works. The kit and Herdr are stand-ins that remember what was drawn.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import module from "node:module";
import os from "node:os";
import path from "node:path";
import { createServer } from "../bin/herdr-swarm.mjs";
import { decisionsOf } from "../lib/decisions.mjs";
import { houses, sideView } from "../mod/side-view.js";
import { assignBays, buildStudioViewState, filterBoardPosts, gateOf, questSummary } from "../mod/view-state.js";

const ON = { on_click: "click", on_hover: "hover", on_mouse_down: "down", on_window_mouse_move: "move", on_window_mouse_up: "up", on_size_change: "size", on_scroll_wheel: "wheel", on_key_down: "key", on_open_change: "open" };
function makeEl(kind, arg) {
  const node = { kind, arg, id: null, children: [], on: {}, ops: {} };
  const el = new Proxy(node, {
    get(t, prop) {
      if (prop === "__node") return t;
      if (prop === "id") return (v) => { t.id = v; return el; };
      if (prop === "child") return (c) => { t.children.push(c); return el; };
      if (prop === "children" || prop === "content" || prop === "trigger") return (a) => { t.children.push(...[a].flat()); return el; };
      if (prop === "when") return (c, fn) => (c ? fn(el) : el);
      if (ON[prop]) return (...a) => { t.on[ON[prop]] = a.at(-1); return el; };
      return (...a) => { t.ops[prop] = a; return el; };
    },
  });
  return el;
}
const nodeOf = (x) => x?.__node ?? null;
const walk = (x, fn) => { const n = nodeOf(x); if (!n) return; fn(n); n.children.forEach((c) => walk(c, fn)); };
const byId = (tree, id) => { let hit = null; walk(tree, (n) => { if (n.id === id) hit = n; }); return hit; };
const textOf = (n) => (n ? n.children.map((c) => (typeof c === "string" ? c : textOf(nodeOf(c)))).filter(Boolean).join(" ") : "");

const mocks = {
  "gpui-kit": `export class View {} export const div = () => globalThis.__mk("div"); export const image = (p) => globalThis.__mk("image", p); export const svg = (p) => globalThis.__mk("svg", p);`,
  "gpui-base": `const m = (k) => (...a) => globalThis.__mk(k, a[1] ?? a[0]); export const h_flex = () => globalThis.__mk("h_flex"); export const v_flex = () => globalThis.__mk("v_flex");
    export const ScrollHandle = { new: () => ({ scroll_to_item() {}, offset: () => ({ y: 0 }), content_size: () => ({ height: 0 }), viewport_size: () => ({ height: 0 }) }) };
    export const TextView = { markdown: (id, text) => globalThis.__mk("markdown", text).id(id) }; export const Button = { new: (id) => globalThis.__mk("button").id(id) }; export const Popover = { new: (id) => globalThis.__mk("popover").id(id) };
    export const InputState = { new: () => { let v = ""; return { value: () => v, set_value: (x) => { v = x; }, focus: () => { globalThis.__typing++; }, on() {} }; } }; export const Input = { new: m("input") };`,
  herdr: `const no = () => {}; export const appHome = () => "/h"; export const home = () => "/h"; export const window = () => ({ visible: true }); export const settings = () => ({ zoom: globalThis.__zoom ?? 1 });
    export const checking = () => false; export const closeOverlay = no; export const exec = (cmd, args) => globalThis.__exec(cmd, args);
    export const focused = () => ({ terminal: "t1", tab: "a" }); export const agents = () => [{ address: "t1", tab: "a" }]; export const nextCommand = () => new Promise(no);
    export const notify = (n) => globalThis.__said.push(n); export const openOverlay = no; export const run = no; export const readTextFile = (p) => globalThis.__read(p); export const writeTextFile = async (_p, text) => { globalThis.__wrote.push(text); };
    export const shared = (k) => globalThis.__shared[k] ?? null; export const setShared = (k, v) => { globalThis.__shared[k] = v; return null; };
    export const spaces = () => []; export const terminals = () => []; export const theme = () => ({}); export const watchFolder = () => new Promise(no);`,
};

const realNow = Date.now;
let clock, SwarmStudio, hooks, timers, ran, reply, shown, drawn;
const rest = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
const cx = {
  notify() { drawn++; }, spawn: (fn) => { fn(cx); },
  timer: { every: () => ({ cancel() {} }), after: (ms, fn) => { const t = { at: clock + ms, fn, cancel() { t.gone = true; } }; timers.push(t); return t; } },
};
/** Time passes: timers that are due run, in order. */
async function pass(ms) {
  const until = clock + ms;
  for (;;) {
    const due = timers.filter((t) => !t.gone && t.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    due.gone = true;
    clock = Math.max(clock, due.at);
    due.fn(cx);
    await rest();
  }
  clock = until;
}

before(async () => {
  globalThis.__mk = makeEl;
  // A poll brings the quest that the test shows; anything else is answered by the test's `reply`.
  globalThis.__exec = async (_cmd, args) => { ran.push(args); return reply?.(args) ?? { code: 0, stdout: args[0] === "studio" ? JSON.stringify(shown ?? {}) : "{}", stderr: "" }; };
  hooks = module.registerHooks({
    resolve: (s, c, next) => (s in mocks ? { url: `test-mock:${s}`, shortCircuit: true } : next(s, c)),
    load: (u, c, next) => (u.startsWith("test-mock:") ? { format: "module", source: mocks[u.slice(10)], shortCircuit: true } : next(u, c)),
  });
  ({ default: SwarmStudio } = await import(`../mod/main.js?quest-panel=${realNow()}`));
  Date.now = () => clock;
});
after(() => {
  Date.now = realNow;
  hooks.deregister();
  for (const k of ["__mk", "__exec", "__read", "__shared", "__said", "__wrote", "__chatUi", "__record", "__zoom", "__typing"]) delete globalThis[k];
});
beforeEach(() => {
  clock = 1_800_000_000_000;
  timers = [];
  ran = [];
  reply = shown = null;
  globalThis.__shared = {};
  globalThis.__said = [];
  globalThis.__wrote = [];
  globalThis.__chatUi = globalThis.__record = null;
  globalThis.__zoom = 1;
  globalThis.__typing = 0; // how often the keyboard was given to a text box
  globalThis.__read = async () => null;
});

const PLAN = "/tmp/q/plan.md", sha = (t) => createHash("sha256").update(t).digest("hex");
const agent = (role, more = {}) => ({ role, provider: "claude", workspace: role === "builder" ? "worktree" : "reviewer", terminal: "t2", status: "waiting", live: { state: "live", status: "idle" }, ...more });
const quest = (more = {}) => ({
  ok: true, availableProviders: ["claude"], swarms: [{ swarmId: "q1", title: "Dark mode" }],
  selected: { swarmId: "q1", source: "herdr-swarm", readOnly: false, members: { build: agent("builder") }, posts: [], stall: null, rateLimited: [], failoverSuggestions: [], ...more,
    plan: { title: "Dark mode", stage: "forge", coordinator: { provider: "claude", terminal: "t1" }, ...more.plan } },
});
/** A plan that waits for the person's yes. */
const waiting = (more = {}) => quest({ ...more, plan: { stage: "council", council: { state: "awaiting_approval", proposedAt: 1, planSha: sha("proposed") }, planFile: PLAN, ...more.plan } });

/** The panel on a quest, on the tab that is asked for; `text`: what its plan file says, an Error when it can't be read. */
async function open(snapshot, { text = null, view: tab = "plan" } = {}) {
  const view = new SwarmStudio();
  if (text !== undefined) says(text);
  shown = snapshot;
  view.init({}, cx);
  await rest();
  view.viewMode = tab;
  ran = [];
  return view;
}
const says = (text) => { globalThis.__read = async (p) => { if (p !== PLAN) return /chat-ui\.json$/.test(p) ? globalThis.__chatUi : /side-quests\.json$/.test(p) ? globalThis.__record : null; if (text instanceof Error) throw text; return text; }; };
/** The next poll: another quest or plan text, when they are given. */
async function poll(view, snapshot = shown, text) {
  if (text !== undefined) says(text);
  shown = snapshot;
  view.refresh(cx);
  await rest();
}
const approvals = () => ran.filter((a) => a[0] === "approve");
/** The person looks, and presses what they see (nothing happens when it is not there). */
const press = async (view, id) => { byId(view.render(cx), id)?.on.click?.({ click_count: 1 }, cx); await rest(); };
/** Seen for as long as a button rests. */
const look = async (view, ms = 1100) => { view.render(cx); await pass(ms); };

test("a plan that can't be read is never approved: the panel says so, and offers to try again", async () => {
  const view = await open(waiting(), { text: new Error("not UTF-8") });
  await look(view);
  const tree = view.render(cx);
  assert.match(textOf(byId(tree, "plan-approval")), /The plan can't be opened You can approve it when it shows here\. Try again/);
  assert.equal(byId(tree, "approve-run"), null, "no Approve for a text that nobody has seen");
  view.approvePlan(view.viewState(), cx);
  await rest();
  assert.deepEqual(approvals(), [], "nor by any other way in");

  // It reads again: loading at first, and then the plan with its button.
  globalThis.__read = async () => "# Plan";
  await press(view, "plan-again");
  await look(view);
  assert.ok(byId(view.render(cx), "approve-run"));
  await press(view, "approve-run");
  assert.deepEqual(approvals(), [["approve", "q1", "--sha", sha("# Plan")]]);
});

test("Try again always comes to an end: a read that hangs counts as failed, and so does one that fails again", async () => {
  const view = await open(waiting(), { text: new Error("not UTF-8") });
  for (const read of [() => new Promise(() => {}), async () => { throw new Error("still not"); }]) {
    globalThis.__read = read;
    await press(view, "plan-again");
    await look(view, 4100);
    const tree = view.render(cx);
    assert.ok(byId(tree, "plan-again"), "offered once more");
    assert.equal(byId(tree, "approve-run"), null);
  }
});

test("a plan file of another quest is not the one that is approved", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  await look(view);
  assert.ok(byId(view.render(cx), "approve-run"), "it can be approved");
  view.planPath = "/tmp/other/plan.md";
  await look(view);
  await press(view, "approve-run");
  view.approvePlan(view.viewState(), cx);
  await rest();
  assert.deepEqual(approvals(), []);
});

test("the engine lets no plan wait for approval that has no file of its own", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "quest-panel-"));
  try {
    const srv = createServer({ appHome: home, exec: async () => ({ code: 0, stdout: "[]", stderr: "" }) });
    const { swarmId } = await srv.callTool("swarm_plan", { title: "Dark mode", cwd: home, tasks: { build: "the switch" } });
    const said = await srv.callTool("swarm_propose", { swarm_id: swarmId });
    assert.equal(said.ok, false);
    assert.match(said.failures.join(" "), /plan_file is not set to a real plan/);
    assert.equal(gateOf(JSON.parse(fs.readFileSync(path.join(home, "data/herdr-swarm", swarmId, "plan.json"), "utf8"))).awaiting, false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("Approve rests for a second when it first shows, so a press meant for something else approves nothing", async () => {
  const view = await open(quest({ plan: { stage: "council", planFile: PLAN } }), { text: "# Plan" }); // the team still reads it
  view.render(cx);
  await poll(view, waiting()); // the plan comes to the person under their pointer
  await press(view, "approve-run");
  assert.deepEqual(approvals(), [], "in the moment it shows");
  await pass(900);
  await press(view, "approve-run");
  assert.deepEqual(approvals(), [], "nor before the second is over");
  await pass(200);
  await press(view, "approve-run");
  assert.deepEqual(approvals(), [["approve", "q1", "--sha", sha("# Plan")]]);
});

test("Approve rests again when it means something new: another plan, another quest, a refusal, a file that came back", async () => {
  const other = waiting();
  other.selected.swarmId = "q2";
  const news = {
    "another text": (view) => poll(view, waiting(), "# Plan 2"),
    "another quest": (view) => poll(view, other),
    "the file could not be read for a while": async (view) => { await poll(view, waiting(), new Error("gone")); view.render(cx); await poll(view, waiting(), "# Plan"); },
    "it was not waiting for a while": async (view) => { await poll(view, quest({ plan: { planFile: PLAN } })); view.render(cx); await poll(view, waiting()); },
    "the engine refused": async (view) => { reply = (a) => (a[0] === "approve" ? { code: 1, stdout: JSON.stringify({ ok: false, error: "The plan changed" }), stderr: "" } : null); await press(view, "approve-run"); reply = null; },
  };
  for (const [what, comes] of Object.entries(news)) {
    const view = await open(waiting(), { text: "# Plan" });
    await look(view);
    await comes(view);
    ran = [];
    await press(view, "approve-run");
    assert.deepEqual(approvals(), [], what);
    await pass(1100);
    await press(view, "approve-run");
    assert.equal(approvals().length, 1, `${what}: and then it works`);
  }
});

test("a press between a new plan and its first draw approves neither the old nor the new one", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  await look(view);
  const old = byId(view.render(cx), "approve-run"); // what is on the screen
  await poll(view, waiting(), "# Plan 2");
  await pass(5000); // however long the draw takes
  old.on.click({ click_count: 1 }, cx);
  await rest();
  assert.deepEqual(approvals(), []);
});

test("polls that bring nothing new don't make the button rest again, and it is drawn once more when the second is over", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  view.render(cx);
  await pass(600);
  await poll(view, waiting());
  view.render(cx);
  await pass(500);
  await press(view, "approve-run");
  assert.equal(approvals().length, 1);

  const next = await open(waiting(), { text: "# Plan" });
  next.render(cx);
  drawn = 0;
  await pass(900);
  assert.equal(drawn, 0, "nothing ticks while it rests");
  await pass(600);
  assert.equal(drawn, 1, "the button looks as if it works from then on");
  next.render(cx);
  await pass(3000);
  assert.equal(drawn, 1, "once");
});

test("a draw that Herdr cut off has shown no button, so no rest has begun", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  const composer = view.renderComposer;
  view.renderComposer = () => { throw new Error("cut off"); };
  assert.throws(() => view.render(cx), /cut off/);
  view.renderComposer = composer;
  await pass(5000);
  await press(view, "approve-run");
  assert.deepEqual(approvals(), []);
});

// --- what the head says ---

const works = (role, more = {}) => agent(role, { status: "working", live: { state: "live", status: "working" }, ...more });
/** The head's line under the rooms, with these steps: [title, ...agents]. */
const headOf = (members, steps, posts = []) => {
  const { selected } = quest({ members, posts: posts.map((p, i) => ({ seq: i + 1, ts: clock + i, to: ["coordinator"], text: "Hi", kind: "message", ...p })), planSteps: steps.map(([title, ...workers], i) => ({ id: i + 1, title, workers })) });
  return buildStudioViewState({ ok: true, swarms: [], selected }, {}, clock).now;
};

test("the head names the step that somebody works on, as the step list does", () => {
  const steps = [["The colours", "build", "test"], ["The switch", "next"]], done = { from: "build", kind: "done" };
  const crew = { build: agent("builder"), test: agent("tester"), next: agent("builder") };
  assert.equal(headOf({ ...crew, build: works("builder") }, steps), "Now: The colours");
  assert.equal(headOf({ ...crew, test: works("tester") }, steps, [done]), "Now: The colours", "handed in, and a tester is at it");
  assert.equal(headOf({ ...crew, build: works("builder") }, steps, [done]), "Now: The colours", "it said done, and works on in the same turn");
  assert.equal(headOf({ ...crew, test: works("tester") }, steps, [done, { from: "test", kind: "done" }]), "Now: The colours", "so does a tester that has said something");
  assert.equal(headOf(crew, steps, [done]), "Next: The switch", "nobody is at it");
  assert.equal(headOf({ build: agent("builder") }, steps.slice(0, 1), [done]), "All steps done", "as before");
});

test("a coordinator at work is at no step: the head doesn't name one for it", () => {
  const crew = { lead: works("coordinator"), build: agent("builder") };
  assert.equal(headOf(crew, [["The colours", "lead", "build"], ["The switch", "build"]]), "Next: The colours");
  assert.equal(headOf({ lead: works("coordinator") }, [["The colours", "lead"]]), "Next: The colours", "also when it is the only one in the step");
});

// --- the head: two rows, and one pill for the views and Add agent ---

const labelOf = (tree, id) => byId(tree, id)?.ops.accessibility_label?.[0] ?? null;
const inHead = (tree) => { const ids = [], svgs = []; walk({ __node: byId(tree, "swarm-header") }, (n) => { if (n.id) ids.push(n.id); if (n.kind === "svg") svgs.push(n.arg); }); return { ids, svgs }; };

test("the head has the quest above and one pill below: Studio, Plan, Tabs, a thin line, and Add agent", async () => {
  const view = await open(quest(), { view: "studio" });
  view.widthPt = 560;
  let tree = view.render(cx);
  assert.deepEqual(inHead(tree).ids.filter((id) => ["view-studio", "view-plan", "view-tabs", "hdr-cut", "hdr-spawn"].includes(id)), ["view-studio", "view-plan", "view-tabs", "hdr-cut", "hdr-spawn"]);
  assert.equal(textOf(byId(tree, "head-pill")), "Studio Plan Tabs Add agent");
  assert.deepEqual([byId(tree, "head-top").ops.h[0], byId(tree, "head-views").ops.h[0], byId(tree, "head-pill").ops.h[0]], [36, 42, 32]);
  assert.ok(inHead(tree).svgs.includes("mods/swarm/assets/icons/refresh.svg"), "an icon refreshes, no sign made of letters");
  for (const f of inHead(tree).svgs) assert.ok(fs.existsSync(new URL(`../mod/${f.replace("mods/swarm/", "")}`, import.meta.url)), `${f} is there`);
  assert.equal(byId(tree, "view-studio").ops.selected[0], true);
  await press(view, "view-plan");
  tree = view.render(cx);
  assert.deepEqual([view.viewMode, byId(tree, "view-studio").ops.selected[0], byId(tree, "view-plan").ops.selected[0]], ["plan", false, true]);
  await press(view, "hdr-spawn");
  assert.equal(view.spawnOpen, true);
});

test("the head when it is narrow: Add agent is an icon that says its name, and the makers' signs give way to the quest's name", async () => {
  const view = await open(quest(), { view: "studio" });
  for (const [width, words, makers] of [[440, "Studio Plan Tabs Add agent", true], [439, "Studio Plan Tabs", false], [280, "Studio Plan Tabs", false]]) {
    view.widthPt = width;
    const tree = view.render(cx);
    assert.equal(textOf(byId(tree, "head-pill")), words, `${width}`);
    assert.equal(Boolean(byId(tree, "hdr-makers")), makers, `${width}`);
    assert.equal(labelOf(tree, "hdr-spawn"), "Add an agent");
    if (makers) assert.equal(labelOf(tree, "hdr-makers"), "Claude agents");
  }
});

test("a red dot on Plan when something there waits for you, and a number on Tabs when agents use some of them", async () => {
  const view = await open(quest(), { view: "studio" });
  assert.deepEqual([Boolean(byId(view.render(cx), "plan-dot")), labelOf(view.render(cx), "view-plan")], [false, "Plan"]);
  assert.deepEqual([Boolean(byId(view.render(cx), "tabs-in-use")), labelOf(view.render(cx), "view-tabs")], [false, "Tabs"]);
  await poll(view, waiting(), "# Plan");
  assert.deepEqual([Boolean(byId(view.render(cx), "plan-dot")), labelOf(view.render(cx), "view-plan")], [true, "Plan, waits for you"]);
  globalThis.__shared["browser.tabs"] = { agents: [{ tabId: "a1", terminal: "t2" }, { tabId: "a2", terminal: "t2" }, { tabId: "a3", terminal: "somebody else's" }] };
  assert.deepEqual([textOf(byId(view.render(cx), "tabs-in-use")), labelOf(view.render(cx), "view-tabs")], ["2", "Tabs, agents use 2"]);
});

test("a quest that can only be read says so, and offers no Add agent", async () => {
  const snapshot = quest({ readOnly: true, canPost: false }), view = await open(snapshot, { view: "studio" });
  view.widthPt = 560;
  const tree = view.render(cx);
  assert.equal(textOf(byId(tree, "head-pill")), "Studio Plan Tabs");
  assert.deepEqual([byId(tree, "hdr-spawn"), byId(tree, "hdr-cut")], [null, null]);
  assert.match(textOf(byId(tree, "head-top")), /Read-only/);
});

// --- what waits for you: one line for a plan, a design and a report ---

const DESIGN = { title: "The settings page", board: "Settings.dc.html", canvas: "/tmp/q/canvas", picture: "/h/data/herdr-swarm/q1/asked/7.png", question: 7 };
const version = (n, more = {}) => ({ version: n === null ? null : { n, asks: 1, asked: [], read: [] }, steps: [], lines: {}, waiting: [], designReady: null, ...more });
const design = (more = {}) => quest({ plan: { stage: "council", council: { state: "drafting" } }, planNow: version(null, { designReady: { ...DESIGN, ...more } }) });
const finished = { build: agent("builder") };
/** Everything is built and the report is in. */
const review = (more = {}) => quest({ members: finished, planSteps: [{ id: 1, title: "The colours", workers: ["build"] }], ...more, plan: { stage: "keep", ...more.plan },
  posts: more.posts ?? [{ seq: 1, ts: 1, from: "build", to: ["coordinator"], kind: "done", text: "In." }, { seq: 2, ts: 2, from: "coordinator", to: [], kind: "report", text: "# The report\n\nIt is dark now." }] });
const lineOf = (tree) => textOf(byId(tree, "wait-line") ?? byId(tree, "plan-approval"));
const buttonsOf = (tree) => { const out = []; walk({ __node: byId(tree, "wait-line") ?? byId(tree, "plan-approval") ?? { children: [] } }, (n) => { if (n.kind === "button") out.push(n.id); }); return out; };
const sent = (cmd) => ran.filter((a) => a[0] === cmd || (cmd === "kill" && a[1] === "swarm_kill"));
const write = (view, text) => view.composerInput.set_value(text);

test("a plan, a design and a report each have their line, and only the tab where they can be read has the button that decides", async () => {
  for (const [name, snapshot, text, title, look, id, label] of [
    ["plan", waiting(), "# Plan", "Plan ready for your approval", "Read plan", "approve-run", "Approve and run"],
    ["design", design(), null, "Design ready for your approval", "Look at design", "approve-design", "Approve design"],
    ["report", review(), null, "Ready for your review", "Read report", "complete-quest", "Complete quest"],
  ]) {
    const view = await open(snapshot, { text, view: "studio" });
    for (const tab of ["studio", "tabs"]) {
      view.viewMode = tab;
      const tree = view.render(cx);
      assert.match(lineOf(tree), new RegExp(`^${title} .*${look}$`), `${name} on ${tab}`);
      assert.deepEqual(buttonsOf(tree), ["wait-look"], `${name} on ${tab}`);
    }
    await press(view, "wait-look");
    assert.equal(view.viewMode, "plan", name);
    const tree = view.render(cx);
    assert.deepEqual(buttonsOf(tree), [id], name);
    assert.match(lineOf(tree), new RegExp(`^${title} .*${label}$`), name);
    assert.deepEqual([sent("approve"), sent("post-person"), sent("kill")], [[], [], []], "looking decides nothing");
  }
});

test("another document open on Plan: the line only takes you back to the one that waits", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  view.designs = [{ slug: "old", title: "An old design", board: "Old.dc.html", canvas: "/c", approvedAt: "2026-01-01" }];
  view.designSel = "old";
  assert.deepEqual(buttonsOf(view.render(cx)), ["wait-look"]);
  await press(view, "wait-look");
  assert.deepEqual([buttonsOf(view.render(cx)), view.designSel], [["approve-run"], null]);
});

test("the Plan tab shows the report, and the design that waits, and the plan is still there to open", async () => {
  let view = await open(review(), { text: "# Plan" });
  assert.equal(["report-md-0", "report-md-13"].map((id) => byId(view.render(cx), id)?.arg).join(""), "# The report\n\nIt is dark now.", "a view for the heading and one for the text");
  await press(view, "doc-plan");
  assert.equal(byId(view.render(cx), "report-md"), null);
  assert.deepEqual(buttonsOf(view.render(cx)), ["wait-look"], "the plan is open now, not the report");
  view = await open(design(), { text: null });
  const pictures = [];
  walk(view.render(cx), (n) => { if (n.kind === "image") pictures.push(n.arg); });
  assert.ok(pictures.includes("data/herdr-swarm/q1/asked/7.png"), "the picture they are asked about");
});

test("a refused Approve shows on its own quest only", async () => {
  const other = waiting();
  other.selected.swarmId = "q2";
  const view = await open(waiting(), { text: "# Plan" });
  await look(view);
  reply = (a) => (a[0] === "approve" ? { code: 1, stdout: JSON.stringify({ ok: false, error: "Another plan is newer" }), stderr: "" } : null);
  await press(view, "approve-run");
  reply = null;
  assert.match(lineOf(view.render(cx)), /^The plan was not approved Another plan is newer /);
  await poll(view, other);
  assert.doesNotMatch(lineOf(view.render(cx)), /not approved|Another plan is newer/, "nobody tried to approve this one");
  const building = quest();
  building.selected.swarmId = "q3";
  await poll(view, building);
  view.render(cx);
  await poll(view, waiting());
  assert.match(lineOf(view.render(cx)), /^The plan was not approved Another plan is newer /, "back on its own quest it still says why");
  await poll(view, waiting(), "# Plan 2");
  assert.match(lineOf(view.render(cx)), /^The plan was not approved The plan was updated Another plan is newer /, "and beside the newer plan, which is what it speaks of");
});

test("another quest is open when the refusal of an Approve comes: only the refused one says it", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  await look(view);
  let answer;
  reply = (a) => (a[0] === "approve" ? new Promise((r) => { answer = r; }) : null);
  await press(view, "approve-run");
  const other = waiting();
  other.selected.swarmId = "q2";
  await poll(view, other);
  answer({ code: 1, stdout: JSON.stringify({ ok: false, error: "No" }), stderr: "" });
  await rest();
  assert.doesNotMatch(lineOf(view.render(cx)), /not approved/);
  await poll(view, waiting());
  assert.match(lineOf(view.render(cx)), /^The plan was not approved No /);
});

test("Approve design sends the person's own yes to that question, once, after its second", async () => {
  const view = await open(design());
  await press(view, "approve-design");
  assert.deepEqual(sent("post-person"), [], "a press in its first second does nothing");
  await look(view);
  await press(view, "approve-design");
  await press(view, "approve-design");
  assert.deepEqual(sent("post-person"), [["post-person", "q1", "--to", "coordinator", "#7 yes"]]);
  assert.match(lineOf(view.render(cx)), /^You approved the design/, "it says so until the team has it");
  assert.deepEqual(buttonsOf(view.render(cx)), []);
  await poll(view, design({ title: "The other page", question: 9 }));
  await press(view, "approve-design");
  assert.equal(sent("post-person").length, 1, "another design rests again");
  assert.match(lineOf(view.render(cx)), /^Design ready/);
});

test("a question about another design takes the place of the one that rested: Approve design rests again", async () => {
  const view = await open(design());
  await look(view);
  await poll(view, design({ question: 9, title: "Another page" }));
  await press(view, "approve-design");
  assert.deepEqual(sent("post-person"), []);
});

test("a design that is not approved says why, and can be pressed again", async () => {
  const view = await open(design());
  await look(view);
  reply = (a) => (a[0] === "post-person" ? { code: 1, stdout: JSON.stringify({ ok: false, error: "The board changed\nmore" }), stderr: "" } : null);
  await press(view, "approve-design");
  assert.match(lineOf(view.render(cx)), /^The design was not approved The board changed Approve design$/);
});

/** Complete quest asks first: the press, a second's rest, and the press that answers. `id`: another answer. */
const complete = async (view, id = "complete-yes") => { await press(view, "complete-quest"); await look(view); await press(view, id); };

test("one press on Complete quest closes nothing: the line asks first, and a double press is no answer", async () => {
  const view = await open(review());
  await look(view);
  await press(view, "complete-quest");
  assert.match(lineOf(view.render(cx)), /^Close all agents\? The plan and the report are saved in your notes first\. Complete quest Not yet$/);
  for (const id of ["complete-quest", "complete-yes", "complete-not-yet"]) if (byId(view.render(cx), id)) await press(view, id);
  assert.deepEqual(sent("kill"), [], "these buttons came under the finger: they rest first");
  assert.match(lineOf(view.render(cx)), /^Close all agents/, "nor does a double press take the question away");
  await look(view);
  await press(view, "complete-not-yet");
  assert.match(lineOf(view.render(cx)), /^Ready for your review .* Complete quest$/, "Not yet takes the question away");
  await look(view);
  await complete(view);
  assert.deepEqual(sent("kill").map((a) => JSON.parse(a[2])), [{ swarm_id: "q1", name: "all" }]);
});

test("the question on Complete quest goes when an agent is at work again, and words typed meanwhile are asked about", async () => {
  const view = await open(review());
  await look(view);
  await press(view, "complete-quest");
  await poll(view, review({ members: { build: works("builder") } }));
  assert.match(lineOf(view.render(cx)), /still at work/);
  await poll(view, review());
  assert.match(lineOf(view.render(cx)), /^Ready for your review/);
  await look(view);
  await press(view, "complete-quest");
  await look(view);
  write(view, "one more");
  await press(view, "complete-yes");
  assert.deepEqual(sent("kill"), []);
  assert.match(lineOf(view.render(cx)), /^Your message is not sent yet/);
});

test("Complete quest closes the quest, says what it does meanwhile, and says why when it is refused", async () => {
  const view = await open(review());
  await press(view, "complete-quest");
  assert.deepEqual(sent("kill"), []);
  await look(view);
  let answer;
  reply = (a) => (a[1] === "swarm_kill" ? new Promise((r) => { answer = r; }) : null);
  await complete(view);
  assert.match(lineOf(view.render(cx)), /^Completing the quest Saving the plan and the report in your notes\./);
  answer({ code: 1, stdout: JSON.stringify({ ok: false, error: "Changes that nobody has saved are left in a worktree." }), stderr: "" });
  await rest();
  const tree = view.render(cx);
  assert.match(lineOf(tree), /^The quest was not completed Changes that nobody has saved are left in a worktree\. Complete quest$/);
  assert.equal(byId(tree, "not-closed"), null, "said once, not twice");
  assert.deepEqual(sent("kill").map((a) => JSON.parse(a[2])), [{ swarm_id: "q1", name: "all" }]);
});

test("Complete without saving rests when it comes: a press in its first second can't close the quest without its records", async () => {
  const view = await open(review());
  await look(view);
  reply = (a) => (a[1] === "swarm_kill" ? { code: 1, stdout: JSON.stringify({ ok: false, error: "The copy failed", noRecord: true }), stderr: "" } : null);
  await complete(view);
  reply = null;
  ran = [];
  await press(view, "close-without-saving");
  assert.deepEqual(sent("kill"), []);
  await pass(1100);
  await press(view, "close-without-saving");
  assert.deepEqual(sent("kill").map((a) => JSON.parse(a[2])), [{ swarm_id: "q1", name: "all", withoutRecord: true }]);
});

test("a report about a quest that didn't go well says so, and nobody completes it over an agent at work", async () => {
  const stopped = [{ seq: 1, ts: 1, from: "build", to: ["coordinator"], kind: "done", text: "In." }, { seq: 2, ts: 2, from: "coordinator", to: [], kind: "decision", text: "Stopped", decision: { kind: "stopped", step: 2, why: "too slow" } }];
  const steps = ["The colours", "The switch", "The choice"].map((title, i) => ({ id: i + 1, title, workers: i ? [`w${i}`] : ["build"] }));
  const view = await open(review({ planSteps: steps, posts: stopped, members: { ...finished, w1: agent("builder"), w2: agent("builder") } }));
  assert.match(lineOf(view.render(cx)), /1 of 3 steps stopped\. The report says why\./);
  await poll(view, review({ members: { build: works("builder") } }));
  assert.match(lineOf(view.render(cx)), /still at work/);
  await look(view);
  await press(view, "complete-quest");
  assert.deepEqual(sent("kill"), []);
});

test("words that are not sent yet: nothing starts until the person chooses", async () => {
  for (const [snapshot, text, id, without, about, cmd] of [
    [waiting(), "# Plan", "approve-run", "Approve without it", "or the plan is built without it", "approve"],
    [design(), null, "approve-design", "Approve without it", "or the design is approved without it", "post-person"],
    [review(), null, "complete-quest", "Complete without it", "or the quest ends without it", "kill"],
  ]) {
    const view = await open(snapshot, { text });
    await look(view);
    write(view, "Make it blue");
    await press(view, id);
    assert.deepEqual(sent(cmd), [], id);
    let tree = view.render(cx);
    assert.match(lineOf(tree), new RegExp(`^Your message is not sent yet Send it first, ${about}\\. ${without} Send it$`));
    await press(view, "wait-anyway");
    assert.deepEqual(sent(cmd), [], "these buttons came under the finger: they rest too");
    await look(view);
    await press(view, "wait-anyway");
    assert.equal(sent(cmd).length, 1, `${id}, without the words`);
    assert.equal(view.composerInput.value(), "Make it blue", "the words stay in the box");
  }
});

test("Send it sends the words and decides nothing, and they are never lost", async () => {
  const view = await open(waiting({ planNow: version(2) }), { text: "# Plan" });
  await look(view);
  write(view, "Make it blue");
  await press(view, "approve-run");
  await look(view);
  reply = (a) => (a[0] === "post-person" ? { code: 1, stdout: JSON.stringify({ ok: false, error: "No" }), stderr: "" } : null);
  await press(view, "wait-send");
  assert.equal(view.composerInput.value(), "Make it blue", "it could not be sent: the words are back in the box");
  reply = null;
  view.busyAction = "Pause";
  view.sendBoardPost(cx);
  assert.equal(view.composerInput.value(), "Make it blue", "something else is running: they wait in the box");
  view.busyAction = null;
  await look(view);
  await press(view, "approve-run"); // a send ends the question, also one that fails: it is asked again
  await look(view);
  await press(view, "wait-send");
  assert.deepEqual([view.composerInput.value(), sent("approve"), sent("post-person").at(-1)], ["", [], ["post-person", "q1", "@all Make it blue"]]);
  await poll(view, waiting({ planNow: version(2), posts: [{ seq: 5, ts: 5, from: "user", as_person: true, to: ["coordinator"], kind: "message", text: "Make it blue" }] }));
  const tree = view.render(cx);
  assert.match(lineOf(tree), /^You wrote about the plan If it changes, version 3 comes here\. Until then you can still approve this one\. Approve version 2$/);
  await look(view);
  await press(view, "approve-run");
  assert.equal(sent("approve").length, 1);
});

test("Send it rests when it comes: a double press on Approve or Complete quest sends nothing", async () => {
  for (const [snapshot, text, id] of [[waiting(), "# Plan", "approve-run"], [review(), null, "complete-quest"]]) {
    const view = await open(snapshot, { text });
    write(view, "not yet");
    await look(view);
    await press(view, id);
    assert.ok(byId(view.render(cx), "wait-send"), id);
    await press(view, "wait-send");
    assert.deepEqual(sent("post-person"), [], id);
  }
});

test("a yes to a question is no word about the plan", async () => {
  const view = await open(waiting({ planNow: version(2), posts: [{ seq: 5, ts: 5, from: "user", as_person: true, to: ["coordinator"], kind: "message", text: "#3 yes" }] }), { text: "# Plan" });
  assert.match(lineOf(view.render(cx)), /^Plan ready/);
});

test("a new version says its number while the button rests", async () => {
  const view = await open(waiting({ planNow: version(2) }), { text: "# Plan" });
  await look(view);
  await poll(view, waiting({ planNow: version(3) }), "# Plan, better");
  const tree = view.render(cx);
  assert.match(lineOf(tree), /^Version 3 is here The plan changed while you were reading it\. Approve and run$/);
  await press(view, "approve-run");
  assert.deepEqual(sent("approve"), []);
});

// --- an agent asks: one card at a time ---

const CHOICES = [["yes", "allow"], ["always", "allow_always"], ["no", "deny"], ["stop", "deny"]].map(([id, kind]) => ({ id, kind }));
const asking = (id, more = {}) => agent("builder", { status: "blocked", live: { state: "live", status: "blocked" }, chatId: `c-${id}`, dialog: { id: `d-${id}`, method: "permission", title: "Run a command?", detail: `npm run ${id}`, choices: CHOICES, ...more } });
const crewOf = (members, more = {}) => quest({ members, ...more });
const card = (tree) => { const all = []; walk(tree, (n) => { if (/^(needs|quota)-[^-]+$/.test(n.id ?? "") ) all.push(n); }); return all; };
const answers = () => ran.filter((a) => a[0] === "answer-dialog").map((a) => a.slice(1));

test("three agents ask: one card at a time, a permission first, and it says how many wait", async () => {
  const members = { quiet: agent("builder", { status: "waiting", rateLimit: { message: "Out of quota", resetAt: new Date(2030, 0, 1, 14, 30).getTime() } }), save: asking("save", { method: "input", title: "Which file is the right one?", detail: null, choices: [] }), a: asking("a") };
  const view = await open(crewOf(members), { view: "studio" });
  const seen = async (gone) => { delete members[gone]; await poll(view, crewOf({ ...members })); return textOf(card(view.render(cx))[0]); };
  const first = card(view.render(cx));
  assert.equal(first.length, 1);
  assert.match(textOf(first[0]), /^Run a command\? @a Open chat 1 of 3 npm run a Once Session Deny and stop Deny Allow$/);
  assert.match(await seen("a"), /^Which file is the right one\? @save 1 of 2 The answer goes in the agent's own chat\. Answer in chat$/);
  assert.match(await seen("save"), /^@quiet is out of quota Back at 14:30 Continue with/, "the last one has no count");
});

test("Allow and Deny rest for a second on each card, so a double press can't allow something nobody has read", async () => {
  const view = await open(crewOf({ a: asking("a"), b: asking("b") }), { view: "studio" });
  await press(view, "ans-allow-a");
  assert.deepEqual(answers(), []);
  await look(view);
  await press(view, "ans-allow-a");
  assert.deepEqual(answers(), [["c-a", "d-a", "yes"]]);
  await press(view, "ans-allow-a");
  assert.equal(answers().length, 1, "it is on its way: not twice");
  await poll(view, crewOf({ a: agent("builder"), b: asking("b") }));
  for (const id of ["ans-allow-b", "ans-deny-b", "ans-stop-b"]) await press(view, id);
  assert.equal(answers().length, 1, "the next card rests");
  await look(view);
  await press(view, "ans-stop-b");
  assert.deepEqual(answers().at(-1), ["c-b", "d-b", "stop"]);
});

test("the same agent asks something else: that is a new card and rests, choosing Session is not", async () => {
  const view = await open(crewOf({ a: asking("a") }), { view: "studio" });
  await look(view);
  await press(view, "scope-session-a");
  await press(view, "ans-allow-a");
  assert.deepEqual(answers(), [["c-a", "d-a", "always"]]);
  await poll(view, crewOf({ a: asking("a", { id: "d-2", detail: "rm -r build" }) }));
  await press(view, "ans-allow-a");
  assert.equal(answers().length, 1);
});

test("an answer that didn't arrive can be given again", async () => {
  const view = await open(crewOf({ a: asking("a") }), { view: "studio" });
  await look(view);
  reply = (a) => (a[0] === "answer-dialog" ? { code: 1, stdout: "{}", stderr: "gone" } : null);
  await press(view, "ans-deny-a");
  await look(view);
  reply = (a) => (a[0] === "answer-dialog" ? Promise.reject(new Error("timed out")) : null);
  await press(view, "ans-deny-a");
  await look(view);
  reply = null;
  await press(view, "ans-deny-a");
  assert.equal(answers().length, 3);
});

test("words that the engine never answered for come back too", async () => {
  const view = await open(quest(), { view: "studio" });
  write(view, "Hello");
  reply = (a) => (a[0] === "post-person" ? Promise.reject(new Error("timed out")) : null);
  view.sendBoardPost(cx);
  await rest();
  assert.equal(view.composerInput.value(), "Hello");
});

test("words to a team that runs in its own chat come back too when they could not be sent", async () => {
  const view = await open(quest({ readOnly: true, canPost: true }), { view: "studio" });
  write(view, "First");
  reply = (a) => (a[0] === "post-native" ? { code: 1, stdout: JSON.stringify({ ok: false, error: "No" }), stderr: "" } : null);
  view.sendBoardPost(cx);
  await rest();
  assert.equal(sent("post-native").length, 1, "it was tried");
  assert.equal(view.composerInput.value(), "First");
});

test("words that could not be sent while you wrote on stay in reach, and what you write now is not touched", async () => {
  const other = quest();
  other.selected.swarmId = "q2";
  const no = { "it is refused": () => ({ code: 1, stdout: JSON.stringify({ ok: false, error: "No" }), stderr: "" }), "no answer ever comes": () => Promise.reject(new Error("timed out")) };
  for (const [how, fails] of Object.entries(no)) {
    const view = await open(quest(), { view: "studio" });
    let answer;
    /** Sends what is in the box, writes on, and then the send fails. */
    const send = async (words, then) => {
      write(view, words);
      reply = (a) => (a[0] === "post-person" ? new Promise((r) => { answer = r; }) : null);
      view.sendBoardPost(cx);
      write(view, then);
      answer(fails());
      await rest();
      assert.equal(view.composerInput.value(), then, `${how}: what they write now stays as it is`);
    };
    await send("First", "Sec");
    assert.equal(textOf(byId(view.render(cx), "not-sent")), "Not sent First Put back", how);
    await send("Second", "Third ");
    assert.equal(textOf(byId(view.render(cx), "not-sent")), "Not sent First Second Put back", `${how}: twice, and both are there`);
    await poll(view, other);
    assert.equal(byId(view.render(cx), "not-sent"), null, "it belongs to its own quest");
    await poll(view, quest());
    const button = byId(view.render(cx), "not-sent-back");
    button.on.click({}, cx);
    button.on.click({}, cx); // a double press
    assert.ok(globalThis.__typing > 0, `${how}: the message box has the keyboard, so they can write on`);
    assert.equal(view.composerInput.value(), "First Second Third ", `${how}: their own press puts it in front, and nothing is lost`);
    assert.equal(byId(view.render(cx), "not-sent"), null);
  }
});

test("a send fails while another quest is open: the words wait at the quest they were written for, and never stand in the other one's box", async () => {
  const other = quest();
  other.selected.swarmId = "q2";
  for (const now of ["Sec", ""]) {
    const view = await open(quest(), { view: "studio" });
    let answer;
    write(view, "First");
    reply = (a) => (a[0] === "post-person" ? new Promise((r) => { answer = r; }) : null);
    view.sendBoardPost(cx);
    write(view, now);
    await poll(view, other);
    answer({ code: 1, stdout: JSON.stringify({ ok: false, error: "No" }), stderr: "" });
    await rest();
    assert.equal(view.composerInput.value(), now, "the box is as they left it");
    assert.equal(byId(view.render(cx), "not-sent"), null);
    await poll(view, quest());
    assert.equal(textOf(byId(view.render(cx), "not-sent")), "Not sent First Put back", `with "${now}" in the box`);
  }
});

test("the card stays above the message box when the chat is hidden, and the makers to go on with are buttons that rest too", async () => {
  const members = { quiet: agent("builder", { rateLimit: { message: "Out of quota" } }) };
  const view = await open({ ...crewOf(members), availableProviders: ["claude", "codex"] }, { view: "studio" });
  view.toggleChat(view.viewState(), cx);
  await pass(300);
  await press(view, "quota-quiet-codex");
  const switches = () => ran.filter((a) => a[1] === "swarm_switch").length;
  assert.equal(switches(), 0);
  await look(view);
  await press(view, "quota-quiet-codex");
  assert.equal(switches(), 1);
});

const busy = () => quest({ members: { build: works("builder") } });
/** The part above the line as it is drawn, and a drag of the line from `from` to `to` (window pixels). */
const stage = (tree) => byId(tree, "stage"), tall = (tree) => stage(tree)?.ops.flex_basis?.[0];
const lineAbove = (tree) => byId(tree, "stage-line-press");
async function drag(view, from, to, { up = true } = {}) {
  lineAbove(view.render(cx)).on.down({ position: { x: 5, y: from } }, cx);
  lineAbove(view.render(cx)).on.move({ position: { x: 5, y: to }, pressed_button: "left" }, cx);
  if (up) lineAbove(view.render(cx)).on.up({ position: { x: 5, y: to } }, cx);
  await rest();
}
/** The app's file for the chat, as this panel wrote it. */
const kept = () => JSON.parse(globalThis.__wrote.at(-1));

test("the line above the chat is dragged by hand: one height for Studio, Plan and Tabs, and the next time too", async () => {
  const view = await open(busy(), { view: "studio" });
  assert.equal(tall(view.render(cx)), 380, "as drawn, before anybody has moved it");
  stage(view.render(cx)).on.size({ width: 400, height: 380 }, cx);
  view.feedScroll.viewport_size = () => ({ height: 300 });
  await drag(view, 500, 440);
  for (const tab of ["studio", "plan", "tabs"]) {
    await press(view, `view-${tab}`);
    assert.equal(tall(view.render(cx)), 320, tab);
  }
  const file = globalThis.__wrote.at(-1);
  globalThis.__chatUi = file;
  assert.equal(tall((await open(busy(), { view: "plan" })).render(cx)), 320, "opened again");
});

test("the line stops where the plan or the chat would be too small, and a press without a move changes nothing", async () => {
  const view = await open(busy(), { view: "plan" });
  stage(view.render(cx)).on.size({ width: 400, height: 380 }, cx);
  view.feedScroll.viewport_size = () => ({ height: 300 });
  await drag(view, 500, 501);
  assert.equal(tall(view.render(cx)), 380);
  assert.deepEqual(globalThis.__wrote, [], "nothing to save");
  await drag(view, 500, 5000);
  assert.equal(tall(view.render(cx)), 380 + 300 - 120, "the chat keeps 120");
  await drag(view, 500, 0);
  assert.equal(tall(view.render(cx)), 150, "the plan keeps 150");
});

test("a drag that ended outside the window lets go of the line", async () => {
  const view = await open(busy(), { view: "plan" });
  stage(view.render(cx)).on.size({ width: 400, height: 380 }, cx);
  view.feedScroll.viewport_size = () => ({ height: 300 });
  await drag(view, 500, 440, { up: false });
  lineAbove(view.render(cx)).on.move({ position: { x: 5, y: 300 } }, cx); // no button is held any more
  const line = lineAbove(view.render(cx));
  assert.equal(line.on.move, undefined, "the pointer is free again");
  assert.equal(tall(view.render(cx)), 320);
  assert.equal(kept()["#stage"].height, 320, "and it is saved");
});

test("the keyboard moves the line, and a screen reader hears what it is", async () => {
  const view = await open(busy(), { view: "plan" });
  stage(view.render(cx)).on.size({ width: 400, height: 380 }, cx);
  view.feedScroll.viewport_size = () => ({ height: 300 });
  const line = byId(view.render(cx), "stage-line");
  assert.equal(line.ops.role[0], "splitter");
  assert.match(line.ops.accessibility_label[0], /^Line above the chat/);
  line.on.key({ key: "down" }, cx);
  assert.equal(tall(view.render(cx)), 400);
  stage(view.render(cx)).on.size({ width: 400, height: 400 }, cx);
  view.feedScroll.viewport_size = () => ({ height: 280 });
  byId(view.render(cx), "stage-line").on.key({ key: "up" }, cx);
  byId(view.render(cx), "stage-line").on.key({ key: "a" }, cx);
  assert.equal(tall(view.render(cx)), 380);
  assert.equal(kept()["#stage"].height, 380, "each press is saved");
});

test("Hide gives the chat all the space, Show brings the same height back, and only one side is away at a time", async () => {
  for (const [tab, name] of [["studio", "studio"], ["plan", "plan"], ["tabs", "tabs"]]) {
    const view = await open(busy(), { view: tab });
    let tree = view.render(cx);
    assert.equal(textOf(byId(tree, "stage-fold")), `Hide ${name}`);
    await press(view, "stage-fold");
    tree = view.render(cx);
    assert.equal(stage(tree), null, tab);
    assert.equal(lineAbove(tree), null, "no line with one side");
    assert.equal(textOf(byId(tree, "stage-fold")), `Show ${name}`);
    // Hiding the chat now shows the plan again: never both away.
    await press(view, "chat-fold");
    await pass(300);
    tree = view.render(cx);
    assert.ok(stage(tree), "back");
    assert.equal(stage(tree).ops.flex_grow[0], 1, "with all the space");
    assert.equal(byId(tree, "stage-fold"), null, "it can't be hidden while the chat is away");
    assert.equal(lineAbove(tree), null);
    await press(view, "chat-fold");
    assert.equal(tall(view.render(cx)), 380);
    assert.ok(lineAbove(view.render(cx)));
  }
});

test("the height that you chose is still there after Hide and Show", async () => {
  const view = await open(busy(), { view: "plan" });
  stage(view.render(cx)).on.size({ width: 400, height: 380 }, cx);
  view.feedScroll.viewport_size = () => ({ height: 300 });
  byId(view.render(cx), "stage-line").on.key({ key: "down" }, cx);
  assert.equal(tall(view.render(cx)), 400);
  await press(view, "stage-fold");
  await press(view, "stage-fold");
  assert.equal(tall(view.render(cx)), 400);
});

test("a hidden plan can't be approved: the line says Show plan, and a press shows it", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  await look(view);
  await press(view, "stage-fold");
  const tree = view.render(cx);
  assert.equal(byId(tree, "approve-run"), null, "nothing to approve with");
  assert.equal(textOf(byId(tree, "wait-look")), "Show plan");
  view.decide(view.viewState(), cx);
  await rest();
  assert.deepEqual(approvals(), [], "nor by another way in");
  await press(view, "wait-look");
  assert.ok(stage(view.render(cx)));
  await press(view, "approve-run");
  assert.deepEqual(approvals(), [], "and Approve rests again when it comes back");
  await look(view);
  await press(view, "approve-run");
  assert.equal(approvals().length, 1);
});

test("a press on Studio, Plan or Tabs shows it, also when that side was hidden", async () => {
  const view = await open(busy(), { view: "studio" });
  await press(view, "stage-fold");
  await press(view, "view-plan");
  assert.ok(byId(view.render(cx), "plan-scroll"));
});

test("the step list opens from its button in the row, also where the house is not shown", async () => {
  const view = await open(busy(), { view: "plan" });
  const popover = (tree) => byId(tree, "steps-popover");
  assert.ok(popover(view.render(cx)), "the button carries the list itself");
  popover(view.render(cx)).on.open(true, cx);
  assert.ok(textOf(popover(view.render(cx))).length > textOf(byId(view.render(cx), "toggle-steps")).length, "open");
});

test("a chat that is read at its end stays at its end when it gets lower, and one that is read higher up is left alone", async () => {
  const posts = [1, 2, 3].map((seq) => ({ seq, ts: clock, from: "build", to: ["coordinator"], kind: "message", text: `Post ${seq}` }));
  const view = await open(quest({ members: { build: works("builder") }, posts }), { view: "plan" });
  const asked = [], feed = (height) => byId(view.render(cx), "swarm-board-feed").on.size({ width: 400, height }, cx);
  view.feedScroll.scroll_to_item = (i) => asked.push(i);
  view.feedScroll.content_size = () => ({ height: 1000 });
  view.feedScroll.offset = () => ({ y: 700 });
  feed(300);
  asked.length = 0;
  feed(200);
  assert.deepEqual(asked, [2], "it was at the end");
  view.feedScroll.offset = () => ({ y: 100 });
  feed(300);
  feed(200);
  assert.deepEqual(asked, [2], "somebody reads older posts");

  // A narrower panel: the words wrap, so there is more to scroll while the place stays the same.
  const narrower = (y, then = y) => {
    asked.length = 0;
    view.feedScroll.content_size = () => ({ height: 1000 });
    view.feedScroll.viewport_size = () => ({ height: 200 });
    view.feedScroll.offset = () => ({ y });
    feed(200);
    const size = byId(view.render(cx), "swarm-board-feed").on.size;
    view.feedScroll.content_size = () => ({ height: 1400 });
    view.feedScroll.offset = () => ({ y: then });
    size({ width: 280, height: 200 }, cx);
    return asked;
  };
  assert.deepEqual(narrower(800), [2], "still at the end");
  assert.deepEqual(narrower(100), [], "older posts stay where they are");
  assert.deepEqual(narrower(800, 300), [], "scrolled up since the last draw");
});

const house = (id, name) => ({ id, name, state: "working", working: 1 });
test("Main hall counts all side quests and says how many run from there, and none of those has a tab", async () => {
  const main = (n, direct, more = {}) => sideView({ sideQuests: ["The house", "Trust", "Mails", "Help", "Search", "Print"].slice(0, n).map((x, i) => house(`s${i + 1}`, x)), ...(direct ? { direct } : {}), ...more });
  const said = (n, direct, more) => main(n, direct, more).main?.words;
  assert.equal(said(3, ["Fix the date", "Typo"]), "5 side quests, 2 run from here");
  assert.equal(said(1, ["Typo"]), "2 side quests, 1 runs from here");
  assert.equal(said(0, ["Fix the date", "Typo"]), "2 side quests, 2 run from here");
  assert.equal(said(6, ["Typo"]), "7 side quests, 1 runs from here, 1 not shown");
  assert.equal(said(3), "3 side quests", "none: as before");
  assert.equal(said(3, []), "3 side quests");
  assert.equal(said(0, []), undefined);
  assert.equal(said(0), undefined, "and a quest without side quests has no tabs at all");
  assert.deepEqual(main(3, ["Fix the date", "Typo"]).tabs.map((t) => t.name), ["The house", "Trust", "Mails"]);

  const members = { build: works("builder") };
  const view = await open(quest({ members, hallView: { sideQuests: [house("s1", "The house")], direct: ["Fix the date"], members: {} } }), { view: "studio" });
  const tree = view.render(cx);
  assert.match(textOf(byId(tree, "side-tab-main")), /Main hall 2 side quests, 1 runs from here/);
  assert.equal(byId(tree, "side-tab-main").ops.accessibility_label[0], "Main hall, 2 side quests, 1 runs from here", "a screen reader hears the same");
  const width = (pt) => { view.widthPt = pt; return byId(view.render(cx), "side-tab-main").ops.w?.[0]; };
  assert.deepEqual([width(560), width(280)], [196, undefined], "its words are whole where the other tabs can spare the room");
});

test("somebody in a side quest without a house who needs you: Main hall says so, not the count", () => {
  const view = { sideQuests: [house("s1", "The house")], direct: ["Fix the date"], members: { build: "s1" } };
  for (const sideQuests of [view.sideQuests, []]) {
    const { asking } = houses([{ name: "date", status: "blocked" }, { name: "build", status: "working" }], { ...view, sideQuests });
    assert.deepEqual(asking, [{ name: "date", quest: null }]);
    assert.deepEqual([sideView({ ...view, sideQuests }, { asking }).main.words, sideView({ ...view, sideQuests }, { asking }).main.ask], ["date needs you", true]);
  }
});

/** Two side quests; step 1 of The house passed, and then step 3 of The garden, which builds on it, changed its file. `over` changes what the lists say. */
const opened = ({ parts = "done:bo todo", crew = {}, lists = {}, view = {}, ...more } = {}) => {
  const at = clock - 9000, lanes = (words) => Object.fromEntries(words.split(" ").map((w, i) => { const [state, name = null] = w.split(":"); return [["builder", "checker"][i], { state, agent: name, at: name ? at : null }]; }));
  const record = { fold: true, cases: [], quests: [{ id: "s1", name: "The house", direct: false, after: [], locked: null, stopped: null, once: true, turn: 21, reopened: { why: "src/Lamp.js changed after it was finished" } },
    { id: "s2", name: "The garden", direct: false, after: ["s1"], locked: null, stopped: null, reopened: null, turn: 16 }],
  tasks: [{ id: "1", name: "The lamp", quest: "s1", after: [], rounds: 0, lanes: lanes(parts), begun: 20, owns: [{ repo: "/r", path: "src" }] }, { id: "3", name: "The door", quest: "s2", after: [], rounds: 0, lanes: lanes("todo todo"), begun: 15, owns: [] }],
  files: [{ repo: "/r", path: "src/Lamp.js", quests: ["s1", "s2"], tasks: ["1", "3"], by: [], commits: [] }], ...lists };
  return quest({ plan: { rules: 1, sideQuests: true }, record, members: { bo: agent("builder"), ti: agent("tester"), ...crew }, posts: [{ seq: 4, ts: clock - 5000, from: "ti", to: ["coordinator"], kind: "review", text: "VERIFIED abc1234 step 1" }],
    planSteps: [{ id: "1", title: "The lamp", workers: ["bo", "ti"] }, { id: "3", title: "The door", workers: [] }],
    hallView: { sideQuests: [{ id: "s1", name: "The house", state: "waiting", working: 0, waitsFor: "s2", ...view }, { id: "s2", name: "The garden", state: "waiting", working: 0, waitsFor: "s1" }], members: { bo: "s1", ti: "s1" } }, ...more });
};
const tabOf = async (snapshot, is = "ok") => {
  globalThis.__record = JSON.stringify(snapshot.selected.record);
  const view = await open(snapshot, { view: "studio" });
  await poll(view);
  assert.equal(view.viewState().list.is, is, "the list has read the record");
  const tab = byId(view.render(cx), "side-tab-s1");
  return { words: textOf(tab).replace("The house ", ""), hover: tab.ops.tooltip[0], heard: tab.ops.accessibility_label[0] };
};
const CAUSE = "Passed before. Needs one more check, because step 3 changed its files";
test("a side quest that was finished and opened again by newer work says to check again, with the step list's reason", async () => {
  for (const view of [{}, { state: "working", waitsFor: undefined }]) {
    const tab = await tabOf(opened({ view }));
    assert.equal(tab.words, "to check again");
    assert.equal(tab.hover, `The house: to check again. ${CAUSE}`);
    assert.equal(tab.heard, `The house, to check again. ${CAUSE}`);
  }
});

test("a side quest says to check again only while that is what it waits for", async () => {
  const words = async (over) => (await tabOf(opened(over))).words;
  assert.equal(await words({ view: { state: "working", working: 1, waitsFor: undefined } }), "1 working", "somebody is at it");
  assert.equal(await words({ view: { state: "needs", needs: ["bo"] }, crew: { bo: agent("builder", { status: "blocked" }) } }), "needs you: bo");
  assert.equal(await words({ view: { state: "stopped", reason: "no login" } }), "stopped: no login");
  assert.equal(await words({ view: { paused: { by: "you", finishing: [] } } }), "paused");
  assert.equal(await words({ view: { state: "done" } }), "done");
});

test("without the list's word for it the tab says what it said before", async () => {
  const words = async (over) => { const tab = await tabOf(opened(over)); assert.doesNotMatch(tab.hover, /Passed before/); return tab.words; };
  const quests = (house) => { const r = opened().selected.record; return { quests: [{ ...r.quests[0], ...house }, r.quests[1]] }; };
  assert.equal(await words({ parts: "todo todo", lists: quests({ once: false, reopened: null }) }), "waits for The garden", "never begun");
  assert.equal(await words({ lists: quests({ reopened: { why: "look at it once more" } }) }), "waits for The garden", "opened for another reason");
  assert.equal(await words({ lists: { files: [] } }), "waits for The garden", "the list isn't sure");
  assert.equal((await tabOf(opened({ record: null }), "bad")).words, "waits for The garden", "and the lists can't be read");
});

/** What the bar under the chat leaves when its "Read plan" is pressed. */
const readNote = (more = {}) => { globalThis.__shared["swarm.focus"] = { swarmId: "q1", terminal: "t1", view: "plan", at: clock, ...more }; };

test("Read plan in the bar opens what waits on the Plan tab, at once, also when that side was hidden or another document open", async () => {
  const view = await open(waiting(), { text: "# Plan", view: "studio" });
  await press(view, "stage-fold");
  view.designSel = "#plan";
  assert.equal(byId(view.render(cx), "stage"), null, "hidden");
  readNote();
  view.render(cx);
  await pass(50);
  const tree = view.render(cx);
  assert.deepEqual([view.viewMode, view.designSel, Boolean(byId(tree, "stage")), Boolean(byId(tree, "approve-run"))], ["plan", null, true, true]);
  // Obeyed once: the person may go on to another tab.
  view.viewMode = "tabs";
  view.render(cx);
  await pass(50);
  view.tick(cx);
  assert.equal(view.viewMode, "tabs");
});

test("a note from another chat, an old one, or one that names no tab leaves the tab as it is", async () => {
  for (const more of [{ terminal: "t9" }, { terminal: null }, { at: clock - 31_000 }, { view: undefined }, { view: "tabs" }]) {
    const view = await open(waiting(), { text: "# Plan", view: "studio" });
    readNote(more);
    view.render(cx);
    await pass(50);
    view.tick(cx);
    assert.equal(view.viewMode, "studio", JSON.stringify(more));
  }
});

test("a poll in one chat leaves the bars of other chats' live quests alone, and drops those of ended ones", async () => {
  const view = await open(quest(), {});
  const bar = (swarmId) => ({ swarmId, title: swarmId, steps: [] });
  globalThis.__shared["swarm.quest"] = { "t5|/b": bar("q2"), "t6|/c": bar("gone") };
  await poll(view, { ...quest(), swarms: [{ swarmId: "q1", title: "Dark mode" }, { swarmId: "q2", title: "Other" }] });
  const now = globalThis.__shared["swarm.quest"];
  assert.deepEqual(now["t5|/b"], bar("q2"));
  assert.equal(now["t6|/c"], undefined);
  assert.equal(Object.values(now).filter((q) => q.swarmId === "q1").length, 1);
});

test("only a question that the tools call open stands at the end of the chat", () => {
  const post = (seq, kind, decision, more = {}) => ({ seq, ts: seq, from: "coordinator", to: ["all"], kind, text: `post ${seq}`, ...(decision ? { decision } : {}), ...more });
  const ask = (seq, more) => post(seq, "decision", { kind: "ask", what: "What?", why: "Yours", default: "Nothing", ...more });
  const person = (seq, text) => post(seq, "message", null, { from: "user", as_person: true, text }), answered = (seq, n) => post(seq, "decision", { kind: "answered", answers: n });
  const design = (board) => ({ design: { board, canvas: "/c" } });
  const boards = {
    "one answered, one open": [[ask(1), ask(2), person(3, "#1 yes"), answered(4, 1)], [2]],
    "words that are no answer": [[ask(1, { reopens: { quest: "a" } }), person(2, "#1 maybe")], [1]],
    "something new asked for again": [[ask(1, { adds: true }), ask(2, { reopens: { quest: "a" } }), ask(3, { adds: true })], [2, 3]],
    "two side quests to open again, one asked twice": [[ask(1, { reopens: { quest: "a" } }), ask(2, { reopens: { quest: "b" } }), ask(3, { reopens: { quest: "a" } })], [2, 3]],
    "a design asked about again": [[ask(1, design("A.html")), ask(2, design("B.html")), ask(3, design("A.html"))], [2, 3]],
    "a design, and then the plan was approved without a word about it": [[ask(1, design("A.html")), ask(2), post(3, "approved")], [2]],
  };
  for (const [name, [posts, open]] of Object.entries(boards)) {
    assert.deepEqual(decisionsOf(posts).open.map((q) => q.seq), open, `${name}: the tools`);
    assert.deepEqual(filterBoardPosts(posts).filter((p) => p.waits).map((p) => p.seq), open, `${name}: the chat`);
  }
});

// --- what planted faults showed that nobody looked at ---

const dim = (tree, id) => byId(tree, id)?.ops.opacity?.[0] === 0.45;

test("a button that rests looks like it, and one that works does not", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  assert.equal(dim(view.render(cx), "approve-run"), true);
  await look(view);
  assert.equal(dim(view.render(cx), "approve-run"), false);
  view.viewMode = "studio";
  assert.equal(dim(view.render(cx), "wait-look"), false, "Read plan only opens something: it never rests");
  const unread = await open(waiting(), { text: new Error("gone") });
  assert.equal(dim(unread.render(cx), "plan-again"), false, "nor does Try again");
  const asks = await open(crewOf({ a: asking("a") }), { view: "studio" });
  const all = () => ["ans-allow-a", "ans-deny-a", "ans-stop-a"].map((id) => dim(asks.render(cx), id));
  assert.deepEqual(all(), [true, true, true]);
  await look(asks);
  assert.deepEqual(all(), [false, false, false]);
  reply = (a) => (a[0] === "answer-dialog" ? new Promise(() => {}) : null);
  await press(asks, "ans-allow-a");
  assert.deepEqual(all(), [true, true, true], "the answer is on its way");
});

test("one of several designs open: that one shows, and nothing that waits can be approved from there", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  view.designs = ["one", "two"].map((slug) => ({ slug, title: `Design ${slug}`, board: `${slug}.dc.html`, canvas: "/c", approvedAt: "2026-01-01" }));
  view.designSel = "two";
  await look(view);
  assert.deepEqual([buttonsOf(view.render(cx)), /Design two/.test(textOf(byId(view.render(cx), "doc-picker")))], [["wait-look"], true]);
  view.designSel = "deleted";
  assert.deepEqual([buttonsOf(view.render(cx)), textOf(byId(view.render(cx), "doc-picker")).includes("Plan")], [["approve-run"], true], "a design that is gone: the plan shows again");
});

test("the Plan tab's button and menu name what is open", async () => {
  const name = async (snapshot) => { const view = await open(snapshot, { text: "# Plan" }); view.docMenuOpen = true; const tree = view.render(cx); return [textOf(byId(tree, "doc-picker")), textOf(byId(tree, "doc-waits")), textOf(byId(tree, "doc-plan"))].map((x) => x.replace(/[^\w ,.]/g, "").trim()); };
  const [report, menu, plan] = await name(review());
  assert.deepEqual([report, /^Report What was built and checked/.test(menu), /^Plan /.test(plan)], ["Report", true, true]);
  assert.match((await name(design()))[1], /^The settings page A design to approve/);
  assert.equal((await name(waiting()))[0], "Plan");
});

test("words in the box change nothing before Approve is pressed, and once they are taken out the plan is asked about again", async () => {
  const view = await open(waiting(), { text: "# Plan" });
  write(view, "Make it blue");
  assert.deepEqual(buttonsOf(view.render(cx)), ["approve-run"]);
  await look(view);
  await press(view, "approve-run");
  assert.deepEqual(buttonsOf(view.render(cx)), ["wait-anyway", "wait-send"]);
  write(view, "  ");
  assert.deepEqual(buttonsOf(view.render(cx)), ["approve-run"]);
});

test("an agent's question has only the buttons that can answer it", async () => {
  const ids = async (more, who = {}) => {
    const view = await open(crewOf({ a: { ...asking("a", more), ...who } }), { view: "studio" }), found = [];
    walk({ __node: card(view.render(cx))[0] }, (n) => { if (n.kind === "button") found.push(n.id.replace(/-a$/, "")); });
    return found;
  };
  const only = (...kinds) => ({ choices: CHOICES.filter((c) => kinds.includes(c.id)) });
  assert.deepEqual(await ids({}), ["needs-open", "scope-once", "scope-session", "ans-stop", "ans-deny", "ans-allow"]);
  assert.deepEqual(await ids(only("yes", "no")), ["needs-open", "ans-deny", "ans-allow"], "one way to allow, one to deny");
  assert.deepEqual(await ids(only("always", "no")), ["needs-open", "ans-deny", "ans-allow"]);
  assert.deepEqual(await ids(only("no")), ["needs-open"], "nothing to allow: in its own chat");
  assert.deepEqual(await ids({ method: "input" }), ["needs-open"]);
  assert.deepEqual(await ids({}, { chatId: null }), ["needs-open"], "no chat to send the answer to");
});

test("out of quota: only other makers that are installed, or that there is none", async () => {
  const of = async (availableProviders) => textOf(card((await open({ ...crewOf({ quiet: agent("builder", { rateLimit: { message: "Weekly limit reached" } }) }), availableProviders }, { view: "studio" })).render(cx))[0]);
  assert.match(await of(["claude", "codex"]), /^@quiet is out of quota Weekly limit reached Continue with Codex$/);
  assert.match(await of(["claude"]), /Continue with No other agent is installed\.$/);
});

test("with bigger text in Herdr the line still follows the pointer", async () => {
  globalThis.__zoom = 2;
  const view = await open(busy(), { view: "plan" });
  stage(view.render(cx)).on.size({ width: 800, height: 760 }, cx);
  view.feedScroll.viewport_size = () => ({ height: 300 });
  await drag(view, 500, 440);
  assert.equal(tall(view.render(cx)), 350, "60 pixels of the window are 30 points");
});

test("a quest that can only be read has no button that starts an agent, at any width", async () => {
  const view = await open(quest({ readOnly: true, canPost: false }), { view: "studio" });
  for (const width of [280, 700]) {
    view.widthPt = width;
    assert.deepEqual(["hdr-spawn", "hall-spawn"].map((id) => byId(view.render(cx), id)), [null, null], `${width}`);
  }
  const mine = await open(quest(), { view: "studio" });
  mine.widthPt = 700;
  assert.ok(byId(mine.render(cx), "hall-spawn"));
  mine.widthPt = 400;
  assert.equal(byId(mine.render(cx), "hall-spawn"), null, "no room: Add agent is in the head");
});

test("only what the person wrote counts as written about the plan", async () => {
  const wrote = (post) => poll(view, waiting({ posts: [{ seq: 5, ts: 5, to: ["coordinator"], kind: "message", text: "Step 2 is too big", ...post }] })).then(() => /^You wrote/.test(lineOf(view.render(cx))));
  const view = await open(waiting(), { text: "# Plan" });
  assert.equal(await wrote({ from: "critic" }), false, "an agent");
  assert.equal(await wrote({ from: "user", as_person: true, ts: 0 }), false, "before this plan was there");
  assert.equal(await wrote({ from: "user", as_person: true }), true);
  assert.equal(await wrote({ from: "user" }), true, "from an older panel");
});

test("Enter in an empty message box sends nothing", async () => {
  const view = await open(quest(), { view: "studio" });
  for (const text of ["", "   "]) { write(view, text); view.sendBoardPost(cx); }
  await rest();
  assert.deepEqual(sent("post-person"), []);
});

test("the report's line says when work is not merged, a check failed or a step was stopped", async () => {
  const unmerged = await open(review({ members: { build: agent("builder", { landing: { ahead: 2, merged: false } }) } }), {});
  assert.match(lineOf(unmerged.render(cx)), /^Ready for your review Some work is not merged yet\. Complete quest$/);
  const one = await open(review({ members: { build: agent("builder", { landing: { ahead: 0, merged: true } }), other: agent("builder", { landing: { ahead: 2, merged: false } }) } }), {});
  assert.match(lineOf(one.render(cx)), /Some work is not merged yet\./, "one of two is enough");
  assert.match(lineOf((await open(review(), {})).render(cx)), /^Ready for your review To change something, write below\. Complete quest$/);
  const failed = await open(review({ members: { ...finished, check: agent("tester") }, planSteps: [{ id: 1, title: "The colours", workers: ["build", "check"] }],
    posts: [{ seq: 1, ts: 1, from: "build", to: ["coordinator"], kind: "done", text: "In." }, { seq: 2, ts: 2, from: "check", to: ["coordinator"], kind: "review", text: "NOT VERIFIED abc1234 step 1" }, { seq: 3, ts: 3, from: "coordinator", to: [], kind: "report", text: "# The report" }] }), {});
  assert.equal(failed.viewState().waits.ended, "1 check failed");
  assert.match(lineOf(failed.render(cx)), /1 check failed\. The report says why\./);
});

test("before the building the bar counts only agents of this quest that are there and have said they are done", () => {
  const says = (members, posts, more) => { const { selected } = quest({ members, posts, plan: { stage: "archive" }, ...more }); return questSummary(selected, assignBays(selected).workers, ["t1"]).list; };
  const done = (from, kind = "done") => ({ seq: 1, ts: 1, from, to: ["coordinator"], kind, text: "Read." });
  const two = { a: agent("scout"), b: agent("scout") };
  assert.equal(says(two, [done("a")]).bar.text, "1 of 2 agents is done");
  assert.equal(says(two, [done("a", "message")]).bar.text, "2 agents read the code", "a message is not the end");
  assert.equal(says(two, [done("coordinator")]).bar.text, "2 agents read the code", "somebody else's word");
  assert.equal(says({ a: works("scout"), b: agent("scout") }, [done("a"), done("b")]).bar.text, "1 of 2 agents is done", "one was asked for more");
  assert.equal(says({ a: agent("scout"), b: agent("scout", { status: "killed" }) }, [done("a")]).bar.text, "1 of 1 agent is done", "one was closed");
});

test("the bar speaks of a pause only when there is one", () => {
  const list = (hallView) => { const { selected } = waiting({ hallView }); return questSummary(selected, assignBays(selected).workers, ["t1"]).list; };
  assert.equal(list({ sideQuests: [] }).pause ?? null, null);
  assert.equal(list({ sideQuests: [], paused: { by: "you", finishing: [] } }).pause.action.kind, "resume");
});

test("a quest whose agents are all gone has no bar that says it is being built", () => {
  const bar = (status) => { const { selected } = quest({ members: { a: agent("builder", { status }) }, planSteps: [{ id: 1, title: "One", workers: ["a"] }] }); return questSummary(selected, assignBays(selected).workers, ["t1"]).bar ?? false; };
  assert.deepEqual([bar("working"), bar("killed")], [true, false]);
});

test("only the side quest that has to be checked again says so", async () => {
  const snapshot = opened();
  globalThis.__record = JSON.stringify(snapshot.selected.record);
  const view = await open(snapshot, { view: "studio" });
  await poll(view);
  const tree = view.render(cx), heard = (id) => byId(tree, `side-tab-${id}`).ops.accessibility_label[0];
  assert.deepEqual([/to check again/.test(heard("s1")), /check again/.test(heard("s2"))], [true, false]);
});

test("the row above the chat says how far the steps are, and only Plan while there are none", async () => {
  const view = await open(busy(), { view: "studio" }), chip = () => textOf(byId(view.render(cx), "toggle-steps")).replace(/[^\w /]/g, "").trim();
  view.widthPt = 560;
  assert.equal(chip(), "Plan");
  await poll(view, quest({ members: { build: works("builder") }, planSteps: [{ id: 1, title: "One", workers: ["build"] }] }));
  assert.equal(chip(), "Plan 0/1 steps");
});

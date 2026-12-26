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
import { buildStudioViewState, gateOf } from "../mod/view-state.js";

const ON = { on_click: "click", on_hover: "hover", on_mouse_down: "down", on_window_mouse_move: "move", on_window_mouse_up: "up", on_size_change: "size", on_scroll_wheel: "wheel" };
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
    export const TextView = { markdown: (id, text) => globalThis.__mk("markdown", text).id(id) }; export const Button = { new: (id) => globalThis.__mk("button").id(id) }; export const Popover = { new: m("popover") };
    export const InputState = { new: () => { let v = ""; return { value: () => v, set_value: (x) => { v = x; }, on() {} }; } }; export const Input = { new: m("input") };`,
  herdr: `const no = () => {}; export const appHome = () => "/h"; export const home = () => "/h"; export const window = () => ({ visible: true }); export const settings = () => ({ zoom: 1 });
    export const checking = () => false; export const closeOverlay = no; export const exec = (cmd, args) => globalThis.__exec(cmd, args);
    export const focused = () => ({ terminal: "t1", tab: "a" }); export const agents = () => [{ address: "t1", tab: "a" }]; export const nextCommand = () => new Promise(no);
    export const notify = (n) => globalThis.__said.push(n); export const openOverlay = no; export const run = no; export const readTextFile = (p) => globalThis.__read(p); export const writeTextFile = async () => null;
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
  for (const k of ["__mk", "__exec", "__read", "__shared", "__said"]) delete globalThis[k];
});
beforeEach(() => {
  clock = 1_800_000_000_000;
  timers = [];
  ran = [];
  reply = shown = null;
  globalThis.__shared = {};
  globalThis.__said = [];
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
const says = (text) => { globalThis.__read = async (p) => { if (p !== PLAN) return null; if (text instanceof Error) throw text; return text; }; };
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

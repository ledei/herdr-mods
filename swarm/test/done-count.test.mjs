// When a step counts as done, and when the quest may be ended: by who built it, by the engine's record, by the report.
import test from "node:test";
import assert from "node:assert/strict";
import { parseSteps } from "../lib/gate.mjs";
import { assignBays, buildStudioViewState, questSummary, wrapUpLines } from "../mod/view-state.js";

const who = (role, over = {}) => ({ role, provider: "claude", workspace: role === "worker" ? "worktree" : "reviewer", status: "working", briefSeq: 1, live: { state: "live", status: "idle" }, ...over });
const post = (seq, from, kind = "done", text = "It is in.") => ({ seq, ts: seq, from, to: ["coordinator"], kind, text });
const pass = (seq, from = "t1") => post(seq, from, "review", "VERIFIED abc1234 step 1");
const step = (id, ...workers) => ({ id: String(id), title: `Part ${id}`, workers });

/** The panel's list, the pill's and the wrap-up card, which must agree. */
function read({ plan = {}, members, posts = [], planSteps = [step(1, ...Object.keys(members))], ...more }) {
  const selected = { swarmId: "q1", coordinatorTerminal: "c", plan: { title: "Q", ...plan }, members, posts, planSteps, ...more };
  const view = buildStudioViewState({ selected }, {}, 1), pill = questSummary(selected, assignBays(selected).workers, ["c"]);
  assert.deepEqual(pill.steps.map((s) => s.status), view.progress.steps.map((s) => s.status), "both lists agree");
  assert.equal(pill.doneCount, view.progress.doneCount);
  assert.equal(Boolean(wrapUpLines(selected, view.workers)), pill.complete, "the card and the pill agree");
  return { steps: pill.steps.map((s) => s.status), count: pill.doneCount, complete: pill.complete, planDone: pill.planDone };
}
const lanes = (states) => Object.fromEntries(Object.entries(states).map(([lane, state]) => [lane, { state }]));
const ALL = { researcher: "done", builder: "done", checker: "done", prover: "done" };

test("a step whose reader is finished, and whose builder rests, does not show as done", () => {
  const members = { scout: who("researcher"), b1: who("worker") };
  for (const plan of [{ stage: "forge", rules: 1 }, { stage: "forge" }, {}]) {
    const resting = read({ plan, members, posts: [post(2, "scout")] });
    assert.deepEqual([resting.steps, resting.count, resting.complete], [["pending"], 0, false], JSON.stringify(plan));
    assert.deepEqual(read({ plan, members, posts: [post(2, "scout"), post(3, "b1")] }).steps, ["done"], "handed in by the builder");
  }
});

test("a reader never finishes a step the plan gives to somebody else, also one that was never started", () => {
  const members = { "x-research": who("researcher"), "y-build": who("worker") };
  const planSteps = [step(1, "x-research"), step(2, "y-build")], posts = [post(2, "x-research"), post(3, "y-build")];
  const old = read({ members, planSteps, posts, owners: { 1: "x-build", 2: "y-build" } });
  assert.deepEqual([old.steps, old.count, old.planDone, old.complete], [["pending", "done"], 1, false, false], "an old quest: no rules, no building list, no record");
  assert.deepEqual(read({ members, posts, planSteps: [step(1, "x-research", "x-build")] }).steps, ["pending"], "named as a worker");
  assert.deepEqual(read({ members, posts, planSteps: [step(1, "x-research")], plan: { rules: 1, stage: "forge", building: [{ id: "1", owners: ["x-build"] }] } }).steps, ["pending"], "in the approved list");
  assert.deepEqual(read({ members, posts, planSteps: [step(1, "x-research")], owners: null }).steps, ["pending"], "the plan file is not read yet");
  assert.deepEqual(read({ members, posts, planSteps: [step(1, "x-research")], owners: { 1: "X-Research" } }).steps, ["done"], "its own step");
  assert.deepEqual(read({ members, posts, planSteps: [step(1, "x-research")] }).steps, ["done"], "only readers work");
  assert.deepEqual(read({ members: { ...members, lead: who("coordinator", { workspace: "inherit" }) }, posts, planSteps: [step(1, "x-research", "lead")], owners: { 1: "coordinator" } }).steps, ["done"], "a coordinator in the step changes nothing");
});

const { stepOwners } = await import("../mod/view-state.js");
test("an older quest: a step its builder handed in is over, also when the reviewer only wrote a review", () => {
  const members = { b1: who("worker"), v1: who("verifier") }, looked = post(3, "v1", "review", "Read it, fine.");
  const seen = read({ members, posts: [post(2, "b1"), looked] });
  assert.deepEqual([seen.steps, seen.planDone, seen.complete], [["done"], true, true]);
  assert.equal(read({ members, posts: [looked] }).planDone, false, "the review alone does not end it");
});

test("an older quest: a handed-in step whose checker died holds nobody, also with a reader beside the builder", () => {
  const members = { b1: who("worker"), scout: who("researcher"), t1: who("tester", { live: { state: "finished", status: "working", reason: "exited" } }) };
  const seen = read({ members, posts: [post(2, "b1"), post(3, "scout")] });
  assert.deepEqual([seen.steps, seen.planDone, seen.complete], [["blocked"], true, true]);
  assert.equal(read({ members, posts: [post(3, "scout")] }).planDone, false, "not handed in by the builder");
});

test("the owners are read from the plan file as the engine reads them", () => {
  const text = "## Steps\n### Step 1: One\n- owner: `@x-build`\n- owns: a\n```\n### Step 9: example\n- owner: nobody\n```\n### Step 2: Two\n- **Owner:** Y-Build\n### Notes\n- owner: z\n";
  assert.deepEqual(stepOwners(text), { 1: "x-build", 2: "y-build" });
  assert.deepEqual(stepOwners(null), {});
});

test("with side quests a step is done when the record has every lane it has done, and only then", () => {
  const plan = { rules: 1, stage: "forge", sideQuests: true, building: [{ id: "1", owners: ["b1"] }] };
  const members = { b1: who("worker"), t1: who("tester") }, posts = [post(2, "b1"), pass(3)];
  const at = (states, over = {}) => read({ plan, members, posts, record: { tasks: [{ id: "1", lanes: lanes(states) }] }, ...over }).steps[0];
  assert.equal(at(ALL), "done");
  assert.equal(at({ builder: "done", checker: "done" }), "done", "a quick step has two lanes");
  assert.equal(at({ ...ALL, prover: "todo" }), "pending", "the final check is missing");
  assert.equal(at({ ...ALL, checker: "running" }), "pending");
  assert.equal(at({}), "pending", "no lanes");
  assert.equal(at(ALL, { posts: [] }), "done", "the record needs no posts");

  // A stop, a failed check and somebody at work win over it.
  assert.equal(at(ALL, { posts: [...posts, post(4, "t1", "review", "NOT VERIFIED abc1234 step 1")] }), "pending");
  assert.equal(at(ALL, { members: { ...members, b1: who("worker", { briefSeq: 9, live: { state: "live", status: "working" } }) } }), "working");
  assert.equal(at(ALL, { posts: [...posts, { ...post(4, "coordinator", "decision"), decision: { kind: "stopped", step: 1 } }] }), "stopped");
});

test("a record that is missing, damaged or not read yet never makes a step done", () => {
  const plan = { rules: 1, stage: "forge", sideQuests: true, building: [{ id: "1", owners: ["b1"] }] };
  const members = { b1: who("worker"), t1: who("tester"), scout: who("researcher") }, posts = [post(2, "b1"), pass(3), post(4, "scout")];
  const planSteps = [step(1, "b1", "t1"), step(2, "scout")];
  for (const record of [undefined, null, {}, { tasks: "x" }, { tasks: [null] }, { tasks: [{ id: "1" }] }]) {
    assert.deepEqual(read({ plan, members, posts, planSteps, record }).steps, ["pending", "done"], `${JSON.stringify(record)}: a step in no side quest goes by the posts`);
  }
  // Added to the plan after the approval: not in the approved list, and somebody builds it.
  assert.deepEqual(read({ plan: { ...plan, building: [] }, members, posts, planSteps: [step(1, "b1", "t1")] }).steps, ["pending"]);
  // Somebody at work still shows.
  const busy = { ...members, b1: who("worker", { briefSeq: 9, live: { state: "live", status: "working" } }) };
  assert.equal(read({ plan, members: busy, posts, planSteps }).steps[0], "working");
});

test("\"Complete quest\" does not show before the report, also when nobody works right now", () => {
  const members = { b1: who("worker"), t1: who("tester") }, posts = [post(2, "b1"), pass(3)];
  for (const rules of [{ rules: 1 }, {}]) {
    for (const stage of ["summons", "archive", "forge"]) {
      const before = read({ plan: { ...rules, stage }, members, posts });
      assert.deepEqual([before.steps, before.planDone, before.complete], [["done"], true, false], stage);
    }
    assert.equal(read({ plan: { ...rules, stage: "keep" }, members, posts }).complete, true, "with the report");
  }
  assert.equal(read({ members, posts }).complete, true, "a quest from before the stages, as today");
});

// ---- the panel reads the record and the plan file ----

const chain = () => new Proxy(function () {}, { get: (_t, prop) => (prop === Symbol.toPrimitive ? () => "" : prop === "then" ? undefined : () => chain()) });
const MOCKS = {
  "gpui-kit": `export class View {} const x = () => globalThis.__chain(); export const div = x, image = x, svg = x;`,
  "gpui-base": `const x = () => globalThis.__chain(); export const h_flex = x, v_flex = x; export const ScrollHandle = { new: () => ({ scroll_to_item() {} }) }; export const TextView = { markdown: x };
    export const Button = { new: x }, Popover = { new: x }, Input = { new: x }; export const InputState = { new: () => ({ value: () => "", set_value() {}, on() {} }) };`,
  herdr: `const no = () => {}, never = () => new Promise(no); export const appHome = () => "/h", home = () => "/h", window = () => ({ visible: true }), settings = () => ({ zoom: 1 });
    export const checking = () => false, closeOverlay = no, openOverlay = no, run = no, notify = no, nextCommand = never, watchFolder = never, writeTextFile = async () => {};
    export const exec = async () => globalThis.__answer; export const readTextFile = (file) => globalThis.__read(file);
    export const focused = () => ({ terminal: "c" }), agents = () => [], spaces = () => [], terminals = () => [], theme = () => ({});
    export const shared = (k) => globalThis.__shared[k] ?? null, setShared = (k, v) => { globalThis.__shared[k] = v; };`,
};
const settle = () => new Promise((r) => setImmediate(r));

/** A panel whose files are answered by hand: `asked` holds each read of a file, in order. */
async function panel(fn) {
  const module = (await import("node:module")).default;
  const asked = { record: [], plan: [] };
  Object.assign(globalThis, { __chain: chain, __shared: {}, __read: (file) => new Promise((resolve, reject) => {
    if (file.endsWith("/side-quests.json")) asked.record.push({ file, resolve, reject });
    else if (file === "/p/plan.md") asked.plan.push({ file, resolve, reject });
    else resolve(null);
  }) });
  const hooks = module.registerHooks({
    resolve: (s, c, next) => (s in MOCKS ? { url: `count-mock:${s}`, shortCircuit: true } : next(s, c)),
    load: (u, c, next) => (u.startsWith("count-mock:") ? { format: "module", source: MOCKS[u.slice(11)], shortCircuit: true } : next(u, c)),
  });
  try {
    const { default: Studio } = await import("../mod/main.js?count");
    const view = new Studio(), jobs = [], cx = { notify() {}, spawn: (f) => jobs.push(f), timer: { every: () => ({ cancel() {} }), after: () => ({ cancel() {} }) } };
    view.init({}, cx);
    const poll = async (selected, key = "c|/x") => {
      globalThis.__answer = { code: 0, stdout: JSON.stringify({ ok: true, swarms: [{ swarmId: "q1" }, { swarmId: "q2" }], availableProviders: [], selected }), stderr: "" };
      jobs.length = 0;
      view.spawnRefresh(cx, [], key);
      await jobs.shift()(cx);
      await settle();
    };
    const shown = () => ({ panel: view.viewState().progress.doneCount, pill: globalThis.__shared["swarm.quest"]?.["c|/x"]?.doneCount });
    await fn({ view, poll, asked, shown });
  } finally { hooks.deregister(); }
}
const QUEST = (over = {}) => ({ swarmId: "q1", source: "herdr-swarm", coordinatorTerminal: "c", plan: { title: "Q", rules: 1, stage: "forge", sideQuests: true, planFile: "/p/plan.md" },
  members: { b1: who("worker"), t1: who("tester") }, posts: [post(2, "b1"), pass(3)], planSteps: [step(1, "b1", "t1")], ...over });
const recordOf = (states) => JSON.stringify({ tasks: [{ id: "1", lanes: lanes(states) }] });

test("the panel reads the record beside the quest's other files, and panel and pill follow it", () => panel(async ({ view, poll, asked, shown }) => {
  await poll(QUEST());
  assert.equal(asked.record[0].file, "/h/data/herdr-swarm/q1/side-quests.json");
  assert.equal(view.polling, false, "a slow read holds nothing up");
  assert.deepEqual(shown(), { panel: 0, pill: 0 }, "not read yet: not done");
  asked.record[0].resolve(recordOf(ALL));
  await settle();
  assert.deepEqual(shown(), { panel: 1, pill: 1 });
  await poll(QUEST());
  assert.deepEqual(shown(), { panel: 1, pill: 1 }, "the next poll keeps what is known while it reads again");
  asked.record.at(-1).resolve(recordOf({ ...ALL, checker: "todo" }));
  await settle();
  assert.deepEqual(shown(), { panel: 0, pill: 0 }, "sent back");
}));

test("an older answer never replaces a newer one, and a read that fails stops nothing", () => panel(async ({ view, poll, asked, shown }) => {
  await poll(QUEST());
  await poll(QUEST());
  asked.record[1].resolve(recordOf({ ...ALL, prover: "todo" }));
  await settle();
  asked.record[0].resolve(recordOf(ALL));
  await settle();
  assert.deepEqual(shown(), { panel: 0, pill: 0 }, "the older one came last");
  await poll(QUEST());
  asked.record[2].resolve(recordOf(ALL));
  await settle();
  assert.deepEqual(shown(), { panel: 1, pill: 1 });
  for (const bad of [(r) => r.reject(new Error("no")), (r) => r.resolve(null), (r) => r.resolve('{"tasks":[')]) {
    await poll(QUEST());
    bad(asked.record.at(-1));
    await settle();
    assert.deepEqual(shown(), { panel: 0, pill: 0 }, "cannot be read: not done");
    assert.equal(view.lastError, null);
  }
  // The answer of a quest that is no longer on screen changes nothing there.
  await poll(QUEST());
  const late = asked.record.at(-1);
  await poll(QUEST({ swarmId: "q2" }));
  late.resolve(recordOf(ALL));
  await settle();
  assert.equal(view.viewState().swarmId, "q2");
  assert.equal(view.viewState().progress.doneCount, 0);
}));

test("a late answer for one chat's quest leaves the pills of both chats as they were", async () => {
  // The second chat has a quest of its own, or none.
  for (const other of [QUEST({ swarmId: "q2", coordinatorTerminal: "d" }), null]) {
    await panel(async ({ view, poll, asked }) => {
      const pills = () => JSON.parse(JSON.stringify(globalThis.__shared["swarm.quest"] ?? {}));
      await poll(QUEST());
      const late = asked.record.at(-1);
      await poll(other, "d|/y");
      const before = pills();
      assert.deepEqual([before["c|/x"]?.swarmId, before["d|/y"]?.swarmId], ["q1", other?.swarmId]);
      late.resolve(recordOf(ALL));
      await settle();
      assert.deepEqual(pills(), before);
      assert.equal(view.snapshot.selected?.swarmId, other?.swarmId, "the panel stays with the second chat");
      // It was not lost: the first chat's next poll shows it.
      await poll(QUEST());
      assert.equal(pills()["c|/x"].doneCount, 1);
    });
  }
});

test("the panel reads the owners from the plan file; a quest without side quests has no record to read", () => panel(async ({ poll, asked, shown }) => {
  const old = QUEST({ plan: { title: "Q", planFile: "/p/plan.md" }, members: { scout: who("researcher"), b2: who("worker") }, posts: [post(2, "scout"), post(3, "b2")], planSteps: [step(1, "scout"), step(2, "b2")] });
  await poll(old);
  assert.deepEqual(shown(), { panel: 1, pill: 1 }, "until it is read a reader finishes nothing");
  asked.plan.forEach((r) => r.resolve("### Step 1: A\n- owner: b1\n### Step 2: B\n- owner: b2\n"));
  await settle();
  assert.deepEqual(shown(), { panel: 1, pill: 1 });
  await poll(old);
  asked.plan.forEach((r) => r.resolve("### Step 1: A\n- owner: scout\n### Step 2: B\n- owner: b2\n"));
  await settle();
  assert.deepEqual(shown(), { panel: 2, pill: 2 }, "its own step");
  assert.equal(asked.record.length, 0);
}));

test("a plan file that cannot be read, or lacks a step, lets no reader finish somebody else's step", async () => {
  const whole = "### Step 1: A\n- owner: x-build\n### Step 2: B\n- owner: scout\n### Step 3: C\n- done: read it\n";
  const bad = { rejects: (r) => r.reject(new Error("no")), "gives null": (r) => r.resolve(null), "is empty": (r) => r.resolve(""), "is half written": (r) => r.resolve(whole.slice(0, whole.indexOf("### Step 2"))), "is another file": (r) => r.resolve("# Notes\n") };
  const quest = QUEST({ plan: { title: "Q", planFile: "/p/plan.md" }, members: { scout: who("researcher") }, posts: [post(2, "scout")], planSteps: [step(1, "scout"), step(2, "scout"), step(3, "scout")] });
  for (const [how, answer] of Object.entries(bad)) {
    await panel(async ({ view, poll, asked, shown }) => {
      const steps = () => view.viewState().progress.steps.map((s) => s.status);
      const next = async (reply) => { asked.plan.length = 0; await poll(quest); asked.plan.forEach(reply); await settle(); assert.equal(shown().pill, shown().panel, how); };
      const none = ["pending", "pending", "pending"], good = ["pending", "done", "done"];
      for (const poll of [1, 2]) {
        await next(answer);
        assert.deepEqual(steps(), none, `${how}, never read before, poll ${poll}`);
        assert.equal(globalThis.__shared["swarm.quest"]["c|/x"].complete, false);
      }
      await next((r) => r.resolve(whole));
      assert.deepEqual(steps(), good, "read: its own step, and one without an owner line");
      await next(answer);
      assert.deepEqual(steps(), good, `${how} after a good read: the last good owners stay`);
      await next((r) => r.resolve(whole.replace("x-build", "scout")));
      assert.deepEqual(steps(), ["done", "done", "done"], "and a new good text counts again");
    });
  }
  // A step added since the last good read is not known yet.
  assert.deepEqual(read({ members: quest.members, posts: quest.posts, planSteps: quest.planSteps.slice(0, 2), owners: { 1: "scout" } }).steps, ["done", "pending"]);
});

test("the panel sees every step heading the engine lists, so a sound plan file never counts as not read", () => {
  const shapes = ["### Step 1: One\n- owner: bo\n", "### Step 1\r\n- owner: bo\r\n", "## Step 1: One\n- owner: bo\r\n", "#### 1. One\n", "##### Step 1: One\n", "### 1) One\n* **Owner**: Bo\n", "###   step 12 - Two\n",
    "### Step 1: One\n```\n### Step 2: x\n```\n### Step 3\n", "### Step 1\n~~~\n### Step 2\n~~~\n", "### Step 1\n````md\n```\n### Step 2\n```\n````\n### Step 3\n", "### Step 1\n```\n### Step 2\n", "### Step 1\n~~~\n```\n~~~\n### Step 2\n",
    "### Step 1: One\n- owner: bo\n### Step 1: Again\n", "### Step 1\n# Other\n### Step 2\n", "### Step 1\n#### Notes\n- owner: bo\n", "  ### Step 1\n### Step 2\n", "\uFEFF### Step 1\n### Step 2\n", "### Step 01\n### 2024 plan\n", "",
    "### Step 1: One\r\n- owner: bo\r\n### Step 2: Two\r\n", "### Step 1: One\r- owner: bo\r### Step 2: Two\r", "\uFEFF### Step 1: One\n- owner: bo\n", "\uFEFF### Step 1: One\r\n- owner: bo\r\n"];
  for (const text of shapes) {
    // As readPlanFile in bin/herdr-swarm.mjs cleans the file before the engine reads its steps.
    const steps = parseSteps(text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")), seen = stepOwners(text);
    assert.deepEqual(Object.keys(seen).sort(), [...new Set(steps.map((s) => s.id))].sort(), JSON.stringify(text));
    for (const s of steps) if (s.owner) assert.equal(seen[s.id], s.owner.toLowerCase(), JSON.stringify(text));
  }
});

test("a step the record finishes waits for no reviewer, whoever posted what", () => {
  const plan = { rules: 1, stage: "forge", sideQuests: true, building: [{ id: "1", owners: ["b1"] }] };
  const seen = (posts, members, over = {}) => {
    const selected = { swarmId: "q1", coordinatorTerminal: "c", plan, members, posts, planSteps: [step(1, ...Object.keys(members))], owners: { 1: "b1" }, record: { tasks: [{ id: "1", lanes: lanes(ALL) }] }, ...over };
    const pill = questSummary(selected, assignBays(selected).workers, ["c"]);
    return [pill.doneCount, pill.planDone, pill.reviewPending, pill.complete];
  };
  const b1 = who("worker"), t1 = who("verifier"), looked = post(3, "t1", "review", "Read it all, nothing to add.");
  assert.deepEqual(seen([pass(3)], { b1, t1 }), [1, true, false, false], "a checker with only VERIFIED");
  assert.deepEqual(seen([looked], { b1, t1 }), [1, true, false, false], "a checker with only a review");
  assert.deepEqual(seen([], { b1 }), [1, true, false, false], "nobody posted done");
  assert.deepEqual(seen([], {}), [1, true, false, false], "nobody of the step is left");
  // Without a record it waits, as before.
  assert.deepEqual(seen([looked], { t1 }, { plan: { stage: "forge" }, owners: undefined, record: undefined }), [1, false, true, false]);
});

test("a plan file with Windows line ends and a byte-order mark is read like any other", () => panel(async ({ view, poll, asked }) => {
  await poll(QUEST({ plan: { title: "Q", planFile: "/p/plan.md" }, members: { scout: who("researcher") }, posts: [post(2, "scout")], planSteps: [step(1, "scout"), step(2, "scout")] }));
  asked.plan.forEach((r) => r.resolve("\uFEFF### Step 1: A\r\n- owner: scout\r\n### Step 2: B\r\n- owner: x-build\r\n"));
  await settle();
  assert.deepEqual(view.viewState().progress.steps.map((s) => s.status), ["done", "pending"], "the reader's own step, and somebody else's");
}));

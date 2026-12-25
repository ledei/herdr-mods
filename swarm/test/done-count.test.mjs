// When a step counts as done, and when the quest may be ended: by who built it, by the engine's record, by the report.
import test from "node:test";
import assert from "node:assert/strict";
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

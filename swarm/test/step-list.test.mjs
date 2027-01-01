// The step list over the chat and under PLAN: what each step says, what counts as done, what the bar names, and what is said
// when the steps cannot be read. All data here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { assignBays, buildStudioViewState, questSummary, stepTitles } from "../mod/view-state.js";
import { bestOf, contrast, sinceWords } from "../mod/step-list.js";

const LANES = ["researcher", "builder", "checker", "prover"], STATES = ["todo", "starting", "running", "done"];
const AT = new Date(2026, 4, 12, 10, 46).getTime();
const lane = (state, agent = null, more = {}) => ({ state, agent, at: agent ? AT : null, ...more });
/** "done done running:bo todo" */
const lanes = (words, names = LANES) => Object.fromEntries(words.split(" ").map((w, i) => { const [state, agent] = w.split(":"); return [names[i], lane(state, agent)]; }));
const task = (id, quest, words, over = {}) => ({ id: String(id), name: `Part ${id}`, quest, after: [], rounds: 0, lanes: lanes(words), ...over });
const side = (id, name, over = {}) => ({ id, name, direct: false, after: [], locked: null, reopened: null, stopped: null, ...over });
const DONE = "done done done done", TODO = "todo todo todo todo";
const who = (over = {}, role = "worker") => ({ role, provider: "claude", workspace: role === "worker" ? "worktree" : "reviewer", status: "working", briefSeq: 1, terminal: "t9", chatId: "chat9", live: { state: "live", status: "working" }, ...over });
const idle = { live: { state: "live", status: "idle" } };
const post = (seq, from, kind, text = "", over = {}) => ({ seq, ts: seq, from, to: ["coordinator"], kind, text, ...over });
const decision = (seq, d) => post(seq, "coordinator", "decision", "", { decision: d });
const PLAN = { title: "The quest", rules: 1, stage: "forge", sideQuests: true };

/** What the panel and the pill get, which must be the same list. */
function listOf({ plan = {}, tasks, quests = [side("s1", "The house")], record = tasks && { quests, tasks }, planSteps = tasks?.map((t) => ({ id: t.id, title: t.name, workers: [] })), members = { bo: who() }, posts = [], ...more }) {
  const selected = { swarmId: "q1", coordinatorTerminal: "c", plan: { ...PLAN, ...plan }, members, posts, record, recordRead: true, planSteps, ...more };
  const st = buildStudioViewState({ selected }, {}, 1), pill = questSummary(selected, assignBays(selected).workers, ["c"]);
  if (pill) assert.deepEqual(pill.list, st.list, "over the chat and under PLAN");
  return st.list;
}
const rows = (list) => list.groups.flatMap((g) => g.rows);
const row = (list, no) => rows(list).find((r) => r.no === String(no));
const one = (words, over = {}, more = {}) => row(listOf({ tasks: [task(1, "s1", words, over), task(2, "s1", TODO)], ...more }), 1);

test("the two copies of the step list are the same", () => {
  assert.equal(fs.readFileSync(new URL("../../quest-pill/mod/step-list.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../mod/step-list.js", import.meta.url), "utf8"));
});

test("a step counts as done only when every part it has is done: every combination", () => {
  let seen = 0;
  for (const names of [LANES, ["builder", "checker"]]) {
    for (let n = 0; n < STATES.length ** names.length; n++) {
      const states = names.map((_, i) => STATES[Math.floor(n / STATES.length ** i) % STATES.length]);
      const list = listOf({ tasks: [{ ...task(1, "s1", TODO), lanes: lanes(states.map((s) => (s === "starting" || s === "running" ? `${s}:bo` : s)).join(" "), names) }, task(2, "s1", TODO)] });
      const all = states.every((s) => s === "done"), r = row(list, 1);
      assert.deepEqual([r.mark === "done", list.done, list.total], [all, all ? 1 : 0, 2], states.join());
      assert.deepEqual(all ? null : r.lanes && r.lanes.length, all || !r.lanes ? null : names.length, "only the parts it has");
      seen++;
    }
  }
  assert.equal(seen, 256 + 16);
});

test("who has a step, on which part and since when", () => {
  const said = (words, over) => { const r = one(words, over); return [r.mark, r.who, r.at, r.lanes.map((l) => l.is).join(" ")]; };
  assert.deepEqual(said("running:bo todo todo todo"), ["now", "@bo reads the code first", AT, "now todo todo todo"]);
  assert.deepEqual(said("done running:bo todo todo"), ["now", "@bo builds it", AT, "done now todo todo"]);
  assert.deepEqual(said("done done running:bo todo"), ["now", "@bo tests it", AT, "done done now todo"]);
  assert.deepEqual(said("done done done running:bo"), ["now", "@bo does the final check", AT, "done done done now"]);
  assert.deepEqual(said("done running:bo todo todo", { rounds: 1 })[1], "A check found faults. @bo fixes them, try 1 of 2");
  assert.equal(said("done done running:bo todo", { rounds: 1 })[1], "@bo tests it", "only while the builder has it");
  assert.equal(one("done running:bo todo todo", { lanes: { ...lanes("done todo todo todo"), builder: { state: "running", agent: "bo", at: null } } }).at, null, "no time is saved");
});

test("a step between two agents keeps its parts, says what it waits for and never looks not started", () => {
  const said = (words, over) => { const r = one(words, over); return [r.mark, r.who, r.lanes.map((l) => l.is).join(" ")]; };
  assert.deepEqual(said("done todo todo todo"), ["wait", "Read, waits for a builder", "done todo todo todo"]);
  assert.deepEqual(said("done done todo todo"), ["wait", "Built, waits for a tester", "done done todo todo"]);
  assert.deepEqual(said("done done done todo"), ["wait", "Tested, waits for the final check", "done done done todo"]);
  const left = lanes("done todo todo todo");
  left.builder.lost = "guide";
  assert.equal(said("done todo todo todo", { lanes: left })[1], "@guide left it, nobody has it now");
  assert.equal(one("done running:bo todo todo", {}, { members: { bo: who({ status: "killed" }) } }).who, "@bo left it, nobody has it now");
  assert.equal(one("done running:gone todo todo").who, "@gone left it, nobody has it now", "not in the quest any more");
  assert.equal(one("done starting:new todo todo").who, "@new is starting", "not in the quest yet");
});

test("an agent that rests, asks, crashed, is stuck or out of quota is named in its row", () => {
  const as = (over, posts = []) => { const r = one("done running:bo todo todo", {}, { members: { bo: who(over) }, posts }); return [r.mark, r.who]; };
  assert.deepEqual(as(idle), ["rest", "@bo has it, and rests right now"]);
  assert.deepEqual(as({ live: { state: "live", status: "blocked" } }), ["ask", "@bo waits for your answer"]);
  assert.deepEqual(as({ dialog: { title: "Run a command?" } }), ["ask", "@bo waits for your answer"]);
  assert.deepEqual(as({ rateLimit: { message: "x" } }), ["off", "@bo is out of quota"]);
  assert.deepEqual(as({ live: { state: "finished", reason: "exited" } }), ["off", "@bo crashed"]);
  assert.deepEqual(as(idle, [post(5, "bo", "blocked")]), ["off", "@bo is stuck"]);
  // A dialog of somebody who is gone asks nobody.
  assert.deepEqual(as({ status: "killed", dialog: { title: "Old?" } }), ["wait", "@bo left it, nobody has it now"]);
});

test("a step says which steps it waits for, only those that are not done", () => {
  const list = listOf({ tasks: [task(1, "s1", DONE), task(2, "s1", TODO), task(3, "s1", TODO), task(4, "s1", TODO, { after: ["1", "2"] }), task(5, "s1", TODO, { after: ["1", "2", "3", "4"] }), task(6, "s1", TODO, { after: ["1"] })] });
  assert.deepEqual([4, 5, 6].map((n) => row(list, n).why), ["Waits for step 2", "Waits for steps 2, 3 and 4", "Not started"]);
  assert.deepEqual([4, 5, 6].map((n) => row(list, n).lanes), [null, null, null]);
});

test("a side quest says Done only when the quest closed it, and names what it waits for", () => {
  const quests = [side("s1", "One", { locked: { commit: "abc" } }), side("s2", "Two"), side("s3", "Three", { reopened: { why: "x" } }), side("s4", "Four", { after: ["s1", "s2", "s3"] }), side("s5", "Five")];
  const tasks = [task(1, "s1", DONE), task(2, "s1", DONE), task(3, "s2", DONE), task(4, "s2", DONE), task(5, "s3", DONE), task(6, "s3", DONE), task(7, "s4", TODO), task(8, "s4", TODO), task(9, "s5", TODO), task(10, "s5", TODO)];
  const g = listOf({ quests, tasks }).groups;
  assert.deepEqual(g.map((x) => [x.name, x.right, x.open]), [["One", "Done", false], ["Two", "2 of 2", false], ["Three", "Opened again, 2 of 2", false], ["Four", "Waits for Two and Three", false], ["Five", "Not started", false]]);
  const alone = listOf({ quests: quests.slice(1, 2), tasks: [task(3, "s2", "done running:bo todo todo"), task(4, "s2", TODO)], hallView: { sideQuests: [{ id: "s2", paused: { by: "you", finishing: [] } }] } });
  assert.deepEqual([alone.groups[0].right, alone.groups[0].open, row(alone, 3).mark, row(alone, 3).who], ["Paused, 0 of 2", true, "pause", "@bo goes on when you resume"]);
});

test("five side quests, two of them finished one-step ones, 20 steps: all five show and all 20 count", () => {
  const quests = [side("s1", "The kitchen"), side("s2", "The garden gate", { direct: true, locked: { commit: "a" } }), side("s3", "The attic"), side("s4", "The doorbell", { direct: true, locked: { commit: "b" } }), side("s5", "The cellar", { after: ["s1", "s3", "s4"] })];
  const tasks = [1, 2, 3, 4].map((n) => task(n, "s1", DONE)).concat(task(5, "s1", "done running:bo todo todo"), task(6, "s2", DONE, { name: "The garden gate" }), task(7, "s3", DONE), task(8, "s3", "done done done running:bo"), task(9, "s3", TODO),
    task(10, "s4", DONE, { name: "The doorbell" }), [11, 12, 13, 14, 15, 16, 17, 18, 19].map((n) => task(n, "s5", TODO)), task(20, "s3", TODO));
  // The Hall's view leaves the one-step ones out; the list must not.
  const list = listOf({ quests, tasks, hallView: { sideQuests: ["s1", "s3", "s5"].map((id) => ({ id })) } });
  assert.deepEqual(list.groups.map((g) => g.id), ["s1", "s2", "s3", "s4", "s5"]);
  assert.deepEqual([list.done, list.total, rows(list).length], [7, 20, 20]);
  for (const [i, no, name] of [[1, "6", "The garden gate"], [3, "10", "The doorbell"]]) {
    const g = list.groups[i];
    assert.deepEqual([g.single, g.rows.length, g.rows[0].no, g.rows[0].name, g.rows[0].mark], [true, 1, no, name, "done"]);
  }
  assert.equal(list.groups[4].right, "Waits for The kitchen and The attic", "the finished one is not named");
  assert.equal(listOf({ quests: [side("s1", "The gate", { direct: true })], tasks: [task(1, "s1", TODO, { name: "Oil it" })] }).groups[0].rows[0].name, "The gate: Oil it", "two names, still one row");
});

test("the bar: the steps at work and the count", () => {
  const tasks = [task(1, "s1", DONE), task(2, "s1", "done running:bo todo todo"), task(3, "s1", "running:cy todo todo todo"), task(4, "s1", TODO)];
  const at = (over) => listOf({ tasks, members: { bo: who(), cy: who() }, ...over });
  let list = at();
  assert.deepEqual([list.bar.word, list.bar.text, list.done, list.total, list.head, list.bar.action ?? null], ["Building", "Steps 2 and 3", 1, 4, "Now: steps 2 and 3", null]);
  list = at({ members: { bo: who(idle), cy: who(idle) } });
  assert.deepEqual([list.bar.word, list.bar.text, list.head], ["Waiting", "Nobody works right now", "Nobody works right now"]);
  const stop = decision(5, { kind: "stopped", step: "2", what: "a phone", why: "the time was not measured." });
  list = at({ posts: [stop], members: { bo: who({ ...idle, briefSeq: 1 }), cy: who() } });
  assert.deepEqual([list.bar.word, list.bar.text, list.calm, row(list, 2).mark, row(list, 2).why], ["Building", "Step 2 stopped. Step 3", "Step 2 stopped. The rest goes on.", "stop", "Stopped: the time was not measured."]);
  list = at({ posts: [stop], members: { bo: who(idle), cy: who(idle) } });
  assert.deepEqual([list.bar.word, list.bar.text], ["Stopped", "Step 2 stopped"]);
  list = listOf({ tasks: [task(1, "s1", DONE), task(2, "s1", DONE)] });
  assert.deepEqual([list.bar.word, list.bar.text, list.head, list.done], ["Every step is done", "", "Every step is done", 2]);
});

test("a stopped step is never counted, whatever its parts say, and the stop is found without the plan file too", () => {
  const posts = [decision(5, { kind: "stopped", step: 1, what: "x", why: "left out" })];
  const over = { tasks: [task(1, "s1", DONE), task(2, "s1", TODO)], posts };
  assert.deepEqual([listOf(over).done, row(listOf(over), 1).mark], [0, "stop"]);
  // Without the plan file nobody says whether the step was taken up again: finished parts do, and a part taken since.
  const parts = (words) => { const r = row(listOf({ ...over, tasks: [task(1, "s1", words), task(2, "s1", TODO)], planSteps: null }), 1); return r.mark; };
  assert.deepEqual([parts(DONE), parts("done todo todo todo"), parts("done running:bo todo todo")], ["done", "stop", "now"]);
  posts[0].ts = AT + 1;
  assert.equal(parts("done running:bo todo todo"), "stop", "taken before the stop");
});

test("what waits for you comes first: an agent, a question that holds work, a pause, a stop", () => {
  const tasks = [task(1, "s1", "done running:bo todo todo"), task(2, "s1", TODO)], asks = { bo: who({ dialog: { title: "Run a command?" } }) };
  const holds = decision(6, { kind: "ask", what: "Give it two new fix rounds?", why: "x", default: "it rests", reopens: { quest: "s1" } });
  const quiet = [7, 8, 9].map((n) => decision(n, { kind: "ask", what: `Which colour ${n}?`, why: "x", default: "blue" }));
  const paused = { paused: { by: "you", finishing: [] } };
  let list = listOf({ tasks, members: asks, posts: [holds, ...quiet], hallView: paused });
  assert.deepEqual([list.bar.kind, list.bar.word, list.bar.text, list.bar.more], ["ask", "bo asks you", "Run a command?", 1]);
  assert.deepEqual(list.bar.action, { kind: "chat", name: "bo", terminal: "t9", chatId: "chat9", provider: "claude" });
  assert.equal(list.waiting, 3, "the others can wait");
  list = listOf({ tasks, posts: [holds, ...quiet], hallView: paused });
  assert.deepEqual([list.bar.kind, list.bar.word, list.bar.text, list.bar.action], ["ask", "A question for you", "Give it two new fix rounds?", { kind: "question", seq: 6 }]);
  list = listOf({ tasks, posts: quiet, hallView: paused });
  assert.deepEqual([list.bar.kind, list.bar.word, list.bar.text, list.bar.action], ["pause", "Paused", "You paused it at step 1", { kind: "resume", by: "you" }]);
  list = listOf({ tasks, posts: quiet });
  assert.deepEqual([list.bar.kind, list.bar.word, list.waiting, list.calm], ["work", "Building", 3, "3 questions can wait"], "a question that stops nothing is not red");
  const answered = post(10, "coordinator", "decision", "", { decision: { kind: "answered", answers: 6 } });
  assert.equal(listOf({ tasks, posts: [holds, answered] }).bar.kind, "work");
  assert.equal(listOf({ tasks, openQuestions: [holds], posts: [] }).bar.kind, "ask", "asked long ago");
});

test("a side quest that used its two fix rounds, and a question to open it again: it needs your word, and says so in its row, its heading and the bar", () => {
  const over = { quests: [side("s1", "The attic", { stopped: { why: "still fails" } }), side("s2", "The cellar")], tasks: [task(1, "s1", TODO, { rounds: 3, lanes: lanes("done todo todo todo") }), task(2, "s1", TODO), task(3, "s2", "done running:bo todo todo"), task(4, "s2", TODO)] };
  const list = listOf({ ...over, posts: [decision(6, { kind: "ask", what: "New rounds?", reopens: { quest: "s1" } })] });
  assert.deepEqual([list.groups[0].right, list.groups[0].open, row(list, 1).mark, row(list, 1).who], ["Needs your word", true, "ask", "Both fix rounds are used. It needs your word."]);
  assert.deepEqual([list.bar.kind, list.bar.word, list.bar.more, list.bar.action], ["ask", "A question for you", 0, { kind: "question", seq: 6 }], "one thing, not two");
});

test("a pause says who is still finishing, and by whom it is", () => {
  const tasks = [task(1, "s1", "done running:bo todo todo"), task(2, "s1", "running:cy todo todo todo"), task(3, "s1", "done done todo todo")], members = { bo: who(), cy: who() };
  const at = (paused, over = {}) => listOf({ tasks, members, hallView: { paused }, ...over });
  let list = at({ by: "you", finishing: ["bo"] });
  assert.deepEqual([row(list, 1).mark, row(list, 1).who, row(list, 2).mark, row(list, 2).who], ["now", "@bo builds it", "pause", "@cy goes on when you resume"]);
  assert.deepEqual([list.bar.text, list.head], ["Still finishing: @bo", "Paused"]);
  assert.equal(row(list, 3).who, "Built, waits for a tester");
  list = at({ by: "quota", finishing: [] });
  assert.deepEqual([list.bar.word, list.bar.text, list.bar.action], ["Paused", "At your quota limit", { kind: "resume", by: "quota" }]);
  assert.equal(at({ by: "you", finishing: [] }).bar.text, "You paused it at steps 1 and 2");
  assert.equal(at({ by: "you" }).groups[0].rows[0].mark, "now", "who is finishing is not known: what is seen counts");
  assert.equal(at({ by: "you", finishing: [] }, { members: { bo: who({ status: "killed" }), cy: who({ status: "killed" }) } }).bar.action ?? null, null, "an ended quest has nothing to resume");
});

test("not read yet and cannot be read are told apart, and neither guesses", () => {
  const tasks = [task(1, "s1", DONE)];
  let list = listOf({ tasks, record: null, recordRead: false });
  assert.deepEqual([list.is, list.done, list.total, list.groups, list.bar.word], ["unread", null, null, [], "Reading the steps"]);
  const bad = [null, {}, { quests: [], tasks: [] }, { quests: [side("s1", "One")], tasks: [{ id: "1" }] }, { quests: [side("s1", "One")], tasks: [task(1, "s9", DONE)] },
    { quests: [side("s1", "One")], tasks: [{ ...task(1, "s1", DONE), lanes: {} }] }, { quests: [side("s1", "One")], tasks: [{ ...task(1, "s1", DONE), lanes: { builder: null } }] },
    { quests: [side("s1", "One")], tasks: [{ ...task(1, "s1", DONE), lanes: { painter: lane("done") } }] }, { quests: [side("s1", "One")], tasks: [task(1, "s1", DONE), task(1, "s1", TODO)] }, "text", []];
  for (const record of bad) {
    list = listOf({ tasks, record });
    assert.deepEqual([list.is, list.done, list.total, list.groups, list.bar.word, list.head], ["bad", null, null, [], "Can't read the steps", "The steps can't be read right now"], JSON.stringify(record));
  }
  assert.equal(listOf({ tasks, record: null, members: { bo: who({ dialog: { title: "Run it?" } }) } }).bar.kind, "ask", "somebody who asks still shows");
});

test("the record is read also when the plan file is not, and a step it does not have still counts", () => {
  const tasks = [task(1, "s1", DONE), task(2, "s1", TODO)];
  assert.deepEqual([listOf({ tasks, planSteps: null }).done, listOf({ tasks, planSteps: null }).total], [1, 2]);
  const list = listOf({ tasks, planSteps: [...tasks.map((t) => ({ id: t.id, title: t.name, workers: [] })), { id: "3", title: "Read the rules", workers: ["scout"] }], members: { scout: who(idle, "researcher") }, owners: { 1: "", 2: "", 3: "scout" }, posts: [post(3, "scout", "done")] });
  assert.deepEqual([list.done, list.total, list.groups.at(-1).name, row(list, 3).mark], [2, 3, "Other steps", "done"]);
});

// ---- without side quests ----

const small = (over = {}) => listOf({ record: null, recordRead: undefined, planSteps: [{ id: "1", title: "Colours", workers: ["bo", "ti"] }, { id: "2", title: "The switch", workers: [] }], members: { bo: who(idle), ti: who(idle, "tester") }, owners: { 1: "bo", 2: "" }, ...over, plan: { sideQuests: undefined, ...over.plan } });

test("without side quests: no parts and no time, and work that nobody tested is not done", () => {
  const first = (over) => { const r = row(small(over), 1); return [r.mark, r.who || r.why]; };
  const pass = post(3, "ti", "review", "VERIFIED abc1234 step 1"), no = post(3, "ti", "review", "NOT VERIFIED abc1234 step 1"), built = post(2, "bo", "done", "It is in.");
  assert.deepEqual(first(), ["rest", "@bo has it, and rests right now"]);
  assert.deepEqual(first({ members: { bo: who() } }), ["now", "@bo builds it"]);
  assert.deepEqual(first({ members: { bo: who(idle), ti: who({}, "tester") }, posts: [built] }), ["now", "@ti tests it"]);
  assert.deepEqual(first({ posts: [built] }), ["wait", "Handed in, not tested"]);
  assert.deepEqual(first({ posts: [built, no] }), ["wait", "A check found faults in what @bo did"]);
  assert.deepEqual([first({ posts: [built, pass] })[0], small({ posts: [built, pass] }).done, small({ posts: [built, pass] }).total], ["done", 1, 2]);
  assert.deepEqual(first({ members: { bo: who({ dialog: { title: "Go?" } }) } }), ["ask", "@bo waits for your answer"]);
  assert.deepEqual(first({ members: { bo: who({ status: "killed" }) } }), ["wait", "@bo left it, nobody has it now"]);
  assert.ok(small().groups[0].rows.every((r) => r.lanes === null && r.at === null));
  assert.deepEqual([row(small(), 2).why, row(small({ owners: { 1: "bo", 2: "cy" } }), 2).why], ["Not started", "Not started. @cy takes it"]);
  // An older quest without the rules, and no tester at all: today's list says done; this one does not count it.
  const old = small({ plan: { rules: undefined }, members: { bo: who(idle) }, posts: [built] });
  assert.deepEqual([old.done, old.total, row(old, 1).who], [0, 2, "Handed in, not tested"]);
  assert.deepEqual(first({ hallView: { paused: { by: "you", finishing: [] } } }), ["pause", "@bo goes on when you resume"]);
});

test("numbered steps without a plan file: a builder's done that nobody tested gets no tick and is not counted", () => {
  const built = post(2, "bo", "done", "It is in."), says = (seq, text) => post(seq, "ti", "review", text);
  const at = (tasks, posts, members = {}, plan = {}) => {
    const list = listOf({ plan: { sideQuests: undefined, tasks, ...plan }, planSteps: undefined, record: null, members: { bo: who(idle), cy: who(), ti: who(idle, "tester"), ...members }, posts });
    return [list.done, list.total, ...rows(list).map((r) => [r.mark, r.who || r.why])];
  };
  const two = { bo: "Build it", cy: "Build more" }, NOT = ["wait", "Handed in, not tested"], DID = ["done", ""], CY = ["now", "@cy builds it"];
  assert.deepEqual(at(two, [built]), [0, 2, NOT, CY]);
  assert.deepEqual(at(two, [built], {}, { rules: undefined, stage: undefined }), [0, 2, NOT, CY], "an older quest too");
  assert.deepEqual(at(two, [built, says(3, "VERIFIED abc1234 step 1")]), [1, 2, DID, CY]);
  assert.deepEqual(at(two, [built, says(3, "VERIFIED abc1234 step 2")]), [0, 2, NOT, CY], "another step's pass");
  assert.deepEqual(at(two, [built, says(3, "VERIFIED abc1234")]), [0, 2, NOT, CY], "two build, and it does not say whose work passed");
  assert.deepEqual(at({ bo: "Build it" }, [built, says(3, "VERIFIED abc1234")]), [1, 1, DID], "one builds: it is that step");
  assert.deepEqual(at(two, [built, says(3, "VERIFIED abc1234 step 1"), says(4, "NOT VERIFIED abc1235 step 1")]), [0, 2, ["wait", "A check found faults in what @bo did"], CY]);
  assert.deepEqual(at([{ title: "Build it", owner: "bo", status: "done" }, { title: "Build more", owner: "cy" }], []), [1, 2, DID, CY], "the plan itself says done");
  const scout = { scout: who(idle, "researcher") };
  assert.deepEqual(at({ scout: "Read it", cy: "Build more" }, [post(2, "scout", "done")], scout), [1, 2, DID, CY], "only a reader has it");
  assert.deepEqual(at({ ti: "Test it", cy: "Build more" }, [says(3, "VERIFIED abc1234")]), [1, 2, DID, CY], "a tester's own step");
});

test("agents without numbers: a builder's done says Handed in, without a tick until a tester passed it", () => {
  const at = (members, ...posts) => rows(listOf({ plan: { sideQuests: undefined }, planSteps: undefined, record: null, members, posts })).map((r) => [r.name, r.mark, r.who]);
  const built = post(2, "bo", "done", "It is in."), bo = who(idle), ti = who(idle, "tester");
  assert.deepEqual(at({ bo, scout: who(idle, "researcher") }, built, post(3, "scout", "done")), [["@bo", "wait", "Handed in"], ["@scout", "done", ""]]);
  assert.deepEqual(at({ bo, ti }, built, post(3, "ti", "review", "VERIFIED abc1234"))[0], ["@bo", "done", ""]);
});

test("a quest without numbered steps shows its agents, with no count", () => {
  const list = listOf({ plan: { sideQuests: undefined }, planSteps: undefined, record: null, members: { bo: who(), cy: who(idle) } });
  assert.deepEqual([list.done, list.total, rows(list).map((r) => [r.no, r.name, r.mark])], [null, null, [["", "@bo", "now"], ["", "@cy", "rest"]]]);
});

// ---- fix round 1 ----

const reopens = (seq, quest = "s1") => decision(seq, { kind: "ask", what: "New fix rounds?", why: "x", default: "it stays stopped", reopens: { quest } });
const answers = (seq, to, approved, what = "") => decision(seq, { kind: "answered", answers: to, person_post: seq - 1, approved, what });
const TWO = () => ({ quests: [side("s1", "The attic", { stopped: { why: "Step 1 still fails after 2 fix rounds: the light" } }), side("s2", "The cellar")],
  tasks: [task(1, "s1", "done todo todo todo", { rounds: 3 }), task(2, "s1", TODO), task(3, "s1", DONE), task(4, "s2", "done running:bo todo todo"), task(5, "s2", TODO)] });

test("a stopped side quest is red only while a question to open it again is open", () => {
  const seen = (l) => [l.bar.kind, l.bar.word, l.bar.text, l.groups[0].right];
  assert.deepEqual(seen(listOf({ ...TWO(), posts: [reopens(6)] })), ["ask", "A question for you", "New fix rounds?", "Needs your word"]);
  assert.deepEqual([row(listOf({ ...TWO(), posts: [reopens(6)] }), 1).mark, row(listOf({ ...TWO(), posts: [reopens(6)] }), 1).who], ["ask", "Both fix rounds are used. It needs your word."]);
  assert.equal(listOf({ ...TWO(), openQuestions: [reopens(6)], posts: Array.from({ length: 121 }, (_, i) => post(200 + i, "bo", "message", "Goes on")) }).groups[0].right, "Needs your word", "asked long ago");
  const grey = ["work", "Building", "The attic stopped. Step 4", "Stopped"], right = listOf(TWO());
  assert.deepEqual([seen(right), row(right, 1).mark, row(right, 1).why, right.groups[0].why], [grey, "stop", "Stopped", "Step 1 still fails after 2 fix rounds: the light"], "nobody has asked yet");
  const no = listOf({ ...TWO(), posts: [reopens(6), answers(8, 6, false)] });
  assert.deepEqual([seen(no), row(no, 1).mark, no.total, no.calm], [grey, "stop", 5, "The attic stopped. The rest goes on."]);
  // The question and the no are both older than the posts the panel gets.
  assert.deepEqual(seen(listOf({ ...TWO(), posts: Array.from({ length: 121 }, (_, i) => post(200 + i, "bo", "message", "Goes on")) })), grey);
  const other = TWO();
  other.quests[0].stopped.why = "there is no phone";
  other.tasks[0].rounds = 0;
  assert.deepEqual(seen(listOf(other)), grey, "stopped for something else");
  assert.equal(listOf({ ...other, posts: [reopens(6)] }).bar.kind, "ask", "until somebody asks to open it again");
});

test("a question that was answered long ago stays answered, one that is still open stays red", () => {
  // The panel gets the newest 120 posts, all a step's worker said before them, and the questions still open: not the answer.
  const later = Array.from({ length: 121 }, (_, i) => post(200 + i, "bo", "message", "Goes on")), asked = { ...reopens(6), from: "bo" };
  const seen = (over) => { const l = listOf({ ...over, posts: later, earlierPosts: [asked] }); return [l.bar.kind, l.groups[0].right, l.waiting]; };
  assert.deepEqual(seen(TWO()), ["work", "Stopped", 0], "a no");
  const yes = TWO();
  Object.assign(yes.quests[0], { stopped: null, reopened: { at: 8 } });
  assert.deepEqual(seen(yes), ["work", "Opened again, 1 of 3", 0], "a yes");
  assert.deepEqual(seen({ ...TWO(), openQuestions: [asked] }), ["ask", "Needs your word", 0], "still open");
});

test("a stopped side quest says why, and its unfinished steps say Stopped", () => {
  const over = TWO();
  Object.assign(over.quests[0], { stopped: { why: "there is no phone" } });
  over.tasks[0] = task(1, "s1", "done done todo todo");
  let list = listOf(over);
  assert.equal(list.groups[0].why, "there is no phone");
  assert.deepEqual([1, 2, 3].map((n) => [row(list, n).mark, row(list, n).why]), [["stop", "Stopped"], ["stop", "Stopped"], ["done", ""]]);
  // What the engine writes at the report says the same once more, for each step.
  list = listOf({ ...over, planSteps: null, posts: [decision(5, { kind: "stopped", step: "2", what: "x", why: 'its side quest "The attic" stopped: there is no phone' })] });
  assert.equal(row(list, 2).why, "Stopped");
  // An agent at work there finishes its step, and one that asks still asks.
  over.tasks[1] = task(2, "s1", "running:cy todo todo todo");
  const two = (cy) => row(listOf({ ...over, members: { bo: who(), cy } }), 2).mark;
  assert.deepEqual([two(who()), two(who({ dialog: { title: "Go?" } })), two(who(idle))], ["now", "ask", "stop"]);
  // With one step there is no heading, so its row says it.
  list = listOf({ quests: [side("s1", "Oil it", { stopped: { why: "no oil" } })], tasks: [task(1, "s1", TODO, { name: "Oil it" })] });
  assert.deepEqual([row(list, 1).mark, row(list, 1).why], ["stop", "Stopped: no oil"]);
});

test("the newest stop that holds gives the reason, also one of the whole quest", () => {
  const old = decision(5, { kind: "stopped", step: "1", what: "x", why: "OLD" }), whole = decision(9, { kind: "stopped", step: "whole", what: "x", why: "NEW" });
  const plain = (briefSeq, ...posts) => rows(small({ members: { bo: who({ ...idle, briefSeq }), ti: who(idle, "tester") }, posts })).map((r) => r.why);
  assert.deepEqual(plain(7, old, whole), ["Stopped: NEW", "Stopped: NEW"], "taken up again, then all stopped");
  assert.deepEqual(plain(1, old), ["Stopped: OLD", "Not started"]);
  assert.deepEqual(plain(1, whole, decision(11, { kind: "stopped", step: "1", what: "x", why: "NEWEST" })), ["Stopped: NEWEST", "Stopped: NEW"]);
  whole.ts = AT + 5;
  const tasks = [task(1, "s1", DONE), task(2, "s1", "done done todo todo")];
  assert.deepEqual(rows(listOf({ tasks, planSteps: null, posts: [whole] })).map((r) => [r.mark, r.why]), [["done", ""], ["stop", "Stopped: NEW"]], "also without the plan file");
});

test("a pause of the whole quest shows in the open list, with Resume, when the bar says something red", () => {
  const paused = { paused: { by: "you", finishing: [] } };
  const posts = [reopens(6)];
  let list = listOf({ ...TWO(), posts, hallView: paused });
  assert.deepEqual([list.bar.kind, list.pause], ["ask", { text: "You paused it at step 4", action: { kind: "resume", by: "you" } }]);
  assert.equal(listOf({ ...TWO(), posts: [reopens(6), answers(8, 6, false)], hallView: paused }).pause, undefined, "the bar itself says it");
  list = listOf({ ...TWO(), posts, hallView: paused, members: { bo: who({ status: "killed" }) } });
  assert.equal(list.pause.action, undefined, "an ended quest has nothing to resume");
});

test("a finished reader or challenger never has a step", () => {
  const built = post(2, "bo", "done", "It is in."), read = post(3, "ann", "done", "Read."), ann = who(idle, "researcher");
  const first = (workers, members, posts, owners = {}, over = {}) => { const r = row(small({ planSteps: [{ id: "1", title: "Colours", workers }], members, posts, owners, ...over }), 1); return [r.mark, r.who || r.why]; };
  const bo = who(idle), ti = who(idle, "tester");
  assert.deepEqual(first(["ann", "bo", "ti"], { ann, bo, ti }, [built]), ["wait", "Handed in, not tested"], "the reader never said done");
  assert.deepEqual(first(["ann", "bo"], { ann, bo }, [built, read]), ["wait", "Handed in, not tested"]);
  assert.deepEqual(first(["ann"], { ann }, [read], { 1: "bo" }), ["todo", "Not started. @bo takes it"]);
  assert.deepEqual(first(["ann", "ti"], { ann, ti }, [read], undefined, { plan: { building: [{ id: "1", owners: ["bo"] }] } }), ["wait", "Read, waits for a builder"]);
  const red = who(idle, "challenger");
  assert.deepEqual(first(["red"], { red }, [post(3, "red", "done", "Two faults.")], { 1: "bo" }), ["todo", "Not started. @bo takes it"]);
  assert.deepEqual(first(["red"], { red }, [post(3, "red", "done", "Two faults.")]), ["todo", "Not started"], "nobody else is known yet");
  assert.deepEqual(first(["ann"], { ann }, [], { 1: "bo" }), ["rest", "@ann has it, and rests right now"], "not finished");
  assert.deepEqual(first(["ann", "bo"], { ann: { ...ann, rateLimit: { message: "limit" } }, bo }, [read]), ["rest", "@bo has it, and rests right now"], "what stops a finished reader stops nobody");
});

test("a test that could not be done is no fault", () => {
  const built = post(2, "bo", "done", "It is in."), said = (text) => row(small({ posts: [built, post(3, "ti", "review", text)] }), 1).who;
  assert.equal(said("INCONCLUSIVE abc1234 step 1 no phone here"), "The test could not be done");
  assert.equal(said("NOT VERIFIED abc1234 step 1"), "A check found faults in what @bo did");
  const list = listOf({ plan: { sideQuests: undefined, tasks: { bo: "Build it" } }, planSteps: undefined, record: null, members: { bo: who(idle), ti: who(idle, "tester") }, posts: [built, post(3, "ti", "review", "INCONCLUSIVE abc1234")] });
  assert.equal(row(list, 1).who, "The test could not be done", "without a plan file too");
});

test("a fault that was found stays a fault when a later test cannot be done, until the work is handed in again", () => {
  const built = post(2, "bo", "done", "It is in."), says = (seq, text, from = "ti") => post(seq, from, "review", text), who1 = (...posts) => row(small({ posts: [built, ...posts] }), 1).who;
  const fault = "A check found faults in what @bo did", none = "The test could not be done", no = says(3, "NOT VERIFIED abc1234 step 1");
  assert.equal(who1(no, says(4, "INCONCLUSIVE abc1234 whole quest no phone")), fault);
  assert.equal(who1(no, says(4, "INCONCLUSIVE abc1234 step 1 no phone")), fault);
  assert.equal(who1(says(3, "NOT VERIFIED abc1234 whole quest"), says(4, "INCONCLUSIVE abc1234 step 1 no phone")), fault);
  assert.equal(who1(no, says(4, "VERIFIED abc1234 whole quest"), says(5, "INCONCLUSIVE abc1235 whole quest")), fault, "the step itself never passed");
  assert.equal(who1(no, post(4, "bo", "done", "Mended."), says(5, "INCONCLUSIVE abc1235 step 1 no phone")), none, "handed in again");
  assert.equal(who1(no, post(4, "bo", "done", "Step 2 is in."), says(5, "INCONCLUSIVE abc1235 step 1 no phone")), fault, "that was another step");
  for (const text of ["The step is in.", "Steps 3, 1 and 4 are in.", "Step 1."]) assert.equal(who1(no, post(4, "bo", "done", text), says(5, "INCONCLUSIVE abc1235 step 1 no phone")), none, text);
  assert.equal(who1(no, says(4, "VERIFIED abc1235 step 1"), says(5, "INCONCLUSIVE abc1236 step 1 no phone")), none, "it passed in between");
  assert.equal(who1(no, post(4, "bo", "done", "Mended.")), fault, "handed in again says nothing about the last test");
});

test("an agent that stopped on an error does not ask you", () => {
  const bo = who({ live: { state: "live", status: "error" } });
  for (const list of [listOf({ tasks: [task(1, "s1", "done running:bo todo todo")], members: { bo } }), small({ members: { bo } })]) {
    assert.deepEqual([row(list, 1).mark, row(list, 1).who, list.bar.kind], ["off", "@bo stopped on an error", "rest"]);
  }
  assert.equal(small({ members: { bo: { ...bo, dialog: { title: "Go?" } } } }).bar.kind, "ask", "with a question on its screen it does");
});

test("a passed step keeps its tick when an agent of it runs out of quota or crashes, unless it got a new brief", () => {
  const posts = [post(2, "bo", "done", "It is in."), post(5, "ti", "review", "VERIFIED abc1234 step 1")];
  const limit = { rateLimit: { message: "limit" } }, crash = { live: { state: "finished", status: "working", reason: "exited" } };
  const at = (bo, ti = {}) => { const l = small({ members: { bo: who({ ...idle, ...bo }), ti: who({ ...idle, ...ti }, "tester") }, posts }); return [row(l, 1).mark, l.done]; };
  assert.deepEqual([at(limit), at({}, limit), at(crash)], [["done", 1], ["done", 1], ["done", 1]]);
  assert.deepEqual([at({ ...limit, briefSeq: 7 }), at({ ...crash, briefSeq: 7 })], [["off", 0], ["off", 0]]);
  assert.equal(small({ members: { bo: who({ ...idle, ...limit }), ti: who(idle, "tester") }, posts: posts.slice(0, 1) }).done, 0, "nobody passed it");
});

const HOUSES = (a = "bo", b = "cy") => ({ quests: [side("s1", "The house"), side("s2", "The garden"), side("s3", "The gate")],
  tasks: [task(1, "s1", a ? `done running:${a} todo todo` : TODO), task(2, "s1", TODO), task(3, "s2", b ? `done running:${b} todo todo` : TODO), task(4, "s2", TODO), task(5, "s3", TODO), task(6, "s3", TODO)] });
const held = (ids, finishing = []) => ({ sideQuests: ids.map((id) => ({ id, paused: { by: "you", finishing } })) });

test("several paused side quests: the bar says how many, and Resume names its own", () => {
  const members = { bo: who(idle), cy: who(idle) };
  let list = listOf({ ...HOUSES(), members, hallView: held(["s1", "s2"]) });
  assert.deepEqual([list.bar.word, list.bar.text, list.bar.action], ["Paused", "You paused The house and 1 more", { kind: "resume", by: "you", quest: "s1", name: "The house", many: true }]);
  assert.deepEqual(list.groups.map((g) => g.action?.quest ?? null), [null, "s2", null], "the other one has its own");
  list = listOf({ ...HOUSES(), members, hallView: held(["s1"]) });
  assert.deepEqual([list.bar.text, list.bar.action], ["You paused The house", { kind: "resume", by: "you", quest: "s1", name: "The house" }]);
  // Only its own agent still works, to finish: that is the pause, not work that goes on.
  list = listOf({ ...HOUSES(), members: { bo: who(), cy: who(idle) }, hallView: held(["s1"], ["bo"]) });
  assert.deepEqual([list.bar.kind, list.bar.text], ["pause", "Still finishing: @bo"]);
});

test("a side quest of one step says in its row that it is paused or stopped, or what it waits for", () => {
  const one = (over, words = TODO, more = {}) => listOf({ quests: [side("s1", "Oil it", over), side("s2", "Paint it", { after: ["s1"] })], tasks: [task(1, "s1", words), task(2, "s2", TODO)], ...more });
  assert.equal(row(one({}, TODO, { hallView: held(["s1"]) }), 1).why, "Paused. Not started");
  assert.equal(row(one({ stopped: { why: "no oil" } }, "done running:bo todo todo"), 1).why, "Stopped. no oil", "its agent still works");
  assert.equal(row(one({}), 2).why, "Waits for Oil it");
});

test("fix tries are counted up to the two there are", () => {
  const tries = (rounds) => row(listOf({ tasks: [task(1, "s1", "done running:bo todo todo", { rounds }), task(2, "s1", TODO)] }), 1).who;
  assert.deepEqual([tries(2), tries(3)], ["A check found faults. @bo fixes them, try 2 of 2", "@bo builds it"]);
});

test("a quest whose agents have all left has no bar of a quest at work", () => {
  const bar = (status) => { const selected = { swarmId: "q1", coordinatorTerminal: "c", plan: PLAN, members: { bo: who({ status }) }, posts: [], recordRead: true, record: { quests: [side("s1", "The house")], tasks: [task(1, "s1", TODO)] }, planSteps: [{ id: "1", title: "Part 1", workers: [] }] }; return questSummary(selected, assignBays(selected).workers, ["c"])?.bar; };
  assert.deepEqual([bar("working"), bar("killed")], [true, undefined]);
});

test("one side quest paused while others work: the bar stays on the work, and Resume is at its heading", () => {
  const members = { bo: who(idle), cy: who() };
  let list = listOf({ ...HOUSES(), members, hallView: held(["s1"]) });
  assert.deepEqual([list.bar.kind, list.bar.word, list.bar.text, list.bar.action ?? null], ["work", "Building", "The house paused. Step 3", null]);
  assert.deepEqual(list.groups.map((g) => [g.right, g.action ?? null]), [["Paused, 0 of 2", { kind: "resume", by: "you", quest: "s1", name: "The house" }], ["0 of 2", null], ["Not started", null]]);
  list = listOf({ ...HOUSES(), members, hallView: { ...held(["s1"]), paused: { by: "you", finishing: [] } } });
  assert.equal(list.groups[0].action, undefined, "the whole quest is paused: first that one");
});

test("a side quest that was finished once does not hold the next, unless it stopped", () => {
  const right = (over) => listOf({ quests: [side("s1", "The kitchen", over), side("s2", "The cellar", { after: ["s1"] })], tasks: [task(1, "s1", TODO), task(2, "s1", DONE), task(3, "s2", TODO), task(4, "s2", TODO)] }).groups[1].right;
  assert.deepEqual([right({}), right({ once: true, reopened: { why: "x" } }), right({ once: true, stopped: { why: "x" } })], ["Waits for The kitchen", "Not started", "Waits for The kitchen"]);
});

test("finished parts do not count while a check of the step failed", () => {
  const tasks = [task(1, "s1", DONE), task(2, "s1", DONE)], list = listOf({ tasks, members: { ti: who(idle, "tester") }, posts: [post(3, "ti", "review", "NOT VERIFIED abc1234 step 1")] });
  assert.deepEqual([list.done, row(list, 1).mark, row(list, 1).who, list.bar.kind], [1, "wait", "A check found faults", "rest"]);
});

test("an older quest that is over has no bar of its own, so the pill offers Complete quest", () => {
  const over = { swarmId: "q1", coordinatorTerminal: "c", plan: { title: "Old" }, planSteps: [{ id: "1", title: "One", workers: ["bo"] }], members: { bo: who(idle) }, posts: [post(2, "bo", "done")] };
  const pill = questSummary(over, assignBays(over).workers, ["c"]);
  assert.deepEqual([pill.planDone, pill.complete, pill.bar ?? null], [true, true, null]);
});

// ---- names ----

const FILE = "## Steps\n\n### Step 14: The panel: the head and the bar\n- owner: bo\n- done: it runs\n\n### Step 15: The panel: ask about a part\n- owner: cy\n\n```\n### Step 15: an example\n```\n\n### Step 16: The bell\n- owner: di\n";
const named = (titles) => rows(listOf({ titles, tasks: [["14", "The panel"], ["15", "The panel"], ["16", "The bell"]].map(([id, name]) => task(id, "s1", TODO, { name })) })).map((r) => r.name);

test("full names come from the plan file, also with Windows line ends and a byte-order mark", () => {
  const full = ["The panel: the head and the bar", "The panel: ask about a part", "The bell"];
  assert.deepEqual(named(stepTitles(FILE)), full);
  assert.deepEqual(named(stepTitles(`\uFEFF${FILE.replaceAll("\n", "\r\n")}`)), full);
  assert.deepEqual(named(undefined), ["The panel", "The panel", "The bell"]);
});

test("a plan file cut anywhere never gives a step a wrong name or number", () => {
  const full = { 14: "The panel: the head and the bar", 15: "The panel: ask about a part", 16: "The bell" }, short = { 14: "The panel", 15: "The panel", 16: "The bell" };
  for (let at = 0; at <= FILE.length; at++) {
    named(stepTitles(FILE.slice(0, at))).forEach((name, i) => { const id = String(14 + i); assert.ok(name === full[id] || name === short[id], `cut at ${at}: step ${id} is "${name}"`); });
  }
});

// ---- drawing helpers, size ----

test("since when, by the day", () => {
  const now = new Date(2026, 4, 12, 15, 0).getTime(), at = (...d) => sinceWords(new Date(2026, ...d).getTime(), now);
  assert.deepEqual([at(4, 12, 9, 5), at(4, 11, 23, 10), at(4, 9, 8, 0), sinceWords(null, now), sinceWords("x", now)], ["since 09:05", "since yesterday 23:10", "since 9 May 08:00", "", ""]);
});

test("a colour that is too weak on its row gives way to one that is not", () => {
  assert.ok(contrast("#74767b", "#2c3240") < 3);
  assert.equal(bestOf("#2c3240", 3, ["#74767b", "#a3a4a7"]), "#a3a4a7");
  assert.equal(bestOf("#2c3240", 3, ["#76a8ff", "#a3a4a7"]), "#76a8ff");
  assert.equal(bestOf("not a colour", 3, ["#111111", "#ffffff"]), "#111111");
});

test("60 steps: the rows are made fast, are plain data, and are the same at the next poll", () => {
  const quests = Array.from({ length: 5 }, (_, i) => side(`s${i}`, `Quest ${i}`)), tasks = Array.from({ length: 60 }, (_, i) => task(i + 1, `s${i % 5}`, i < 20 ? DONE : i < 24 ? "done running:bo todo todo" : TODO));
  const list = listOf({ quests, tasks });
  assert.deepEqual([list.done, list.total, rows(list).length], [20, 60, 60]);
  assert.deepEqual(JSON.parse(JSON.stringify(list)), list);
  assert.deepEqual(listOf({ quests, tasks }), list);
});

// ---- what no test noticed when it was broken ----

test("a paused side quest says Paused also when earlier fix work is finished, and while two paused ones only finish", () => {
  const two = [side("s1", "The house"), side("s2", "The garden")];
  const paused = (ids, finishing = []) => ({ sideQuests: ids.map((id) => ({ id, paused: { by: "you", finishing } })) });
  // Finished fix work is in the quest; nothing runs.
  let list = listOf({ quests: two, tasks: [task(1, "s1", "running:bo todo todo todo"), task(2, "s2", DONE)], members: { bo: who(idle), fix: who(idle) }, hallView: paused(["s1"]) });
  assert.deepEqual([list.bar.word, list.bar.action?.quest], ["Paused", "s1"], "fix work that is done is no work that goes on");
  // Two paused side quests, an agent of one still finishing: nothing goes on.
  list = listOf({ quests: two, tasks: [task(1, "s1", "running:bo todo todo todo"), task(2, "s2", "running:cy todo todo todo")], members: { bo: who(), cy: who(idle) }, hallView: paused(["s1", "s2"], ["bo"]) });
  assert.deepEqual([list.bar.word, list.bar.text], ["Paused", "Still finishing: @bo"]);
});

test("the heading of the other steps counts the done ones, and says Done only when all are", () => {
  const tasks = [task(1, "s1", TODO)];
  const plan = (...ids) => [...tasks.map((t) => ({ id: t.id, title: t.name, workers: [] })), ...ids.map(([id, w]) => ({ id, title: `Read ${id}`, workers: [w] }))];
  const members = { a: who(idle, "researcher"), b: who(idle, "researcher"), c: who(idle, "researcher") };
  const other = (...posts) => listOf({ tasks, planSteps: plan(["2", "a"], ["3", "b"], ["4", "c"]), members, owners: { 2: "a", 3: "b", 4: "c" }, posts }).groups.at(-1);
  let g = other(post(3, "a", "done"));
  assert.deepEqual([g.name, g.right, g.done, g.open], ["Other steps", "1 of 3", false, true]);
  g = other(post(3, "a", "done"), post(4, "b", "done"), post(5, "c", "done"));
  assert.deepEqual([g.right, g.done, g.open], ["Done", true, false]);
});

test("one broken part of the record and the list says it can't be read", () => {
  const good = () => [task(1, "s1", DONE), task(2, "s1", DONE)], quests = [side("s1", "The house")];
  const broken = {
    "a quest without a name": { quests: [...quests, { ...side("s2", "x"), name: undefined }], tasks: good() },
    "a quest without after": { quests: [...quests, { ...side("s2", "x"), after: undefined }], tasks: good() },
    "a quest without an id": { quests: [...quests, { ...side("s2", "x"), id: undefined }], tasks: good() },
    "no quests": { quests: [], tasks: good() },
    "no steps": { quests, tasks: [] },
    "no list of quests": { quests: null, tasks: good() },
    "a step without a name": { quests, tasks: [...good(), { ...task(3, "s1", TODO), name: "" }] },
    "a step of an unknown quest": { quests, tasks: [...good(), task(3, "s9", TODO)] },
    "a step without after": { quests, tasks: [...good(), { ...task(3, "s1", TODO), after: null }] },
    "a step without parts": { quests, tasks: [...good(), { ...task(3, "s1", TODO), lanes: {} }] },
    "a part in an unknown state": { quests, tasks: [...good(), { ...task(3, "s1", TODO), lanes: { builder: lane("done"), checker: lane("paused") } }] },
    "an unknown part": { quests, tasks: [...good(), { ...task(3, "s1", TODO), lanes: { builder: lane("done"), painter: lane("done") } }] },
  };
  for (const [what, record] of Object.entries(broken)) {
    const list = listOf({ record, planSteps: null });
    assert.deepEqual([list.is, list.total, list.done], ["bad", null, null], what);
  }
});

test("agents outside the steps that run are said so, in the bar and under the list", () => {
  const at = (members) => listOf({ tasks: [task(1, "s1", DONE), task(2, "s1", TODO)], members });
  let list = at({ fix: who(), more: who(idle) });
  assert.deepEqual([list.bar.word, list.bar.text, list.extra], ["Building", "Fix work: 1 running", "Fix work: 1 running"]);
  list = at({ fix: who(idle) });
  assert.deepEqual([list.bar.word, list.extra], ["Waiting", "Fix work done"]);
});

test("without side quests each step shows its own name and number", () => {
  const list = listOf({ plan: { sideQuests: undefined }, record: null, recordRead: undefined, planSteps: [{ id: "1", title: "Colours", workers: ["bo"] }, { id: "2", title: "The switch", workers: [] }], members: { bo: who(idle) }, owners: { 1: "bo", 2: "" } });
  assert.deepEqual(rows(list).map((r) => [r.no, r.name]), [["1", "Colours"], ["2", "The switch"]]);
});

test("each kind of question that holds work turns the bar red, another only waits", () => {
  const at = (more) => listOf({ tasks: [task(1, "s1", TODO), task(2, "s1", TODO)], posts: [decision(5, { kind: "ask", what: "May I?", why: "x", default: "no", ...more })] });
  for (const more of [{ reopens: { quest: "s9" } }, { adds: { name: "A sound" } }, { finish_line: "another one" }]) assert.equal(at(more).bar.word, "A question for you", Object.keys(more)[0]);
  const list = at({});
  assert.deepEqual([list.bar.word === "A question for you", list.calm], [false, "1 question can wait"]);
});

/** Step 1 of a quest without side quests, with these agents on it: [mark, who]. */
const stepOf = (members, ...posts) => { const r = row(listOf({ plan: { sideQuests: undefined }, record: null, recordRead: undefined, planSteps: [{ id: "1", title: "Colours", workers: Object.keys(members) }], members, owners: { 1: "bo" }, posts }), 1); return [r.mark, r.who]; };
const passes = post(4, "ti", "review", "VERIFIED abc1234 step 1");

test("a passed step is not done while another agent of it is at work", () => {
  assert.deepEqual(stepOf({ bo: who({ ...idle, rateLimit: { message: "limit" } }), cy: who(), ti: who(idle, "tester") }, passes), ["now", "@cy builds it"]);
});

test("without a test result a step is handed in only when both its builders handed in; a pass makes it done, also when one never did", () => {
  const both = { bo: who(idle), cy: who(idle), ti: who(idle, "tester") }, built = (seq, from) => post(seq, from, "done", "It is in.");
  assert.deepEqual(stepOf(both, built(2, "bo")), ["rest", "@cy has it, and rests right now"], "@cy has not handed in");
  assert.deepEqual(stepOf(both, built(2, "bo"), built(3, "cy")), ["wait", "Handed in, not tested"], "both have");
  assert.deepEqual(stepOf(both, built(2, "bo"), passes), ["done", ""], "the tester decides");
});

// ---- fix round 5: nobody works only when nobody does ----

/** An older quest (no rules) with three steps: the first handed in, the second passed, the third not begun. */
const olderQuest = (first = {}, second = {}, { posts = [], members = {}, ...over } = {}) => listOf({
  plan: { sideQuests: undefined, rules: undefined, ...over.plan }, record: null, recordRead: undefined, owners: { 1: "bo", 2: "cy", 3: "" },
  planSteps: [{ id: "1", title: "Colours", workers: ["bo", "ti", ...Object.keys(members)] }, { id: "2", title: "The switch", workers: ["cy", "jo"] }, { id: "3", title: "The sound", workers: [] }],
  members: { bo: who(first.bo ?? idle), ti: who(first.ti ?? idle, "tester"), cy: who(second.cy ?? idle), jo: who(second.jo ?? idle, "tester"), ...members },
  posts: [post(2, "bo", "done", "It is in."), post(3, "cy", "done", "It is in."), post(4, "jo", "review", "VERIFIED abc1234 step 2"), post(5, "jo", "done", "Read."), post(6, "ti", "done", "Read."), ...posts], ...over, ...(over.plan ? { plan: { sideQuests: undefined, rules: undefined, ...over.plan } } : {}) });
const lineOf = (list) => [list.bar.kind, list.bar.word, list.bar.text, list.head, list.done];
const signOf = (list, no) => { const r = row(list, no); return [r.mark, r.who]; };
const NOBODY = ["rest", "Waiting", "Nobody works right now", "Nobody works right now", 1], ONE = ["work", "Building", "Step 1", "Now: step 1", 1];

test("handed-in work that nobody tested is at work while an agent of it works, also one that said done; the count stays", () => {
  assert.deepEqual([signOf(olderQuest(), 1), lineOf(olderQuest())], [["wait", "Handed in, not tested"], NOBODY]);
  const tested = olderQuest({ ti: {} });
  assert.deepEqual([signOf(tested, 1), lineOf(tested)], [["now", "@ti tests it"], ONE]);
  assert.deepEqual([signOf(olderQuest({ bo: {} }), 1), lineOf(olderQuest({ bo: {} }))], [["now", "@bo builds it"], ONE], "its builder");
  const extra = (name, role) => olderQuest({}, {}, { members: { [name]: who({}, role) }, posts: [post(7, name, "done", "Read.")] });
  assert.deepEqual([signOf(extra("di", "worker"), 1), lineOf(extra("di", "worker"))], [["now", "@di builds it"], ONE], "a second builder");
  for (const role of ["challenger", "researcher"]) assert.deepEqual([signOf(extra("al", role), 1), lineOf(extra("al", role))], [["now", "@al works on it"], ONE], role);
  const failed = olderQuest({ ti: { live: { state: "live", status: "error" } } });
  assert.deepEqual([signOf(failed, 1), lineOf(failed)], [["off", "@ti stopped on an error"], NOBODY], "its run ended: nobody works");
  const stuck = olderQuest({}, {}, { members: { al: who(idle, "tester") }, posts: [post(7, "al", "blocked", "No phone.")] });
  assert.deepEqual([signOf(stuck, 1), lineOf(stuck)], [["wait", "Handed in, not tested"], NOBODY], "a tester that is stuck does not work");
  assert.equal(olderQuest({ ti: { dialog: { title: "Go?" } } }).bar.word, "ti asks you");
  assert.equal(olderQuest({ ti: {} }, {}, { hallView: { paused: { by: "you", finishing: [] } } }).bar.word, "Paused");
});

test("a verifier in a folder of its own tests, and is said so", () => {
  const ve = who({ workspace: "inherit" }, "verifier");
  assert.deepEqual(signOf(olderQuest({}, {}, { members: { ve }, posts: [post(7, "ve", "done", "Read.")] }), 1), ["now", "@ve tests it"]);
});

test("a passed step keeps its tick, and the bar names it only when no open step is at work", () => {
  const passed = olderQuest({}, { jo: {} }), both = olderQuest({ ti: {} }, { jo: {} });
  assert.deepEqual([signOf(passed, 2), lineOf(passed)], [["done", ""], ["work", "Building", "Step 2", "Now: step 2", 1]]);
  assert.deepEqual([signOf(both, 2), lineOf(both)], [["done", ""], ONE]);
  assert.deepEqual(lineOf(olderQuest()), NOBODY);
  assert.equal(olderQuest({}, { jo: {} }, { hallView: { paused: { by: "you", finishing: ["jo"] } } }).bar.word, "Paused");
  const stop = olderQuest({}, { jo: {} }, { posts: [decision(8, { kind: "stopped", step: "3", what: "x", why: "no sound" })] });
  assert.deepEqual([stop.bar.kind, stop.bar.text], ["stop", "Step 3 stopped"], "a stopped step comes first");
});

test("with side quests too: an agent whose part is done and that still works is somebody at work", () => {
  const at = (bo, ...tasks) => lineOf(listOf({ tasks, members: { bo: who(bo), cy: who(idle) } }));
  const handed = task(1, "s1", "done done:bo todo todo"), passed = task(2, "s1", "done done:bo done done"), later = task(3, "s1", TODO);
  for (const [t, l] of [[handed, "builder"], [passed, "builder"]]) t.lanes[l].agent = "bo";
  assert.deepEqual(at({}, handed, later), ["work", "Building", "Step 1", "Now: step 1", 0]);
  assert.deepEqual(at({}, passed, later), ["work", "Building", "Step 2", "Now: step 2", 1]);
  assert.deepEqual(at({}, handed, passed, later), ["work", "Building", "Step 1", "Now: step 1", 1]);
  assert.deepEqual(at(idle, handed, passed, later), NOBODY);
});

test("a coordinator whose brief names a step has no part in it: it puts no step at work, but what it asks shows", () => {
  const boss = (over) => who({ workspace: "worktree", ...over }, "coordinator"), steps = (...workers) => [{ id: "1", title: "Part 1", workers }, { id: "2", title: "Part 2", workers: [] }];
  // With side quests: step 1 passed, or it waits for a tester.
  for (const words of [DONE, "done done todo todo"]) {
    const at = (over) => listOf({ tasks: [task(1, "s1", words), task(2, "s1", TODO)], planSteps: steps("boss"), members: { boss: boss(over) } });
    assert.deepEqual(lineOf(at()), lineOf(at(idle)), words);
    assert.equal(at().bar.text, "Nobody works right now", words);
    assert.equal(at({ dialog: { title: "Go?" } }).bar.word, "boss asks you", words);
  }
  // Without a record of the step: not begun, handed in and passed.
  const plain = (over, ...posts) => listOf({ plan: { sideQuests: undefined, rules: undefined }, record: null, recordRead: undefined, planSteps: steps("bo", "ti", "boss"), owners: { 1: "bo", 2: "" }, members: { bo: who(idle), ti: who(idle, "tester"), boss: boss(over) }, posts });
  const built = post(2, "bo", "done", "It is in."), said = post(3, "boss", "done", "Merged.");
  for (const [posts, sign, done] of [[[], ["rest", "@bo has it, and rests right now"], 0], [[built, said], ["wait", "Handed in, not tested"], 0], [[built, passes, said], ["done", ""], 1]]) {
    const list = plain({}, ...posts);
    assert.deepEqual([signOf(list, 1), list.bar.text, list.done], [sign, "Nobody works right now", done], sign.join());
  }
  const asks = plain({ dialog: { title: "Go?" } }, built);
  assert.deepEqual([signOf(asks, 1), asks.bar.action?.name], [["ask", "@boss waits for your answer"], "boss"]);
  // Without a plan file a row is the agent's own.
  assert.deepEqual(rows(listOf({ plan: { sideQuests: undefined }, planSteps: undefined, record: null, members: { boss: boss() } })).map((r) => [r.name, r.mark]), [["@boss", "now"]]);
});

test("a stopped or a paused step is not named, also when an agent that finished its part there still works", () => {
  const quests = (over) => [side("s1", "The house", over), side("s2", "The garden")], later = task(2, "s2", "done running:cy todo todo");
  const first = (words, agent, over, more) => { const t = task(1, "s1", words); t.lanes.builder.agent = agent; return lineOf(listOf({ quests: quests(over), tasks: [t, later], members: { [agent]: who(), cy: who(idle), ...more?.members }, ...more?.top })); };
  assert.deepEqual(first("done done todo todo", "bo", { stopped: { why: "no phone" } }), ["stop", "Stopped", "The house stopped", "Nobody works right now", 0]);
  const paused = { members: { bo: who() }, top: { hallView: { sideQuests: [{ id: "s1", paused: { by: "you", finishing: [] } }] } } };
  assert.deepEqual(first("done done running:bo todo", "al", {}, paused), ["pause", "Paused", "You paused The house", "Nobody works right now", 0]);
});

// ---- quick fix 6: a step that passed before and was opened again by newer work ----

const WHY = " changed after it was finished", BECAUSE = (x) => `Passed before. Needs one more check, because ${x} changed its files`;
/** Step 1 of The house passed; step 3 of The garden, which builds on it, then changed src/Lamp.js. `more` changes the saved record. */
const openedAgain = ({ first = {}, house = {}, row: file = {}, files, cases = [], posts = [], members = {}, workers = [], lanes: words = "done:al done:bo todo todo", record: more = {}, planSteps, earlierDone } = {}) => {
  const tasks = [task(1, "s1", words, { begun: 20, owns: [{ repo: "/r", path: "src" }], ...first }), task(2, "s1", DONE, { begun: 5, owns: [{ repo: "/r", path: "docs" }] }), task(3, "s2", TODO, { begun: 15, owns: [] })];
  const record = { fold: true, quests: [side("s1", "The house", { once: true, turn: 21, reopened: { why: `src/Lamp.js${WHY}` }, ...house }), side("s2", "The garden", { after: ["s1"], turn: 16 })], tasks, cases,
    files: files ?? [{ repo: "/r", path: "src/Lamp.js", quests: ["s1", "s2"], tasks: ["1", "3"], by: [], commits: [], ...file }], ...more };
  return listOf({ record, members: { al: who(idle, "researcher"), bo: who(idle), ti: who(idle, "tester"), ...members }, posts: [passedAt(4), ...posts], earlierDone,
    planSteps: planSteps === undefined ? tasks.map((t) => ({ id: t.id, title: t.name, workers: t.id === "1" ? ["al", "bo", "ti", ...workers] : [] })) : planSteps });
};
/** A result about step 1, after its builder began. */
const result = (seq, text, from = "ti") => post(seq, from, "review", `${text} abc1234 step 1`, { ts: AT + seq }), passedAt = (seq) => result(seq, "VERIFIED");
const saidOf = (list) => { const r = row(list, 1); return [r.mark, r.who, Boolean(r.again), r.lanes?.map((l) => l.is).join(" ") ?? null, list.done, list.again ?? 0]; };
const BEFORE = (x) => ["wait", BECAUSE(x), true, null, 1, 1], TODAY = ["wait", "Built, waits for a tester", false, "done done todo todo", 1, 0];

test("a step that passed and whose files newer work changed says so, and is counted apart", () => {
  assert.deepEqual(saidOf(openedAgain()), BEFORE("step 3"));
  assert.deepEqual(saidOf(openedAgain({ first: { lanes: lanes("done:bo todo", ["builder", "checker"]) } })), BEFORE("step 3"), "a step with two parts");
});

test("the row names a step only when exactly one changed the file and builds on this side quest", () => {
  const newer = BEFORE("newer work"), same = { repo: "/r", path: "src/Lamp.js", quests: [], tasks: ["3"] };
  assert.deepEqual(saidOf(openedAgain({ row: { tasks: ["1"] } })), newer, "nobody else is saved");
  assert.deepEqual(saidOf(openedAgain({ row: { tasks: ["3", "9"] } })), newer, "two did");
  assert.deepEqual(saidOf(openedAgain({ row: { tasks: ["9"] } })), newer, "a step the record does not have");
  assert.deepEqual(saidOf(openedAgain({ files: [same, { ...same, repo: "/other" }], first: { owns: [{ repo: "/r", path: "src" }, { repo: "/other", path: "" }] } })), newer, "two files with that path, both its own");
  const record = (after) => ({ quests: [side("s1", "The house", { once: true, turn: 21, reopened: { why: `src/Lamp.js${WHY}` } }), side("s2", "The garden", { after, turn: 16 })] });
  assert.deepEqual(saidOf(openedAgain({ record: record([]) })), newer, "it does not build on it");
});

test("opened again for another reason, or not surely by a change of its files: today's words", () => {
  for (const why of ["the case \"it lights\" failed", "step 1 (Part 1) turned out to be high", "the person added a sound", "look at it once more", "src/Lamp.js is too dark", "src/Lamp.js"]) assert.deepEqual(saidOf(openedAgain({ house: { reopened: { why } } })), TODAY, why);
  assert.deepEqual(saidOf(openedAgain({ house: { turn: 30 } })), TODAY, "another step was opened");
  assert.deepEqual(saidOf(openedAgain({ house: { once: false } })), TODAY, "it was never finished");
  assert.deepEqual(saidOf(openedAgain({ first: { owns: [{ repo: "/r", path: "lib" }] }, row: { tasks: ["3"] } })), TODAY, "the file is not this step's");
  assert.deepEqual(saidOf(openedAgain({ first: { owns: [{ repo: "/r", path: "sr" }] }, row: { tasks: ["3"] } })), TODAY, "a folder that only begins the same");
  assert.deepEqual(saidOf(openedAgain({ first: { owns: [] }, row: { tasks: ["1", "3"] } })), BEFORE("step 3"), "it changed the file itself");
  assert.deepEqual(saidOf(openedAgain({ record: { fold: false }, first: { owns: [{ repo: "/r", path: "src/lamp.js" }] }, row: { tasks: ["3"] } })), TODAY, "upper and lower case differ here");
  assert.deepEqual(saidOf(openedAgain({ record: { fold: true }, first: { owns: [{ repo: "/r", path: "src/lamp.js" }] }, row: { tasks: ["3"] } })), BEFORE("step 3"), "and here they do not");
});

test("a found fault is never hidden behind Passed before", () => {
  const fixed = { lanes: { ...lanes("done:al done:bo todo todo"), builder: lane("done", "bo", { at: AT + 50 }) } };
  const no = result(9, "NOT VERIFIED");
  assert.equal(saidOf(openedAgain({ posts: [no], lanes: "done:al todo todo todo" }))[2], false, "sent back, nobody has it yet");
  assert.deepEqual(saidOf(openedAgain({ posts: [no], first: fixed })), TODAY, "found and fixed, waits for its check");
  assert.deepEqual(saidOf(openedAgain({ first: fixed })), TODAY, "also when the post that found it is gone");
  assert.deepEqual(saidOf(openedAgain({ posts: [result(9, "INCONCLUSIVE")] })), TODAY, "the check could not be done");
  const ve = who({ ...idle, workspace: "worktree" }, "verifier");
  assert.deepEqual(saidOf(openedAgain({ posts: [result(9, "NOT VERIFIED", "ve")], members: { ve } })), TODAY, "found by a verifier in a folder of its own, outside the step");
  assert.deepEqual(saidOf(openedAgain({ posts: [result(9, "NOT VERIFIED", "ve")], members: { ve }, workers: ["ve"] })), TODAY, "and in the step");
  assert.deepEqual(saidOf(openedAgain({ posts: [post(9, "ve", "review", "NOT VERIFIED abc1234 whole quest", { ts: AT + 9 })], members: { ve } })), TODAY, "about the whole quest");
  assert.deepEqual(saidOf(openedAgain({ posts: [no, passedAt(10)] })), BEFORE("step 3"), "and passed after that");
  assert.deepEqual(saidOf(openedAgain({ members: { ve }, earlierDone: [{ from: "ve", kind: "review", text: "NOT VERIFIED abc1234 step 1" }] })), BEFORE("step 3"), "an old one without a number: the builder did not begin again");
  assert.deepEqual(saidOf(openedAgain({ members: { ve }, first: fixed, earlierDone: [{ from: "ve", kind: "review", text: "NOT VERIFIED abc1234 step 1" }] })), TODAY, "and there it did");
  assert.deepEqual(saidOf(openedAgain({ cases: [{ id: "s1.1", quest: "s1", result: "fail", old: false }] })), TODAY, "a case of its side quest failed");
  assert.deepEqual(saidOf(openedAgain({ cases: [{ id: "s1.1", quest: "s1", result: "fail", old: true }, { id: "s2.1", quest: "s2", result: "fail", old: false }] })), BEFORE("step 3"), "one that counts no more, and another one's");
});

test("with somebody at the check, or one part of it done, the parts are back", () => {
  assert.deepEqual(saidOf(openedAgain({ lanes: "done:al done:bo running:ti todo", members: { ti: who({}, "tester") } })), ["now", "@ti tests it", false, "done done now todo", 1, 0]);
  assert.deepEqual(saidOf(openedAgain({ lanes: "done:al done:bo done:ti todo" })), ["wait", "Tested, waits for the final check", false, "done done done todo", 1, 0]);
  const left = lanes("done:al done:bo todo todo");
  left.checker.lost = "ti";
  assert.equal(saidOf(openedAgain({ first: { lanes: left } }))[1], "@ti left it, nobody has it now");
  const later = lanes("done:al done:bo todo todo");
  later.prover.lost = "ti";
  assert.deepEqual(saidOf(openedAgain({ first: { lanes: later } })), TODAY, "somebody left the final check");
  assert.equal(saidOf(openedAgain({ lanes: "done:al done:bo done todo" }))[2], false, "a check that is done and names nobody");
  const passed = openedAgain({ lanes: "done:al done:bo done:ti done:ti" });
  assert.deepEqual(saidOf(passed), ["done", "", false, null, 2, 0], "checked again and passed");
});

test("a step that never passed, or whose result is not known, keeps today's words; so does an old or damaged record", () => {
  const at = (over) => saidOf(openedAgain(over));
  const never = listOf({ record: { fold: true, quests: [side("s1", "The house", { once: true, turn: 21, reopened: { why: `src/Lamp.js${WHY}` } })], cases: [], tasks: [task(1, "s1", "done:al done:bo todo todo", { begun: 20, owns: [{ repo: "/r", path: "src" }] })], files: [{ repo: "/r", path: "src/Lamp.js", quests: ["s1"], tasks: ["1"] }] }, planSteps: [{ id: "1", title: "Part 1", workers: ["bo", "ti"] }], members: { bo: who(idle), ti: who(idle, "tester") }, posts: [] });
  assert.deepEqual(saidOf(never), ["wait", "Built, waits for a tester", false, "done done todo todo", 0, 0]);
  assert.deepEqual(at({ planSteps: null }), TODAY, "the plan file cannot be read");
  assert.deepEqual(at({ first: { begun: undefined } }), TODAY);
  assert.deepEqual(at({ house: { turn: undefined, reopened: {} } }), TODAY);
  assert.deepEqual(at({ house: { reopened: { why: 7 } } }), TODAY);
  assert.deepEqual(at({ first: { owns: undefined }, row: { tasks: undefined } }), TODAY);
  assert.deepEqual(at({ first: { owns: [null, { path: 3 }] }, row: { tasks: null } }), TODAY);
  for (const files of [[], [null], "x", {}, [{ path: 3 }]]) assert.deepEqual(at({ files }), TODAY, JSON.stringify(files));
  assert.deepEqual(at({ record: { files: undefined, cases: undefined } }), TODAY);
  assert.deepEqual(at({ record: { cases: "x" } }), TODAY, "the cases cannot be read");
  assert.deepEqual(at({ first: { lanes: { ...lanes("done:al done:bo todo todo"), builder: lane("done", "bo", { at: null }) } } }), TODAY, "no time is saved");
});

test("a side quest with one step says it once", () => {
  const alone = (why) => row(listOf({ record: { fold: true, cases: [], quests: [side("s1", "Oil it", { once: true, turn: 21, reopened: { why } }), side("s2", "The garden", { after: ["s1"] })],
    tasks: [task(1, "s1", "done:al done:bo todo todo", { name: "Oil it", begun: 20, owns: [{ repo: "/r", path: "src" }] }), task(3, "s2", TODO), task(4, "s2", TODO)], files: [{ repo: "/r", path: "src/Lamp.js", quests: ["s1"], tasks: ["3"] }] },
  planSteps: [{ id: "1", title: "Oil it", workers: ["bo", "ti"] }], members: { bo: who(idle), ti: who(idle, "tester") }, posts: [passedAt(4)] }), 1);
  assert.deepEqual([alone(`src/Lamp.js${WHY}`).who, alone(`src/Lamp.js${WHY}`).why], [BECAUSE("step 3"), ""]);
  assert.deepEqual([alone("once more").who, alone("once more").why], ["Built, waits for a tester", "Opened again"]);
});

test("with nothing to check again the list has no such field", () => {
  assert.equal("again" in listOf({ tasks: [task(1, "s1", DONE), task(2, "s1", TODO)] }), false);
});

test("the step that needs a stopped one still says it waits for it", () => {
  const list = listOf({ tasks: [task(1, "s1", DONE), task(2, "s1", TODO, { after: ["1"] })], posts: [decision(3, { kind: "stopped", step: "1", why: "The time was not measured." })] });
  assert.deepEqual([row(list, 1).mark, list.done, row(list, 2).why], ["stop", 0, "Waits for step 1"]);
});

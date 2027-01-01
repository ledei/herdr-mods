// Quest pill: states 1-4, step toggle, complete success/refusal, no timer left after close().
import test from "node:test";
import assert from "node:assert/strict";
import module from "node:module";
import { questSummary, assignBays } from "../../swarm/mod/view-state.js";

function makeEl(kind) {
  const node = { kind, id: null, children: [], handlers: {}, calls: [] };
  const proxy = new Proxy(node, {
    get(t, prop) {
      if (prop === "__node") return t;
      if (prop === "id") return (v) => { t.id = v; return proxy; };
      if (prop === "child") return (c) => { t.children.push(c); return proxy; };
      if (prop === "children") return (a) => { t.children.push(...a); return proxy; };
      if (prop === "on_hover") return (fn) => { t.handlers.hover = fn; return proxy; };
      if (prop === "on_click") return (fn) => { t.handlers.click = fn; return proxy; };
      if (prop === "when") return (c, fn) => (c ? fn(proxy) : proxy);
      return (...args) => { t.calls.push([prop, ...args]); return proxy; };
    },
  });
  return proxy;
}
const walk = (el, fn) => { if (!el?.__node) return; fn(el.__node); el.__node.children.forEach((c) => walk(c, fn)); };
const textOf = (el) => { const out = []; walk(el, (n) => n.children.forEach((c) => typeof c === "string" && out.push(c))); return out.join(" | "); };
const byId = (el, id) => { let hit = null; walk(el, (n) => { if (n.id === id) hit = n; }); return hit; };

const kit = `export class View {} export const div = () => globalThis.__mk("div"); export const svg = () => globalThis.__mk("svg");`;
const base = `export const h_flex = () => globalThis.__mk("h_flex"); export const v_flex = () => globalThis.__mk("v_flex");
  export const Button = { new: (id) => globalThis.__mk("button").id(id) }; export const Scrollbar = { vertical: () => globalThis.__mk("scrollbar") };`;
const herdr = `
  export const appHome = () => "/h";
  export const focused = () => ({ tab: "tb1" });
  export const agents = () => globalThis.__agents ?? [{ address: "t1", tab: "tb1" }];
  export const terminals = () => globalThis.__terminals ?? [{ address: "t1", cwd: "/repo" }];
  export const settings = () => ({ zoom: globalThis.__zoom ?? 1 });
  export const layout = () => globalThis.__layout ?? null;
  export const run = (...a) => { globalThis.__opened.push(a); };
  export const openOverlay = (o) => { globalThis.__opened.push(o); return "o1"; };
  export const closeOverlay = (id) => { globalThis.__opened.push(["close", id]); };
  export const shared = (k) => globalThis.__shared[k];
  export const setShared = (k, v) => { globalThis.__shared[k] = v; };
  export const notify = (n) => { globalThis.__notify.push(n); };
  export const theme = () => new Proxy({}, { get: (_, k) => "#" + String(k) });
  export const exec = async (c, a, o) => { globalThis.__exec.push([c, a, o]); return globalThis.__reply; };
`;

const KEY = "t1|/repo";
const step = (id, status) => ({ id, title: `Step ${id}`, owner: "w" + id, status });
const quest = (statuses) => ({
  swarmId: "q1", title: "Auth refactor",
  steps: statuses.map((s, i) => step(i + 1, s)),
  doneCount: statuses.filter((s) => s === "done").length, totalCount: statuses.length,
  planDone: statuses.every((s) => s === "done"),
  reviewPending: false,
  complete: statuses.every((s) => s === "done"),
});

async function setup() {
  globalThis.__mk = makeEl;
  globalThis.__exec = [];
  globalThis.__notify = [];
  globalThis.__shared = {};
  globalThis.__opened = [];
  globalThis.__terminals = null;
  const hooks = module.registerHooks({
    resolve(s, c, next) { return ["gpui-kit", "gpui-base", "herdr"].includes(s) ? { url: `test-mock:${s}`, shortCircuit: true } : next(s, c); },
    load(u, c, next) {
      const src = { "test-mock:gpui-kit": kit, "test-mock:gpui-base": base, "test-mock:herdr": herdr }[u];
      return src ? { format: "module", source: src, shortCircuit: true } : next(u, c);
    },
  });
  const { default: QuestPill } = await import(`../mod/main.js?t=${Date.now()}${Math.random()}`);
  const timers = { after: [], cancelled: 0, every: 0 };
  let notifies = 0;
  const cx = {
    notify: () => { notifies += 1; },
    spawn: (fn) => fn(cx),
    timer: {
      after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; timers.cancelled += 1; } }; timers.after.push(h); return h; },
      every: () => { timers.every += 1; return { cancel() {} }; },
    },
  };
  const view = new QuestPill();
  view.init({}, cx);
  return { view, cx, timers, hooks };
}
const flush = () => new Promise((r) => setImmediate(r));
const click = (view, cx, id, event = { click_count: 1 }) => byId(view.render(cx), id).handlers.click(event, cx);
/** Complete quest, and yes to its question. */
const press = async (view, cx) => { click(view, cx, "qp-complete"); click(view, cx, "qp-complete-yes"); await flush(); };

test("state 4: no quest for this chat renders nothing", async () => {
  const { view, hooks } = await setup();
  try {
    assert.equal(textOf(view.render()), "");
    globalThis.__shared["swarm.quest"] = { "other|/x": quest(["done"]) };
    assert.equal(textOf(view.render()), "");
  } finally { hooks.deregister(); }
});

test("state 1: ongoing shows title, segments, count; tap toggles the steps list", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done", "working", "pending", "pending"]) };
    let el = view.render(cx);
    assert.match(textOf(el), /Ongoing quest \| Auth refactor \| 1\/4/);
    const segs = [0, 1, 2, 3].map((i) => byId(el, `qp-seg-${i}`));
    assert.ok(segs.every(Boolean));
    assert.equal(segs[0].calls.find((c) => c[0] === "bg")[1], "#done");
    assert.equal(segs[1].calls.find((c) => c[0] === "bg")[1], "#raised");
    assert.ok(byId(el, "qp-dot").calls.some((c) => c[0] === "loop" && c[1] === "opacity"), "dot pulses natively");
    assert.equal(byId(el, "qp-steps"), null);
    byId(el, "quest-pill").handlers.click({}, cx);
    el = view.render(cx);
    assert.ok(byId(el, "qp-steps"));
    assert.match(textOf(byId(el, "qp-steps") && { __node: byId(el, "qp-steps") }), /Step 1 \| @w1 \| Done/);
    byId(el, "quest-pill").handlers.click({}, cx);
    assert.equal(byId(view.render(cx), "qp-steps"), null);
  } finally { hooks.deregister(); }
});

test("state 2 and 3: plan complete, Complete quest runs the kill, completed holds 4 s then hides", async () => {
  const { view, cx, timers, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done", "done"]) };
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { removed: true } }), stderr: "" };
    const el = view.render(cx);
    assert.match(textOf(el), /Plan complete \| 2\/2 steps · Auth refactor \| Complete quest/);
    await press(view, cx);
    assert.deepEqual(globalThis.__exec[0], ["/h/bin/herdr-swarm", ["call", "swarm_kill", JSON.stringify({ swarm_id: "q1", name: "all" })], { timeout: 30000 }]);
    assert.match(textOf(view.render(cx)), /Quest completed \| Auth refactor removed/);
    const [ask, hold] = timers.after;
    assert.equal(timers.after.length, 2);
    assert.equal(ask.cancelled, true, "the question's timer went with the answer");
    assert.equal(hold.ms, 4000);
    // while the hold runs, the stale entry is ignored; the publisher drops it, then the pill hides
    delete globalThis.__shared["swarm.quest"][KEY];
    hold.fn(cx);
    assert.equal(textOf(view.render(cx)), "", "pill hides after the hold");
    // item 4: a new quest reusing the id shows
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["working"]) };
    assert.match(textOf(view.render(cx)), /Ongoing quest/);
  } finally { hooks.deregister(); }
});

test("refused kill keeps the pill and shows the first error line; exec failure too", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = { code: 1, stdout: JSON.stringify({ ok: false, error: "unmerged work in w1\nsecond line" }), stderr: "" };
    await press(view, cx);
    let el = view.render(cx);
    assert.match(textOf(el), /Plan complete/);
    assert.equal(textOf({ __node: byId(el, "qp-error") }), "unmerged work in w1");
    globalThis.__reply = Promise.reject(new Error("spawn failed"));
    globalThis.__reply.catch(() => {});
    // exec itself rejects
    view.busy = false;
    await press(view, cx);
    el = view.render(cx);
    assert.match(textOf(el), /Plan complete/);
    assert.ok(byId(el, "qp-error"));
  } finally { hooks.deregister(); }
});

test("close() cancels the hide timer and no timer.every is ever armed", async () => {
  const { view, cx, timers, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { removed: true } }), stderr: "" };
    await press(view, cx);
    assert.equal(timers.after[1].cancelled, false);
    await view.close();
    assert.equal(timers.after[1].cancelled, true);
    assert.equal(timers.every, 0);
  } finally { hooks.deregister(); }
});

const fail = (extra) => ({ code: 0, stdout: JSON.stringify({ ok: true, data: { swarmId: "q1", ...extra } }), stderr: "" });

test("item 1: a reply with failed[] shows failed[0].error and disables Complete quest", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = fail({ failed: [{ name: "w1", error: "could not save artifacts; worktree kept at /x\nmore" }] });
    await press(view, cx);
    const el = view.render(cx);
    assert.equal(textOf({ __node: byId(el, "qp-error") }), "could not save artifacts; worktree kept at /x");
    assert.equal(byId(el, "qp-complete").handlers.click, undefined, "button is off");
    const n = globalThis.__exec.length;
    view.complete(quest(["done"]), cx);
    await flush();
    assert.equal(globalThis.__exec.length, n, "a blocked quest never runs the kill again");
  } finally { hooks.deregister(); }
});

test("item 1: kept[] without failed[] shows the fallback text and disables the button", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = fail({ removed: false, kept: ["/wt/w1"] });
    await press(view, cx);
    const el = view.render(cx);
    assert.equal(textOf({ __node: byId(el, "qp-error") }), "Quest data was not removed");
    assert.equal(byId(el, "qp-complete").handlers.click, undefined);
  } finally { hooks.deregister(); }
});

test("item 2: all steps shown done but one via review stays Ongoing with n/n and the waiting text", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["done", "done"]), planDone: false, complete: false, reviewPending: true } };
    const el = view.render(cx);
    assert.match(textOf(el), /Ongoing quest .* 2\/2 \| Waiting for reviewer/);
    assert.equal(byId(el, "qp-complete"), null);
  } finally { hooks.deregister(); }
});

test("item 3: a non-coordinator chat sees Plan complete without the button", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["done"]), complete: false } };
    const el = view.render(cx);
    assert.match(textOf(el), /Plan complete \| 1\/1 steps/);
    assert.equal(byId(el, "qp-complete"), null);
  } finally { hooks.deregister(); }
});

test("item 5: error and open list are per quest, not per chat", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = { code: 1, stdout: JSON.stringify({ ok: false, error: "refused" }), stderr: "" };
    await press(view, cx);
    assert.ok(byId(view.render(cx), "qp-error"));
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["working", "pending"]), swarmId: "q2" } };
    let el = view.render(cx);
    assert.equal(byId(el, "qp-error"), null, "another quest shows no error");
    byId(el, "quest-pill").handlers.click({}, cx);
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["working", "pending"]), swarmId: "q3" } };
    assert.equal(byId(view.render(cx), "qp-steps"), null, "another quest's list is closed");
  } finally { hooks.deregister(); }
});

test("item 7: title and error are truncated and capped at 480 px", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["working"]), title: "x".repeat(300) } };
    const el = view.render(cx);
    assert.equal(byId(el, "quest-pill").calls.find((c) => c[0] === "max_w")[1], 480);
    let trunc = 0;
    walk(el, (n) => { if (n.calls.some((c) => c[0] === "truncate")) trunc += 1; });
    assert.ok(trunc >= 1);
  } finally { hooks.deregister(); }
});

test("item 8: Quest completed shows only in the chat that completed it; dot pulses only while a step works; header row and colours", async () => {
  const { view, cx, timers, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { removed: true } }), stderr: "" };
    await press(view, cx);
    view.done.key = "other|/x";
    view.hiddenSwarm = null;
    assert.doesNotMatch(textOf(view.render(cx)), /Quest completed/);
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done", "pending"]) };
    let el = view.render(cx);
    assert.ok(!byId(el, "qp-dot").calls.some((c) => c[0] === "loop"), "no pulse without a working step");
    assert.equal(byId(el, "qp-dot").calls.find((c) => c[0] === "bg")[1], "#focus");
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done", "working"]) };
    el = view.render(cx);
    assert.ok(byId(el, "qp-dot").calls.some((c) => c[0] === "loop"));
    byId(el, "quest-pill").handlers.click({}, cx);
    el = view.render(cx);
    assert.match(textOf({ __node: byId(el, "qp-steps-head") }), /Auth refactor \| 1 of 2 done/);
    const row = byId(el, "qp-step-0");
    const colours = []; walk({ __node: row }, (n) => n.calls.filter((c) => c[0] === "text_color").forEach((c) => colours.push(c[1])));
    assert.deepEqual(colours, ["#solid_foreground", "#muted", "#dim", "#done"], "check on the filled dot, done title muted, owner dim");
    assert.ok(timers.after.length >= 1);
  } finally { hooks.deregister(); }
});

/** A quest before the building or after it, as the Quest panel sends it. `more` goes on the snapshot. */
const STAGE = (stage, more = {}, chat = ["t1"]) => {
  const { plan, members = {}, ...rest } = more;
  const selected = { swarmId: "q1", coordinatorTerminal: "t1", plan: { title: "Auth refactor", stage, rules: 1, ...plan }, posts: [], members, ...rest };
  return JSON.parse(JSON.stringify(questSummary(selected, assignBays(selected).workers, chat)));
};
const crew = (status, over = {}) => ({ role: "scout", provider: "claude", workspace: "reviewer", status, briefSeq: 1, terminal: "t9", chatId: "chat9", live: { state: "live", status }, ...over });
const says = (seq, from, kind = "done", text = "I read it.") => ({ seq, ts: seq, from, to: ["coordinator"], kind, text });
const PLAN_WAITS = { plan: { council: { state: "awaiting_approval", planSha: "ab12" } } };

test("the bar approves no plan: it says that one is ready, and Read plan opens it in the Quest panel beside this chat", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const old = { ...quest([]), awaitingApproval: true, canApprove: true, complete: false, planSha: "ab12" }; // what an older Quest panel left behind
    for (const q of [STAGE("council", PLAN_WAITS), old]) {
      globalThis.__exec = [];
      delete globalThis.__shared["swarm.focus"];
      const el = show(view, cx, q);
      assert.match(textOf(el), /^Plan ready \| Auth refactor \| Read plan/);
      assert.equal(byId(el, "qp-approve"), null);
      assert.equal(view.approve, undefined, "no way in at all");
      assert.ok(byId(el, "qp-dot").calls.some((c) => c[0] === "bg" && c[1] === "#blocked"), "red: it waits for you");
      globalThis.__reply = { code: 0, stdout: "{}", stderr: "" };
      const before = Date.now();
      byId(el, "qp-act").handlers.click({}, cx);
      await flush();
      assert.deepEqual(globalThis.__exec, [["/h/bin/herdr-panel", ["open", "quest", "--terminal", "t1"], { timeout: 8000 }]]);
      const { at, ...focus } = globalThis.__shared["swarm.focus"];
      assert.deepEqual(focus, { swarmId: "q1", terminal: "t1", view: "plan" });
      assert.ok(at >= before);
    }
    globalThis.__reply = { code: 1, stdout: JSON.stringify({ ok: false, error: "No panel here\nmore" }), stderr: "" };
    byId(view.render(cx), "qp-act").handlers.click({}, cx);
    await flush();
    assert.equal(textOf({ __node: byId(view.render(cx), "qp-error") }), "No panel here");
    // another agent's chat sees the state but never the button
    for (const q of [STAGE("council", PLAN_WAITS, ["t9"]), { ...old, canApprove: false }]) {
      const el = show(view, cx, q);
      assert.match(textOf(el), /^Plan ready \| Auth refactor/);
      assert.equal(byId(el, "qp-act"), null);
    }
  } finally { hooks.deregister(); }
});

test("Read plan opens this chat's quest, not another one that is known", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__reply = { code: 0, stdout: "{}", stderr: "" };
    const el = show(view, cx, STAGE("council", PLAN_WAITS));
    globalThis.__shared["swarm.quest"] = { "t9|/elsewhere": { ...quest([]), swarmId: "q9" }, ...globalThis.__shared["swarm.quest"] };
    byId(el, "qp-act").handlers.click({}, cx);
    await flush();
    assert.equal(globalThis.__shared["swarm.focus"].swarmId, "q1");
  } finally { hooks.deregister(); }
});

test("the bar says which stage the quest is in, from the first agent to the report", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const three = { a: crew("idle"), b: crew("working"), c: crew("working") }, said = (stage, more) => textOf(show(view, cx, STAGE(stage, more))).replace(/ \| $/, "");
    assert.equal(said("summons"), "Research | Auth refactor", "nobody is there yet");
    assert.equal(said("archive", { members: { a: crew("working") } }), "Research | 1 agent reads the code");
    assert.equal(said("archive", { members: { a: crew("idle") }, posts: [says(1, "a")] }), "Research | 1 of 1 agent is done");
    assert.equal(said("archive", { members: three }), "Research | 3 agents read the code");
    assert.equal(said("archive", { members: three, posts: [says(1, "a")] }), "Research | 1 of 3 agents is done");
    assert.equal(said("archive", { members: { ...three, b: crew("idle") }, posts: [says(1, "a"), says(2, "b")] }), "Research | 2 of 3 agents are done");
    const planNow = (asked, read) => ({ planNow: { version: { n: 1, asks: 1, asked, read }, designReady: null } });
    assert.equal(said("council", planNow(["a", "b", "c", "d", "e"], ["a", "b", "c", "d"])), "Council | 4 of 5 have read the plan");
    assert.equal(said("council", planNow([], [])), "Council | Auth refactor", "nobody was asked: never 0 of 0");
    assert.equal(said("council", { planNow: { version: null, designReady: null } }), "Council | Auth refactor");
    assert.equal(said("council"), "Council | Auth refactor");
    assert.equal(said("council", { planNow: { version: null, designReady: { title: "The settings page", question: 7 } } }), "Design ready | The settings page | Look at design");
    const idle = { live: { state: "live", status: "idle" } };
    assert.equal(textOf(show(view, cx, LIST({ plan: { stage: "keep" }, bo: idle, posts: [says(9, "coordinator", "report")] }))), "Ready for review | 1 of 4 done | Read report | Complete quest");
  } finally { hooks.deregister(); }
});

test("while the agents read, four marks in the bar say which stage it is; none when something waits for you or the chat is narrow", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const marks = (q) => { const out = [], el = show(view, cx, q); for (let i = 0; i < 9; i++) { const n = byId(el, `qp-stage-${i}`); if (n) out.push(n.calls.find((c) => c[0] === "opacity")?.[1] === 0.7 ? "now" : num(n, "bg") === "#done" ? "done" : "todo"); } return out; };
    assert.deepEqual(marks(STAGE("archive")), ["now", "todo", "todo", "todo"]);
    assert.deepEqual(marks(STAGE("council")), ["done", "now", "todo", "todo"]);
    assert.deepEqual(marks(STAGE("archive", { plan: { recipe: "question" } })), ["now", "todo"]);
    assert.deepEqual(marks(STAGE("council", PLAN_WAITS)), []);
    assert.deepEqual(marks(LIST({ tasks: STEPS("done", "run") })), [], "the steps have their own");
    assert.deepEqual(await at(320, () => marks(STAGE("archive"))), []);
  } finally { hooks.deregister(); }
});

test("before the building the open bar lists the stages, with what is done, what is on, and what waits for you", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const open = (more, stage = "council") => {
      view.openBy = { q1: true };
      const el = show(view, cx, STAGE(stage, { members: { a: crew("idle"), b: crew("idle") }, posts: [says(1, "a"), says(2, "b")], ...more })), rows = [];
      walk(el, (n) => { if (/^steps-row-/.test(n.id ?? "")) { const sign = []; walk({ __node: n }, (x) => { const l = x.calls.find((c) => c[0] === "accessibility_label"); if (l) sign.push(l[1]); }); rows.push([sign[0], ...textOf({ __node: n }).split(" | ").filter((x) => x !== "✓")]); } });
      return rows;
    };
    const build = ["Not started", "Build", "You approve the plan first"], review = ["Not started", "Your review", "You look at the result"];
    assert.deepEqual(open({ planNow: { version: { n: 1, asked: ["a", "b"], read: ["a"] } } }), [["Done", "Research", "2 agents read the code"], ["At work", "Council", "1 of 2 have read the plan"], build, review]);
    assert.deepEqual(open({ posts: [says(1, "a")] }, "archive"), [["At work", "Research", "1 of 2 agents is done"], ["Not started", "Council"], build, review]);
    assert.deepEqual(open(PLAN_WAITS), [["Done", "Research", "2 agents read the code"], ["Waits for you", "Council", "The plan waits for your approval"], build, review]);
    assert.deepEqual(open({ plan: { smallJob: true } }, "archive").map((r) => r[1]), ["Research", "Plan", "Build", "Your review"], "a small job has no Council");
    assert.deepEqual(open({ plan: { recipe: "question" } }, "archive").map((r) => r[1]), ["Research", "Your review"], "a question builds nothing");
  } finally { hooks.deregister(); }
});

test("an agent that asks you something comes before the plan, and a pause does not hide that the plan is ready", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__terminals = [{ address: "t1", cwd: "/repo" }, { address: "t9" }];
    const asks = { critic: crew("blocked", { dialog: { title: "May I read the old pages?" } }) };
    assert.match(textOf(show(view, cx, STAGE("council", { ...PLAN_WAITS, members: asks }))), /^critic asks you \| May I read the old pages\?, and 1 more \| Answer/);
    assert.match(textOf(show(view, cx, STAGE("archive", { members: asks }))), /^critic asks you \| May I read the old pages\? \| Answer/);
    const hallView = { sideQuests: [], paused: { by: "you", finishing: [] } };
    assert.match(textOf(show(view, cx, STAGE("archive", { hallView, members: { a: crew("idle") } }))), /^Paused \| You paused it \| Resume/);
    assert.match(textOf(show(view, cx, STAGE("council", { ...PLAN_WAITS, hallView }))), /^Plan ready \| Auth refactor \| Read plan/);
    view.openBy = { q1: true };
    assert.match(textOf(byId(view.render(cx), "steps-paused") && { __node: byId(view.render(cx), "steps-paused") }), /Paused\. You paused it \| Resume/);
  } finally { hooks.deregister(); }
});

test("in a narrow chat the finished bar keeps both its buttons whole: they go below the words", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const keep = LIST({ plan: { stage: "keep" }, bo: { live: { state: "live", status: "idle" } } });
    const seen = (width) => at(width, () => {
      const el = show(view, cx, keep), row = byId(el, "qp-row"), below = byId(el, "qp-below"), inside = (n, id) => Boolean(n && byId({ __node: n }, id));
      return [inside(row, "qp-act"), inside(row, "qp-complete"), inside(below, "qp-act"), inside(below, "qp-complete")];
    });
    assert.deepEqual(await seen(700), [true, true, false, false]);
    assert.deepEqual(await seen(320), [false, false, true, true]);
    // The count in full where it stands alone, and a long one is never cut off beside the buttons.
    assert.match(await at(320, () => textOf(show(view, cx, keep))), /1 of 4 steps done/);
    const many = { ...keep, list: { ...keep.list, bar: { ...keep.list.bar, text: "12 of 12 steps done" } } }, bad = { ...keep, list: { ...keep.list, bar: { ...keep.list.bar, text: "3 of 4 steps done, 1 check failed" } } };
    const where = (q) => at(700, () => { const el = show(view, cx, q); return [Boolean(byId(el, "qp-below")), textOf(byId(el, "qp-text") && { __node: byId(el, "qp-text") })]; });
    // Bigger text in Herdr leaves less room in the same window.
    globalThis.__zoom = 2;
    assert.deepEqual(await seen(700), [false, false, true, true]);
    delete globalThis.__zoom;
    // While it closes, a second press does nothing, and the button says so.
    view.busyBy.q1 = true;
    assert.deepEqual([byId(show(view, cx, keep), "qp-complete").handlers.click, /Completing…/.test(textOf(show(view, cx, keep)))], [undefined, true]);
    delete view.busyBy.q1;
    assert.deepEqual(await where(many), [false, "12 of 12 done"]);
    assert.deepEqual(await where(bad), [true, "3 of 4 steps done, 1 check failed"]);
    // The older bars and the question are no wider than the chat either, and only their words give way.
    await at(320, () => {
      const max = (el) => byId(el, "quest-pill").calls.filter((c) => c[0] === "max_w").at(-1)[1];
      assert.equal(max(show(view, cx, quest(["done", "done"]))), 304);
      click(view, cx, "qp-complete");
      const el = view.render(cx);
      assert.equal(max(el), 304);
      assert.match(textOf(el), /^Close all\? \| Complete quest \| Not yet$/);
    });
  } finally { hooks.deregister(); }
});

test("plan steps: the extra fix-work line shows in the open list and is not counted in n of m", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["done", "working"]), extra: { total: 3, running: 2 } } };
    let el = view.render(cx);
    assert.match(textOf(el), /1\/2/);
    assert.equal(byId(el, "qp-extra"), null, "closed pill has no extra line");
    byId(el, "quest-pill").handlers.click({}, cx);
    el = view.render(cx);
    assert.match(textOf({ __node: byId(el, "qp-steps") }), /1 of 2 done/);
    assert.equal(textOf({ __node: byId(el, "qp-extra") }), "Fix work: 2 running");
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["done", "working"]), extra: { total: 3, running: 0 } } };
    assert.equal(textOf({ __node: byId(view.render(cx), "qp-extra") }), "Fix work done");
  } finally { hooks.deregister(); }
});

test("Keep stage: the head says the quest waits for review, ongoing or complete", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["done", "done"]), planDone: false, complete: false, reviewPending: true, keep: true } };
    let el = view.render(cx);
    assert.match(textOf(el), /Ready for review \| Auth refactor \| 2\/2/);
    assert.doesNotMatch(textOf(el), /Ongoing quest|Waiting for reviewer/);
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["done", "done"]), keep: true } };
    el = view.render(cx);
    assert.match(textOf(el), /Ready for review \| 2\/2 steps/);
    assert.ok(byId(el, "qp-complete"), "the coordinator can still complete the quest");
  } finally { hooks.deregister(); }
});

test("plan steps: a long plan step title stays the title (no owner swap); running fix work pulses the dot", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const long = "panel-control/browser: agents drive the side panel during a quest";
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...quest(["done", "pending"]), planDone: false, complete: false, fromPlan: true,
      steps: [step(1, "done"), { id: 2, title: long, owner: "w2", status: "pending" }], extra: { label: "Fix work", total: 1, running: 1 } } };
    let el = view.render(cx);
    assert.ok(byId(el, "qp-dot").calls.some((c) => c[0] === "loop"), "fix work running pulses");
    byId(el, "quest-pill").handlers.click({}, cx);
    el = view.render(cx);
    assert.match(textOf({ __node: byId(el, "qp-step-1") }), new RegExp(long));
  } finally { hooks.deregister(); }
});

const reply = (code, body) => ({ code, stdout: JSON.stringify(body), stderr: "" });

test("completing a quest says where its records were saved", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__shared["swarm.notclosed"] = { swarmId: "q1", text: "Not closed: old words" };
    globalThis.__reply = reply(0, { ok: true, data: { removed: true, record: { dir: "/notes/quests/q1", note: "in the app folder" } } });
    await press(view, cx);
    assert.deepEqual(globalThis.__notify, [{ title: "Quest completed", level: "success", body: "Records saved in /notes/quests/q1 (in the app folder)" }]);
    assert.equal(globalThis.__shared["swarm.notclosed"], null, "the Quest panel's card goes with it");
  } finally { hooks.deregister(); }
});

test("an engine that keeps no records adds no toast", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__reply = reply(0, { ok: true, data: { removed: true } });
    await press(view, cx);
    assert.deepEqual(globalThis.__notify, []);
  } finally { hooks.deregister(); }
});

test("a failed copy shows the words and opens the Quest panel, where Close without saving is; the pill has no such button", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    const words = "Not closed: plan.md could not be saved: EACCES. Nobody was stopped.\nSecond line";
    globalThis.__reply = reply(1, { ok: false, error: words, noRecord: true });
    await press(view, cx);
    const el = view.render(cx);
    assert.equal(textOf({ __node: byId(el, "qp-error") }), words.split("\n")[0]);
    assert.deepEqual(globalThis.__shared["swarm.notclosed"], { swarmId: "q1", text: words });
    assert.deepEqual(globalThis.__exec[1], ["/h/bin/herdr-panel", ["open", "quest", "--terminal", "t1"], { timeout: 8000 }]);
    assert.doesNotMatch(textOf(el), /without saving/i);
    assert.doesNotMatch(JSON.stringify(globalThis.__exec), /withoutRecord|force/);
    assert.ok(byId(el, "qp-complete").handlers.click, "Complete quest can be pressed again");
  } finally { hooks.deregister(); }
});

test("any other refusal opens nothing and drops an older failed-copy card", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done"]) };
    globalThis.__shared["swarm.notclosed"] = { swarmId: "q1", text: "Not closed: old words" };
    globalThis.__reply = reply(1, { ok: false, error: "unmerged work in w1" });
    await press(view, cx);
    assert.equal(globalThis.__exec.length, 1);
    assert.equal(globalThis.__shared["swarm.notclosed"], null);
    globalThis.__shared["swarm.notclosed"] = { swarmId: "other", text: "another quest's" };
    await press(view, cx);
    assert.equal(globalThis.__shared["swarm.notclosed"].swarmId, "other", "another quest's card stays");
  } finally { hooks.deregister(); }
});

test("with no agent terminal in the tab, the Quest panel opens where the person is", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__agents = [];
    globalThis.__shared["swarm.quest"] = { "|": quest(["done"]) };
    globalThis.__reply = reply(1, { ok: false, error: "Not closed: x", noRecord: true });
    await press(view, cx);
    assert.deepEqual(globalThis.__exec[1][1], ["open", "quest", "--active"]);
  } finally { delete globalThis.__agents; hooks.deregister(); }
});

test('Complete quest is offered for a question only once its report is out', () => {
  const sel = ({ recipe, stage = 'forge', workspace = 'reviewer' }) => ({ swarmId: 's', coordinatorTerminal: 't1', plan: { stage, ...(recipe ? { recipe } : {}) },
    members: { map: { status: 'killed', workspace }, risk: { status: 'killed', workspace: 'reviewer' } },
    posts: [{ from: 'map', kind: 'done', text: 'read it' }, { from: 'risk', kind: 'done', text: 'read it' }] });
  const offered = (over) => { const s = sel(over), q = questSummary(s, assignBays(s).workers, ['t1']); assert.equal(q.planDone, true); return q.complete; };
  assert.equal(offered({ recipe: 'question' }), false);
  assert.equal(offered({ recipe: 'question', stage: 'keep' }), true);
  assert.equal(offered({ stage: 'archive' }), false, 'no plan file, only readers: a question');
  // Without a stage there is no report to wait for, so only a question is held back.
  assert.equal(offered({ recipe: 'question', stage: null }), false);
  assert.equal(offered({ stage: null }), false);
  assert.equal(offered({ workspace: 'worktree', stage: null }), true, 'somebody wrote: not a question');
  assert.equal(offered({ recipe: 'build', stage: null }), true);
});

test('a plan of only testers is work to accept, not a question', () => {
  const selected = { swarmId: 's', coordinatorTerminal: 't1', plan: {}, planSteps: [{ id: 1, title: 'Check it', workers: ['map'] }],
    members: { map: { status: 'killed', workspace: 'reviewer', role: 'verifier' } }, posts: [{ from: 'map', kind: 'done', text: 'VERIFIED.' }] };
  assert.equal(questSummary(selected, assignBays(selected).workers, ['t1']).complete, true);
});

// Herdr cuts a slow script off with no catch and no finally, so nothing may wait for one to be undone.
test("a task cut off after the answer leaves no button busy and no \"Quest completed\" that never ends", async () => {
  const { view, cx, hooks } = await setup();
  try {
    let atArm, busyAtArm;
    const after = cx.timer.after;
    cx.timer.after = (ms, fn) => { atArm = view.done; busyAtArm = view.busyBy.q1; return after(ms, fn); };
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { removed: true } }), stderr: "" };
    view.complete(quest(["done"]), cx);
    await flush();
    assert.equal(atArm, null, "the timer that ends the state is armed before the state is set");
    assert.equal(busyAtArm, false, "busy is down before the work on the answer");
    assert.equal(view.done?.title, "Auth refactor");

    let during;
    const errors = view.errorBy;
    view.errorBy = new Proxy(errors, { set(o, k, v) { during = view.busyBy[k]; o[k] = v; return true; } });
    globalThis.__reply = { code: 1, stdout: "", stderr: "no" };
    view.resume({ ...quest(["done"]), swarmId: "q2", list: { groups: [] } }, { kind: "resume", by: "you" }, cx);
    await flush();
    assert.equal(during, false, "resume too");
  } finally { hooks.deregister(); }
});

// Fault 5: the bar ran out of the pill. The row is 480 px at most and only the title gives way (down to 56), so the bar
// gets what the rest leaves. The text widths here are not the pill's own estimates: "Ongoing quest" was measured on a
// live frame (80 px, shot proof-trial/fault5-pill-overflow.png), the other two follow at about the same width a letter.
const num = (n, name) => n.calls.find((c) => c[0] === name)?.[1];
const barOf = (el) => {
  let bar;
  walk(el, (n) => { if (n.children.some((c) => /^qp-(seg|part)-/.test(c?.__node?.id))) bar = n; });
  const parts = bar.children.map((c) => c.__node);
  return { parts, width: parts.reduce((sum, p) => sum + num(p, "w"), 0) + (parts.length - 1) * num(bar, "gap"), gap: num(bar, "gap") };
};
const roomFor = (label, total, waiting) => 480 - 8 - 7 - label - 56 - `${total}/${total}`.length * 6.2 - 12 - 5 * 10 - (waiting ? 115 + 10 : 0);
const steps = (n, of = () => "pending") => quest(Array.from({ length: n }, (_, i) => of(i)));

test("the step bar stays inside the pill at any number of steps", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const at = (q) => { globalThis.__shared["swarm.quest"] = { [KEY]: q }; return view.render(cx); };
    const cases = [["Ongoing quest", 80, {}], ["with Waiting for reviewer", 80, { reviewPending: true }], ["Ready for review", 104, { keep: true }]];
    for (const [name, label, extra] of cases) {
      for (let n = 1; n <= 60; n++) {
        const el = at({ ...steps(n), ...extra }), { width, parts } = barOf(el);
        assert.ok(width <= roomFor(label, n, extra.reviewPending), `${name}, ${n} steps: ${width} px`);
        assert.ok(parts.every((p) => num(p, "w") >= 3), `${name}, ${n} steps: too thin to see`);
        assert.match(textOf(el), new RegExp(`\\b0/${n}\\b`), "the count stays in words");
      }
    }

    // Few steps look as they did.
    for (const n of [1, 5]) {
      const { parts, gap } = barOf(at(steps(n)));
      assert.equal(gap, 3);
      assert.deepEqual(parts.map((p) => [p.id, num(p, "w"), num(p, "h"), num(p, "rounded")]), Array.from({ length: n }, (_, i) => [`qp-seg-${i}`, 16, 4, 2]));
    }
    // More of them: still one each, narrower.
    for (const n of [15, 40]) {
      const { parts } = barOf(at(steps(n, (i) => (i < 3 ? "done" : "pending"))));
      assert.equal(parts.length, n);
      assert.ok(num(parts[0], "w") < 16);
      assert.equal(num(parts[0], "bg"), "#done");
      assert.equal(num(parts[n - 1], "bg"), "#raised");
    }
    // A chat narrower than the pill: the title gives way first, down to its 56 px, and only then the bar.
    const narrow = at(steps(40));
    const flat = (el, name) => el.calls.find((c) => c[0] === name)?.[1];
    let bar, title;
    walk(narrow, (n) => { if (n.children.some((c) => /^qp-seg-/.test(c?.__node?.id))) bar = n; if (flat(n, "max_w") === 240) title = n; });
    assert.ok(flat(title, "flex_shrink") >= 100, "the title gives way first");
    assert.equal(flat(bar, "min_w"), 0);
    assert.ok(!bar.calls.some((c) => c[0] === "flex_none") && bar.calls.some((c) => c[0] === "overflow_hidden"), "the bar can narrow and never spills");

    // Too many to tell apart: one bar in parts by state, in proportion, and only the states there are.
    const state = (i) => (i < 30 ? "done" : i < 40 ? "working" : i < 41 ? "blocked" : "pending");
    const { parts } = barOf(at(steps(60, state)));
    assert.deepEqual(parts.map((p) => [p.id, num(p, "bg")]), [["qp-part-done", "#done"], ["qp-part-working", "#working"], ["qp-part-blocked", "#blocked"], ["qp-part-pending", "#raised"]]);
    const [done, working, blocked, pending] = parts.map((p) => num(p, "w"));
    assert.ok(done > pending && pending > working && working > blocked && blocked >= 4, `${[done, working, blocked, pending]}`);
    assert.deepEqual(barOf(at(steps(60, (i) => (i < 59 ? "done" : "pending")))).parts.map((p) => p.id), ["qp-part-done", "qp-part-pending"]);
  } finally { hooks.deregister(); }
});

test("a stopped step reads as stopped, never done, and the plan can still be completed", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const at = (q) => { globalThis.__shared["swarm.quest"] = { [KEY]: q }; return view.render(cx); };
    const ended = at({ ...quest(["done", "stopped"]), planDone: true, complete: true });
    assert.match(textOf(ended), /Plan ended/);
    assert.match(textOf(ended), /1\/2 steps done, 1 stopped/);
    assert.doesNotMatch(textOf(ended), /2\/2|✓|Plan complete/);
    assert.ok(byId(ended, "qp-complete"), "Complete quest is offered");

    const open = quest(["done", "stopped", "pending"]);
    let el = at(open);
    assert.deepEqual(barOf(el).parts.map((p) => num(p, "bg")), ["#done", "#dim", "#raised"]);
    byId(el, "quest-pill").handlers.click({}, cx);
    el = view.render(cx);
    const row = textOf({ __node: byId(el, "qp-step-1") });
    assert.match(row, /Stopped/);
    assert.doesNotMatch(row, /Done|✓/);
    // Too many to tell apart: stopped is a part of its own.
    const many = at(quest(Array.from({ length: 60 }, (_, i) => (i < 30 ? "done" : i < 40 ? "stopped" : "pending"))));
    assert.deepEqual(barOf(many).parts.map((p) => p.id), ["qp-part-done", "qp-part-stopped", "qp-part-pending"]);
  } finally { hooks.deregister(); }
});

test("a plan that may end with a failed check says so and keeps the count honest", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const q = quest(["done", "done", "done", "pending"]);
    q.steps[3].failed = true;
    globalThis.__shared["swarm.quest"] = { [KEY]: { ...q, planDone: true, complete: true } };
    const el = view.render(cx);
    assert.match(textOf(el), /Plan ended/);
    assert.match(textOf(el), /3\/4 steps done, 1 check failed/);
    assert.doesNotMatch(textOf(el), /4\/4|✓/);
    assert.ok(byId(el, "qp-complete"));
  } finally { hooks.deregister(); }
});

test("one press on \"Complete quest\" closes nothing before you have pressed once more", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__shared["swarm.quest"] = { [KEY]: quest(["done", "done"]) };
    globalThis.__reply = reply(0, { ok: true, data: { removed: true } });
    click(view, cx, "qp-complete");
    await flush();
    assert.equal(globalThis.__exec.length, 0, "the first press runs nothing");
    let el = view.render(cx);
    assert.match(textOf(el), /Close all agents\? \| Auth refactor \| Complete quest \| Not yet$/);
    assert.equal(byId(el, "qp-complete"), null, "the question takes the button's place");

    // The row is centred, so its buttons can move under the pointer: the second click of a double click is no answer.
    click(view, cx, "qp-complete-yes", { click_count: 2 });
    await flush();
    assert.equal(globalThis.__exec.length, 0, "a double click closes nothing");
    const no = byId(view.render(cx), "qp-not-yet");
    assert.ok(num(no, "min_w") >= 118, "as wide as the button it lies on");

    click(view, cx, "qp-not-yet");
    el = view.render(cx);
    assert.match(textOf(el), /Plan complete .* Complete quest$/);
    assert.equal(globalThis.__exec.length, 0);

    await press(view, cx);
    assert.deepEqual(globalThis.__exec.map((c) => c[1][1]), ["swarm_kill"], "the second press does it, once");
  } finally { hooks.deregister(); }
});

test("the question goes away by itself: after 6 s, when the pointer leaves, in another chat, and when the quest goes on", async () => {
  const { view, cx, timers, hooks } = await setup();
  const asks = () => Boolean(byId(view.render(cx), "qp-complete-yes"));
  const ask = () => { click(view, cx, "qp-complete"); assert.ok(asks()); return timers.after.at(-1); };
  try {
    const entry = quest(["done"]);
    globalThis.__shared["swarm.quest"] = { [KEY]: entry };
    const first = ask();
    assert.equal(first.ms, 6000);
    first.fn(cx);
    assert.equal(asks(), false, "after 6 s");

    ask();
    const row = byId(view.render(cx), "quest-pill");
    row.handlers.hover(true, cx);
    assert.ok(asks(), "the pointer is on it");
    row.handlers.hover(false, cx);
    assert.equal(asks(), false, "the pointer left");
    assert.equal(timers.after.at(-1).cancelled, true);

    // An old timer has no say over a newer question.
    const old = ask();
    click(view, cx, "qp-not-yet");
    ask();
    old.fn(cx);
    assert.ok(asks());

    // Another chat, also one of the same quest, and back again.
    globalThis.__agents = [{ address: "t2", tab: "tb1" }];
    globalThis.__shared["swarm.quest"] = { [KEY]: entry, "t2|/x": entry, "t2|": entry };
    assert.equal(asks(), false, "another chat");
    delete globalThis.__agents;
    assert.equal(asks(), false, "and it is gone when you come back");

    for (const next of [{ ...entry, complete: false }, { ...quest(["working"]) }, { ...entry, swarmId: "q2" }]) {
      ask();
      globalThis.__shared["swarm.quest"] = { [KEY]: next };
      assert.equal(asks(), false);
      globalThis.__shared["swarm.quest"] = { [KEY]: entry };
      assert.equal(asks(), false, "not back by itself");
    }

    const last = ask();
    await view.close();
    assert.equal(last.cancelled, true, "no timer is left after close()");
    assert.equal(globalThis.__exec.length, 0);
  } finally { delete globalThis.__agents; hooks.deregister(); }
});

// ---- the step list, sent by the Quest panel ----

const LIST = (over = {}) => {
  const lane = (state, agent = null) => ({ state, agent, at: null }), of = (...states) => Object.fromEntries(states.map((s, i) => [["researcher", "builder", "checker", "prover"][i], typeof s === "string" ? lane(s) : lane(...s)]));
  const tasks = over.tasks?.(of) ?? Array.from({ length: over.steps ?? 4 }, (_, i) => ({ id: String(i + 1), name: `Part ${i + 1}`, quest: "s1", after: [], rounds: 0, lanes: i === 0 ? of("done", "done", "done", "done") : i === 1 ? of("done", ["running", "bo"], "todo", "todo") : of("todo", "todo", "todo", "todo") }));
  const selected = { swarmId: "q1", coordinatorTerminal: "t1", plan: { title: "Auth refactor", stage: "forge", rules: 1, sideQuests: true, ...over.plan }, posts: over.posts ?? [], hallView: over.hallView, recordRead: over.recordRead ?? true,
    members: { bo: { role: "worker", provider: "claude", workspace: "worktree", status: "working", briefSeq: 1, terminal: "t9", chatId: "chat9", live: { state: "live", status: "working" }, ...over.bo }, ...over.members },
    record: over.record === undefined ? { quests: [{ id: "s1", name: "The house", after: [] }], tasks, ...over.lists } : over.record, planSteps: tasks.map((t) => ({ id: t.id, title: t.name, workers: t.id === "2" ? ["bo"] : [] })) };
  // As it reaches the pill: through shared state, so as plain data.
  return JSON.parse(JSON.stringify(questSummary(selected, assignBays(selected).workers, ["t1"])));
};
const show = (view, cx, q) => { globalThis.__shared["swarm.quest"] = { [KEY]: q }; return view.render(cx); };
const sayOf = (node) => node.calls.find((c) => c[0] === "accessibility_label")?.[1];

/** Four steps: 1 passed and step 4 then changed its file, 2 is at work, 3 is done. */
const AGAIN = (over = {}) => LIST({
  tasks: (of) => [["1", "s1", of("done", "done", "todo", "todo")], ["2", "s2", of("done", ["running", "bo"], "todo", "todo")], ["3", "s1", of("done", "done", "done", "done")], ["4", "s2", of("done", "done", "todo", "todo")]]
    .map(([id, quest, lanes]) => { lanes.builder.at = 5; return { id, name: `Part ${id}`, quest, after: [], rounds: 0, begun: 20, owns: [{ repo: "/r", path: "src" }], lanes }; }),
  lists: { fold: true, cases: [], quests: [{ id: "s1", name: "The house", after: [], once: true, turn: 21, reopened: { why: "src/a.js changed after it was finished" } }, { id: "s2", name: "The garden", after: ["s1"] }], files: [{ repo: "/r", path: "src/a.js", quests: ["s1"], tasks: ["4"] }] },
  posts: [{ seq: 4, ts: 9, from: "ti", to: ["coordinator"], kind: "review", text: "VERIFIED abc1234 step 1" }], members: { ti: { role: "tester", provider: "claude", workspace: "reviewer", status: "working", briefSeq: 1, live: { state: "live", status: "idle" } } }, ...over });
const at = async (width, fn) => { const had = globalThis.window; globalThis.window = { viewport_size: () => ({ width, height: 820 }) }; try { return await fn(); } finally { globalThis.window = had; } };

test("step list: a step to check again has a sign of its own, no parts, and is counted apart where there is room", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const q = AGAIN(), count = (el) => byId(el, "qp-count").children.join(""), icons = (el) => { let n = 0; walk(el, (x) => { if (sayOf(x) === "Passed before, to check again") n++; }); return n; };
    await at(1280, () => {
      let el = show(view, cx, q);
      assert.equal(count(el), "1 of 4 done, 1 to check again", "closed, with room");
      assert.equal(sayOf(byId(el, "qp-toggle")), "Building, Step 2, 1 of 4 done, 1 to check again, closed");
      byId(el, "quest-pill").handlers.click({}, cx);
      el = view.render(cx);
      const open = textOf({ __node: byId(el, "qp-open") });
      assert.match(open, /^Auth refactor \| 1 of 4 done, 1 to check again \|/);
      assert.match(open, /Part 1 \| Passed before\. Needs one more check, because step 4 changed its files \| /);
      assert.deepEqual([count(el), icons(el)], ["1 of 4 done", 1], "said once while it is open");
      byId(el, "quest-pill").handlers.click({}, cx);
    });
    await at(336, () => { // 320 wide
      const el = view.render(cx);
      assert.equal(count(el), "1 of 4 done", "the count stays whole");
      assert.match(sayOf(byId(el, "qp-toggle")), /1 of 4 done, 1 to check again, closed$/, "and it is still spoken");
    });
    // A Quest panel from before this change sends none of it: today's words and count.
    const old = structuredClone(q);
    delete old.list.again;
    for (const r of old.list.groups.flatMap((g) => g.rows)) if (r.again) { delete r.again; r.who = "Built, waits for a tester"; }
    await at(1280, () => {
      let el = show(view, cx, old);
      assert.equal(count(el), "1 of 4 done");
      byId(el, "quest-pill").handlers.click({}, cx);
      el = view.render(cx);
      assert.doesNotMatch(textOf(el), /check again|Passed before/);
      assert.equal(icons(el), 0);
    });
  } finally { hooks.deregister(); }
});

test("step list: the bar says what is worked on and how many steps are done, and opens the list", async () => {
  const { view, cx, timers, hooks } = await setup();
  try {
    let el = show(view, cx, LIST());
    assert.match(textOf(el), /^Building \| Step 2 \| 1 of 4 done$/);
    assert.deepEqual([0, 1, 2, 3, 4].map((i) => Boolean(byId(el, `steps-seg-${i}`))), [true, true, true, true, false], "a piece for each step");
    assert.equal(sayOf(byId(el, "qp-toggle")), "Building, Step 2, 1 of 4 done, closed");
    let loops = 0;
    walk(el, (n) => { loops += n.calls.filter((c) => c[0] === "loop").length; });
    assert.equal(loops, 0, "nothing moves");
    byId(el, "quest-pill").handlers.click({}, cx);
    el = view.render(cx);
    assert.match(textOf({ __node: byId(el, "qp-open") }), /Auth refactor.*The house \| 1 of 4.*Part 2 \| Read \| Build \| Test \| Final check \| @bo builds it/);
    assert.equal(sayOf(byId(el, "qp-toggle")), "Building, Step 2, 1 of 4 done, open");
    assert.equal(timers.after.length, 0);
    // Many steps: one bar. In a narrow chat: none, the count stays.
    el = show(view, cx, LIST({ steps: 60 }));
    assert.ok(byId(el, "steps-seg") && !byId(el, "steps-seg-0"));
    const wide = (el) => byId(el, "qp-list").calls.find((c) => c[0] === "w")[1]; // the list is open
    const chat = { id: "main", type: "block", content: { tab: "active" } }, layoutWith = (panel) => ({ id: "root", type: "row", children: [{ id: "side", type: "column", size: { px: 268 } },
      { id: "work", type: "column", children: [{ id: "tabs", type: "block", size: { px: 46 } }, { id: "sheet", type: "row", gap: 1, children: [chat, panel, { id: "gone", type: "block", size: { px: 500 }, hidden: true }] }] }] });
    const had = globalThis.window;
    try {
      globalThis.window = { viewport_size: () => ({ width: 1280, height: 820 }) };
      for (const [panel, width] of [[{ size: { px: 690 } }, 305], [{ size: { px: 368 } }, 480], [{ size: { weight: 3 } }, 236]]) {
        globalThis.__layout = layoutWith({ id: "panel", type: "column", ...panel });
        el = view.render(cx);
        assert.deepEqual([wide(el), Boolean(byId(el, "steps-bar"))], [width, width >= 360], JSON.stringify(panel));
        assert.match(textOf(el), /1 of 60 done/);
      }
      globalThis.__layout = null;
      assert.equal(wide(view.render(cx)), 480, "a layout that is not known");
    } finally { globalThis.window = had; globalThis.__layout = null; }
  } finally { hooks.deregister(); }
});

test("step list: before the approval, with the report in, and with an older Quest panel the pill looks as it did", async () => {
  const { view, cx, hooks } = await setup();
  try {
    assert.match(textOf(show(view, cx, LIST({ plan: { stage: "council", council: { state: "awaiting_approval" } } }))), /^Plan ready \| Auth refactor \| Read plan/);
    // The finished bar keeps its button, with the list's count.
    const idle = { live: { state: "live", status: "idle" } }, keep = LIST({ plan: { stage: "keep" }, bo: idle });
    assert.match(textOf(show(view, cx, keep)), /^Ready for review \| 1 of 4 done \| Read report \| Complete quest$/);
    assert.match(textOf(show(view, cx, { ...keep, doneCount: 3 })), /1 of 4 done/, "one number everywhere: the list's");
    const old = LIST();
    delete old.list; delete old.bar;
    assert.match(textOf(show(view, cx, old)), /^Ongoing quest/);
  } finally { hooks.deregister(); }
});

test("step list: Answer opens the chat of the agent that asks, not in its own chat and not when it is gone", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const asks = LIST({ bo: { dialog: { title: "Run a command?" } } });
    globalThis.__terminals = [{ address: "t1", cwd: "/repo" }, { address: "t9", labels: { "herdr-chat.chat": "chat9b", "herdr-chat.provider": "agy" } }];
    let el = show(view, cx, asks);
    assert.match(textOf(el), /^bo asks you \| Run a command\? \| Answer$/);
    byId(el, "qp-act").handlers.click({}, cx);
    assert.deepEqual(globalThis.__opened, [["overlay.close", { id: "terminal-peek" }], { mod: "chat", kind: "dialog", width: 0.8, height: 0.8, props: { chat: "chat9b", peek: "t9", provider: "agy" } }]);
    byId(view.render(cx), "qp-act").handlers.click({}, cx);
    assert.deepEqual(globalThis.__opened[3], ["close", "o1"], "one chat at a time");
    globalThis.__terminals = [{ address: "t1", cwd: "/repo" }];
    assert.equal(byId(view.render(cx), "qp-act"), null, "its terminal is gone");
    globalThis.__opened = [];
    byId(el, "qp-act").handlers.click({}, cx);
    assert.deepEqual(globalThis.__opened, [], "pressed in the same moment: nothing opens");
    const own = { ...asks, list: { ...asks.list, bar: { ...asks.list.bar, action: { ...asks.list.bar.action, terminal: "t1" } } } };
    el = show(view, cx, own);
    assert.equal(byId(el, "qp-act"), null, "this is the chat that asks");
    assert.match(textOf(el), /bo asks you/);
  } finally { hooks.deregister(); }
});

test("step list: a question of the quest opens the Quest panel beside this chat", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const ask = { seq: 6, ts: 6, from: "coordinator", to: [], kind: "decision", text: "", decision: { kind: "ask", what: "Two more rounds?", reopens: { quest: "s1" } } };
    globalThis.__reply = { code: 0, stdout: "", stderr: "" };
    const el = show(view, cx, LIST({ posts: [ask] }));
    assert.match(textOf(el), /^A question for you \| Two more rounds\? \| Answer$/);
    byId(el, "qp-act").handlers.click({}, cx);
    await flush();
    assert.deepEqual(globalThis.__exec.map((e) => e.slice(0, 2)), [["/h/bin/herdr-panel", ["open", "quest", "--terminal", "t1"]]]);
    globalThis.__reply = { code: 1, stdout: "", stderr: "no panel" };
    byId(el, "qp-act").handlers.click({}, cx);
    await flush();
    assert.match(textOf(view.render(cx)), /no panel/);
  } finally { hooks.deregister(); }
});

test("step list: Resume says whose pause it saw, then Resumed until there is newer data, or the pause that is left", async () => {
  const { view, cx, timers, hooks } = await setup();
  try {
    const paused = (by) => LIST({ hallView: { sideQuests: [], paused: { by, finishing: [] } } }), press = async (data) => {
      globalThis.__reply = { code: data.ok === false ? 1 : 0, stdout: JSON.stringify(data), stderr: "" };
      byId(view.render(cx), "qp-act").handlers.click({}, cx);
      const during = textOf(view.render(cx));
      await flush();
      return during;
    };
    assert.match(textOf(show(view, cx, paused("you"))), /^Paused \| You paused it at step 2 \| Resume$/);
    assert.match(await press({ ok: true, data: { paused: null } }), /Resuming…$/);
    assert.deepEqual(globalThis.__exec[0].slice(0, 2), ["/h/bin/herdr-swarm", ["resume", "q1", "--seen", "you"]]);
    assert.match(textOf(view.render(cx)), /^Resumed \| {2}\| 1 of 4 done$/);
    assert.match(textOf(show(view, cx, LIST())), /^Building/, "newer data");
    // The quota's pause is still on: it shows, and the next press ends that one.
    show(view, cx, paused("you"));
    await press({ ok: true, data: { paused: "quota" } });
    assert.match(textOf(view.render(cx)), /^Paused \| At your quota limit \| Resume$/);
    await press({ ok: true, data: { paused: null } });
    assert.deepEqual(globalThis.__exec.at(-1)[1], ["resume", "q1", "--seen", "quota"]);
    assert.match(textOf(view.render(cx)), /^Resumed/);
    // Nothing newer comes, for example with the Quest panel closed: it stays, on no timer, and no row says it rests until you resume.
    assert.equal(timers.after.length, 0);
    byId(view.render(cx), "quest-pill").handlers.click({}, cx);
    assert.match(textOf(view.render(cx)), /^Resumed.*@bo goes on(?! when)/);
    byId(view.render(cx), "quest-pill").handlers.click({}, cx);
    show(view, cx, LIST());
    show(view, cx, paused("you"));
    await press({ ok: false, error: "The limit is still reached." });
    assert.match(textOf(view.render(cx)), /Paused.*The limit is still reached\./);
    // One side quest alone.
    const one = LIST({ hallView: { sideQuests: [{ id: "s1", paused: { by: "you", finishing: [] } }] } });
    assert.match(textOf(show(view, cx, one)), /^Paused \| You paused The house \| Resume/);
    await press({ ok: true, data: { paused: null } });
    assert.deepEqual(globalThis.__exec.at(-1)[1], ["resume", "q1", "s1", "--seen", "you"]);
    assert.match(textOf(view.render(cx)), /^Resumed \| The house/);
    await view.close();
  } finally { hooks.deregister(); }
});

test("step list: Resume at a side quest's heading, and beside something red, in the open list", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const task = (id, quest, lanes) => ({ id, name: `Part ${id}`, quest, after: [], rounds: 0, lanes });
    const record = (stopped = null) => { const of = (a, state = "running") => ({ builder: { state, agent: a, at: null }, checker: { state: "todo", agent: null, at: null } });
      return { quests: [{ id: "s1", name: "The house", after: [], stopped }, { id: "s2", name: "The garden", after: [] }], tasks: [task("1", "s1", of("cy")), task("2", "s1", of(null, "todo")), task("3", "s2", of("bo")), task("4", "s2", of(null, "todo"))] }; };
    const cy = { role: "worker", provider: "claude", workspace: "worktree", status: "working", briefSeq: 1, terminal: "t8", live: { state: "live", status: "idle" } };
    const one = { id: "s1", paused: { by: "you", finishing: [] } };
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { paused: null } }), stderr: "" };
    const pressed = async (id) => { byId(view.render(cx), id).handlers.click({}, cx); await flush(); return globalThis.__exec.at(-1)[1]; };
    let el = show(view, cx, LIST({ record: record(), members: { cy }, hallView: { sideQuests: [one] } }));
    assert.match(textOf(el), /^Building \| The house paused\. Step 3 \| 0 of 4 done$/);
    byId(el, "quest-pill").handlers.click({}, cx);
    assert.equal(sayOf(byId(view.render(cx), "steps-resume-s1")), "Resume The house");
    assert.deepEqual(await pressed("steps-resume-s1"), ["resume", "q1", "s1", "--seen", "you"]);
    el = view.render(cx);
    assert.match(textOf(el), /^Resumed \| The house/);
    assert.ok(!/Paused|when you resume/.test(textOf(el)), textOf(el));
    assert.equal(byId(el, "steps-resume-s1"), null);
    // Red in the bar, and the whole quest is paused.
    el = show(view, cx, LIST({ record: record({ why: "no phone" }), members: { cy }, bo: { dialog: { title: "Go?" } }, hallView: { sideQuests: [], paused: { by: "you", finishing: [] } } }));
    assert.match(textOf(el), /^bo asks you.*Paused.*The house \| Stopped.*no phone/);
    assert.deepEqual(await pressed("steps-pause"), ["resume", "q1", "--seen", "you"]);
    assert.equal(byId(view.render(cx), "steps-pause"), null);
    // Two are paused and nobody works: the button says which one it ends.
    el = show(view, cx, LIST({ record: record(), members: { cy }, bo: { live: { state: "live", status: "idle" } }, hallView: { sideQuests: [one, { ...one, id: "s2" }] } }));
    assert.match(textOf(el), /^Paused \| You paused The house and 1 more \| Resume The house/);
    const two = globalThis.__shared["swarm.quest"][KEY];
    await pressed("qp-act");
    assert.match(textOf(view.render(cx)), /^Paused \| You paused The garden \| Resume \|/, "the other one is still paused");
    assert.equal(byId(view.render(cx), "steps-resume-s2"), null, "the bar has its button now");
    assert.deepEqual(await pressed("qp-act"), ["resume", "q1", "s2", "--seen", "you"]);
    assert.match(textOf(view.render(cx)), /^Resumed \| The house, The garden/);
    assert.ok(!/when you resume/.test(textOf(view.render(cx))), "both go on");
    // The other way round: first the one at its heading.
    const again = structuredClone(two);
    again.list.calm = "newer";
    show(view, cx, again);
    assert.deepEqual(await pressed("steps-resume-s2"), ["resume", "q1", "s2", "--seen", "you"]);
    assert.match(textOf(view.render(cx)), /^Paused \| You paused The house \| Resume \|/);
    await pressed("qp-act");
    assert.match(textOf(view.render(cx)), /^Resumed/);
  } finally { hooks.deregister(); }
});

test("step list: a Resume that ends without a proper answer shows why and never says Resumed", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const q = LIST({ hallView: { sideQuests: [], paused: { by: "you", finishing: [] } } });
    // It crashed, it says no but ends with 0, or Herdr stopped it at its time limit (then exec rejects).
    for (const [reply, why] of [[() => ({ code: 1, stdout: "", stderr: "it crashed" }), /it crashed/], [() => ({ code: 0, stdout: JSON.stringify({ ok: false, error: "still at the limit" }), stderr: "" }), /still at the limit/], [() => Promise.reject(new Error("timed out")), /timed out/]]) {
      show(view, cx, q);
      globalThis.__reply = reply();
      byId(view.render(cx), "qp-act").handlers.click({}, cx);
      await flush();
      assert.match(textOf(view.render(cx)), /^Paused \| You paused it at step 2 \| Resume \|/, "and it can be pressed again");
      assert.match(textOf(view.render(cx)), why);
    }
  } finally { hooks.deregister(); }
});

test("step list: resuming a side quest leaves another agent's question in the bar", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const task = (id, quest, agent) => ({ id, name: `Part ${id}`, quest, after: [], rounds: 0, lanes: { builder: { state: "running", agent, at: null }, checker: { state: "todo", agent: null, at: null } } });
    const record = { quests: [{ id: "s1", name: "The house", after: [] }, { id: "s2", name: "The garden", after: [] }], tasks: [task("1", "s1", "cy"), task("2", "s2", "bo")] };
    const cy = { role: "worker", provider: "claude", workspace: "worktree", status: "working", briefSeq: 1, terminal: "t8", live: { state: "live", status: "idle" } };
    globalThis.__terminals = [{ address: "t1", cwd: "/repo" }, { address: "t9", labels: { "herdr-chat.chat": "chat9" } }];
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { paused: null } }), stderr: "" };
    const el = show(view, cx, LIST({ record, members: { cy }, bo: { dialog: { title: "Run a command?" } }, hallView: { sideQuests: [{ id: "s1", paused: { by: "you", finishing: [] } }] } }));
    assert.match(textOf(el), /^bo asks you \| Run a command\? \| Answer$/);
    byId(el, "quest-pill").handlers.click({}, cx);
    byId(view.render(cx), "steps-resume-s1").handlers.click({}, cx);
    await flush();
    assert.deepEqual(globalThis.__exec.at(-1)[1], ["resume", "q1", "s1", "--seen", "you"]);
    assert.equal(byId(view.render(cx), "steps-resume-s1"), null, "it was resumed");
    assert.match(textOf(view.render(cx)), /^bo asks you \| Run a command\? \| Answer \|/);
  } finally { hooks.deregister(); }
});

test("step list: with two paused while others work, one that you resume leaves the bar", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const lane = (state, agent = null) => ({ state, agent, at: null }), names = ["The house", "The garden", "The gate"], ids = ["s1", "s2", "s3"];
    const record = { quests: ids.map((id, i) => ({ id, name: names[i], after: [] })), tasks: ids.flatMap((id, i) => [0, 1].map((n) => ({ id: String(2 * i + n + 1), name: `Part ${2 * i + n + 1}`, quest: id, after: [], rounds: 0, lanes: { builder: i === 2 && !n ? lane("running", "bo") : lane("todo"), checker: lane("todo") } }))) };
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { paused: null } }), stderr: "" };
    const el = show(view, cx, LIST({ record, hallView: { sideQuests: ["s1", "s2"].map((id) => ({ id, paused: { by: "you", finishing: [] } })) } }));
    assert.match(textOf(el), /^Building \| The house and 1 more paused\. Step 5/);
    byId(el, "quest-pill").handlers.click({}, cx);
    for (const [id, says] of [["steps-resume-s1", /^Building \| The garden paused\. Step 5/], ["steps-resume-s2", /^Resumed \| The house, The garden/]]) {
      byId(view.render(cx), id).handlers.click({}, cx);
      await flush();
      assert.match(textOf(view.render(cx)), says);
    }
  } finally { hooks.deregister(); }
});

test("step list: Resume is sent once for two quick presses, and Resumed is only said of its own quest", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { paused: null } }), stderr: "" };
    const q = LIST({ hallView: { sideQuests: [], paused: { by: "you", finishing: [] } } }), press = byId(show(view, cx, q), "qp-act").handlers.click;
    press({}, cx);
    press({}, cx);
    await flush();
    assert.equal(globalThis.__exec.filter((c) => c[1][0] === "resume").length, 1);
    assert.match(textOf(view.render(cx)), /^Resumed/);
    assert.match(textOf(show(view, cx, { ...q, swarmId: "q2" })), /^Paused/, "another quest with the same list");
  } finally { hooks.deregister(); }
});

test("step list: in a narrow chat the button says Resume and the words begin with the side quest", async () => {
  const { view, cx, hooks } = await setup();
  const before = globalThis.window;
  try {
    const task = (id, quest) => ({ id, name: `Part ${id}`, quest, after: [], rounds: 0, lanes: { builder: { state: "todo", agent: null, at: null } } });
    const q = LIST({ bo: { live: { state: "live", status: "idle" } }, record: { quests: [{ id: "s1", name: "The house", after: [] }, { id: "s2", name: "The garden", after: [] }], tasks: [task("1", "s1"), task("2", "s1"), task("3", "s2"), task("4", "s2")] }, hallView: { sideQuests: ["s1", "s2"].map((id) => ({ id, paused: { by: "you", finishing: [] } })) } });
    globalThis.window = { viewport_size: () => ({ width: 320, height: 800 }) };
    const el = show(view, cx, q);
    assert.match(textOf(el), /^Paused \| The house and 1 more \| Resume$/);
    assert.equal(sayOf(byId(el, "qp-act")), "Resume The house");
  } finally { globalThis.window = before; hooks.deregister(); }
});

test("step list: in a narrow chat the words name the side quest also while an agent still finishes", async () => {
  const { view, cx, hooks } = await setup();
  const before = globalThis.window;
  try {
    const task = (id, quest) => ({ id, name: `Part ${id}`, quest, after: [], rounds: 0, lanes: { builder: { state: "todo", agent: null, at: null } } });
    const q = LIST({ bo: { live: { state: "live", status: "idle" } }, record: { quests: [{ id: "s0", name: "The gate", after: [] }, { id: "s1", name: "The house", after: [] }, { id: "s2", name: "The garden", after: [] }], tasks: [task("1", "s1"), task("2", "s1"), task("3", "s2"), task("4", "s2"), task("5", "s0"), task("6", "s0")] }, hallView: { sideQuests: ["s1", "s2"].map((id) => ({ id, paused: { by: "you", finishing: ["bo"] } })) } });
    // The gate is not paused, so it is neither named nor counted.
    const at = (width) => { globalThis.window = { viewport_size: () => ({ width, height: 800 }) }; return textOf(show(view, cx, q)); };
    assert.match(at(320), /^Paused \| The house and 1 more\. Still finishing: @bo \| Resume$/);
    assert.match(at(800), /^Paused \| Still finishing: @bo \| Resume The house$/, "with room the button names it");
  } finally { globalThis.window = before; hooks.deregister(); }
});

test("step list: closed it is as wide as its words, open as wide as there is room", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const width = (name) => byId(view.render(cx), "qp-list").calls.find((c) => c[0] === name)?.[1];
    show(view, cx, LIST());
    assert.deepEqual([width("w"), width("max_w")], [undefined, 480]);
    byId(view.render(cx), "quest-pill").handlers.click({}, cx);
    assert.equal(width("w"), 480);
  } finally { hooks.deregister(); }
});

test("step list: the limit of the bar's word is counted from the room in the chat, not from the bar, which is only as wide as its words", async () => {
  const { view, cx, hooks } = await setup();
  const before = globalThis.window;
  try {
    // No text is laid out here: this is the limit the word gets, not how wide it is.
    const limit = (q, room) => {
      globalThis.window = { viewport_size: () => ({ width: room + 16, height: 800 }) };
      let most = null;
      walk(show(view, cx, q), (n) => { if (n.children.includes(q.list.bar.word)) most = n.calls.find((c) => c[0] === "max_w")?.[1]; });
      return most;
    };
    globalThis.__terminals = [{ address: "t1", cwd: "/repo" }, { address: "t9" }];
    const unread = LIST({ record: null }), asks = LIST({ bo: { dialog: { title: "Go?" } } });
    assert.deepEqual([unread, asks].map((q) => q.list.bar.word), ["Can't read the steps", "bo asks you"]);
    assert.deepEqual([480, 304, 264].map((room) => limit(unread, room)), [287, 178, 153]);
    // Beside a button there is less: 80 for Answer and its gaps. What is left holds the dot, the arrow and the gaps (72).
    assert.deepEqual([480, 304, 264].map((room) => limit(asks, room)), [238, 128, 104]);
    for (const room of [480, 304, 264]) assert.ok(limit(asks, room) + 72 + 80 <= room, `${room}`);
  } finally { globalThis.window = before; hooks.deregister(); }
});

test("the finished bar has no number when the steps cannot be read, and an older quest keeps Complete quest", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const idle = { live: { state: "live", status: "idle" } };
    for (const over of [{ record: null }, { record: null, recordRead: false }]) {
      const text = textOf(show(view, cx, LIST({ plan: { stage: "keep" }, bo: idle, ...over })));
      assert.equal(text, "Ready for review | Auth refactor | Read report | Complete quest");
    }
    const old = LIST({ record: null, plan: { stage: undefined, rules: undefined, sideQuests: undefined }, bo: idle, tasks: () => [{ id: "2", name: "One" }], posts: [{ seq: 2, ts: 2, from: "bo", to: [], kind: "done", text: "It is in." }] });
    assert.match(textOf(show(view, cx, old)), /Plan (complete|ended).*Complete quest$/);
  } finally { hooks.deregister(); }
});

test("step list: when the steps cannot be read the pill says so and shows no number", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const el = show(view, cx, LIST({ record: null }));
    assert.equal(textOf(el), "Can't read the steps | ");
    byId(el, "quest-pill").handlers.click({}, cx);
    assert.match(textOf(view.render(cx)), /The steps can't be read right now \| The agents are not affected/);
  } finally { hooks.deregister(); }
});

// ---- what no test noticed when it was broken ----

const wordsIn = (node) => textOf({ __node: node });
const opened = (view, cx, q) => { show(view, cx, q); byId(view.render(cx), "quest-pill").handlers.click({}, cx); return () => view.render(cx); };
const STEPS = (...words) => (of) => words.map((w, i) => ({ id: String(i + 1), name: `Part ${i + 1}`, quest: "s1", after: [], rounds: 0, lanes: w === "done" ? of("done", "done", "done", "done") : w === "run" ? of("done", ["running", "bo"], "todo", "todo") : of("todo", "todo", "todo", "todo") }));
const partsIn = (el) => [...wordsIn(byId(el, "qp-open")).matchAll(/Part (\d+)/g)].map((m) => m[1]).join("");
/** What each drawn sign says, from the top. */
const signsIn = (el) => { const out = []; walk(el, (n) => { if (n.calls.some((c) => c[0] === "role" && c[1] === "image")) out.push(sayOf(n)); }); return out; };

test("step list: the line of done steps names only done steps, hides only those, and opens them", async () => {
  for (const [words, line, folded, all] of [
    [["done", "done", "run", "todo"], "Steps 1 to 2 are done", "34", "1234"],
    [["done", "run", "done", "todo"], "2 steps are done", "24", "1234"],
    [["done", "run", "todo"], null, "123", "123"],
  ]) {
    const { view, cx, hooks } = await setup();
    try {
      const at = opened(view, cx, LIST({ tasks: STEPS(...words) }));
      const fold = byId(at(), "steps-g-s1-old");
      assert.equal(Boolean(fold), Boolean(line), `${words}`);
      assert.equal(partsIn(at()), folded, `${words} folded`);
      if (!line) continue;
      assert.match(wordsIn(byId(at(), "qp-open")), new RegExp(line));
      fold.handlers.click({}, cx);
      assert.equal(partsIn(at()), all, `${words} opened`);
      byId(at(), "steps-g-s1-old").handlers.click({}, cx);
      assert.equal(partsIn(at()), folded, `${words} folded again`);
    } finally { hooks.deregister(); }
  }
});

test("step list: each row draws the sign of its state, in its own word, colour and form, and shows its number", async () => {
  // By state: the spoken word, the ring, the fill, and what is inside. The theme here gives each colour its own name.
  const dot = (c) => `6x6 round ${c}`, bar = "2x6 #muted", SIGNS = {
    done: ["Done", "#done", "#done", "✓"], now: ["At work", "#accent", null, dot("#accent")], ask: ["Waits for you", "#blocked", null, dot("#blocked")],
    rest: ["Rests", "#muted", null, dot("#muted")], pause: ["Paused", "#muted", null, bar, bar], stop: ["Stopped", "#dim", null, "6x1.5 #muted"],
    off: ["Can't go on", "#blocked", null, "!"], wait: ["Between two agents", "#accent", null], todo: ["Not started", "#dim", null],
  };
  const drawn = (n) => {
    const of = (el, name) => el.calls.find((c) => c[0] === name)?.[1] ?? null;
    return [sayOf(n), of(n, "border_color"), of(n, "bg"), ...n.children.map((c) => (typeof c === "string" ? c : [`${of(c.__node, "w")}x${of(c.__node, "h")}`, ...(of(c.__node, "rounded") ? ["round"] : []), of(c.__node, "bg")].join(" ")))];
  };
  const idle = { live: { state: "live", status: "idle" } }, cy = { role: "worker", provider: "claude", workspace: "worktree", status: "working", briefSeq: 1, terminal: "t8", ...idle };
  const post = (from, kind, over = {}) => ({ seq: 5, ts: 5, from, to: [], kind, text: "", ...over }), seen = new Set();
  for (const [marks, over] of [
    ["done now todo", {}],
    ["done ask todo", { bo: { dialog: { title: "Go?" } } }],
    ["done rest todo", { bo: idle }],
    ["done off todo", { bo: { rateLimit: { message: "limit" } } }],
    ["done pause todo", { bo: idle, hallView: { sideQuests: [], paused: { by: "you", finishing: [] } } }],
    ["done stop todo", { bo: idle, posts: [post("coordinator", "decision", { decision: { kind: "stopped", step: "2", why: "no phone" } })] }],
    ["done wait todo", { bo: { status: "killed" }, members: { cy } }],
    // Without side quests no step has parts: handed in, and nobody has tested it.
    ["todo wait todo", { bo: idle, plan: { sideQuests: undefined }, record: null, posts: [post("bo", "done", { text: "It is in." })] }],
  ]) {
    const { view, cx, hooks } = await setup();
    try {
      const q = LIST({ tasks: STEPS("done", "run", "todo"), ...over }), rows = q.list.groups.flatMap((g) => g.rows), el = opened(view, cx, q)();
      assert.equal(rows.map((r) => r.mark).join(" "), marks);
      rows.forEach((r, i) => {
        const at = byId(el, `steps-row-0-${i}`), signs = [];
        walk({ __node: at }, (n) => { if (n.calls.some((c) => c[0] === "role" && c[1] === "image")) signs.push(drawn(n)); });
        assert.deepEqual(signs, [SIGNS[r.mark]], `${marks}: row ${i + 1}`);
        assert.match(wordsIn(at), new RegExp(`(^|\\| )${i + 1} \\| Part ${i + 1}( \\||$)`));
        seen.add(r.mark);
      });
    } finally { hooks.deregister(); }
  }
  assert.deepEqual([...seen].sort(), Object.keys(SIGNS).sort(), "every state was drawn");
});

test("step list: the bar of a small quest fills one piece for each done step, and no other", async () => {
  const { view, cx, hooks } = await setup();
  try {
    const el = show(view, cx, LIST({ tasks: STEPS("done", "run", "todo") }));
    assert.deepEqual([0, 1, 2].map((i) => byId(el, `steps-seg-${i}`).children.length), [1, 0, 0]);
  } finally { hooks.deregister(); }
});

test("step list under PLAN: no line with a red dot when nothing waits for the person", async () => {
  const { hooks } = await setup();
  try {
    const { drawSteps } = await import("../mod/step-list.js");
    const drawKit = { div: () => makeEl("div"), h_flex: () => makeEl("h_flex"), v_flex: () => makeEl("v_flex"), svg: () => makeEl("svg"), Button: { new: (id) => makeEl("button").id(id) } };
    const draw = (q) => drawSteps(drawKit, { t: new Proxy({}, { get: (_, k) => "#" + String(k) }), icons: "x", list: q.list, title: null, now: Date.now(), maxH: 500, folds: {}, redraw() {}, actionOf: () => null });
    assert.equal(byId(draw(LIST()), "steps-ask"), null);
    assert.ok(byId(draw(LIST({ bo: { dialog: { title: "Go?" } } })), "steps-ask"));
  } finally { hooks.deregister(); }
});

test("step list: after Resume a done step keeps its tick", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { paused: null } }), stderr: "" };
    const at = opened(view, cx, LIST({ tasks: STEPS("done", "run", "todo"), bo: { live: { state: "live", status: "idle" } }, hallView: { sideQuests: [], paused: { by: "you", finishing: [] } } }));
    byId(at(), "qp-act").handlers.click({}, cx);
    await flush();
    assert.match(textOf(at()), /^Resumed/);
    assert.deepEqual(signsIn(at()), ["Done", "Rests", "Not started"]);
  } finally { hooks.deregister(); }
});

test("step list: after Resume of the whole quest a side quest with its own pause stays paused and keeps its Resume", async () => {
  const { view, cx, hooks } = await setup();
  try {
    globalThis.__reply = { code: 0, stdout: JSON.stringify({ ok: true, data: { paused: null } }), stderr: "" };
    const lane = (state, agent = null) => ({ state, agent, at: null }), of = (a) => ({ builder: lane("running", a), checker: lane("todo") });
    const task = (id, quest, a) => ({ id, name: `Part ${id}`, quest, after: [], rounds: 0, lanes: a ? of(a) : { builder: lane("todo"), checker: lane("todo") } });
    const record = { quests: [{ id: "s1", name: "The house", after: [] }, { id: "s2", name: "The garden", after: [] }], tasks: [task("1", "s1", "cy"), task("2", "s1"), task("3", "s2", "bo"), task("4", "s2")] };
    const cy = { role: "worker", provider: "claude", workspace: "worktree", status: "working", briefSeq: 1, terminal: "t8", live: { state: "live", status: "idle" } };
    const at = opened(view, cx, LIST({ record, members: { cy }, bo: { live: { state: "live", status: "idle" } }, hallView: { paused: { by: "you", finishing: [] }, sideQuests: [{ id: "s1", paused: { by: "you", finishing: [] } }] } }));
    byId(at(), "qp-act").handlers.click({}, cx);
    await flush();
    assert.ok(byId(at(), "steps-resume-s1"), "the house is still paused and can be resumed");
    assert.equal(byId(at(), "steps-resume-s2"), null);
    assert.deepEqual(signsIn(at()), ["Paused", "Not started", "Rests", "Not started"]);
  } finally { hooks.deregister(); }
});

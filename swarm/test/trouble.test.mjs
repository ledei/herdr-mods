// Who can't go on, and why: "stuck" waits for the team, "crashed" is a chat that closed by itself. Both from real signals,
// for the Hall and for the steps (the line at the top, the PLAN list, the quest pill). The lists of agents do not change.
import test from "node:test";
import assert from "node:assert/strict";
import { assignBays, buildStudioViewState, questSummary } from "../mod/view-state.js";
import { assignRooms, newHallMemo } from "../mod/hall.js";

const NOW = 10_000_000;
const live = (status = "idle", state = "live", reason) => ({ status, state, reason });
const member = (o = {}) => ({ role: "builder", provider: "codex", terminal: "t1", status: "waiting", addedAt: 1, live: live(), ...o });
const view = (members, posts = [], more = {}) => buildStudioViewState({ ok: true, swarms: [], selected: {
  swarmId: "q", source: "herdr-swarm", readOnly: false, plan: { title: "Q", stage: "forge", ...more.plan }, members: { other: member({ terminal: "t2" }), ...members },
  posts: posts.map((p, i) => ({ seq: i + 1, ts: NOW - 1000 + i, to: ["coordinator"], text: "Hi", kind: "message", ...p })), stall: more.stall ?? null, rateLimited: [], failoverSuggestions: [], ...more.selected,
} }, {}, NOW);
const of = (st, name = "a") => st.hallNodes.find((n) => n.name === name);
const trouble = (m, posts, more) => of(view({ a: member(m) }, posts, more))?.trouble ?? null;

test("crashed: the chat closed by itself with no done post", () => {
  // What `hc ls --all` says about a program that died, whatever the member file still thinks.
  for (const status of ["waiting", "working"]) assert.equal(trouble({ status, live: live(null, "finished", "exited") }), "crashed", status);
  assert.equal(of(view({ a: member({ status: "working", live: live(null, "finished", "exited") }) })).status, "waiting", "it does not sit and type");
});

test("never crashed: stopped or closed on purpose, finished and then closed, or not known", () => {
  const closed = live(null, "finished", "exited");
  assert.equal(trouble({ status: "killed", live: closed }), null, "stopped on purpose");
  assert.equal(trouble({ status: "killed", live: undefined }), null);
  for (const p of [{ kind: "done" }, { text: "@coordinator a done: it works" }, { text: "VERIFIED, all good" }]) assert.equal(trouble({ live: closed }, [{ from: "a", ...p }]), null, JSON.stringify(p));
  assert.equal(trouble({ live: closed }, [{ from: "a", kind: "done" }, { from: "a", text: "One more thing" }]), null, "a later post does not undo it");
  assert.equal(of(view({ a: member({ live: closed }) }, [{ from: "a", kind: "done" }])).status, "done", "finished and closed: at the Hearth");
  assert.equal(trouble({ live: live(null, "finished", "killed") }), null, "somebody closed the chat");
  assert.equal(trouble({ live: live(null, "finished") }), null, "closed, but nobody says how");
  assert.equal(trouble({ live: undefined }), null, "not in the list: just started, or the list could not be read");
  assert.equal(trouble({ terminal: null, live: undefined }), null, "it never had a chat of ours");
});

test("stuck: its last word was that it is blocked, or a message to it lies unread while everybody waits", () => {
  const blocked = { from: "a", kind: "blocked", text: "Which folder?" };
  assert.equal(trouble({}, [blocked]), "stuck");
  assert.equal(trouble({}, [], { stall: { stalled: true, reason: "x", unaddressedSeqs: [], unreadMentions: { a: [3] } } }), "stuck");
  assert.equal(of(view({ a: member() }, [], { stall: { stalled: true, reason: "x", unaddressedSeqs: [], unreadMentions: { a: [3] } } }), "other").trouble, null, "only the one with the unread message");
  assert.equal(trouble({}, [blocked, { from: "a", text: "Found it" }]), null, "it wrote again since");
  assert.equal(trouble({ live: live("working") }, [blocked]), null, "it works on something else meanwhile");
  assert.equal(trouble({ live: live("blocked") }, [blocked]), null, "it waits for the person: that is \"needs you\"");
  assert.equal(trouble({ rateLimit: { message: "quota" } }, [blocked]), null, "out of quota is its own state");
  assert.equal(trouble({}, [{ from: "a", kind: "done" }], { stall: { stalled: true, reason: "x", unaddressedSeqs: [], unreadMentions: { a: [3] } } }), null, "it is done");
  assert.equal(trouble({ live: live(null, "finished", "exited") }, [blocked]), "crashed", "blocked and then closed: crashed");
});

test("in the Hall: both stay in their own room without \"needs you\"; the other lists do not change", () => {
  const st = view({ a: member({ live: live(null, "finished", "exited") }), b: member({ terminal: "t3" }) }, [{ from: "b", kind: "blocked" }]);
  const hall = assignRooms(st.hallNodes, newHallMemo("q"), { stuck: st.hallNodes.filter((n) => n.trouble).map((n) => n.name) });
  for (const [name, p] of hall.placements) if (name === "a" || name === "b") assert.match(p.card, new RegExp(`^smith-\\d:${name}$`));
  assert.equal(hall.needs.size, 0);
  assert.equal(st.allNodes.find((n) => n.name === "a").status, "stopped", "the lists keep their own word for it");
  assert.equal("trouble" in st.allNodes.find((n) => n.name === "a"), false);
  assert.equal(view({}, [], { plan: { smallJob: true } }).smallJob, true);
  assert.equal(view({}).smallJob, false);
});

test("never crashed: its done post is older than the newest posts the panel gets", () => {
  const st = view({ a: member({ live: live(null, "finished", "exited") }) }, [{ from: "other" }], { selected: { earlierPosts: [{ seq: 0, from: "a", kind: "done", text: "Done." }] } });
  assert.equal(of(st).trouble, null);
  assert.equal(of(st).status, "done", "at the Hearth, not back in its room");
});

test("the line at the top never names a crashed agent as working, or as next", () => {
  // Its own state may still say "working" when its program died in the middle of it.
  const died = member({ status: "working", live: live(null, "finished", "exited") }), busy = member({ terminal: "t3", status: "working", live: live("working") });
  const line = (members, more, posts = []) => view(members, posts, more).now;
  assert.equal(line({ a: died }), "Crashed: @a (builder)");
  assert.equal(line({ a: { ...died, status: "waiting" } }), "Crashed: @a (builder)");
  assert.equal(line({ a: died, b: busy }), "Now: @b (builder)", "somebody else really works");
  const steps = (...list) => ({ selected: { planSteps: list.map(([title, ...workers], i) => ({ id: i + 1, title, workers })) } });
  assert.equal(line({ a: died }, steps(["Build it", "a"], ["Check it", "other"])), "Crashed: Build it");
  assert.equal(line({ a: died, b: busy }, steps(["Build it", "a", "b"])), "Now: Build it", "a colleague works on the same step");
  assert.equal(line({ a: died }, { plan: { tasks: [{ title: "Build it", owner: "a", status: "working" }] } }), "Crashed: Build it", "also when the plan itself says working");
  // Everything else reads as before.
  assert.equal(line({ b: busy }), "Now: @b (builder)");
  assert.equal(line({ a: member({ live: live("blocked") }) }), "Stuck: @a (builder)");
  assert.equal(line({ a: member() }), "Next: @other (builder)");
  assert.equal(line({}, steps(["Build it", "other"]), [{ from: "other", kind: "done" }]), "All steps done");
  assert.equal(line({ a: { ...died, status: "killed" }, other: member({ status: "killed" }) }), "Quest ended");
});

test("a step whose agent crashed or is stuck needs attention in the PLAN list and the quest pill: never in progress, never next", () => {
  const died = member({ status: "working", live: live(null, "finished", "exited") }), busy = member({ terminal: "t3", status: "working", live: live("working") });
  const steps = (...list) => ({ selected: { planSteps: list.map(([title, ...workers], i) => ({ id: i + 1, title, workers })) } });
  // [the PLAN list, the pill, the line at the top] for one quest
  const all = (members, posts, more = {}) => {
    const st = view(members, posts, more), selected = { swarmId: "q", plan: { title: "Q", stage: "forge", ...more.plan }, members: { other: member({ terminal: "t2" }), ...members }, posts: posts.map((p) => ({ text: "Hi", kind: "message", ...p })), ...more.selected };
    const pill = questSummary(selected, assignBays(selected).workers, []);
    assert.deepEqual(pill.steps.map((x) => x.status), st.progress.steps.map((x) => x.status), "both say the same");
    return [st.progress.steps.map((x) => x.status).join(" "), st.now];
  };
  const blocked = { from: "a", kind: "blocked", text: "Which folder?" }, one = steps(["Build it", "a"], ["Check it", "other"]);
  const task = (status) => ({ plan: { tasks: [{ title: "Build it", owner: "a", ...(status ? { status } : {}) }] } });
  for (const m of [died, { ...died, status: "waiting" }]) {
    assert.deepEqual(all({ a: m }, [], one), ["blocked pending", "Crashed: Build it"]);
    assert.deepEqual(all({ a: m }, [], task()), ["blocked", "Crashed: Build it"]);
    assert.deepEqual(all({ a: m }, []), ["pending blocked", "Crashed: @a (builder)"], "no plan: a line for each agent");
  }
  for (const word of ["working", "pending"]) assert.deepEqual(all({ a: died }, [], task(word)), ["blocked", "Crashed: Build it"], `the plan itself says ${word}`);
  assert.deepEqual(all({ a: died }, [], task("done")), ["done", "All steps done"]);
  assert.deepEqual(all({ a: member() }, [blocked], one), ["blocked pending", "Stuck: Build it"]);
  assert.deepEqual(all({ a: member() }, [blocked], task()), ["blocked", "Stuck: Build it"]);
  assert.deepEqual(all({ a: member() }, [blocked]), ["pending blocked", "Stuck: @a (builder)"]);
  // Somebody else on the same step: at work, or done after taking over from one that waited.
  assert.deepEqual(all({ a: died, b: busy }, [], steps(["Build it", "a", "b"])), ["working", "Now: Build it"]);
  assert.deepEqual(all({ a: { ...died, status: "waiting" }, b: member({ terminal: "t3" }) }, [{ from: "b", kind: "done" }], steps(["Build it", "a", "b"])), ["done", "All steps done"]);
  assert.deepEqual(all({ a: died, b: member({ terminal: "t3" }) }, [{ from: "b", kind: "done" }], steps(["Build it", "a", "b"])), ["blocked", "Crashed: Build it"], "it died at work: that part is not done");
  // Finished first, closed later: done.
  assert.deepEqual(all({ a: died }, [{ from: "a", kind: "done" }], one), ["done pending", "Next: Check it"]);
});

test("a tester's result that is no pass never finishes a step; a clean review still does", () => {
  const plans = [{ plan: { tasks: [{ title: "Check", owner: "qa" }] } }, { selected: { planSteps: [{ id: 1, title: "Check", workers: ["qa"] }] } }, {}];
  const step = (posts, role = "verifier") => {
    const out = plans.map((more) => view({ qa: member({ role }) }, posts.map((p) => ({ from: "qa", kind: "review", ...p })), more).progress.steps.find((x) => x.owner === "qa").status);
    assert.equal(new Set(out.slice(0, 2)).size, 1, `${JSON.stringify(posts)}: ${out}`);
    return out[0] === "done" || out[2] === "done" ? "done" : "open";
  };
  const said = (result, stepId = "1", text = "See the log") => ({ text, verdict: { result, commit: "abc1234", step: stepId, repo: null } });
  for (const role of ["verifier", "reviewer", "tester"]) {
    for (const p of [said("NOT VERIFIED"), said("INCONCLUSIVE"), { text: "NOT VERIFIED abc1234 step 4\nTwo findings" }, { text: "@coordinator **Not verified**: it crashes" }, { text: "INCONCLUSIVE, the Mac was too busy" }]) {
      assert.equal(step([p], role), "open", `${role}: ${JSON.stringify(p)}`);
      assert.equal(step([{ ...p, kind: "done" }], role), "open", "also as a done post, as they were sent before");
    }
    assert.equal(step([said("VERIFIED")], role), "done");
    assert.equal(step([{ text: "VERIFIED abc1234 step 4" }], role), "done");
  }
  for (const text of ["ok-to-merge", "Looks good. It is not verified on Windows, which the plan leaves out.", "1. MUST-FIX x"]) assert.equal(step([{ text }]), "done", `a review without a result, as before: ${text}`);
  // The last word on each step counts.
  assert.equal(step([said("NOT VERIFIED"), said("VERIFIED")]), "done", "fixed and tested again");
  assert.equal(step([said("VERIFIED"), said("NOT VERIFIED")]), "open", "it broke later");
  // Only a real pass answers a "no": saved with the post, or, where nothing was saved, a post that opens with VERIFIED.
  const old = { text: "NOT VERIFIED: two findings" };
  for (const no of [said("NOT VERIFIED", "2"), said("INCONCLUSIVE", "2"), old]) {
    for (const p of [{ text: "The repro for finding 2 is in logs/check.log" }, { text: "Still NOT VERIFIED step 2" }, { text: "Second look: the crash is still there" }, { kind: "message", text: "@coordinator Verified the repro: it still fails" }, { text: "Both are fixed, ok-to-merge" }]) {
      assert.equal(step([no, p]), "open", `${JSON.stringify(no)}, then ${JSON.stringify(p)}`);
      assert.equal(step([no, p, said("VERIFIED", "2")]), "done", `and a real pass: ${JSON.stringify(p)}`);
    }
  }
  for (const text of ["c440c75c: VERIFIED for this diff", "@coordinator @av1-decoder STEP 8 VERIFIED up to 6a344a68"]) assert.equal(step([old, { text }]), "done", `older posts have no saved result: ${text}`);
  assert.equal(step([said("NOT VERIFIED", "2"), { text: "VERIFIED step 2" }]), "open", "one that saved a no saves its pass too");
  assert.equal(step([said("NOT VERIFIED", "2"), { text: "Still NOT VERIFIED step 2" }, { text: "VERIFIED step 2" }]), "open", "also after a no that was not saved");
  assert.equal(step([said("NOT VERIFIED", "2"), { text: "Still NOT VERIFIED" }, said("VERIFIED", "3")]), "open", "a no without a step hides no other");
  // Real older posts say it further on in the line. One that opens with VERIFIED may name an earlier no.
  for (const text of ["@coordinator @rules STEP 1 check, commit 6d21c26: NOT VERIFIED. One must-fix.", "@coordinator Checked 5b0ef96 + 7e07772. Both #29 must-fix are fixed. NOT VERIFIED yet: 1 small one", "@coordinator @av1-decoder 124fd258: NOT VERIFIED (one must-fix)"])
    assert.equal(step([{ kind: "done", text }]), "open", text);
  assert.equal(step([{ text: "VERIFIED def5678 step 2 (was NOT VERIFIED at abc1234)" }]), "done");
  assert.equal(step([said("VERIFIED"), { kind: "message", text: "@builder the NOT VERIFIED in post 12 is history now" }]), "done", "a message that only mentions one is none");
  assert.equal(step([said("NOT VERIFIED", "3"), said("VERIFIED", "4")]), "open", "another step's pass does not cover it");
  // Older posts say the step in their first line, or not at all: a newer result replaces them too.
  assert.equal(step([{ text: "@coordinator NOT VERIFIED 0500c00 step 5. Two ways to get stuck.\nstep 7 is fine" }, said("VERIFIED", "5")]), "done");
  assert.equal(step([{ text: "NOT VERIFIED 0500c00 step 5" }, said("VERIFIED", "4")]), "open");
  assert.equal(step([{ text: "NOT VERIFIED the whole quest at 0500c00" }, said("VERIFIED", "whole")]), "done");
  assert.equal(step([{ text: "NOT VERIFIED: it crashes" }, said("VERIFIED", "5")]), "done");
  assert.equal(step([{ text: "NOT VERIFIED 0500c00 step 5" }, { text: "VERIFIED, all fixed" }]), "done", "without a step it speaks for all they tested");
  // A first line of mentions, commits or steps is read at once (it froze the panel when a name could also be read as a commit).
  for (const part of ["@aaaaaaa", "@aaaaaaaa", "@aaaaaaaa,", "@abc-abcdef1 ", "abcdef1 ", "abcdef1-", "step 1 ", "@step 12 "]) {
    const t = performance.now();
    step([{ text: part.repeat(400 / part.length) }]);
    assert.ok(performance.now() - t < 1000, part);
  }
  // Only testers give results: a builder's done post is one, whatever it starts with.
  assert.equal(step([{ kind: "done", text: "Not verified on Windows, the rest works" }], "builder"), "done");
});

test("earlierDone: an old done report of any member, for the Hall alone; it finishes no step and hides no running work", () => {
  const closed = member({ live: live(null, "finished", "exited") }), fixer = member({ terminal: "t3", status: "working", live: live("working") });
  for (const p of [{ kind: "done", text: "Fixed." }, { kind: "message", text: "@coordinator a done: it works" }, { kind: "review", text: "VERIFIED, all good" }]) {
    const st = view({ a: closed }, [{ from: "other" }], { selected: { earlierDone: [{ from: "a", ...p }] } });
    assert.deepEqual([of(st).trouble, of(st).status], [null, "done"], JSON.stringify(p));
  }
  assert.equal(trouble({ live: live(null, "finished", "exited") }, [], { selected: { earlierDone: [{ from: "a", kind: "message", text: "Not done yet" }] } }), "crashed", "words that only mention it are no report");
  const plan = { planSteps: [{ id: 1, title: "Build it", workers: ["other"] }] };
  const run = (more) => view({ fixer }, [{ from: "other", kind: "done" }], { selected: { ...plan, ...more } }).progress;
  assert.equal(run({ earlierDone: [{ from: "fixer", kind: "done", text: "Fixed." }] }).extra.running, 1, "it works again: Complete quest must not be offered");
});

test("a chat somebody closed (hc kill) works on nothing: the house and the top line say the same", () => {
  const plans = [{ selected: { planSteps: [{ id: 1, title: "Build it", workers: ["a"] }] } }, { plan: { tasks: [{ title: "Build it", owner: "a" }] } }, { plan: { tasks: [{ title: "Build it", owner: "a", status: "working" }] } }, {}];
  for (const status of ["working", "starting", "blocked"]) for (const reason of ["killed", undefined]) for (const more of plans) {
    const a = member({ status, live: live(null, "finished", reason) }), st = view({ a }, [], more), why = JSON.stringify([status, reason, more]);
    assert.equal(of(st).status, "waiting", why);
    assert.equal(st.progress.steps.find((s) => s.owner === "a").status, "pending", why);
    assert.doesNotMatch(st.now, /^(Now|Stuck|Crashed)/, why);
  }
  const two = (a) => view({ a: member(a), b: member({ terminal: "t3", status: "working", live: live("working") }) }, [], { selected: { planSteps: [{ id: 1, title: "Build it", workers: ["a", "b"] }] } });
  assert.deepEqual([two({ status: "working", live: live(null, "finished", "killed") })].map((st) => [st.now, st.progress.steps[0].owner]), [["Now: Build it", "b"]], "a colleague goes on");
  assert.match(view({ a: member({ status: "working", live: live(null, "finished", "exited") }) }, [], plans[0]).now, /^Crashed: /, "one that closed by itself is still a crash");
});

// Who can't go on, and why: "stuck" waits for the team, "crashed" is a chat that closed by itself. Both from real signals,
// and only the Hall reads them: every other list shows what it did before.
import test from "node:test";
import assert from "node:assert/strict";
import { buildStudioViewState } from "../mod/view-state.js";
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
  assert.equal(view({ a: died }).progress.steps.find((x) => x.owner === "a").status, "working", "the plan's own list is left as it is");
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

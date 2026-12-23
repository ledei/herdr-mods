// Herdr stops a panel's draw after about 50 ms, by the clock. A big quest went past that at every draw, so its Quest panel
// stood still on an old picture. Time differs from Mac to Mac, so this counts how often a post's text is read.
import test from "node:test";
import assert from "node:assert/strict";
import { buildStudioViewState, wrapUpLines } from "../mod/view-state.js";

const AGENTS = 24, STEPS = 24, POSTS = 500;
const names = Array.from({ length: AGENTS }, (_, i) => `a${i}`);

/** One poll of a big quest. Every read of a post's text is counted. */
function poll(count, extra = []) {
  const said = (i) => i % 9 === 0 ? `VERIFIED abcdef${i % 10} step ${(i % STEPS) + 1}` : `Post ${i}: ${"words about the work ".repeat(60)}`;
  const posts = [...Array.from({ length: POSTS }, (_, i) => ({ seq: i + 1, ts: i, from: names[i % AGENTS], kind: i % 9 === 0 ? "review" : "message", to: [], said: said(i) })), ...extra]
    .map(({ said, ...p }) => Object.defineProperty(p, "text", { enumerable: true, get() { count.reads++; return said; } }));
  const members = Object.fromEntries(names.map((name, i) => [name, { name, provider: "claude", status: "waiting", workspace: i % 2 ? "reviewer" : "worktree", role: i % 2 ? "tester" : "builder", briefSeq: 1, live: { state: "live", status: "done" } }]));
  const planSteps = Array.from({ length: STEPS }, (_, i) => ({ id: String(i + 1), title: `Step ${i + 1}`, workers: [names[(2 * i) % AGENTS], names[(2 * i + 1) % AGENTS]] }));
  return { ok: true, swarms: [], selected: { swarmId: "big", plan: { stage: "forge", rules: 1 }, members, planSteps, earlierPosts: posts.slice(0, POSTS - 120), posts: posts.slice(POSTS - 120) } };
}
const draw = (snapshot) => { const st = buildStudioViewState(snapshot, { filter: "all" }, 1e6); wrapUpLines(snapshot.selected, st.workers); return st; };

test("a big quest: a post is read a few times when it is new, and hardly at all after that", () => {
  const first = { reads: 0 };
  const st = draw(poll(first));
  assert.equal(st.progress.totalCount, STEPS);
  assert.ok(first.reads <= POSTS * 8, `first draw: ${first.reads} reads of ${POSTS} posts`);

  const again = { reads: 0 };
  assert.deepEqual(draw(poll(again)), st, "the next poll of the same quest looks the same");
  assert.ok(again.reads <= POSTS * 2, `next poll: ${again.reads} reads of ${POSTS} posts`);
});

test("a new post counts at once, and one that says something else is read again", () => {
  const step = (st, n) => st.progress.steps[n - 1].status;
  const base = poll({ reads: 0 });
  draw(base);
  const no = { seq: POSTS + 1, ts: 1, from: "a1", kind: "review", to: [], said: "NOT VERIFIED abcdef1 step 1" };
  assert.equal(draw(poll({ reads: 0 }, [no])).progress.steps[0].failed, true);
  assert.equal(step(draw(poll({ reads: 0 }, [{ ...no, said: "VERIFIED abcdef1 step 1" }])), 1), "done");
});

// Team chat: hide/show per quest, @ chips, and the Hall's speech bubbles.
import test from "node:test";
import assert from "node:assert/strict";
import {
  hideChat, showChat, isHidden, unreadCount, scrollMark, restoreIndex, previewOf, mentionQuery, mentionOptions, withoutMention,
  wakeTarget, chipFilter, postText, bubbleOf, letterTargets,
} from "../mod/chat-state.js";
import { filterBoardPosts } from "../mod/view-state.js";
import { stepActors, startErrand, sayAtDesk, errandBlocked, ERRAND_TALK_SEC } from "../mod/motion.js";
import { layoutHall, slotOf } from "../mod/hall.js";

const posts = (n) => Array.from({ length: n }, (_, i) => ({ seq: i + 1, from: i % 2 ? "ui" : "api", to: ["coordinator"], text: `post ${i + 1}`, ts: Date.now() }));

test("hide keeps the scroll mark, counts only later posts from others, and show hands the mark back", () => {
  const mark = scrollMark(300, 1000, 400, 10);
  assert.deepEqual(mark, { atEnd: false, index: 3 });
  let boxes = hideChat({}, "q1", posts(5), mark);
  assert.equal(isHidden(boxes, "q1"), true);
  assert.equal(isHidden(boxes, "q2"), false, "remembered per quest");
  assert.equal(unreadCount(boxes, "q1", posts(5)), 0);
  const later = [...posts(5), { seq: 6, from: "ui", text: "x" }, { seq: 7, from: "user", text: "mine" }, { seq: 8, from: "api", kind: "brief", text: "b" }, { seq: 9, from: "api", text: "y" }];
  assert.equal(unreadCount(boxes, "q1", later), 2, "user posts and briefs are not new");
  const r = showChat(boxes, "q1");
  assert.deepEqual(r.restore, mark);
  assert.equal(isHidden(r.boxes, "q1"), false);
  assert.equal(unreadCount(r.boxes, "q1", later), 0, "shown: no count");
  assert.equal(restoreIndex(r.restore, 9), 3);
  assert.equal(restoreIndex({ atEnd: true, index: 0 }, 9), 8, "at the end it follows the newest");
  assert.equal(showChat({}, "q1").restore, null);
  assert.equal(scrollMark(600, 1000, 400, 10).atEnd, true);
});

test("the hidden preview is one line: sender, receiver, start of the text, age", () => {
  const p = previewOf({ from: "api", to: ["ui"], text: "a ".repeat(100), age: "2m" }, 20);
  assert.equal(p.head, "@api → @ui");
  assert.ok(p.text.length <= 20 && p.text.endsWith("…"));
  assert.equal(p.age, "2m");
  assert.equal(previewOf(null), null);
});

test("typing @ opens the agent list with @all; a chip sets who the post wakes and the filter; removing it resets both", () => {
  assert.equal(mentionQuery("hello @"), "");
  assert.equal(mentionQuery("hello @fe"), "fe");
  assert.equal(mentionQuery("mail me@x"), null, "an @ inside a word is no mention");
  assert.equal(mentionQuery("done"), null);
  const nodes = [{ name: "fe-dev", providerMeta: { label: "Claude" } }, { name: "api", providerMeta: { label: "Codex" } }];
  assert.deepEqual(mentionOptions("", nodes).map((o) => o.name), ["fe-dev", "api", "all"]);
  assert.deepEqual(mentionOptions("f", nodes).map((o) => o.name), ["fe-dev"]);
  assert.deepEqual(mentionOptions("al", nodes).map((o) => o.name), ["all"]);
  assert.equal(mentionOptions(null, nodes).length, 0);
  assert.equal(withoutMention("fix this @fe"), "fix this ");
  assert.equal(withoutMention("@fe"), "");

  const all = [
    { seq: 1, from: "api", to: ["fe-dev"], text: "a" },
    { seq: 2, from: "fe-dev", to: ["api"], text: "b" },
    { seq: 3, from: "api", to: ["ui"], text: "c" },
  ];
  assert.equal(wakeTarget("fe-dev"), "fe-dev");
  assert.equal(postText("go on", "fe-dev"), "@fe-dev go on");
  assert.deepEqual(filterBoardPosts(all, chipFilter("fe-dev")).map((p) => p.seq), [1, 2], "chip filters to posts to or from the agent");
  // removed chip: wakes everyone, shows everyone
  assert.equal(wakeTarget(null), "all");
  assert.equal(postText("go on", null), "@all go on");
  assert.deepEqual(filterBoardPosts(all, chipFilter(null)).map((p) => p.seq), [1, 2, 3]);
});

test("@all and no chip both wake everyone and show everyone; a typed mention is kept", () => {
  for (const chip of ["all", null]) {
    assert.equal(wakeTarget(chip), "all");
    assert.equal(chipFilter(chip), "all");
    assert.equal(postText("status?", chip), "@all status?");
  }
  assert.equal(postText("@ui look", null, ["ui"]), "@ui look", "the person's own @ is left alone");
  assert.equal(postText("@api look", "api", ["api"]), "@api look", "no doubled prefix");
});

test("only a real member mention counts: an email, a quoted or code name, or a longer name still gets the prefix", () => {
  const names = ["ui", "uikit", "api"];
  assert.equal(postText("mail me at a@b.com", null, names), "@all mail me at a@b.com");
  assert.equal(postText('the "@ui" label', null, names), '@all the "@ui" label');
  assert.equal(postText("rename `@ui` in code", null, names), "@all rename `@ui` in code");
  assert.equal(postText("@nobody look", null, names), "@all @nobody look", "not a member");
  assert.equal(postText("ask @uikit", "ui", names), "@ui ask @uikit", "@uikit is not @ui");
  assert.equal(postText("@all hi", null, []), "@all hi");
  assert.equal(postText("@coordinator just you", null, ["ui"]), "@coordinator just you", "the coordinator is a real name");
});

const LAYOUT = layoutHall(["keep", "smith-1:a", "study-reader:r"], 650, 400);
const place = (card, slot, mode = "type") => { const s = slotOf(card, slot); return { card, slot, col: s.col, row: s.row, dir: s.dir, mode, char: 0 }; };

test("a bubble shows exactly while the errand talks (with the start of the post) and a letter pops over the receiver", () => {
  const actors = new Map();
  const pl = new Map([["coordinator", place("keep", "keep-1")], ["b", place("study-reader:r", "study-1")]]);
  const step = () => stepActors(actors, pl, 0.05, { layout: LAYOUT });
  step();
  assert.equal(startErrand(actors, "coordinator", "b", "please review the plan"), true);
  const c = actors.get("coordinator");
  let seen = 0, talkSteps = 0, outside = 0;
  for (let t = 0; t < 70; t += 0.05) {
    step();
    const bub = bubbleOf(c);
    if (c.errand?.phase === "talk") {
      talkSteps++;
      assert.ok(bub, "bubble while talking");
      assert.equal(bub.label, "→ @b");
      assert.equal(bub.text, "please review the plan");
      assert.equal(bub.pop, true);
      assert.ok(letterTargets(actors).has("b"), "letter over the receiver");
      seen++;
    } else {
      if (bub || letterTargets(actors).size) outside++;
    }
  }
  assert.equal(outside, 0, "no bubble on the walk out, the walk back or afterwards");
  assert.ok(seen > 0);
  assert.equal(ERRAND_TALK_SEC, 3.5, "as long as on the board");
  assert.ok(Math.abs(talkSteps * 0.05 - ERRAND_TALK_SEC) < 0.3, "about the talk time");
});

test("no walk possible or Reduce motion: the bubble shows at the sender's desk, no pop, and closes after the talk time", () => {
  const actors = new Map();
  const pl = new Map([["a", place("smith-1:a", "desk-1")]]);
  stepActors(actors, pl, 0.05, { layout: LAYOUT, instant: true });
  assert.equal(startErrand(actors, "a", "ghost", "hi"), false, "no listener: no walk");
  assert.equal(sayAtDesk(actors, "a", "ghost", "hello there"), true);
  const a = actors.get("a");
  assert.deepEqual(bubbleOf(a), { label: "→ @ghost", text: "hello there", pop: false });
  assert.equal(letterTargets(actors).size, 0);
  for (let t = 0; t < ERRAND_TALK_SEC + 0.2; t += 0.05) stepActors(actors, pl, 0.05, { layout: LAYOUT, instant: true });
  assert.equal(bubbleOf(a), null, "closed");
  assert.equal(sayAtDesk(actors, "ghost", "a", "x"), false);
});

test("one talk at a time per sender: a second post waits while the first bubble is open", () => {
  const actors = new Map();
  const pl = new Map([["a", place("smith-1:a", "desk-1")]]);
  stepActors(actors, pl, 0.05, { layout: LAYOUT, instant: true });
  assert.equal(sayAtDesk(actors, "a", "x", "first"), true);
  assert.equal(errandBlocked(actors, "a"), true);
  assert.equal(sayAtDesk(actors, "a", "x", "second"), false, "does not overwrite the first");
  assert.equal(startErrand(actors, "a", "x", "second"), false, "and does not walk with a bubble open");
  assert.equal(bubbleOf(actors.get("a")).text, "first");
  for (let t = 0; t < ERRAND_TALK_SEC + 0.2; t += 0.05) stepActors(actors, pl, 0.05, { layout: LAYOUT, instant: true });
  assert.equal(errandBlocked(actors, "a"), false, "free again after the talk");
  assert.equal(sayAtDesk(actors, "a", "x", "second"), true);
});

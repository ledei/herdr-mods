// The pin keeps every question an agent asks (docs/dev/protocol.md v3.18): the store, then the real host on the fake agents.
// What must never happen: a question is lost, an answer reaches the agent twice, or it lands in another conversation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PinBoard, answerMessage, posterTail, readAnswer, sameSession, startNote, stripStartNote } from "../../host/pins.ts";
import type { SessionKey } from "../../host/pins.ts";

const HERE: SessionKey = { provider: "codex", id: "t1", file: "/s/t1.jsonl" };
const board = () => {
  let now = 1000;
  const b = new PinBoard(join(realpathSync(mkdtempSync(join(tmpdir(), "pin-questions-"))), "pins", "c.json"), () => now++);
  const again = () => new PinBoard(b.file, () => now++);
  return { b, again };
};
const drink = { kind: "questions" as const, title: "Drink", questions: [{ id: "q0", question: "Tea or coffee?", options: [{ label: "Tea" }, { label: "Coffee" }], multiSelect: false, allowOther: true }] };
const ask = (b: PinBoard, o: Partial<Parameters<PinBoard["ask"]>[1]> = {}) => b.ask(drink, { asked: "wait", session: HERE, ...o });
const one = (b: PinBoard, id: string) => b.view().questions.find((q) => q.id === id)!;

// ---------------------------------------------------------------- the store

test("store: every question has an id of its own, and is on disk with its answer after a restart", () => {
  const { b, again } = board();
  const open = ask(b), done = ask(b);
  assert.notEqual(open, done, "the same question asked twice is two questions");
  assert.match(open, /^q-[0-9a-f]+$/);
  b.answered(done, { answers: { q0: "Tea" } }, "delivered");
  const v = again().view().questions;
  assert.deepEqual(v.map((q) => q.id), [done, open], "newest first");
  assert.deepEqual([v[0]!.state, v[0]!.delivery, v[0]!.answer], ["answered", "delivered", { answers: { q0: "Tea" } }]);
  assert.deepEqual(v[1]!.questions, drink.questions);
});

test("store: a host that was killed: the waiting question is open and says why, an answer on its way did not arrive", () => {
  const { b, again } = board();
  const waiting = ask(b, { timeoutAt: 5 }), sending = ask(b);
  b.closeHere(waiting, true);
  assert.equal(one(b, waiting).closed, true);
  b.answered(sending, { answers: { q0: "Tea" } }, "sending");
  const c = again();
  assert.deepEqual([one(c, waiting).state, one(c, waiting).ended, one(c, waiting).closed, one(c, waiting).timeoutAt], ["open", "restart", false, undefined]);
  assert.deepEqual([one(c, sending).state, one(c, sending).delivery, one(c, sending).answer], ["answered", "undelivered", { answers: { q0: "Tea" } }]);
});

test("store: open ones and answers that never arrived are never dropped; of the closed ones the newest 50 stay", () => {
  const { b, again } = board();
  const open = ask(b), lost = ask(b), waiting = ask(b);
  b.ended(open, "turn");
  b.answered(lost, { answers: { q0: "Tea" } }, "sending");
  b.undelivered([lost]);
  const closed = Array.from({ length: 60 }, () => ask(b));
  for (const id of closed) b.answered(id, { answers: { q0: "Tea" } }, "delivered");
  const ids = again().view().questions.map((q) => q.id);
  for (const id of [open, lost, waiting]) assert.ok(ids.includes(id), "kept");
  assert.deepEqual(ids.filter((id) => closed.includes(id)), closed.slice(-50).reverse(), "the newest 50 closed");
  assert.equal(ids.length, 53);
});

test("store: the last one closed stays, however long ago it was asked", () => {
  const { b } = board();
  const old = ask(b);
  for (let i = 0; i < 50; i++) b.answered(ask(b), { answers: { q0: "Tea" } }, "delivered");
  b.answered(old, { answers: { q0: "Coffee" } }, "delivered");
  assert.ok(one(b, old), "closed just now: one of the newest 50");
  assert.equal(b.view().questions.length, 50);
});

test("store: a private answer is in no field of the view and nowhere in the file", () => {
  const { b } = board();
  const id = b.ask({ kind: "input", title: "Token?" }, { asked: "wait", session: HERE, private: true });
  b.answered(id, { value: "hunter2-secret" }, "delivered");
  assert.equal(one(b, id).private, true);
  assert.equal(one(b, id).state, "answered");
  assert.ok(!("answer" in one(b, id)));
  assert.ok(!readFileSync(b.file, "utf8").includes("hunter2"), "not in the pins file");
});

test("store: only an answer on its way can be lost; one that arrived stays delivered", () => {
  const { b } = board();
  const id = ask(b);
  b.undelivered([id]);
  assert.equal(one(b, id).state, "waiting", "no answer yet: nothing to lose");
  b.answered(id, { answers: { q0: "Tea" } }, "sending");
  b.delivered([id]);
  b.undelivered([id]);
  assert.equal(one(b, id).delivery, "delivered");
  b.ended(id, "restart");
  assert.equal(one(b, id).state, "answered", "an answered question can't end");
});

test("store: the session and the store's own notes stay off the wire", () => {
  const { b } = board();
  ask(b, { near: "the message before" });
  const wire = JSON.stringify(b.view((s) => s.id === "t1"));
  assert.ok(!wire.includes("t1.jsonl") && !wire.includes("the message before") && !wire.includes(b.key));
  assert.equal(b.view((s) => s.id === "t1").questions[0]!.earlier, false);
  assert.equal(b.view(() => false).questions[0]!.earlier, true);
});

test("which session it is: ids, else files; Claude the files first; what is missing is never the same", () => {
  const k = (provider: string, id: string | null, file: string | null): SessionKey => ({ provider, id, file });
  const same: [string, SessionKey, SessionKey, "id" | "file", boolean][] = [
    ["Codex resumed: same id, the file only now", k("codex", "t1", null), k("codex", "t1", "/s/t1"), "id", true],
    ["Codex resumed, the thread's id where its file is missing", k("codex", "t1", "/s/t1"), k("codex", "t1", "t1"), "id", true],
    ["Codex, a host that just started: no id yet, the same file", k("codex", "t1", "/s/t1"), k("codex", null, "/s/t1"), "id", true],
    ["Codex fork", k("codex", "t1", "/s/t1"), k("codex", "t2", "/s/t2"), "id", false],
    ["another id wins over the same file", k("codex", "t1", "/s/x"), k("codex", "t2", "/s/x"), "id", false],
    ["Pi has files only", k("pi", null, "/s/a"), k("pi", null, "/s/a"), "id", true],
    ["Pi, another file", k("pi", null, "/s/a"), k("pi", null, "/s/b"), "id", false],
    ["nothing known on either side", k("pi", null, null), k("pi", null, null), "id", false],
    ["nothing known on one side", k("pi", null, "/s/a"), k("pi", null, null), "id", false],
    ["an id against a file only", k("agy", "x", null), k("agy", null, "/s/x"), "id", false],
    ["another provider with the same id", k("omp", "x", "/s/x"), k("devin", "x", "/s/x"), "id", false],
    ["Claude: a new id in the same file is the same conversation", k("claude", "a", "/s/a"), k("claude", "b", "/s/a"), "file", true],
    ["Claude: an old id beside another file is another one", k("claude", "a", "/s/a"), k("claude", "a", "/s/b"), "file", false],
    ["Claude: no file, the id", k("claude", "a", null), k("claude", "a", "/s/a"), "file", true],
  ];
  for (const [what, a, b, by, want] of same) {
    assert.equal(sameSession(a, b, by), want, what);
    assert.equal(sameSession(b, a, by), want, `${what} (the other way round)`);
  }
});

test("an answer is checked against its question", () => {
  assert.deepEqual(readAnswer("confirm", undefined, { confirmed: false }), { confirmed: false });
  assert.throws(() => readAnswer("confirm", undefined, { value: "yes" }), /confirmed/);
  assert.deepEqual(readAnswer("select", ["a"], { value: "a" }), { value: "a" });
  assert.throws(() => readAnswer("select", ["a"], { value: "b" }), /Not one of the options/);
  assert.throws(() => readAnswer("input", undefined, {}), /string `value`/);
  assert.deepEqual(readAnswer("questions", undefined, { answers: { q0: ["a", "b"] } }), { answers: { q0: ["a", "b"] } });
  assert.throws(() => readAnswer("questions", undefined, { answers: { q0: 3 } }), /must be a string/);
  assert.throws(() => readAnswer("questions", undefined, { answers: ["a"] }), /answers/);
});

test("an answer as a message names its question and never starts a command, whatever the question or the answer begins with", () => {
  const plain = (question: string) => ({ kind: "questions" as const, title: "", questions: [{ ...drink.questions[0]!, question }] });
  assert.equal(answerMessage([{ q: drink, answer: { answers: { q0: "Tea" } } }]), 'Answer to your question "Tea or coffee?": Tea');
  assert.equal(answerMessage([{ q: drink, answer: { answers: { q0: "Tea" } }, replaces: true }]), 'New answer to your question "Tea or coffee?" (it replaces my earlier one): Tea');
  assert.match(answerMessage([{ q: plain("/clear now?"), answer: { answers: { q0: "/clear" } } }]), /^Answer to your question "\/clear now\?": \/clear$/);
  assert.match(answerMessage([{ q: { kind: "input", title: "/compact" }, answer: { value: "/new" } }]), /^Answer/);
  assert.equal(answerMessage([{ q: { kind: "confirm", title: "Clear?", message: "All of\nit" }, answer: { confirmed: false } }]), 'Answer to your question "Clear? All of it": No');
  assert.equal(
    answerMessage([{ q: drink, answer: { answers: { q0: ["Tea", "Coffee"] } } }, { q: { kind: "select", title: "When?" }, answer: { value: "Now" }, replaces: true }]),
    'Answers to your questions:\n- "Tea or coffee?": Tea, Coffee\n- "When?": Now (it replaces my earlier answer)',
  );
});

test("the tail lists what is open for the person, once what they declined, and nothing with neither", () => {
  const { b } = board();
  const left = b.ask(drink, { asked: "pin", session: HERE });
  const waits = ask(b), other = b.ask(drink, { asked: "pin", session: { ...HERE, id: "t2", file: null } });
  const mine = (s: SessionKey) => s.id === "t1";
  assert.deepEqual(b.forAgent(mine).open.map((q) => q.id), [left], "not the one it waits for, nor another session's");
  const tail = posterTail(b.view(), "herdr-chat", b.key, "hi", b.forAgent(mine));
  assert.match(tail, new RegExp(`\\[${left}\\] Tea or coffee\\?`));
  assert.ok(!tail.includes(waits) && !tail.includes(other));
  b.decline(left, true);
  const news = b.forAgent(mine);
  assert.deepEqual([news.open.length, news.declined.map((q) => q.id)], [0, [left]]);
  assert.match(posterTail(b.view(), "herdr-chat", b.key, "hi", news), /won't answer[\s\S]*Tea or coffee\?/);
  b.told([left]);
  assert.deepEqual(b.forAgent(mine), { open: [], declined: [] }, "told once");
  assert.equal(posterTail(b.view(), "x", b.key, "hi", b.forAgent(mine)), posterTail(b.view(), "x", b.key, "hi"), "no word about questions");
});

test("the start note: one line that names both commands, and only that exact line is taken off a message", () => {
  const note = startNote("herdr-chat");
  assert.ok(!note.includes("\n"));
  assert.match(note, /herdr-chat pin ask/);
  assert.match(note, /pin withdraw/);
  assert.equal(stripStartNote(`${note}\n\nhello`), "hello");
  assert.equal(stripStartNote(note), "", "a first message that is only a picture");
  const win = startNote('"C:\\Program Files\\node.exe" "C:\\x\\main.js"');
  assert.equal(stripStartNote(`${win}\n\nhello`), "hello", "a command by its path");
  for (const forged of [note.replace("herdr-chat", "HIDDEN text"), `${note} HIDDEN\n\nhello`, `x ${note}\n\nhello`, note.replace("ask", "HIDDEN"), note.replace("herdr-chat", '"a" HIDDEN "b"')])
    assert.equal(stripStartNote(`${forged}\n\nhello`), `${forged}\n\nhello`, `stays in view: ${forged.slice(0, 40)}`);
});

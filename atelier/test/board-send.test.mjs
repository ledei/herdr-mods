// What a person chooses in a drawing goes to the Quest panel as a card, and the drawing says so only when the panel has
// answered (shell/board-send.js, shell/boards.js, shell/main.js, mod/main.js). The panel here is a stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fake } from "./go/clock.mjs";
import { validateName } from "../../swarm/lib/store.mjs";
import { LOOKS, check, createSends } from "../shell/board-send.js";

const change = (more = {}) => ({ step: "11", agent: "test-b", maker: "claude", model: "sonnet", effort: "high", why: "It reads faster.", ...more });
const message = (more = {}) => ({ __atelier: "send", id: "a-1", v: 3, changes: [change()], ...more });
const why = (m) => { try { check(m); return null; } catch (e) { return e.message; } };

test("a send is built again from the fields it may have, and nothing else of the board's goes on", () => {
  const m = message({ to: "@test-b", text: "hi", swarmId: "other", changes: [change({ to: "@all", swarmId: "other" }), change({ agent: "x", maker: "anyone", model: "", effort: "", why: "" })] });
  assert.deepEqual(check(m), { v: 3, changes: [change(), { step: "11", agent: "x", maker: "anyone", model: "", effort: "", why: "" }] });
});

test("one bad field refuses the whole send, and says which one", () => {
  const cases = [
    [/list of changes/, { changes: undefined }], [/list of changes/, { changes: "x" }], [/list of changes/, { changes: { length: 1, 0: change() } }],
    [/no changes/i, { changes: [] }], [/at most 30/, { changes: Array(31).fill(change()) }],
    [/version/, { v: undefined }], [/version/, { v: "3" }], [/version/, { v: 1.5 }], [/version/, { v: -1 }], [/version/, { v: NaN }],
  ];
  for (const [says, more] of cases) assert.match(why(message(more)) ?? "taken", says, JSON.stringify(more));
  const fields = [
    [/step/, { step: "" }], [/step/, { step: "a".repeat(61) }], [/step/, { step: 11 }], [/step/, { step: "11\nswitch @a" }], [/step/, { step: "11\n" }],
    [/agent/, { agent: "@test-b" }], [/agent/, { agent: "" }], [/agent/, { agent: "a".repeat(25) }], [/agent/, { agent: "Test" }], [/agent/, { agent: "-a" }], [/agent/, { agent: "all" }], [/agent/, { agent: ["test-b"] }],
    [/maker/, { maker: "Claude" }], [/maker/, { maker: "someone else" }], [/maker/, { maker: undefined }], [/maker/, { maker: "toString" }],
    [/model/, { model: "" }], [/model/, { model: "a".repeat(81) }], [/model/, { model: 'x". Why: "y' }], [/model/, { model: "so\nnnet" }],
    [/effort/, { effort: "" }], [/effort/, { effort: "high. Why: \"x\"" }], [/effort/, { effort: "a".repeat(61) }],
    [/model/, { maker: "anyone", effort: "" }], [/effort/, { maker: "anyone", model: "" }],
    [/reason/, { why: undefined }], [/reason/, { why: 5 }], [/200/, { why: "a".repeat(201) }],
  ];
  for (const [says, more] of fields) {
    assert.match(why(message({ changes: [change(), change(more)] })) ?? "taken", says, JSON.stringify(more));
  }
  for (const bad of [null, "x", [], 5]) assert.match(why(message({ changes: [bad] })) ?? "taken", /step/, JSON.stringify(bad));
  assert.equal(why(message({ v: 0, changes: Array(30).fill(change({ step: "a".repeat(60), agent: "a".repeat(24), model: "a".repeat(80), effort: "a".repeat(60), why: "a".repeat(200) })) })), null, "each at its limit");
});

test("an agent's name is what the tools take as one", () => {
  for (const agent of ["test-b", "a", "0a", "a_b", "a".repeat(24), "a".repeat(25), "", "_a", "-a", "A", "a b", "@a", "a\n", "é", "all", "coordinator", "coordinator-2", "coordinators", "user", "person", "you", "council"]) {
    let ok = true; try { validateName(agent); } catch { ok = false; }
    assert.equal(why(message({ changes: [change({ agent })] })) === null, ok, JSON.stringify(agent));
  }
});

test("every kind of model id there is fits", () => {
  for (const model of ["opus", "default", "gemini-4-hydrogen-xhigh", "claude-opus-5-5[1m]", "openai/gpt-oss-120b", "us.anthropic.claude:0"]) assert.equal(why(message({ changes: [change({ model })] })), null, model);
});

test("the reason is one line without quote marks or hidden characters", () => {
  const said = (text) => check(message({ changes: [change({ why: text })] })).changes[0].why;
  assert.equal(said('a "b". Why: "c'), "a 'b'. Why: 'c");
  assert.equal(said("a\r\nswitch @x: anyone.\nb\u2028c\u2029d\u0085e\tf"), "a switch @x: anyone. b c d e f");
  assert.equal(said("a\u0000b\u001bc\u007fd"), "abcd");
  assert.equal(said("a\u202eb\u2066c\u200fd\u061ce\ufefff\u{e0041}g\ud800h"), "abcdefgh");
  assert.equal(said("Räksmörgås 👩‍💻 日本"), "Räksmörgås 👩‍💻 日本");
  assert.equal(said(" \n "), "");
});

/** The gates with a clock the test turns; at: what the shell says of itself now. */
function sends(more = {}) {
  const clock = fake(), told = [], app = [], at = { app: true, hidden: false, playing: "Team.dc.html", page: "p", ...more };
  const b = { file: "Team.dc.html", page: "p", loads: 1, ready: true };
  const s = createSends({ clock, state: () => at, toApp: (m) => app.push(m), tell: (to, loads, m) => { if (to.loads === loads) told.push(m); }, now: () => 5000 });
  return { s, b, at, clock, told, app, send: (more) => { s.send(b, message(more)); return told.at(-1); } };
}

test("a send goes to the app with the moment it was pressed, and the board hears nothing yet", () => {
  const { app, told, send } = sends();
  send({ id: "one", extra: 1 });
  assert.equal(app.length, 1);
  assert.match(app[0].ref, /^[0-9a-f-]{36}$/);
  assert.deepEqual(app[0], { type: "quest-send", ref: app[0].ref, v: 3, changes: [change()], at: 5000 });
  assert.deepEqual(told, []);
});

test("the board hears yes only when the panel said yes", async () => {
  for (const [ok, why, says] of [[true, undefined, { ok: true, why: "" }], [false, "Another quest is open", { ok: false, why: "Another quest is open" }], ["yes", "", { ok: false, why: "The Quest panel did not take them" }], [1, { a: 1 }, { ok: false, why: "The Quest panel did not take them" }]]) {
    const { s, app, told, clock, send } = sends();
    send({ id: "one" });
    assert.equal(s.answered("not-a-ref", true), false);
    assert.deepEqual(told, []);
    assert.equal(s.answered(app[0].ref, ok, why), true);
    assert.deepEqual(told, [{ __atelier: "sent", id: "one", ...says }]);
    assert.equal(s.answered(app[0].ref, true), false, "once");
    await clock.tick(6000);
    assert.equal(told.length, 1);
  }
});

test("no answer in 5 seconds is a no, and a yes after that says nothing", async () => {
  const { s, app, told, clock, send } = sends();
  send({ id: "one" });
  await clock.tick(4999);
  assert.deepEqual(told, []);
  await clock.tick(1);
  assert.deepEqual(told, [{ __atelier: "sent", id: "one", ok: false, why: "The Quest panel did not answer" }]);
  assert.equal(s.answered(app[0].ref, true), false);
  assert.equal(told.length, 1);
});

test("each gate refuses for its own reason, and nothing goes to the app", () => {
  for (const [says, more, board] of [
    [/only.*in Herdr/i, { app: false }], [/not on the screen/, { hidden: true }], [/plays/, { playing: null }], [/plays/, { playing: "Other.dc.html" }], [/plays/, { page: "q" }], [/loading/, {}, { ready: false }],
  ]) {
    const x = sends(more);
    Object.assign(x.b, board);
    const r = x.send({ id: "one" });
    assert.equal(r?.ok, false, String(says)); assert.equal(r.id, "one"); assert.match(r.why, says);
    assert.deepEqual(x.app, []);
  }
});

test("an id that isn't one is refused and never sent back", () => {
  for (const id of [undefined, "", 7, "a".repeat(65), "a b", "a\n", ["a"]]) {
    const { app, send } = sends(), r = send({ id });
    assert.equal(r?.ok, false); assert.equal(r.id, null); assert.match(r.why, /id/); assert.deepEqual(app, []);
  }
  const { app, send } = sends();
  send({ id: "a".repeat(64) });
  assert.equal(app.length, 1);
});

test("not while an agent takes steps in the board, and not for 2 seconds after the last one", async () => {
  const { s, b, app, clock, send } = sends();
  const one = s.step("Team.dc.html"), two = s.step("Team.dc.html");
  assert.match(send().why, /agent/);
  one();
  await clock.tick(5000);
  assert.match(send().why, /agent/, "the second is still at it");
  two();
  await clock.tick(1900);
  assert.match(send().why, /agent/, "1.9 s after");
  await clock.tick(200);
  assert.deepEqual(app, []);
  send();
  assert.equal(app.length, 1, "2.1 s after");
  s.answered(app[0].ref, true);
  s.step("Other.dc.html");
  s.send(b, message());
  assert.equal(app.length, 2, "steps in another board don't count");
});

test("one send at a time, but a board that was drawn again may send at once, and doesn't hear the old answer", () => {
  const { s, b, app, told, send } = sends();
  send({ id: "one" });
  assert.match(send({ id: "two" }).why, /on their way/);
  assert.equal(app.length, 1);
  b.loads++;
  send({ id: "three" });
  assert.equal(app.length, 2);
  s.answered(app[0].ref, true);
  assert.deepEqual(told.filter((m) => m.ok), []);
  s.answered(app[1].ref, true);
  assert.deepEqual(told.filter((m) => m.ok).map((m) => m.id), ["three"]);
});

test("what doesn't count as a step is the server's own list of reads, but for wait", () => {
  const src = fs.readFileSync(new URL("../server/pause.mjs", import.meta.url), "utf8");
  const reads = JSON.parse(/const READ_OPS = (\[.*?\]);/.exec(src)[1].replaceAll("'", '"'));
  assert.ok(reads.includes("wait"));
  assert.deepEqual([...LOOKS].sort(), reads.filter((op) => op !== "wait").sort());
});

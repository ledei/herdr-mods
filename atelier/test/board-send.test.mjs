// What a person chooses in a drawing goes to the Quest panel as a card, and the drawing says so only when the panel has
// answered (shell/board-send.js, shell/boards.js, shell/main.js, mod/main.js). The panel here is a stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SOURCE, fake } from "./go/clock.mjs";
import { NATIVE, browser, noChrome, serve, until } from "./newpill/shell.mjs";
import { CHANGE, drawing } from "./board-send/drawing.mjs";
import { herdr, mod, start } from "./board-send/herdr.mjs";
import { noWindow, openWindow } from "./board-send/window.mjs";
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
    const said = why(message({ changes: [change(), change(more)] })) ?? "taken";
    assert.match(said, says, JSON.stringify(more));
    assert.match(said, /^Change 2: /, "and in which change");
  }
  const third = []; third[2] = change();
  for (const changes of [new Array(3), third, [change(), , change()]]) assert.match(why(message({ changes })) ?? "taken", /^Change [12]: the step/, "a list with holes");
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

/** The gates with a clock the test turns; at: what the shell says of itself now; open: how long ago the page opened. */
async function sends(more = {}, open = 2000) {
  const clock = fake(), told = [], app = [], at = { app: true, hidden: false, playing: "Team.dc.html", page: "p", ...more };
  const b = { file: "Team.dc.html", page: "p", loads: 1, ready: true };
  const s = createSends({ clock, state: () => at, toApp: (m) => app.push(m), tell: (to, loads, m) => { if (to.loads === loads) told.push(m); }, now: () => 5000 });
  await clock.tick(open);
  return { s, b, at, clock, told, app, send: (more) => { s.send(b, message(more)); return told.at(-1); } };
}

test("a send goes to the app with the moment it was pressed, and the board hears nothing yet", async () => {
  const { app, told, send } = await sends();
  send({ id: "one", extra: 1 });
  assert.equal(app.length, 1);
  assert.match(app[0].ref, /^[0-9a-f-]{36}$/);
  assert.deepEqual(app[0], { type: "quest-send", ref: app[0].ref, v: 3, changes: [change()], at: 5000 });
  assert.deepEqual(told, []);
});

test("the board hears yes only when the panel said yes", async () => {
  for (const [ok, why, says] of [[true, undefined, { ok: true, why: "" }], [false, "Another quest is open", { ok: false, why: "Another quest is open" }], ["yes", "", { ok: false, why: "The Quest panel did not take them" }], [1, { a: 1 }, { ok: false, why: "The Quest panel did not take them" }]]) {
    const { s, app, told, clock, send } = await sends();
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
  const { s, app, told, clock, send } = await sends();
  send({ id: "one" });
  await clock.tick(4999);
  assert.deepEqual(told, []);
  await clock.tick(1);
  assert.deepEqual(told, [{ __atelier: "sent", id: "one", ok: false, why: "The Quest panel did not answer" }]);
  assert.equal(s.answered(app[0].ref, true), false);
  assert.equal(told.length, 1);
});

test("each gate refuses for its own reason, and nothing goes to the app", async () => {
  for (const [says, more, board] of [
    [/only.*in Herdr/i, { app: false }], [/not on the screen/, { hidden: true }], [/plays/, { playing: null }], [/plays/, { playing: "Other.dc.html" }], [/plays/, { page: "q" }], [/loading/, {}, { ready: false }],
  ]) {
    const x = await sends(more);
    Object.assign(x.b, board);
    const r = x.send({ id: "one" });
    assert.equal(r?.ok, false, String(says)); assert.equal(r.id, "one"); assert.match(r.why, says);
    assert.deepEqual(x.app, []);
  }
});

test("an id that isn't one is refused and never sent back", async () => {
  for (const id of [undefined, "", 7, "a".repeat(65), "a b", "a\n", ["a"]]) {
    const { app, send } = await sends(), r = send({ id });
    assert.equal(r?.ok, false); assert.equal(r.id, null); assert.match(r.why, /id/); assert.deepEqual(app, []);
  }
  const { app, send } = await sends();
  send({ id: "a".repeat(64) });
  assert.equal(app.length, 1);
});

test("not while an agent takes steps in the board, and not for 2 seconds after the last one", async () => {
  const { s, b, app, clock, send } = await sends();
  const one = s.step("Team.dc.html"), two = s.step("Team.dc.html");
  assert.match(send().why, /agent/);
  one();
  await clock.tick(5000);
  assert.match(send().why, /agent/, "the second is still at it");
  two();
  await clock.tick(1900);
  assert.match(send().why, /agent/, "1.9 s after");
  await clock.tick(99);
  assert.match(send().why, /agent/, "1.999 s after");
  assert.deepEqual(app, []);
  await clock.tick(1);
  send();
  assert.equal(app.length, 1, "2 s after");
  s.answered(app[0].ref, true);
  s.step("Other.dc.html");
  s.send(b, message());
  assert.equal(app.length, 2, "steps in another board don't count");
});

const FRESH = "Atelier has just come on the screen. Wait two seconds, then send again";
test("not for 2 seconds after the page has opened or shows again, and a send in that time starts them again", async () => {
  for (const how of ["opened", "shown again"]) {
    const { s, app, clock, send } = await sends({}, how === "opened" ? 0 : 9000);
    if (how !== "opened") s.shown();
    await clock.tick(1900);
    assert.equal(send().why, FRESH, `1.9 s after it ${how}`);
    await clock.tick(1999);
    assert.equal(send().why, FRESH, "1.999 s after the one that was refused");
    assert.deepEqual(app, []);
    await clock.tick(2000);
    send();
    assert.equal(app.length, 1, "2 s after the last one that was refused");
  }
  const { s, app, clock, send } = await sends();
  s.shown();
  await clock.tick(2000);
  send();
  assert.equal(app.length, 1, "2 s after it shows, with nothing sent before");
});

test("whatever else holds a drawing back, one that sends all the time never gets through after the page shows", async () => {
  for (const [what, hold] of [
    ["its last send is on its way", ({ send }) => { send(); return () => {}; }],
    ["an agent takes a step", ({ s }) => s.step("Team.dc.html")],
    ["it is still loading", ({ b }) => { b.ready = false; return () => { b.ready = true; }; }],
  ]) {
    const x = await sends(), free = hold(x), n = x.app.length;
    x.s.shown();
    for (let i = 0; i < 100; i++) { if (i === 30) free(); await x.clock.tick(100); x.send(); }
    assert.equal(x.app.length, n, what);
  }
});

test("a drawing that doesn't play can't hold back the one that does", async () => {
  const { s, app, clock, send } = await sends();
  s.shown();
  for (let i = 0; i < 20; i++) { s.send({ file: "Other.dc.html", page: "p", loads: 1, ready: true }, message()); await clock.tick(100); }
  send();
  assert.equal(app.length, 1);
});

test("one send at a time, but a board that was drawn again may send at once, and doesn't hear the old answer", async () => {
  const { s, b, app, told, send } = await sends();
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

const M = "Main.dc.html", O = "Other.dc.html", FAR = "Far.dc.html", BAD = "Bad.dc.html";
/** The shell on a canvas with two drawings side by side, one on another page and one that sends by itself; its clock is turned by hand. */
async function shell(t, { json, hash = "" } = {}) {
  const at = (x, page, js) => ({ x, y: 0, page, html: drawing(js) });
  const s = await serve(t, { pages: [{ id: "one", name: "One" }, { id: "two", name: "Two" }], boards: { [M]: at(0, "one"), [O]: at(450, "one"), [BAD]: at(900, "one", `setInterval(() => give(), 50);`), [FAR]: at(0, "two") } });
  if (json) { const f = path.join(s.dir, "canvas.json"); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), ...json })); }
  const b = await browser(t);
  const v = await b.open(hash ? { ...s, d: s.d, id: s.id + hash } : s, { width: 1500, before: NATIVE + SOURCE });
  const inB = (file, e) => until(async () => [await v.inBoard(file, e)], `${file} answers`).then(([r]) => r);
  return {
    s, b, v, inB,
    sent: () => v.ev(`__posts.filter((m) => m.type === "quest-send")`),
    got: (file = M) => inB(file, "got"),
    plays: () => v.ev(`document.querySelector(".lbl .play[data-on=true]")?.closest(".lbl").dataset.file ?? null`),
    async play(file) { await v.ev(`document.querySelector('.lbl[data-file="${file}"] .play').click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play on canvas").click()`); await until(async () => (await this.plays()) === file, `${file} plays`); await until(() => v.inBoard(file, "!!window.give"), `${file} runs`); },
    async design() { await v.ev(`document.querySelector('[data-tool="select"]').click()`); await until(async () => (await this.plays()) === null, "nothing plays"); },
    /** Gives a send in that board and waits until it was heard: by the app, or as a no in the board. */
    async give(file = M, more = {}) {
      const id = crypto.randomUUID(), n = (await this.sent()).length;
      await inB(file, `give(${JSON.stringify(id)}, ${JSON.stringify(more)})`);
      return until(async () => (await this.got(file)).find((m) => m.id === id) ?? (await this.sent())[n], "the send is heard");
    },
    answer: (ref, ok, why) => v.ev(`__atelierSent(${JSON.stringify(ref)}, ${JSON.stringify(ok)}, ${JSON.stringify(why ?? null)})`),
    cmd: (op, args) => s.post("/__agent/cmd", { canvas: s.id, op, args: { board: M, ...args } }),
  };
}

test("in the shell", { skip: noChrome, timeout: 180000 }, async (t) => {
  const x = await shell(t), { v, inB, sent, got, answer, plays, cmd } = x;
  const quiet = () => v.ev("__tick(2100)");

  await t.test("a board that sends by itself sends nothing while the canvas is only looked at", async () => {
    await until(async () => (await got(BAD)).length > 3, "it has been told no");
    assert.deepEqual([...new Set((await got(BAD)).map((m) => `${m.ok} ${m.why}`))], ["false Only the drawing that plays can send changes"]);
    assert.deepEqual(await sent(), []);
  });
  await t.test("what the played board sends goes to the app, and the board hears the panel's yes", async () => {
    await x.play(M);
    await quiet(); // since the page opened
    const m = await x.give(M, { text: "hi", swarmId: "other", canvas: "other" });
    assert.deepEqual(Object.keys(m).sort(), ["at", "canvas", "changes", "ref", "type", "v"]);
    assert.equal(m.canvas, x.s.id, "the page's own canvas, whatever the board says");
    assert.deepEqual([m.v, m.changes], [3, [CHANGE]]);
    assert.ok(Math.abs(Date.now() - m.at) < 5000);
    assert.equal((await got()).some((g) => g.ok), false, "not before the panel answers");
    assert.equal(await answer(m.ref, true), true);
    const yes = await until(async () => (await got()).find((g) => g.ok), "the yes");
    assert.match(yes.id, /^[0-9a-f-]{36}$/);
    assert.deepEqual((await got(O)), [], "no other board hears it");
  });
  await t.test("a second board on the screen can't send while the first one plays", async () => {
    assert.match((await x.give(O)).why, /drawing that plays/);
    assert.match((await x.give(M, { v: "3" })).why, /version/);
  });
  await t.test("a hidden page refuses because it is hidden, and an answer still reaches the board there", async () => {
    const m = await x.give(M);
    await v.ev(`Object.defineProperty(document, "hidden", { configurable: true, value: true })`);
    try {
      await answer(m.ref, false, "No quest is open");
      await until(async () => (await got()).find((g) => g.why === "No quest is open"), "the panel's own reason");
      assert.match((await x.give(M)).why, /not on the screen/);
    } finally { await v.ev("delete document.hidden"); }
  });
  await t.test("an agent's press sends nothing, nor does anything for 2 seconds after it", async () => {
    const n = (await sent()).length;
    assert.equal(await v.ev("document.hidden"), false, "shown: that isn't why");
    const r = await cmd("play", { steps: [{ do: "click", selector: "#send" }] });
    assert.equal(r.result?.steps?.[0]?.ok, true, JSON.stringify(r));
    assert.match((await until(async () => (await got()).find((g) => g.id === "pressed"), "the press was heard")).why, /agent/);
    await v.ev("__tick(1900)");
    assert.match((await x.give(M)).why, /agent/, "1.9 s after");
    await v.ev("__tick(200)");
    assert.equal((await sent()).length, n);
    const m = await x.give(M);
    assert.equal(m.type, "quest-send", `2.1 s after: ${JSON.stringify(m)}`);
    await answer(m.ref, true);
  });
  await t.test("an agent's command that fails holds nothing back after its 2 seconds", async () => {
    await quiet();
    const r = await cmd("state", {});
    assert.match(r.error ?? "", /no logic state/, JSON.stringify(r));
    assert.match((await x.give(M)).why, /agent/, "it counted as a step");
    await v.ev("__tick(2000)");
    const m = await x.give(M);
    assert.equal(m.type, "quest-send", `2 s after: ${JSON.stringify(m)}`);
    await answer(m.ref, true);
  });
  await t.test("a wait counts as a step while it runs and after it; a look doesn't", async () => {
    await quiet();
    await cmd("digest", {});
    const m = await x.give(M);
    assert.equal(m.type, "quest-send", JSON.stringify(m));
    await answer(m.ref, true);
    await inB(M, `document.querySelector("#send").animate([{ opacity: 1 }, { opacity: 0.9 }], 1500)`);
    const wait = cmd("wait", { timeoutMs: 4000 });
    await new Promise((r) => setTimeout(r, 300));
    assert.match((await x.give(M)).why, /agent/, "while it waits");
    await wait;
    assert.match((await x.give(M)).why, /agent/, "just after");
    await quiet();
  });
  await t.test("a board that was loaded again hears nothing of what it sent before", async () => {
    for (const how of ["location.reload()", null]) {
      await until(() => inB(M, "!!window.give"), "the drawing runs");
      const m = await until(async () => { const r = await x.give(M); return r.type && r; }, "a send goes out");
      const loads = await inB(M, `performance.timeOrigin`);
      if (how) await inB(M, `setTimeout(() => ${how}, 10)`); else fs.writeFileSync(path.join(x.s.dir, M), drawing("/* changed */"));
      await until(async () => (await v.inBoard(M, "performance.timeOrigin")) !== loads && (await v.inBoard(M, "document.readyState")) === "complete", "it was loaded again");
      await new Promise((r) => setTimeout(r, 300));
      await answer(m.ref, true);
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual((await got()).filter((g) => g.ok), [], how ?? "a changed file");
      await quiet();
    }
  });
  await t.test("no answer in 5 seconds is a no, and a late yes is dropped", async () => {
    await until(async () => (await plays()) === M, "it still plays");
    const m = await until(async () => { const r = await x.give(M); return r.type && r; }, "a send goes out");
    await v.ev("__tick(5000)");
    assert.match((await until(async () => (await got()).at(-1), "the no")).why, /did not answer/);
    assert.equal(await answer(m.ref, true), false);
    assert.equal(await answer("nobody's", true), false);
    assert.equal((await got()).some((g) => g.ok), false);
  });
  await t.test("without Herdr around it, the answer is no at once", async () => {
    await v.ev(`window.__kit = window.webkit; delete window.webkit`);
    try { assert.match((await x.give(M)).why, /Herdr/); } finally { await v.ev(`window.webkit = window.__kit`); }
  });
  assert.deepEqual(await v.ev("__errs"), []);
});

test("in the shell: a drawing that sends all the time gets nothing through after the page opens or shows again", { skip: noChrome, timeout: 120000 }, async (t) => {
  const x = await shell(t), { v, sent, got } = x;
  const hidden = (on) => v.ev(`${on ? `Object.defineProperty(document, "hidden", { configurable: true, value: true })` : "delete document.hidden"}; document.dispatchEvent(new Event("visibilitychange"))`);
  const tenSeconds = async (when) => {
    for (let i = 0; i < 20; i++) { // the drawing sends by the real clock: at least once in each half second of the test's
      const n = (await got(BAD)).length;
      await until(async () => (await got(BAD)).length > n + 1, "it sends again");
      await v.ev("__tick(500)");
    }
    assert.deepEqual(await sent(), [], when);
    assert.equal((await got(BAD)).at(-1).why, FRESH);
  };
  await x.play(BAD);
  await tenSeconds("opened");
  await hidden(true);
  await v.ev("__tick(6000)");
  await until(async () => /not on the screen/.test((await got(BAD)).at(-1).why), "it is refused as hidden");
  await hidden(false);
  await tenSeconds("shown again");
  await x.design();
  await x.play(M);
  await v.ev("__tick(2000)");
  assert.equal((await x.give(M)).type, "quest-send", "a person's one send after 2 quiet seconds");
  assert.deepEqual(await v.ev("__errs"), []);
});

test("the quest is the folder the canvas lies in, and only its own drawing folder counts", () => {
  const root = "/h/data/herdr-swarm";
  assert.equal(mod.questOf(`${root}/shop-1a2b/drawing`, root), "shop-1a2b");
  for (const dir of [`${root}/shop-1a2b`, `${root}/shop-1a2b/designs`, `${root}/shop-1a2b/drawing/more`, `${root}/drawing`, `${root}/archive/drawing`, `${root}/archive/shop-1a2b/drawing`, `${root}/.removed-shop-1a2b-7/drawing`, `${root}//drawing`, "/h/data/herdr-swarm-2/shop/drawing", "/elsewhere/shop-1a2b/drawing", undefined]) assert.equal(mod.questOf(dir, root), null, dir);
  assert.equal(mod.questOf("/shop/drawing", ""), null, "no such folder of quests");
});

/** The mod with a quest and its canvas in a made-up home, a window that only notes what it is told, and `ran`: the programs it asked for. */
async function handover(t, { canvas = "data/herdr-swarm/shop-1a2b/drawing", plan = "{}", open = async () => ({ code: 0, stdout: "", stderr: "" }) } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "atelier-home-")); // through a link on a Mac, as a person's may be
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, "data/herdr-swarm/shop-1a2b"), { recursive: true });
  fs.mkdirSync(path.join(home, canvas), { recursive: true });
  if (plan !== null) fs.writeFileSync(path.join(home, "data/herdr-swarm/shop-1a2b/plan.json"), plan);
  const ran = [], told = [];
  Object.assign(herdr, { home, shared: new Map([["panel.active", { atelier: { tab: "atelier:1" }, closed: [] }]]), layout: { id: "root", type: "row", children: [] } });
  herdr.exec = async (cmd, args) => {
    if (cmd.endsWith("/realpath")) { try { return { code: 0, stdout: `${fs.realpathSync(args[0])}\n`, stderr: "" }; } catch { return { code: 1, stdout: "", stderr: "no such folder" }; } }
    if (cmd.endsWith("/bin/herdr-panel")) { ran.push(args); return open(); }
    return { code: 0, stdout: "", stderr: "" };
  };
  const { view, cx } = start(t);
  view.sock = { write: async (line) => { const m = JSON.parse(line); if (m.op === "jsAsync" && /__atelierSent/.test(m.code)) told.push({ tab: m.id, ...m.args }); }, close() {} };
  view.q = Promise.resolve(); view.pending = 0; view.stopped = false;
  Object.assign(view.getTab("atelier:1"), { created: true, canvas: { id: "c1", path: canvas, dir: fs.realpathSync(path.join(home, canvas)) } });
  Object.assign(view.getTab("atelier:2"), { created: true, canvas: { id: "c2", path: "/x", dir: "/x" } });
  const ref = crypto.randomUUID();
  const send = (tab = "atelier:1", more = {}) => view.event({ op: "shell", id: tab, data: { type: "quest-send", canvas: tab === "atelier:1" ? "c1" : "c2", ref, v: 3, changes: [CHANGE], at: 77, ...more } }, cx);
  return { view, ran, told, send, ref, home, drawing: () => herdr.shared.get("swarm.drawing") ?? null };
}
const later = (ms) => new Promise((r) => setTimeout(r, ms));

test("the mod hands the changes over with the quest's id, opens the Quest panel, and passes its answer to the page that asked", async (t) => {
  const x = await handover(t);
  x.send("atelier:1", { swarmId: "other", text: "hi" });
  await until(() => x.ran.length, "the panel opens");
  assert.deepEqual(x.ran, [["open", "quest", "--active"]]);
  assert.deepEqual(x.drawing(), { ref: x.ref, swarmId: "shop-1a2b", v: 3, changes: [CHANGE], at: 77 });
  herdr.shared.set("swarm.drawingAck", { ref: "another", ok: true });
  herdr.shared.set("panel.active", { atelier: { tab: "atelier:2" }, closed: [] }); // the person is on another tab by now
  await later(150);
  assert.deepEqual(x.told, []);
  herdr.shared.set("swarm.drawingAck", { ref: x.ref, ok: true });
  await until(() => x.told.length, "the answer");
  await later(150);
  assert.deepEqual(x.told, [{ tab: "atelier:1", ref: x.ref, ok: true, why: "" }], "once, and why is always there: a missing one fails in the page");
});

test("the panel's no goes to the page with its reason; a tab that is closed gets nothing", async (t) => {
  const x = await handover(t);
  x.send();
  await until(() => x.ran.length, "the panel opens");
  herdr.shared.set("swarm.drawingAck", { ref: x.ref, ok: "true", why: "Another quest is open" });
  await until(() => x.told.length, "the answer");
  assert.deepEqual(x.told, [{ tab: "atelier:1", ref: x.ref, ok: false, why: "Another quest is open" }]);
  const next = crypto.randomUUID();
  x.send("atelier:1", { ref: next });
  await until(() => x.ran.length === 2, "the panel opens again");
  x.view.tabs.delete("atelier:1");
  herdr.shared.set("swarm.drawingAck", { ref: next, ok: true });
  await later(150);
  assert.equal(x.told.length, 1, "the window would give it to the page that shows now");
});

test("a canvas that is no open quest's drawing is refused with the reason, and the panel is not opened", async (t) => {
  for (const [says, more] of [[/not a quest's drawing/, { canvas: "canvases/shop" }], [/not a quest's drawing/, { canvas: "data/herdr-swarm/archive/shop-1a2b/drawing" }], [/closed/, { plan: null }]]) {
    const x = await handover(t, more);
    x.send();
    await until(() => x.told.length, "the answer");
    assert.equal(x.told[0].ok, false); assert.match(x.told[0].why, says);
    assert.deepEqual([x.ran, x.drawing()], [[], null]);
  }
});

test("changes from a page whose canvas is not the tab's any more go to no quest", async (t) => {
  const OTHER = "data/herdr-swarm/other-3c4d/drawing";
  /** The tab gets the other quest's canvas, as openCanvas does while the old page is still there. */
  const switchTab = (x) => { const dir = path.join(x.home, OTHER); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "../plan.json"), "{}"); x.view.tabs.get("atelier:1").canvas = { id: "c9", path: dir, dir: fs.realpathSync(dir) }; };
  const refused = async (x, what) => {
    await until(() => x.told.length || x.ran.length, "the answer");
    assert.deepEqual([x.ran, x.drawing()], [[], null], what);
    assert.equal(x.told[0].ok, false, what); assert.match(x.told[0].why, /Load the canvas again/, what);
  };
  const before = await handover(t);
  switchTab(before); before.send();
  await refused(before, "the tab has the other canvas when the message comes");
  for (const [what, when] of [["while the mod looks where quests lie", (go) => go()], ["while it reads the plan", setImmediate]]) { // a file takes several turns of the loop to read, setImmediate is the next one
    const x = await handover(t), exec = herdr.exec;
    herdr.exec = async (cmd, args) => { const r = await exec(cmd, args); if (cmd.endsWith("/realpath")) when(() => switchTab(x)); return r; };
    x.send();
    await refused(x, `it gets it ${what}`);
  }
  for (const canvas of [undefined, null, ""]) {
    const x = await handover(t);
    x.send("atelier:1", { canvas });
    await refused(x, "a message that names no canvas");
  }
  const none = await handover(t);
  none.view.tabs.get("atelier:1").canvas = null;
  none.send("atelier:1", { canvas: undefined });
  await refused(none, "nor when the tab has none");
});

test("a Quest panel that doesn't open is a no, and leaves no changes behind for a card later", async (t) => {
  for (const open of [async () => ({ code: 1, stdout: "", stderr: "no" }), async () => { throw new Error("not installed"); }]) {
    const x = await handover(t, { open });
    x.send();
    await until(() => x.told.length, "the answer");
    assert.equal(x.told[0].ok, false); assert.match(x.told[0].why, /could not be opened/);
    assert.equal(x.drawing(), null);
  }
});

// The whole way with nothing of Atelier's left out: a board in the real shell, in the real native window, with the real mod
// and atelierd. Only Herdr and the Quest panel are made up, and the panel takes Atelier's place before it answers.
/** The drawing runs js too, and tells the console what it hears; go(active): the panel that shows; play(): the person presses Play. */
async function wholeWay(t, js) {
  const s = await serve(t, { boards: { [M]: { x: 0, y: 0, html: drawing(`${js} addEventListener("message", (e) => e.data?.__atelier === "sent" && console.warn("sent " + JSON.stringify({ ...e.data, hidden: document.hidden })));`) } } });
  const quest = path.join(s.root, "data/herdr-swarm/shop-1a2b"), dir = path.join(quest, "drawing"), webDir = path.join(s.root, "data/atelier-web");
  fs.mkdirSync(webDir, { recursive: true });
  fs.cpSync(s.dir, dir, { recursive: true });
  fs.writeFileSync(path.join(quest, "plan.json"), "{}");
  const w = await openWindow(t, { portFile: path.join(webDir, "port-4242") });
  const told = []; // by the board, on its console, which the window passes on
  w.on((m) => { const at = m.op === "console" && m.text?.startsWith("sent {") && m.text.slice(5); if (at) told.push(JSON.parse(at)); });
  const layout = (active) => ({ id: "root", type: "row", children: [{ id: "panel-body", type: "stack", active, children: [{ id: "atelier", content: { mod: "atelier" } }, { id: "swarm", content: { mod: "swarm" } }] }] });
  const asked = [];
  Object.assign(herdr, { home: s.root, shared: new Map([["panel.active", { atelier: { tab: "atelier:1", openCanvas: { tab: "atelier:1", path: dir, at: 1 } }, closed: [] }]]), layout: layout("atelier") });
  herdr.exec = async (cmd, args) => {
    if (cmd === "/bin/sh" && args[1].startsWith("echo $PPID")) return { code: 0, stdout: "4242\nherdr\n", stderr: "" };
    if (cmd.endsWith("/realpath")) return { code: 0, stdout: `${fs.realpathSync(args[0])}\n`, stderr: "" };
    if (cmd.endsWith("/bin/herdr-panel")) { asked.push(args); herdr.layout = layout("swarm"); }
    return { code: 0, stdout: "", stderr: "" };
  };
  const { view } = start(t), page = (code) => w.js("atelier:1", code);
  await until(() => page(`return document.body.dataset.state === "ready" && !!document.querySelector(".board.live")`), "the canvas is open", 20000);
  await until(async () => !(await page("return document.hidden")), "it is on the screen");
  await later(2100); // since the page opened
  return { view, page, told, asked, go: (active) => { herdr.layout = layout(active); },
    play: () => page(`document.querySelector(".lbl .play").click(); [...document.querySelectorAll(".pmenu button")].find((n) => n.textContent === "Play on canvas").click()`) };
}
test("the whole way, and back to a page that is hidden by then", { skip: noWindow, timeout: 120000 }, async (t) => {
  const { view, page, told, asked, play } = await wholeWay(t, `setInterval(() => got.some((m) => m.ok) || give(), 200);`);
  await until(() => told.length, "the board tries by itself");
  assert.deepEqual([...new Set(told.map((m) => m.why))], ["Only the drawing that plays can send changes"]);
  await play();
  const want = await until(() => herdr.shared.get("swarm.drawing"), "the changes are handed over");
  assert.deepEqual([want.swarmId, want.v, want.changes], ["shop-1a2b", 3, [CHANGE]]);
  await until(() => page("return document.hidden"), "the Quest panel has its place");
  assert.deepEqual(asked, [["open", "quest", "--active"]]);
  await later(1500); // as a panel that opens for the first time
  assert.equal(told.some((m) => m.ok), false, "nothing is said before the panel answers");
  herdr.shared.set("swarm.drawingAck", { ref: want.ref, ok: true });
  const yes = await until(() => told.find((m) => m.ok), "the yes reaches the board");
  assert.equal(yes.hidden, true, "in a page that is hidden");
  assert.deepEqual(view.errors, []);
});

test("the whole way: a drawing that sends all the time doesn't open the Quest panel again when the person comes back", { skip: noWindow, timeout: 120000 }, async (t) => {
  const { view, page, told, asked, go, play } = await wholeWay(t, `setInterval(() => give(), 50);`);
  await play();
  const want = await until(() => herdr.shared.get("swarm.drawing"), "the changes are handed over");
  await until(() => page("return document.hidden"), "the Quest panel has its place");
  herdr.shared.set("swarm.drawingAck", { ref: want.ref, ok: true });
  await until(() => told.some((m) => m.ok), "the yes reaches the board");
  await later(2500);
  told.length = 0;
  go("atelier");
  await until(async () => !(await page("return document.hidden")), "the person is back");
  await later(5000);
  assert.equal(asked.length, 1, "the Quest panel was opened once");
  assert.ok(told.filter((m) => m.why === FRESH).length > 20, "it kept sending, and was refused");
  assert.equal(await page("return document.hidden"), false);
  await page(`document.querySelector('[data-tool="select"]').click()`);
  assert.equal(await page(`return document.querySelector(".lbl .play[data-on=true]") === null`), true, "Design stops it");
  assert.deepEqual(view.errors, []);
});

test("canvas.json can say which board plays when the canvas opens, and only a board that is there counts", async (t) => {
  const s = await serve(t, { boards: { [M]: { x: 0, y: 0 }, [O]: { x: 450, y: 0 } } });
  const file = path.join(s.dir, "canvas.json"), was = JSON.parse(fs.readFileSync(file, "utf8"));
  const read = async (more) => { fs.writeFileSync(file, JSON.stringify({ ...was, ...more })); const r = await fetch(`${s.d.ui}/__atelier/canvas?canvas=${s.id}`, { headers: { authorization: `Bearer ${s.d.token}`, connection: "close" } }); return { status: r.status, play: (await r.json()).play }; };
  assert.deepEqual(await read({ launch: { view: "canvas", play: O } }), { status: 200, play: O });
  for (const launch of [undefined, null, "x", { view: "canvas" }, { play: "Gone.dc.html" }, { play: 5 }, { play: [O] }, { play: "toString" }]) assert.deepEqual(await read({ launch }), { status: 200, play: null }, JSON.stringify(launch));
  fs.rmSync(path.join(s.dir, O));
  assert.deepEqual(await read({ launch: { play: O } }), { status: 200, play: null }, "its file is gone");
  await read({ launch: { view: "canvas", play: M } });
  assert.equal((await s.post("/__agent/board", { canvas: s.id, op: "move", file: M, x: 9, y: 9 })).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).launch, { view: "canvas", play: M }, "a change of the canvas keeps it");
});

test("the board that canvas.json names plays at each load of the page, on its own page, and never by itself after that", { skip: noChrome, timeout: 120000 }, async (t) => {
  const x = await shell(t, { json: { launch: { view: "canvas", play: FAR } } }), { v, s, plays } = x;
  const page = () => v.ev(`document.querySelector("#pages .page-cur").textContent`);
  await until(async () => (await plays()) === FAR, "it plays");
  assert.equal(await page(), "Two");
  await v.ev("__tick(2000)"); // since the page opened
  assert.equal((await x.give(FAR)).type, "quest-send", "it can send");
  await x.design();
  const file = path.join(s.dir, "canvas.json"), now = JSON.parse(fs.readFileSync(file, "utf8"));
  now.boards[FAR].x = 40;
  fs.writeFileSync(file, JSON.stringify(now));
  await until(() => v.ev(`document.querySelector('.board[data-file="${FAR}"]').style.left === "40px"`), "the canvas is read again");
  assert.equal(await plays(), null, "a changed canvas starts nothing");
  await v.p("Page.reload");
  await until(() => v.ev(`!!window.__atelierInit && __atelierInit(${JSON.stringify(s.d.token)})`), "the shell loads again");
  await until(async () => (await plays()) === FAR, "it plays again");
  assert.deepEqual(await v.ev("__errs"), []);
});

test("the board in the address wins over the one canvas.json names", { skip: noChrome, timeout: 120000 }, async (t) => {
  const x = await shell(t, { json: { launch: { play: FAR } }, hash: `&board=${encodeURIComponent(O)}` });
  await later(300);
  assert.equal(await x.plays(), null);
  assert.equal(await x.v.ev(`document.querySelector("#pages .page-cur").textContent`), "One");
});

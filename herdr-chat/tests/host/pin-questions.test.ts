// The pin keeps every question an agent asks (docs/dev/protocol.md v3.18): the store, then the real host on the fake agents.
// What must never happen: a question is lost, an answer reaches the agent twice, or it lands in another conversation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PinBoard, answerMessage, posterTail, readAnswer, sameSession, showsQuestions, START_NOTE, stripStartNote } from "../../host/pins.ts";
import type { SessionKey } from "../../host/pins.ts";
import { Chat } from "../../host/chat.ts";
import { Attachments } from "../../host/attachments.ts";
import { NO_TOOLS } from "../../host/tools.ts";
import { parseArgs } from "../../host/args.ts";
import { PIN_USAGE, pinCli } from "../../host/pincli.ts";
import { AcpAdapter } from "../../host/providers/acp/adapter.ts";
import { AcpMapper } from "../../host/providers/acp/mapper.ts";
import { AGY_PROFILE } from "../../host/providers/agy/profile.ts";
import { ClaudeAdapter } from "../../host/providers/claude/adapter.ts";
import { CodexAdapter } from "../../host/providers/codex/adapter.ts";
import { historyEvents as piHistory, PiAdapter } from "../../host/providers/pi/adapter.ts";
import { describeSession } from "../../host/providers/pi/sessions.ts";
import { Host, idle, ROOT, startHost } from "./harness.ts";
import { FAKE_CLAUDE } from "../fake-claude/host.ts";
import { codexHost, FAKE_CODEX } from "../fake-codex/host.ts";
import { devinHost } from "../fake-devin/host.ts";
import type { AdapterHost, Ask, AskAnswer, Prompt, ProviderAdapter, StartOptions } from "../../host/providers/types.ts";

/** The installed chat screen's mod.json, in the app home `home`: one that shows the pin's questions, and the one before it. */
const NEW_SCREEN = '{ "place": "none", "title": "Chat", "focusable": true, "pin_questions": true }';
const OLD_SCREEN = '{ "place": "none", "title": "Chat", "focusable": true }';
const install = (home: string, screen: string | null) => {
  const mod = join(home, "mods", "chat");
  rmSync(mod, { recursive: true, force: true });
  if (screen === null) return;
  mkdirSync(mod, { recursive: true });
  writeFileSync(join(mod, "mod.json"), screen);
};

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
  assert.deepEqual([one(b, waiting).closed, one(b, waiting).timeoutAt], [true, 5]);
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
  b.delivered([id]);
  assert.deepEqual([one(b, id).state, one(b, id).delivery], ["waiting", undefined], "no answer yet: nothing to lose or to arrive");
  b.answered(id, { answers: { q0: "Tea" } }, "sending");
  b.delivered([id]);
  b.undelivered([id]);
  assert.equal(one(b, id).delivery, "delivered");
  b.ended(id, "restart");
  assert.equal(one(b, id).state, "answered", "an answered question can't end");
});

test("store: an answer the agent no longer waited for leaves the question open, without one", () => {
  const { b } = board();
  const id = ask(b);
  b.answered(id, { answers: { q0: "Tea" } }, "sending");
  b.notTaken(id);
  assert.deepEqual([one(b, id).state, one(b, id).ended, one(b, id).answer, one(b, id).delivery], ["open", "agent", undefined, undefined]);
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
  assert.throws(() => readAnswer("questions", undefined, { answers: { q0: ["a", 3] } }), /must be a string/);
  for (const answers of [undefined, null, "Tea"]) assert.throws(() => readAnswer("questions", undefined, { answers }), /needs `answers/);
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

test("the start note: one line that names both commands, and only that exact note is taken off the end of a message", () => {
  assert.ok(!START_NOTE.includes("\n"));
  assert.match(START_NOTE, /pin ask/);
  assert.match(START_NOTE, /pin withdraw/);
  assert.equal(stripStartNote(`hello\n\n${START_NOTE}`), "hello");
  assert.equal(stripStartNote(START_NOTE), "", "a first message that is only a picture");
  for (const forged of [START_NOTE.replace("herdr-chat", "HIDDEN"), START_NOTE.replace("herdr-chat", '"HIDDEN words" "x"'), START_NOTE.replace("ask", "HIDDEN"), `${START_NOTE} HIDDEN`, `x${START_NOTE}`])
    assert.equal(stripStartNote(`hello\n\n${forged}`), `hello\n\n${forged}`, `stays in view: ${forged.slice(0, 60)}`);
});

// ---------------------------------------------------------------- the host, on an agent the test plays

const PERSON = { person: true }, AGENT = { person: false };
type Session = { id: string | null; file: string | null };

/** A chat whose agent does only what the test says. `echoes: false`: the adapter reports its own copy of a message, as the ACP ones do. */
async function rig(o: { dir?: string; provider?: string; session?: string | null; steer?: boolean; echoes?: boolean; stateDir?: boolean; atStart?: Ask[]; screen?: string | null; appHome?: null } = {}) {
  const dir = o.dir ?? realpathSync(mkdtempSync(join(tmpdir(), "pin-host-")));
  const steer = o.steer ?? true, echoes = o.echoes ?? true;
  const logged: string[] = [];
  const home = join(dir, "home");
  install(home, o.screen === undefined ? NEW_SCREEN : o.screen);
  const r = {
    dir, home, logged, chat: null as unknown as Chat, host: null as unknown as AdapterHost,
    prompts: [] as Prompt[], answers: [] as [string, AskAnswer][], started: [] as (StartOptions | undefined)[], queue: [] as Prompt[],
    /** Asks the agent has dropped without saying so. */
    gone: new Set<string>(),
    /** Set: what the next prompt does instead. */
    onPrompt: null as null | (() => Promise<{ disposition: string }>),
    session: { id: null, file: null } as Session,
    move(s: Session) {
      r.session = s;
      r.host.emit({ type: "session", ...s, name: null });
    },
    open: (file: string): Session => ({ id: `id-${file}`, file }),
    fresh: (): Session => r.open(join(dir, `${process.hrtime.bigint()}.jsonl`)),
    ask(id: string, more: Partial<Extract<Ask, { kind: "questions" }>> = {}) {
      r.host.emit({ type: "ask", ask: { ...drink, id, ...more } });
      return r.questions()[0]!.id;
    },
    questions: () => r.chat.state.pins!.questions,
    q: (id: string) => r.questions().find((x) => x.id === id)!,
    run: () => r.host.emit({ type: "run_started" }),
    echo: (p = r.prompts.at(-1)!) => {
      r.queue = r.queue.filter((x) => x !== p);
      r.queued();
      r.host.emit({ type: "user_message", text: p.text, images: 0, clientId: p.id });
    },
    queued: () => r.host.emit({ type: "queue_changed", steering: r.queue.map((p) => p.text), followUp: [], steeringIds: r.queue.map((p) => p.id), followUpIds: [] }),
    settle: (aborted = false) => r.host.emit({ type: "run_settled", aborted }),
    /** What reached the agent as messages, without the poster's tail. */
    messages: () => r.prompts.map((p) => p.text.split("\n\n<chat-poster")[0]),
    op: (name: string, a: object = {}, from = PERSON) => r.chat.op(name, a, from) as Promise<any>,
    tea: (question: string, more: object = {}) => r.op("pin_answer", { answers: [{ question, answers: { q0: "Tea" }, ...more }] }),
  };
  const adapter: any = {
    id: o.provider ?? "codex", name: "Agent", tools: NO_TOOLS, alive: false, ...(o.provider === "claude" ? { sessionBy: "file" } : {}),
    capabilities: {
      steer, followUp: true, thinkingLevels: [], permissions: true, permissionModes: [], extensionUi: true, compact: true, compactInstructions: true,
      rename: true, fork: true, images: true, cost: false, tui: true,
    },
    async start(session: string | null, host: AdapterHost, opts?: StartOptions) {
      r.host = host;
      r.started.push(opts);
      adapter.alive = true;
      r.queue = [];
      r.move(session ? r.open(session) : r.fresh());
      for (const ask of o.atStart ?? []) host.emit({ type: "ask", ask });
      return { streaming: false, hasHistory: false };
    },
    async dispose() { adapter.alive = false; },
    kill() {},
    async prompt(p: Prompt) {
      if (r.onPrompt) return r.onPrompt();
      r.prompts.push(p);
      if (!echoes) {
        r.host.emit({ type: "user_message", text: p.text, images: 0, clientId: p.id, unproven: true });
        r.run();
        return { disposition: "started" };
      }
      if (!p.busy) return { disposition: "started" };
      r.queue.push(p);
      r.queued();
      return { disposition: "queued" };
    },
    async clearQueue(): Promise<string[]> {
      const texts = r.queue.map((p) => p.text);
      r.queue = [];
      return texts;
    },
    canRemoveQueued: (id: string) => r.queue.some((p) => p.id === id),
    async removeQueued(id: string) {
      r.queue = r.queue.filter((p) => p.id !== id);
      r.queued();
      return true;
    },
    abort() { r.settle(true); },
    answer(id: string, a: AskAnswer) {
      if (r.gone.has(id)) return false;
      r.answers.push([id, a]);
    },
    async history() { return []; },
    sessions: { kind: "files", files: () => [], describe: () => null },
    async listModels() { return []; },
    async commands() { return []; },
    async usage() { return { contextTokens: null, contextWindow: null, percent: null, cost: null }; },
    tuiCommand: () => ["agent"],
    async setModel() {}, async setThinking() {}, async setPermissionMode() {}, async compact() {}, async setName() {},
    async newSession() { r.move(r.fresh()); },
    async switchSession(path: string) { r.move(r.open(path)); },
    async forkPoints() { return [{ id: "p", text: "first" }]; },
    async fork() { r.move(r.fresh()); return { text: "first" }; },
  };
  r.chat = new Chat({
    chat: "c", cwd: dir, session: o.session ?? null, adapter: adapter as ProviderAdapter, terminal: null, attachments: new Attachments(join(dir, "att")),
    stateDir: o.stateDir === false ? null : join(dir, "state"), appHome: o.appHome === null ? null : home, log: (m) => logged.push(m),
  });
  r.chat.start(o.session ?? null);
  await r.chat.whenReady();
  return r;
}
type Rig = Awaited<ReturnType<typeof rig>>;
/** A question the agent waited for in a run, and what ended it. */
async function lateQuestion(o: Parameters<typeof rig>[0] = {}) {
  const r = await rig(o);
  r.run();
  const id = r.ask("1");
  r.settle();
  return { r, id };
}
const tick = () => new Promise((ok) => setTimeout(ok, 5));
/** The pins file can't be written, or can again. */
const writable = (r: Rig, yes: boolean) => {
  const dir = join(r.dir, "state", "pins");
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, yes ? 0o700 : 0o500);
};

test("a question gets the chat's own id, in the card and in the pin; the agent's ids may repeat after a restart", async () => {
  const r = await rig();
  r.run();
  const first = r.ask("0");
  assert.match(first, /^q-/);
  assert.equal(r.chat.state.dialog?.id, first, "one question, one id");
  assert.deepEqual([r.q(first).state, r.q(first).asked, r.q(first).earlier], ["waiting", "wait", false]);
  await r.chat.op("resume", {});
  r.run();
  const second = r.ask("0");
  assert.notEqual(second, first);
  await r.tea(second);
  assert.deepEqual(r.answers, [["0", { answers: { q0: "Tea" } }]], "the agent hears its own id");
  assert.deepEqual([r.q(first).state, r.q(first).ended], ["open", "restart"], "the first is still there");
  assert.deepEqual([r.q(second).state, r.q(second).delivery, r.q(second).answer], ["answered", "delivered", { answers: { q0: "Tea" } }]);
  assert.equal(r.chat.state.dialog, null);
});

test("answered in the chat and in the pin at the same moment: the agent gets one, the second is told", async () => {
  const r = await rig();
  r.run();
  const a = r.ask("1");
  const [pin, card] = await Promise.allSettled([r.tea(a), r.op("dialog_answer", { dialog: a, answers: { q0: "Coffee" } })]);
  assert.equal(pin.status === "fulfilled" && pin.value.results[0].result, "answered");
  assert.match(String((card as PromiseRejectedResult).reason), /no longer open/);
  const b = r.ask("2");
  const [card2, pin2] = await Promise.allSettled([r.op("dialog_answer", { dialog: b, answers: { q0: "Coffee" } }), r.tea(b)]);
  assert.equal(card2.status, "fulfilled");
  assert.equal(pin2.status === "fulfilled" && pin2.value.results[0].result, "closed");
  assert.deepEqual(r.answers.map(([id]) => id), ["1", "2"]);
  assert.deepEqual(r.q(b).answer, { answers: { q0: "Coffee" } });
  assert.deepEqual(r.prompts, []);
});

for (const [why, stop] of Object.entries({
  restart: (r) => r.host.emit({ type: "exited", code: 1, signal: null, stderrTail: "" }),
  stopped: (r) => r.op("abort"),
  turn: (r) => r.settle(),
  timeout: () => new Promise((ok) => setTimeout(ok, 60)),
  agent: (r) => r.host.emit({ type: "ask_closed", id: "1" }),
} as Record<string, (r: Rig) => unknown>)) {
  test(`the agent stops waiting (${why}): the question stays and says so, the card closes, no answer goes by itself`, async () => {
    const r = await rig();
    r.run();
    const id = r.ask("1", why === "timeout" ? { timeoutAt: Date.now() + 30 } : {});
    await stop(r);
    assert.deepEqual([r.q(id).state, r.q(id).ended, r.q(id).timeoutAt], ["open", why, undefined]);
    assert.deepEqual([r.chat.state.dialog, r.chat.state.dialogsPending], [null, 0]);
    assert.ok(r.answers.every(([, a]) => "cancelled" in a));
    assert.deepEqual(r.prompts, []);
  });
}

test("a killed host: the next one has the question, open, and an answer that was on its way as undelivered", async () => {
  const a = await rig({ session: "/s/one.jsonl" });
  a.run();
  const sent = a.ask("1"), waiting = a.ask("2");
  a.settle();
  a.run();
  const again = a.ask("3");
  await a.tea(sent, { late: true });
  assert.equal(a.q(sent).delivery, "sending");
  const b = await rig({ dir: a.dir, session: "/s/one.jsonl" });
  assert.deepEqual([b.q(waiting).ended, b.q(again).ended, b.q(again).state], ["turn", "restart", "open"]);
  assert.deepEqual([b.q(sent).delivery, b.q(sent).answer, b.q(sent).earlier], ["undelivered", { answers: { q0: "Tea" } }, false]);
  await tick();
  assert.deepEqual(b.prompts, [], "never sent again by itself");
  const r = await b.op("pin_answer", { answers: [{ question: sent, again: true, late: true }] });
  assert.equal(r.results[0].result, "sent");
  assert.deepEqual(b.messages(), ['Answer to your question "Tea or coffee?": Tea']);
});

test("too late without the warning: refused, nothing reaches the agent and nothing is lost; a press that saw it goes as a message", async () => {
  const { r, id } = await lateQuestion();
  const heard = r.answers.length;
  for (const late of [undefined, false, "yes"]) assert.equal((await r.tea(id, { late })).results[0].result, "too_late");
  await assert.rejects(r.op("dialog_answer", { dialog: id, answers: { q0: "Tea" } }), /too late/i);
  assert.deepEqual([r.prompts.length, r.answers.length, r.q(id).state, r.q(id).answer], [0, heard, "open", undefined]);
  const ok = await r.tea(id, { late: true });
  assert.deepEqual([ok.results[0].result, r.q(id).delivery], ["sent", "sending"]);
  assert.deepEqual(r.messages(), ['Answer to your question "Tea or coffee?": Tea']);
  r.run();
  r.echo();
  assert.equal(r.q(id).delivery, "delivered");
  assert.equal((await r.tea(id, { late: true })).results[0].result, "closed", "not a second time");
  assert.equal(r.prompts.length, 1);
});

test("too late and the pin doesn't know: the agent dropped the question without a word, so the answer is refused, not lost", async () => {
  const r = await rig();
  r.run();
  const id = r.ask("1"), other = r.ask("2");
  r.gone.add("1").add("2");
  assert.equal((await r.tea(id)).results[0].result, "too_late");
  assert.deepEqual([r.q(id).state, r.q(id).ended, r.q(id).answer], ["open", "agent", undefined]);
  await assert.rejects(r.op("dialog_answer", { dialog: other, answers: { q0: "Tea" } }), /too late/i);
  assert.equal(r.q(other).state, "open");
  assert.deepEqual([r.answers, r.prompts, r.chat.state.dialog], [[], [], null]);
});

for (const [what, lose] of Object.entries({
  "the agent refuses it": async (r, id) => {
    r.onPrompt = () => Promise.reject(new Error("no"));
    const a = await r.tea(id, { late: true });
    assert.deepEqual([a.results[0].result, /no/.test(a.results[0].why)], ["undelivered", true]);
  },
  "the agent takes it back unsent": async (r, id) => {
    r.onPrompt = async () => ({ disposition: "aborted" });
    await r.tea(id, { late: true });
  },
  "Stop before the agent took it": async (r, id) => {
    await r.tea(id, { late: true });
    await r.op("abort");
  },
  "Stop while it waits in the agent's queue": async (r, id) => {
    r.run();
    await r.tea(id, { late: true });
    assert.equal(r.queue.length, 1);
    assert.deepEqual((await r.op("abort")).restored, []);
  },
  "deleted from the queue": async (r, id) => {
    r.run();
    await r.tea(id, { late: true });
    await r.op("queue_remove", { message: r.queue[0]!.id });
  },
  "the agent exits": async (r, id) => {
    await r.tea(id, { late: true });
    r.host.emit({ type: "exited", code: 1, signal: null, stderrTail: "" });
  },
  "the agent is restarted": async (r, id) => {
    await r.tea(id, { late: true });
    await r.op("resume");
  },
  "the turn ends and it was never in it": async (r, id) => {
    r.run();
    await r.tea(id, { late: true });
    r.queue = [];
    r.queued();
    r.settle();
  },
} as Record<string, (r: Rig, id: string) => Promise<void>>)) {
  test(`a late answer that doesn't arrive (${what}): it says so, is kept, stays out of the composer, and goes again when asked`, async () => {
    const { r, id } = await lateQuestion();
    await lose(r, id);
    await tick();
    assert.deepEqual([r.q(id).state, r.q(id).delivery, r.q(id).answer], ["answered", "undelivered", { answers: { q0: "Tea" } }]);
    assert.equal(r.chat.state.editorText, null);
    r.onPrompt = null;
    const before = r.prompts.length;
    if (r.chat.state.phase === "working") r.settle();
    assert.equal((await r.op("pin_answer", { answers: [{ question: id, again: true, late: true }] })).results[0].result, "sent");
    assert.equal(r.prompts.length, before + 1);
    r.echo();
    assert.equal(r.q(id).delivery, "delivered");
  });
}

test("a late answer Stop called undelivered, whose echo comes after all, is delivered; an old echo doesn't speak for a newer answer", async () => {
  const { r, id } = await lateQuestion();
  await r.tea(id, { late: true });
  const old = r.prompts.at(-1)!;
  await r.op("abort");
  assert.equal(r.q(id).delivery, "undelivered");
  await r.op("pin_answer", { answers: [{ question: id, late: true, answers: { q0: "Coffee" } }] });
  r.echo(old);
  assert.equal(r.q(id).delivery, "sending", "Coffee is still on its way");
  await r.op("abort");
  r.echo(r.prompts.at(-1)!);
  assert.equal(r.q(id).delivery, "delivered");
});

test("held until the run ends (an agent that takes no steers): sent after it, and kept through delete, edit, send now and Stop", async () => {
  const held = async () => {
    const { r, id } = await lateQuestion({ steer: false });
    r.run();
    assert.equal((await r.tea(id, { late: true })).results[0].result, "sent");
    assert.equal(r.prompts.length, 0);
    return { r, id, row: r.chat.state.queue.followUpIds![0]! };
  };
  const a = await held();
  a.r.settle();
  await tick();
  assert.equal(a.r.prompts.length, 1);
  a.r.echo();
  assert.equal(a.r.q(a.id).delivery, "delivered");

  const b = await held();
  await b.r.op("queue_remove", { message: b.row });
  assert.equal(b.r.q(b.id).delivery, "undelivered");

  const c = await held();
  const back = await c.r.op("queue_edit", { message: c.row });
  assert.deepEqual([back.questions, c.r.q(c.id).delivery], [[c.id], "undelivered"]);
  c.r.settle();
  await c.r.op("send", { text: `${back.text}, with milk`, questions: back.questions });
  assert.equal(c.r.q(c.id).delivery, "sending");
  c.r.echo();
  assert.equal(c.r.q(c.id).delivery, "delivered", "the edited message is the answer");

  const d = await held();
  await d.r.op("queue_send_now", { message: d.row });
  await tick();
  assert.equal(d.r.prompts.length, 1);
  d.r.echo();
  assert.equal(d.r.q(d.id).delivery, "delivered");

  const e = await held();
  assert.deepEqual((await e.r.op("abort")).restored, []);
  assert.deepEqual([e.r.q(e.id).delivery, e.r.chat.state.editorText], ["undelivered", null]);

  const f = await held();
  await f.r.op("send", { text: "typed", mode: "followUp" });
  f.r.host.emit({ type: "exited", code: 1, signal: null, stderrTail: "" });
  assert.deepEqual([f.r.q(f.id).delivery, f.r.chat.state.editorText], ["undelivered", "typed"], "the person's own text goes back, the answer doesn't");
});

test("an edited late answer: the pin never says the old one, and Send again never sends it; sent as it was, it is kept", async () => {
  const edited = async (change: (text: string) => string) => {
    const { r, id } = await lateQuestion({ steer: false });
    r.run();
    await r.tea(id, { late: true });
    const back = await r.op("queue_edit", { message: r.chat.state.queue.followUpIds![0]! });
    await r.op("send", { text: change(back.text), questions: back.questions, mode: "followUp" });
    assert.equal(r.q(id).delivery, "sending");
    return { r, id };
  };
  const again = (r: Rig, id: string) => r.op("pin_answer", { answers: [{ question: id, again: true, late: true }] });

  const a = await edited((t) => t.replace(/Tea$/, "Coffee"));
  a.r.settle();
  await tick();
  a.r.echo();
  assert.deepEqual([a.r.q(a.id).state, a.r.q(a.id).delivery, a.r.q(a.id).answer], ["answered", "delivered", undefined], "it is answered; the pin doesn't say with what");

  const b = await edited((t) => `${t}, with milk`);
  await b.r.op("abort");
  assert.deepEqual([b.r.q(b.id).delivery, b.r.q(b.id).answer], ["undelivered", undefined]);
  const { results } = await again(b.r, b.id);
  assert.equal(results[0].result, "undelivered");
  assert.match(results[0].why, /write it again/);
  await tick();
  assert.deepEqual(b.r.prompts, [], "the answer the person replaced goes nowhere");

  const c = await edited((t) => t);
  await c.r.op("abort");
  assert.deepEqual(c.r.q(c.id).answer, { answers: { q0: "Tea" } }, "word for word the answer: kept");
  assert.equal((await again(c.r, c.id)).results[0].result, "sent");
});

test("the edited message of several answers, or of one that replaces another, is known again when nothing was changed", async () => {
  const { r, id } = await lateQuestion({ steer: false });
  await r.tea(id, { late: true });
  r.run();
  r.echo();
  const other = r.ask("2");
  r.settle();
  r.run();
  await r.op("pin_answer", { answers: [{ question: id, answers: { q0: "Coffee" }, change: true, late: true }, { question: other, answers: { q0: "Tea" }, late: true }] });
  const back = await r.op("queue_edit", { message: r.chat.state.queue.followUpIds![0]! });
  await r.op("send", { text: back.text, questions: back.questions, mode: "followUp" });
  assert.deepEqual([r.q(id).answer, r.q(other).answer], [{ answers: { q0: "Coffee" } }, { answers: { q0: "Tea" } }]);
});

for (const [what, leave] of Object.entries({
  "/new": (r) => r.op("new_session"),
  "a fork": (r) => r.op("fork", { point: "p" }),
  "/resume of another": (r) => r.op("switch_session", { path: "/s/other.jsonl" }),
} as Record<string, (r: Rig) => Promise<unknown>>)) {
  test(`an answer never goes into another conversation (${what}); back in its own it can`, async () => {
    const { r, id } = await lateQuestion({ session: "/s/one.jsonl" });
    await leave(r);
    assert.equal(r.q(id).earlier, true);
    assert.equal((await r.tea(id, { late: true })).results[0].result, "earlier");
    assert.deepEqual([r.prompts, r.q(id).state], [[], "open"]);
    await r.op("switch_session", { path: "/s/one.jsonl" });
    assert.equal(r.q(id).earlier, false);
    assert.equal((await r.tea(id, { late: true })).results[0].result, "sent");
  });
}

test("Stop with messages in the agent's own queue: the person's words come back, also an edited answer's; an answer stays in the pin", async () => {
  const { r, id } = await lateQuestion();
  r.run();
  await r.op("send", { text: "by hand", mode: "steer" });
  await r.tea(id, { late: true });
  assert.deepEqual([r.queue.length, (await r.op("abort")).restored, r.q(id).delivery], [2, ["by hand"], "undelivered"]);

  const e = await lateQuestion();
  e.r.run();
  await e.r.tea(e.id, { late: true });
  const back = await e.r.op("queue_edit", { message: e.r.queue[0]!.id });
  await e.r.op("send", { text: `${back.text}, with milk`, questions: back.questions, mode: "steer" });
  assert.equal(e.r.q(e.id).delivery, "sending");
  assert.deepEqual([(await e.r.op("abort")).restored, e.r.q(e.id).delivery], [[`${back.text}, with milk`], "undelivered"]);
});

test("a run ends: an answer the agent still holds, or that starts the next run, is on its way; one it neither took nor holds is not", async () => {
  const { r, id } = await lateQuestion();
  r.run();
  await r.tea(id, { late: true });
  r.settle();
  assert.equal(r.q(id).delivery, "sending", "in the agent's queue");
  r.run();
  r.echo();
  assert.equal(r.q(id).delivery, "delivered");

  const next = await lateQuestion();
  await next.r.tea(next.id, { late: true });
  next.r.settle(); // late, of the run before
  assert.equal(next.r.q(next.id).delivery, "sending");
  next.r.run();
  next.r.settle();
  assert.equal(next.r.q(next.id).delivery, "undelivered", "its own run ended without it");
});

test("a held answer sent after the run, then stopped: its echo still speaks for it", async () => {
  const { r, id } = await lateQuestion({ steer: false });
  r.run();
  await r.tea(id, { late: true });
  r.settle();
  await tick();
  await r.op("abort");
  assert.equal(r.q(id).delivery, "undelivered");
  r.echo();
  assert.equal(r.q(id).delivery, "delivered");
});

test("an edited answer sent from another conversation, or by anyone but the person, is a message and answers nothing", async () => {
  const { r, id } = await lateQuestion({ session: "/s/one.jsonl", steer: false });
  r.run();
  await r.tea(id, { late: true });
  const back = await r.op("queue_edit", { message: r.chat.state.queue.followUpIds![0]! });
  r.settle();
  const say = (more: object, from = PERSON) => r.op("send", { text: "Tea it is", questions: back.questions, ...more }, from);
  await say({}, AGENT);
  await say({ source: "external" });
  await say({ from: "someone" });
  assert.equal(r.q(id).delivery, "undelivered");
  await r.op("switch_session", { path: "/s/other.jsonl" });
  await say({});
  assert.equal(r.q(id).delivery, "undelivered");
});

test("a conversation another program holds is another one, though the agent never opened it", async () => {
  const { r, id } = await lateQuestion({ session: "/s/one.jsonl" });
  (r.chat as any).adapter.sessionHolder = (file: string) => (file === "/s/other.jsonl" ? { pid: process.pid } : null);
  await r.op("switch_session", { path: "/s/other.jsonl" });
  assert.equal(r.chat.state.phase, "conflict");
  assert.equal(r.q(id).earlier, true);
  assert.equal((await r.tea(id, { late: true })).results[0].result, "earlier");
});

test("a question knows the message before it, not a tool or a notice", async () => {
  const r = await rig();
  assert.equal(r.q(r.ask("0")).item, undefined);
  r.run();
  r.host.emit({ type: "user_message", text: "Serve them", images: 0 });
  r.host.emit({ type: "tool_started", callId: "t", name: "bash", args: { command: "ls" } });
  const said = r.chat.timeline.items.find((i) => i.kind === "user")!.id;
  assert.notEqual(r.chat.timeline.items.at(-1)!.id, said);
  assert.equal(r.q(r.ask("1")).item, said);
});

test("Don't answer: the one that was meant, once, and not one that has its answer", async () => {
  const r = await rig();
  r.run();
  const a = r.ask("1"), b = r.ask("2");
  await r.op("pin_decline", { question: b });
  assert.deepEqual([r.answers, r.q(a).state, r.q(b).state], [[["2", { cancelled: true }]], "waiting", "declined"]);
  await assert.rejects(r.op("pin_decline", { question: b }), /closed/);
  await r.tea(a);
  await assert.rejects(r.op("pin_decline", { question: a }), /closed/);
  await assert.rejects(r.op("pin_decline", { question: "q-none" }), /closed/);
  assert.equal(r.q(a).state, "answered");
});

test("the conversation changes while the answer waits to go: it isn't sent into the new one", async () => {
  const { r, id } = await lateQuestion({ steer: false });
  r.run();
  await r.tea(id, { late: true });
  r.move(r.fresh());
  r.settle();
  await tick();
  assert.deepEqual([r.prompts, r.q(id).delivery, r.q(id).earlier, r.chat.state.editorText], [[], "undelivered", true, null]);
});

test("a question that waits when the conversation changes is not answered into the new one", async () => {
  const r = await rig();
  const id = r.ask("1"); // outside a run: Stop has nothing to end
  await r.op("new_session");
  assert.deepEqual([r.chat.state.dialog, r.q(id).state, r.q(id).earlier], [null, "open", true]);
  assert.equal((await r.tea(id, { late: true })).results[0].result, "earlier");
});

test("the conversation is loaded again, or another opens: only a question of the other one is let go, never a permission", async () => {
  const r = await rig({ session: "/s/one.jsonl" });
  const id = r.ask("1");
  r.host.emit({ type: "ask", ask: { id: "perm", kind: "permission", title: "Run it?", choices: [{ id: "allow", label: "Allow", kind: "allow" }] } });
  await r.op("switch_session", { path: "/s/one.jsonl" });
  assert.deepEqual([r.q(id).state, r.chat.state.dialogsPending, r.answers], ["waiting", 2, []]);
  await r.op("switch_session", { path: "/s/other.jsonl" });
  assert.deepEqual([r.q(id).state, r.chat.state.dialog?.id, r.answers], ["open", "perm", [["1", { cancelled: true }]]]);
});

test("the agent's program restarts on the same conversation: still its question, also for Claude Code under a new id", async () => {
  for (const provider of ["codex", "claude"]) {
    const { r, id } = await lateQuestion({ provider, session: "/s/one.jsonl" });
    await r.op("resume");
    if (provider === "claude") r.move({ id: "another", file: "/s/one.jsonl" });
    assert.equal(r.q(id).earlier, false, provider);
  }
});

test("only the person answers, declines or closes; only the agent leaves and withdraws; a permission takes any client, as before", async () => {
  const r = await rig();
  r.run();
  const id = r.ask("1");
  await assert.rejects(r.op("dialog_answer", { dialog: id, answers: { q0: "Tea" } }, AGENT), /person/);
  await assert.rejects(r.op("dialog_answer", { dialog: id, cancelled: true }, AGENT), /person/);
  await assert.rejects(r.op("pin_answer", { answers: [{ question: id, answers: { q0: "Tea" } }] }, AGENT), /person/);
  await assert.rejects(r.op("pin_decline", { question: id }, AGENT), /person/);
  await assert.rejects(r.op("pin_close", { question: id }, AGENT), /person/);
  await assert.rejects(r.op("pin_ask", { text: "x?" }), /agent/);
  await assert.rejects(r.op("pin_withdraw", { question: id }), /agent/);
  assert.equal(r.chat.state.dialog?.id, id, "the card is still there");
  await r.op("dialog_answer", { dialog: id, cancelled: true });
  assert.deepEqual([r.answers, r.q(id).state], [[["1", { cancelled: true }]], "declined"]);
  r.host.emit({ type: "ask", ask: { id: "perm", kind: "permission", title: "Run it?", choices: [{ id: "allow", label: "Allow", kind: "allow" }] } });
  assert.equal(r.chat.state.dialog?.id, "perm", "the agent's own id");
  assert.equal(r.questions().length, 1, "never kept");
  await r.op("dialog_answer", { dialog: "perm", choice: "allow" }, AGENT);
  assert.deepEqual(r.answers.at(-1), ["perm", { choice: "allow" }]);
});

test("closed in the chat only: the next one shows, the agent still waits and the status stays blocked; the pin answers it or shows it again", async () => {
  const r = await rig();
  let status = "";
  r.chat.onTerminalState = (s) => (status = s);
  r.run();
  const a = r.ask("1"), b = r.ask("2");
  await r.op("pin_close", { question: a });
  assert.deepEqual([r.chat.state.dialog?.id, r.chat.state.dialogsPending, r.q(a).closed, r.q(a).state], [b, 2, true, "waiting"]);
  await r.op("pin_close", { question: b });
  assert.deepEqual([r.chat.state.dialog, r.chat.state.dialogsPending, status], [null, 2, "blocked"]);
  await r.op("pin_close", { question: a, closed: false });
  assert.equal(r.chat.state.dialog?.id, a);
  assert.equal((await r.tea(b)).results[0].result, "answered");
  assert.deepEqual(r.answers.map(([id]) => id), ["2"]);
});

test("a private answer (a secret, an input, an editor) is nowhere in the state dir or the log; too late it is only in the message", async () => {
  const r = await rig();
  r.run();
  const secret = r.ask("1", { private: true });
  await r.op("pin_answer", { answers: [{ question: secret, answers: { q0: "hunter2" } }] });
  for (const [n, kind] of (["input", "editor"] as const).entries()) {
    r.host.emit({ type: "ask", ask: { id: `k${n}`, kind, title: "Token?" } });
    await r.op("dialog_answer", { dialog: r.questions()[0]!.id, value: "hunter2" });
  }
  assert.deepEqual(r.answers.map(([, a]) => a), [{ answers: { q0: "hunter2" } }, { value: "hunter2" }, { value: "hunter2" }]);
  const late = r.ask("9", { private: true });
  r.settle();
  await r.op("pin_answer", { answers: [{ question: late, late: true, answers: { q0: "hunter2" } }] });
  assert.match(r.messages().at(-1)!, /hunter2/);
  await r.op("abort");
  assert.equal(r.q(late).delivery, "undelivered");
  assert.equal((await r.op("pin_answer", { answers: [{ question: late, late: true, again: true }] })).results[0].result, "undelivered", "nothing kept to send again");
  assert.ok(r.questions().every((q) => q.private && !q.answer));
  const files = readdirSync(join(r.dir, "state"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  assert.ok(files.length > 0);
  for (const f of files) assert.ok(!readFileSync(join(f.parentPath, f.name), "utf8").includes("hunter2"), f.name);
  assert.ok(!r.logged.join("\n").includes("hunter2"));
});

test("several answers in one press: the waiting one at once, the late ones as one message, a bad list not at all", async () => {
  const { r, id: a } = await lateQuestion();
  r.run();
  const b = (r.ask("2"), r.op("abort"), r.questions()[0]!.id);
  const quiet = r.questions()[0]!.id;
  assert.equal(b, quiet);
  await tick();
  r.run();
  const waiting = r.ask("3");
  const all = [{ question: a, late: true, answers: { q0: "Tea" } }, { question: waiting, answers: { q0: "Coffee" } }, { question: b, late: true, answers: { q0: "Coffee" } }];
  for (const bad of [[], "x", [...all, { question: a, answers: { q0: 3 } }], [...all, all[0]]]) await assert.rejects(r.op("pin_answer", { answers: bad }));
  assert.equal(r.prompts.length, 0, "nothing sent");
  const res = await r.op("pin_answer", { answers: all });
  assert.deepEqual(res.results.map((x: any) => [x.question, x.result]), [[a, "sent"], [waiting, "answered"], [b, "sent"]]);
  assert.deepEqual(r.messages(), ['Answers to your questions:\n- "Tea or coffee?": Tea\n- "Tea or coffee?": Coffee']);
  r.echo();
  assert.deepEqual([r.q(a).delivery, r.q(b).delivery], ["delivered", "delivered"]);
});

test("a changed answer goes as a message that says it replaces the first, and only with `change`", async () => {
  const r = await rig();
  r.run();
  const id = r.ask("1");
  await r.tea(id);
  const coffee = (more: object) => r.op("pin_answer", { answers: [{ question: id, answers: { q0: "Coffee" }, ...more }] });
  assert.equal((await coffee({ late: true })).results[0].result, "closed");
  assert.equal((await coffee({ change: true })).results[0].result, "too_late", "it would go as a message");
  r.settle();
  assert.equal((await coffee({ change: true, late: true })).results[0].result, "sent");
  assert.deepEqual(r.messages(), ['New answer to your question "Tea or coffee?" (it replaces my earlier one): Coffee']);
});

test("the session is open in the terminal UI: the answer can't go now, says why and is kept", async () => {
  const { r, id } = await lateQuestion({ session: "/s/one.jsonl" });
  await r.op("handoff");
  const x = await r.tea(id, { late: true });
  assert.deepEqual([x.results[0].result, r.q(id).delivery, r.q(id).answer], ["undelivered", "undelivered", { answers: { q0: "Tea" } }]);
  assert.match(x.results[0].why, /terminal UI/);
});

test("an adapter's own copy of the message is no sign the agent has it: its first output is, or a turn that ends well", async () => {
  const sent = async () => {
    const { r, id } = await lateQuestion({ steer: false, echoes: false });
    await r.tea(id, { late: true });
    assert.equal(r.q(id).delivery, "sending");
    return { r, id };
  };
  const a = await sent();
  a.r.host.emit({ type: "assistant_start" });
  assert.equal(a.r.q(a.id).delivery, "sending", "a message with nothing in it yet");
  a.r.host.emit({ type: "assistant_block_start", index: 0, kind: "text" });
  assert.equal(a.r.q(a.id).delivery, "delivered");
  const b = await sent();
  b.r.settle();
  assert.equal(b.r.q(b.id).delivery, "delivered");
  const c = await sent();
  c.r.host.emit({ type: "assistant_start" });
  c.r.host.emit({ type: "assistant_end", content: [], stopReason: "error", error: "quota" });
  c.r.settle();
  assert.equal(c.r.q(c.id).delivery, "undelivered");
  const d = await sent();
  await d.r.op("abort");
  assert.equal(d.r.q(d.id).delivery, "undelivered");
  const e = await sent();
  e.r.host.emit({ type: "exited", code: 1, signal: null, stderrTail: "" });
  assert.equal(e.r.q(e.id).delivery, "undelivered");
});

test("pin ask: a question nobody waits for; answered it is a message without a warning; the agent can take back only its own open one", async () => {
  const r = await rig();
  const left = await r.op("pin_ask", { text: "Tea or coffee?" }, AGENT);
  assert.deepEqual([r.q(left.question).asked, r.q(left.question).state, r.chat.state.pins!.unseen, r.chat.state.dialog], ["pin", "open", 1, null]);
  assert.equal((await r.tea(left.question)).results[0].result, "sent");
  assert.deepEqual(r.messages(), ['Answer to your question "Tea or coffee?": Tea']);
  await assert.rejects(r.op("pin_withdraw", { question: left.question }, AGENT), /answer/);
  const list = await r.op("pin_ask", { questions: [{ question: "Which?", header: "Pick", options: ["A", { label: "B", description: "b", recommended: true }], multiSelect: true }] }, AGENT);
  assert.deepEqual(r.q(list.question).questions, [{ id: "q0", header: "Pick", question: "Which?", options: [{ label: "A" }, { label: "B", description: "b", recommended: true }], multiSelect: true, allowOther: true }]);
  await r.op("pin_withdraw", { question: list.question }, AGENT);
  assert.equal(r.q(list.question).state, "withdrawn");
  assert.equal((await r.tea(list.question)).results[0].result, "closed");
  r.run();
  const waited = r.ask("1");
  await assert.rejects(r.op("pin_withdraw", { question: waited }, AGENT), /pin ask/);
  const other = await r.op("pin_ask", { text: "Mine?" }, AGENT);
  await r.op("new_session");
  await assert.rejects(r.op("pin_withdraw", { question: other.question }, AGENT), /another conversation/);
  for (const bad of [{}, { text: " " }, { questions: [] }, { questions: [{ question: "" }] }, { questions: [{ question: "x", options: [3] }] }, { text: "x".repeat(17_000) }])
    await assert.rejects(r.op("pin_ask", bad, AGENT), Error, JSON.stringify(bad).slice(0, 60));
  while (r.questions().filter((q) => q.asked === "pin" && q.state === "open").length < 50) await r.op("pin_ask", { text: "more?" }, AGENT);
  await assert.rejects(r.op("pin_ask", { text: "one more?" }, AGENT), /50/);
});

test("the tail: an open question once, what the person won't answer once, and an empty pin adds nothing", async () => {
  const r = await rig();
  const say = async (text: string) => {
    await r.op("send", { text });
    r.run();
    r.echo();
    r.settle();
    return r.prompts.at(-1)!.text.slice(text.length);
  };
  assert.equal(await say("one"), "");
  const left = (await r.op("pin_ask", { text: "Tea or coffee?" }, AGENT)).question;
  assert.match(await say("two"), new RegExp(`still open[\\s\\S]*\\[${left}\\] Tea or coffee\\?`));
  assert.equal(await say("three"), "", "it knows");
  r.run();
  r.ask("0");
  r.settle();
  assert.match(await say("one more"), new RegExp(`\\[${left}\\]`), "a second one: both are listed");
  await r.op("pin_decline", { question: left });
  assert.equal(r.q(left).state, "declined");
  assert.match(await say("four"), /won't answer[\s\S]*Tea or coffee\?/);
  assert.equal(await say("five"), "", "told once");
  r.run();
  const late = r.ask("1");
  r.settle();
  assert.match(await say("six"), new RegExp(`\\[${late}\\]`), "it stopped waiting: the agent hears it is still open");
  await r.tea(late, { late: true });
  assert.equal(r.prompts.at(-1)!.text, 'Answer to your question "Tea or coffee?": Tea');
  r.run();
  r.echo();
  r.settle();
  assert.equal(await say("seven"), "", "closed ones aren't repeated");
});

test("Stop takes back a queued message that carried the list of open questions: the next one carries it", async () => {
  const r = await rig();
  r.run();
  const id = r.ask("1");
  r.settle();
  r.run();
  await r.op("send", { text: "one", mode: "steer" });
  assert.match(r.queue[0]!.text, new RegExp(`\\[${id}\\]`));
  assert.deepEqual((await r.op("abort")).restored, ["one"]);
  await r.op("send", { text: "two" });
  assert.match(r.prompts.at(-1)!.text, new RegExp(`^two[\\s\\S]*\\[${id}\\]`));
});

test("declined news that didn't reach the agent goes again with the next prompt", async () => {
  const r = await rig();
  const left = (await r.op("pin_ask", { text: "Tea or coffee?" }, AGENT)).question;
  await r.op("pin_decline", { question: left });
  r.onPrompt = () => Promise.reject(new Error("no"));
  await assert.rejects(r.op("send", { text: "one" }));
  r.onPrompt = null;
  await r.op("send", { text: "two" });
  assert.match(r.prompts.at(-1)!.text, /won't answer/);
});

test("what an agent asks while it starts, and every question without a state dir, is a card as before", async () => {
  const r = await rig({ stateDir: false });
  r.run();
  r.host.emit({ type: "ask", ask: { ...drink, id: "1" } });
  assert.deepEqual([r.chat.state.pins, r.chat.state.dialog?.id], [null, "1"]);
  await r.op("dialog_answer", { dialog: "1", answers: { q0: "Tea" } });
  assert.deepEqual(r.answers, [["1", { answers: { q0: "Tea" } }]]);

  const s = await rig({ atStart: [{ id: "trust", kind: "confirm", title: "Trust it?" }, { id: "brief", kind: "confirm", title: "Now?", timeoutAt: Date.now() + 60_000 }] });
  assert.deepEqual([s.chat.state.dialog?.id, s.chat.state.dialogsPending, s.questions()], ["trust", 1, []], "the one with a time limit was settled by the agent itself");
  await s.op("dialog_answer", { dialog: "trust", confirmed: true });
  assert.deepEqual(s.answers, [["trust", { confirmed: true }]]);
});

test("a pins file that can't be written: a new question is a card as before, its answer arrives, and the log says why", async () => {
  const r = await rig();
  r.run();
  writable(r, false);
  r.host.emit({ type: "ask", ask: { ...drink, id: "1" } });
  assert.equal(r.chat.state.dialog?.id, "1");
  assert.deepEqual(r.questions(), [], "nothing half kept");
  assert.ok(r.logged.some((l) => /EACCES/.test(l)), r.logged.join("\n"));
  assert.ok(!r.logged.join().includes("Tea"), "the question is not in the log");
  await r.op("dialog_answer", { dialog: "1", answers: { q0: "Tea" } });
  assert.deepEqual([r.answers, r.chat.state.dialog], [[["1", { answers: { q0: "Tea" } }]], null]);
  r.host.emit({ type: "ask", ask: { ...drink, id: "2" } });
  r.gone.add("2");
  await assert.rejects(r.op("dialog_answer", { dialog: "2", answers: { q0: "Tea" } }), /too late.*Write it in the chat/, "the pin doesn't have it");
  writable(r, true);
  assert.match(r.ask("3"), /^q-/, "the next one is kept again");
});

test("the pins file can't be written while a card is open: the answer arrives once, in the chat or in the pin", async () => {
  const r = await rig();
  r.run();
  const a = r.ask("1"), b = r.ask("2"), no = r.ask("3"), dropped = r.ask("4");
  r.gone.add("4");
  writable(r, false);
  await r.op("dialog_answer", { dialog: a, answers: { q0: "Tea" } });
  assert.equal((await r.tea(b)).results[0].result, "answered");
  await r.op("pin_decline", { question: no });
  assert.equal((await r.tea(dropped)).results[0].result, "too_late");
  const tea = { answers: { q0: "Tea" } };
  assert.deepEqual(r.answers, [["1", tea], ["2", tea], ["3", { cancelled: true }]]);
  assert.deepEqual([r.q(a).delivery, r.q(b).delivery, r.q(no).state, r.q(dropped).state, r.chat.state.dialog], ["delivered", "delivered", "declined", "open", null]);
  assert.ok(r.logged.some((l) => /EACCES/.test(l)));
});

test("the pins file can't be written: Stop stops at the first press, a turn ends, and the next message goes", async () => {
  const r = await rig();
  r.run();
  const late = r.ask("0");
  r.settle();
  r.run();
  await r.tea(late, { late: true });
  const id = r.ask("1");
  writable(r, false);
  await r.op("abort");
  assert.deepEqual([r.answers.at(-1), r.chat.state.phase, r.chat.state.dialog], [["1", { cancelled: true }], "idle", null], "the run is stopped");
  assert.deepEqual([r.q(id).ended, r.q(late).delivery], ["stopped", "undelivered"]);
  const n = r.prompts.length;
  await r.op("send", { text: "go on" });
  assert.equal(r.prompts.length, n + 1);
  r.run();
  r.echo();
  writable(r, true);
  const b = r.ask("2");
  writable(r, false);
  r.settle();
  assert.deepEqual([r.q(b).ended, r.chat.state.phase], ["turn", "idle"]);
});

test("the pins file can't be written: a late answer is refused with the reason, not sent, and can go afterwards", async () => {
  const { r, id } = await lateQuestion();
  writable(r, false);
  await assert.rejects(r.tea(id, { late: true }), /EACCES/);
  await assert.rejects(r.op("pin_decline", { question: id }), /EACCES/);
  await assert.rejects(r.op("pin_ask", { text: "Which colour?" }, AGENT), /EACCES/);
  assert.deepEqual([r.prompts, r.questions().length, r.q(id).state, r.q(id).delivery, r.q(id).answer], [[], 1, "open", undefined, undefined], "as it was");
  assert.equal(r.chat.state.pins!.unseen, 0);
  writable(r, true);
  assert.equal((await r.tea(id, { late: true })).results[0].result, "sent");
  assert.equal(r.prompts.length, 1);
});

test("too late in the chat: it points to the Pinned card only when that shows the question", async () => {
  for (const [screen, where] of [[NEW_SCREEN, "Answer it in the Pinned card."], [OLD_SCREEN, "Write it in the chat."], [null, "Write it in the chat."]] as const) {
    const { r, id } = await lateQuestion({ screen });
    await assert.rejects(r.op("dialog_answer", { dialog: id, answers: { q0: "Tea" } }), (e: Error) => e.message.endsWith(`too late, Agent stopped waiting. ${where}`));
  }
});

test("a pins file whose questions are no list: the host starts, the poster is there, and a new question is kept", async () => {
  for (const questions of [{ "q-1": {} }, "none", 3, null]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pin-host-")));
    mkdirSync(join(dir, "state", "pins"), { recursive: true });
    writeFileSync(join(dir, "state", "pins", "c.json"), JSON.stringify({ poster: "# Goal", rev: 4, questions }));
    const r = await rig({ dir });
    assert.deepEqual([r.questions(), r.chat.state.pins!.poster], [[], "# Goal"]);
    r.run();
    assert.equal(r.q(r.ask("1")).state, "waiting");
  }
});

/** A chat folder with a pins file from an earlier host: a poster, a pin and an open question. */
function pinned() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pin-host-")));
  const file = join(dir, "state", "pins", "c.json");
  const b = new PinBoard(file);
  b.write("you", "## Goal\nShip the gate", 0);
  b.pin({ text: "Never push.", author: "You", by: "you", ts: 1 });
  b.ask({ kind: "input", title: "Which port?" }, { asked: "pin", session: HERE });
  return { dir, file, key: b.key, bytes: () => readFileSync(file, "utf8"), kept: () => readdirSync(join(dir, "state", "pins")).filter((f) => f !== "c.json").sort() };
}
const notices = (r: Rig) => r.chat.timeline.items.flatMap((i) => (i.kind === "notice" && /pinned/i.test(i.text) ? [i.text] : []));
const tea = { answers: { q0: "Tea" } };

test("a pins file that can't be read: never written over or renamed, said once, a question and Stop work; read again, all of it is there", async () => {
  const f = pinned(), was = f.bytes();
  chmodSync(f.file, 0);
  const r = await rig({ dir: f.dir });
  r.run();
  const a = r.ask("1");
  assert.equal(r.chat.state.dialog?.id, a, "a question right after the start is a card");
  await r.op("dialog_answer", { dialog: a, answers: { q0: "Tea" } });
  const b = r.ask("2");
  await r.op("abort");
  assert.deepEqual([r.answers, r.chat.state.phase, r.chat.state.dialog], [[["1", tea], ["2", { cancelled: true }]], "idle", null]);
  for (const [op, args, from] of [["pin_poster", { text: "New", rev: r.chat.state.pins!.rev }], ["pin_poster", { append: "New" }], ["pin_message", { text: "New" }], ["pin_poster", { append: "New" }, AGENT], ["pin_ask", { text: "New?" }, AGENT], ["pins", {}, AGENT]] as const)
    await assert.rejects(r.op(op, args, from ?? PERSON), /can't be read right now.*EACCES/, op);
  await r.op("send", { text: "go on" });
  assert.equal(r.prompts.at(-1)!.text, "go on", "no word to the agent of a pin nobody can read");
  assert.equal(notices(r).length, 1, "said once");
  assert.match(notices(r)[0]!, /can't be read right now.*EACCES.*nothing is written over it/i);
  chmodSync(f.file, 0o600);
  assert.deepEqual([f.bytes(), f.kept()], [was, []], "the file is as it was, byte for byte");

  const typed = r.chat.state.pins!.rev;
  await assert.rejects(r.op("pin_poster", { text: "Typed on the empty card", rev: typed }), /read again/, "it would replace a poster the person never saw");
  const p = r.chat.state.pins!;
  assert.deepEqual([p.poster, p.pins.map((x) => x.text), p.questions.map((q) => q.title)], ["## Goal\nShip the gate", ["Never push."], ["Drink", "Drink", "Which port?"]]);
  assert.deepEqual([r.q(a).answer, r.q(b).ended], [tea, "stopped"], "what was asked meanwhile is kept beside it");
  await r.op("pin_poster", { append: "- one more" });
  const disk = new PinBoard(f.file);
  assert.deepEqual([disk.view().poster, disk.key, disk.view().questions.length], ["## Goal\nShip the gate\n- one more", f.key, 3]);
  assert.equal(notices(r).length, 1);
});

test("a pins file that can be read again a moment later: the next question or message brings the whole poster back, to the agent too", async () => {
  const f = pinned();
  chmodSync(f.file, 0);
  const r = await rig({ dir: f.dir });
  assert.equal(r.chat.state.pins!.poster, "");
  chmodSync(f.file, 0o600);
  await r.op("send", { text: "hello" });
  assert.match(r.prompts[0]!.text, /Ship the gate[\s\S]*Never push/);
  assert.equal(r.chat.state.pins!.poster, "## Goal\nShip the gate");
  r.run();
  r.echo();
  assert.equal(r.chat.timeline.items.findLast((i) => i.kind === "user")!.text, "hello", "the tail is not in the bubble");

  const g = pinned();
  chmodSync(g.file, 0);
  const b = new PinBoard(g.file);
  chmodSync(g.file, 0o600);
  ask(b);
  assert.deepEqual([new PinBoard(g.file).view().poster, b.view().questions.length], ["## Goal\nShip the gate", 2], "a question alone does it, and loses nothing");
});

test("questions asked while the pins file can't be read are saved as soon as it is back: a killed host loses none", async () => {
  const f = pinned();
  chmodSync(f.file, 0);
  const r = await rig({ dir: f.dir, session: "/s/one.jsonl" });
  r.run();
  const answered = r.ask("1"), open = r.ask("2");
  await r.tea(answered);
  chmodSync(f.file, 0o600);
  await r.op("pins"); // the card is looked at: nothing else is saved before the host is killed
  const b = await rig({ dir: f.dir, session: "/s/one.jsonl" });
  assert.equal(b.chat.state.pins!.poster, "## Goal\nShip the gate");
  assert.deepEqual(b.questions().map((q) => [q.title, q.state]), [["Drink", "open"], ["Drink", "answered"], ["Which port?", "open"]]);
  assert.deepEqual([b.q(open).ended, b.q(answered).answer], ["restart", tea]);
});

test("the pins file is back but can't be saved: nothing is lost, the next save has it; a start with nothing to add writes nothing", () => {
  const f = pinned(), was = f.bytes(), folder = join(f.dir, "state", "pins");
  chmodSync(f.file, 0);
  const b = new PinBoard(f.file);
  const id = ask(b);
  chmodSync(f.file, 0o600);
  chmodSync(folder, 0o500);
  assert.equal(b.retry(), true);
  assert.deepEqual([b.view().poster, b.view().questions.length, f.bytes()], ["## Goal\nShip the gate", 2, was]);
  chmodSync(folder, 0o700);
  b.seen();
  b.ended(id, "turn");
  assert.deepEqual(new PinBoard(f.file).view().questions.map((q) => q.title), ["Drink", "Which port?"]);

  const g = pinned(), before = statSync(g.file);
  new PinBoard(g.file);
  assert.deepEqual([statSync(g.file).ino, statSync(g.file).mtimeMs], [before.ino, before.mtimeMs]);
});

for (const [what, broken] of Object.entries({ "cut off": '{"poster":"## Goal\\nSh', "an empty file": "", "no object": "[1]", "null": "null" })) {
  test(`a pins file whose content is broken (${what}) is kept under a new name each time, said once with the name, and the pin starts empty`, async () => {
    const f = pinned();
    writeFileSync(f.file, broken);
    const r = await rig({ dir: f.dir });
    r.run();
    const id = r.ask("1");
    assert.equal(r.q(id).state, "waiting");
    await r.op("pin_poster", { text: "New goal", rev: r.chat.state.pins!.rev });
    const [first, ...none] = f.kept();
    assert.deepEqual([none, readFileSync(join(f.dir, "state", "pins", first!), "utf8")], [[], broken]);
    assert.equal(notices(r).length, 1);
    assert.ok(notices(r)[0]!.includes(first!), notices(r)[0]);
    assert.equal(new PinBoard(f.file).view().poster, "New goal");

    writeFileSync(f.file, "broken again");
    new PinBoard(f.file);
    const both = f.kept();
    assert.equal(both.length, 2, "the first is still there");
    assert.deepEqual(both.map((x) => readFileSync(join(f.dir, "state", "pins", x), "utf8")).sort(), [broken, "broken again"].sort());
  });
}

test("a broken pins file that can't be renamed is left as it is, like one that can't be read, until it can", async () => {
  const f = pinned();
  writeFileSync(f.file, "broken");
  const at = join(f.dir, "state", "pins");
  chmodSync(at, 0o500);
  const r = await rig({ dir: f.dir });
  r.run();
  const id = r.ask("1");
  await r.op("dialog_answer", { dialog: id, answers: { q0: "Tea" } });
  assert.deepEqual(r.answers, [["1", tea]]);
  await assert.rejects(r.op("pin_poster", { append: "New" }), /can't be read right now/);
  assert.deepEqual([f.bytes(), f.kept(), notices(r).length], ["broken", [], 1]);
  assert.ok(r.logged.some((l) => /EACCES/.test(l)));
  chmodSync(at, 0o700);
  await r.op("pin_poster", { append: "New" });
  assert.deepEqual([f.kept().length, new PinBoard(f.file).view().poster, r.q(id).answer], [1, "New", tea]);
  assert.ok(notices(r)[1]!.includes(f.kept()[0]!), "now it has a name to say");
});

test("no pins file is a new chat: nothing is said", async () => {
  const r = await rig();
  r.run();
  r.ask("1");
  assert.deepEqual([notices(r), r.logged], [[], []]);
});

test("the start note is given to an agent only in a chat that has a pin", async () => {
  assert.equal((await rig()).started[0]?.note?.(), START_NOTE);
  assert.equal((await rig({ stateDir: false })).started[0]?.note?.() ?? null, null);
});

// ---------------------------------------------------------------- a chat screen that can't show questions yet

test("only a screen that says so itself shows questions: everything unclear is a no", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pin-screen-")));
  for (const [screen, shows] of [
    [NEW_SCREEN, true], [OLD_SCREEN, false], [null, false], ["", false], ["{ \"pin_questions\": tr", false], ["null", false],
    ['{ "pin_questions": "true" }', false], ['{ "pin_questions": 1 }', false], ['{ "pin_questions": false }', false],
  ] as const) {
    install(home, screen);
    assert.equal(showsQuestions(home), shows, String(screen));
  }
  assert.equal(showsQuestions(null), false);
});

for (const [what, o] of Object.entries({
  "an old screen": { screen: OLD_SCREEN }, "no screen": { screen: null }, "a broken file": { screen: "{" }, "no app home": { appHome: null },
} as Record<string, Parameters<typeof rig>[0]>)) {
  test(`${what}: an agent hears nothing of questions and can leave none; what it waits for is asked and kept as ever`, async () => {
    const r = await rig(o);
    assert.equal(r.started[0]!.note!(), null);
    await assert.rejects(r.op("pin_ask", { text: "Tea or coffee?" }, AGENT), /can't show questions yet: ask in the chat/);
    assert.deepEqual([r.questions(), r.chat.state.pins!.unseen], [[], 0]);
    r.run();
    const id = r.ask("1");
    assert.equal(r.chat.state.dialog?.id, id);
    r.settle();
    assert.deepEqual([r.q(id).state, r.q(id).ended], ["open", "turn"]);
    await r.op("send", { text: "go on" });
    assert.equal(r.prompts.at(-1)!.text, "go on", "not even that its question is open");
    assert.deepEqual((await r.op("pins", {}, AGENT)).questions, []);
    assert.equal((await r.op("pins")).questions.length, 1, "the screen gets them all the same");
  });
}

test("the new screen is installed while the host runs: from the next message on the agent has all of it", async () => {
  const { r, id } = await lateQuestion({ screen: OLD_SCREEN });
  await r.op("pin_poster", { text: "# Goal", rev: 0 });
  await r.op("send", { text: "one" });
  assert.match(r.prompts.at(-1)!.text, /# Goal/);
  assert.ok(!r.prompts.at(-1)!.text.includes(id), "the poster goes as before, without the question");
  r.run();
  r.echo();
  r.settle();
  install(r.home, NEW_SCREEN);
  assert.equal(r.started[0]!.note!(), START_NOTE);
  await r.op("send", { text: "two" });
  assert.match(r.prompts.at(-1)!.text, new RegExp(`\\[${id}\\]`));
  assert.ok((await r.op("pin_ask", { text: "Tea?" }, AGENT)).question);
});

// ---------------------------------------------------------------- the command, and each real adapter on its fake agent

test("herdr-chat pin ask, withdraw and the list, as an agent runs them", async () => {
  const r = await rig();
  const pin = (argv: string[], stdin = "") => pinCli(parseArgs(["pin", ...argv]), (name, a) => r.op(name, a, AGENT), () => stdin);
  const asked = () => { const { question, options, multiSelect } = r.questions()[0]!.questions![0]!; return [question, options.map((x) => x.label), multiSelect]; };
  const said = await pin(["ask", "Tea or coffee?", "--option", "Tea", "--option", "Iced coffee"]);
  const id = r.questions()[0]!.id;
  assert.ok(said.includes(id));
  assert.deepEqual(asked(), ["Tea or coffee?", ["Tea", "Iced coffee"], false]);
  assert.match(await pin([]), new RegExp(`\\[${id}\\] Tea or coffee\\?`));
  await pin(["withdraw", id]);
  assert.ok(!(await pin([])).includes(id), "only the open ones");
  await pin(["ask", "--many", "Which?", "--option", "A"]);
  assert.deepEqual(asked(), ["Which?", ["A"], true], "--many before the question");
  await pin(["ask", "--json"], JSON.stringify([{ question: "One?" }, { question: "Two?", options: ["x"] }]));
  assert.deepEqual(r.questions()[0]!.questions!.map((q) => q.question), ["One?", "Two?"]);
  await assert.rejects(pin(["ask"]), /needs a question/);
  await assert.rejects(pin(["withdraw"]), /needs a question's id/);
  assert.match(PIN_USAGE, /pin ask[\s\S]*pin withdraw/);
});

const bin = (h: Host, ...args: string[]) => execFileSync(join(ROOT, "bin", "herdr-chat"), ["pin", ...args], {
  env: { ...process.env, HERDR_CHAT_ID: h.chat, HERDR_CHAT_STATE_DIR: h.stateDir, HERDR_CHAT_NODE: process.execPath }, encoding: "utf8",
});
const done = (n: number) => (x: any) => idle(x) && x.items.filter((i: any) => i.kind === "assistant" && !i.streaming).length >= n;

test("pi: the first message carries the note out of sight, a command goes without it, and an answer to `pin ask` arrives", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pin-home-")));
  install(home, OLD_SCREEN);
  const h = await startHost({ name: "pin-ask-pi", speed: 5, env: { HERDR_APP_HOME: home } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    const sent = () => h.piCommands().filter((x) => x.type === "prompt").map((x) => x.message as string);
    await c.req("send", { text: "before" });
    await c.waitFor(done(1), 5000);
    assert.throws(() => bin(h, "ask", "Tea or coffee?"), /can't show questions yet: ask in the chat/);
    assert.deepEqual(sent().splice(0), ["before"], "an old screen: no note");
    install(home, NEW_SCREEN); // while the host runs
    await c.req("new_session", {});
    await c.waitFor(idle, 5000);
    await c.req("send", { text: "/nothing here" });
    await c.waitFor(idle, 5000);
    await c.req("send", { text: "hello" });
    await c.waitFor((x) => done(1)(x) && x.items.some((i: any) => i.kind === "user" && i.text === "hello"), 5000, "the bubble without the note");
    const id = /q-[0-9a-f]+/.exec(bin(h, "ask", "Tea or coffee?"))![0];
    await c.waitFor((x) => x.state.pins.questions[0]?.id === id, 2000);
    const r = await c.req("pin_answer", { answers: [{ question: id, answers: { q0: "Tea" } }] });
    assert.equal(r.results[0].result, "sent");
    await c.waitFor((x) => x.state.pins.questions[0].delivery === "delivered", 5000, "Pi's echo");
    assert.deepEqual(sent().slice(1), ["/nothing here", `hello\n\n${START_NOTE}`, 'Answer to your question "Tea or coffee?": Tea']);
    await c.waitFor(idle, 5000);
    await c.req("new_session", {});
    await c.waitFor(idle, 5000);
    await c.req("send", { text: "again" });
    await c.waitFor(done(1), 5000);
    assert.equal(sent().at(-1), `again\n\n${START_NOTE}`, "a new session: once more");
  } finally {
    await h.stop();
  }
});

test("the new screen comes in the middle of a conversation: the next message carries the note, once, and no bubble shows it (Pi, Devin)", async () => {
  const pi = await startHost({ name: "pin-late-pi", speed: 5 });
  const devin = await devinHost({ name: "pin-late-devin" });
  const cases = [
    { h: pi, sent: () => pi.piCommands().filter((x) => x.type === "prompt").map((x) => x.message), note: [`two\n\n${START_NOTE}`] },
    { h: devin, sent: () => devin.requests("session/prompt").flatMap((m) => m.params.prompt.map((b: any) => b.text)), note: ["two", `\n\n${START_NOTE}`] },
  ];
  try {
    for (const { h, sent, note } of cases) {
      const c = h.client;
      await c.waitFor(idle, 10_000);
      for (const [i, text] of ["one", "two", "three"].entries()) {
        if (text === "two") install(join(h.dir, "app-home"), NEW_SCREEN);
        await c.req("send", { text });
        await c.waitFor(done(i + 1), 5000, `${h.opts.name}: ${text}`);
      }
      assert.deepEqual(sent(), ["one", ...note, "three"], h.opts.name);
      assert.deepEqual(c.items.filter((i: any) => i.kind === "user").map((i: any) => i.text), ["one", "two", "three"], h.opts.name);
    }
  } finally {
    await pi.stop();
    await devin.stop();
  }
});

test("pi: a first message that failed takes the checkpoint of a provider switch and the note with it: the next one carries both", async () => {
  const a = new PiAdapter({ cwd: "/", command: "x", args: [], log: () => {} }) as any;
  const sent: string[] = [];
  let fail = true;
  Object.assign(a, {
    proc: { exited: false, request: async (_m: string, p: any) => { sent.push(p.message); if (fail) throw new Error("no"); return { disposition: "started" }; } },
    note: () => START_NOTE, noteDue: true, pendingCheckpoint: "<cp>", host: { emit() {}, log() {} },
  });
  const go = (text: string) => a.prompt({ id: text, text, images: [], mode: "auto", busy: false });
  await assert.rejects(go("one"));
  fail = false;
  await go("two");
  await go("three");
  assert.deepEqual(sent, [`<cp>\n\none\n\n${START_NOTE}`, `<cp>\n\ntwo\n\n${START_NOTE}`, "three"]);
});

test("where history is read back, no agent's first message shows the note", () => {
  const text = `hello\n\n${START_NOTE}`;
  assert.deepEqual(piHistory([{ role: "user", content: text }]).map((e: any) => e.text), ["hello"]);
  const m = new AcpMapper();
  const evs = [...m.onUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "hello" } }, { replay: true }), ...m.onUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: `\n\n${START_NOTE}` } }, { replay: true }), ...m.finishTurn({ stopReason: "stop" })];
  assert.deepEqual(evs.filter((e) => e.type === "user_message").map((e: any) => e.text), ["hello"]);
  const file = join(realpathSync(mkdtempSync(join(tmpdir(), "pin-note-"))), "s.jsonl");
  writeFileSync(file, [{ type: "session", id: "x", cwd: "/" }, { type: "message", message: { role: "user", content: text } }].map((x) => JSON.stringify(x)).join("\n"));
  assert.equal(describeSession(file)?.firstMessage, "hello", "/resume's list");
});

test("acp: the note is a block of its own after the first message; a command waits for the next, a failed one sends it again", async () => {
  const sent: any[] = [];
  let fail = false, note: string | null = null;
  const a = new AcpAdapter({ cwd: "/", command: "x", args: [], log: () => {} }, AGY_PROFILE);
  const go = async (text: string) => {
    await a.prompt({ id: text, text, images: [], mode: "auto", busy: false });
    await tick();
    return sent.at(-1).map((b: any) => b.text);
  };
  Object.assign(a as any, {
    proc: { exited: false, request: async (_m: string, p: any) => { sent.push(p.prompt); if (fail) throw new Error("no"); return { stopReason: "end_turn" }; } },
    sessionId: "s", note: () => note, noteDue: true, host: { emit() {}, log() {} },
  });
  assert.deepEqual(await go("early"), ["early"], "none to give yet");
  note = START_NOTE;
  assert.deepEqual(await go("/help"), ["/help"]);
  fail = true;
  assert.deepEqual(await go("one"), ["one", `\n\n${START_NOTE}`]);
  fail = false;
  assert.deepEqual(await go("two"), ["two", `\n\n${START_NOTE}`]);
  assert.deepEqual(await go("three"), ["three"]);
  assert.equal(a.answer("gone", { cancelled: true }), false);
});

test("acp: a conversation opened again has the note in its first message already; one without messages still gets it", async () => {
  for (const said of [true, false]) {
    const a = new AcpAdapter({ cwd: "/", command: "x", args: [], log: () => {} }, AGY_PROFILE) as any;
    const sent: any[] = [];
    Object.assign(a, {
      note: () => START_NOTE, host: { emit() {}, log() {} },
      proc: {
        exited: false,
        request: async (m: string, q: any) => {
          if (m === "session/prompt") return sent.push(q.prompt.map((b: any) => b.text)), { stopReason: "end_turn" };
          if (said) a.replayBuffer.push({ type: "user_message", text: "hello", images: 0 });
          return { sessionId: "s" };
        },
      },
    });
    assert.equal(await a.openExistingSession(a.proc, "s"), said);
    await a.prompt({ id: "1", text: "on", images: [], mode: "auto", busy: false });
    assert.deepEqual(sent, [said ? ["on"] : ["on", `\n\n${START_NOTE}`]]);
  }
});

test("claude: every start gets the note in its system prompt, also when the adapter restarts it; a question the CLI took back is too late", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pin-claude-")));
  const seen: [string, string][] = [];
  // The fake, with what it was given to add to its system prompt on record.
  const agent = join(dir, "claude.mjs");
  writeFileSync(agent, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const i = process.argv.indexOf("--append-system-prompt-file");
appendFileSync(${JSON.stringify(join(dir, "prompts.jsonl"))}, JSON.stringify(i > 0 ? [readFileSync(process.argv[i + 1], "utf8"), process.argv[i + 1]] : null) + "\\n");
await import(${JSON.stringify(FAKE_CLAUDE)});
`, { mode: 0o755 });
  const h = await new Host({
    name: "pin-claude", dir, provider: "claude", agent, piArgs: [],
    env: { CLAUDE_CONFIG_DIR: join(dir, "claude-config"), FAKE_CLAUDE_LOG: join(dir, "claude-in.jsonl"), FAKE_CLAUDE_SPEED: "4", ANTHROPIC_MODEL: "", HERDR_APP_HOME: join(dir, "home") },
  }).start();
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "one" });
    await c.waitFor(done(1), 5000);
    install(join(dir, "home"), NEW_SCREEN); // while the host runs
    await c.req("resume", {});
    await c.waitFor(idle, 10_000);
    await c.req("switch_session", { path: c.state.sessionFile });
    await c.waitFor(idle, 10_000);
    const starts = readFileSync(join(dir, "prompts.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(starts.map((x) => x?.[0] ?? null), [null, START_NOTE, START_NOTE], "an old screen; then a restart by the chat, one by the adapter itself");
    seen.push(...starts.slice(1));
  } finally {
    await h.stop();
  }
  assert.deepEqual(seen.filter(([, file]) => existsSync(file)), [], "no file with it is left behind");
  const a = new ClaudeAdapter({ cwd: "/", command: "x", args: [], log: () => {} });
  assert.equal(a.answer("gone", { cancelled: true }), false);
  assert.equal(a.sessionBy, "file");
});

test("codex: the note goes with the person's own instructions to every thread it opens; if theirs can't be read it stays out", async () => {
  const a = new CodexAdapter({ cwd: "/", command: "x", args: [], log: () => {} }) as any;
  let own: string | null | Error = "Always answer in Swedish.";
  const calls: [string, any][] = [];
  a.host = { emit() {}, log() {}, running: false, working: false };
  let note: string | null = START_NOTE;
  a.note = () => note;
  a.proc = {
    exited: false,
    request: async (m: string, p: any) => {
      if (m === "config/read") {
        if (own instanceof Error) throw own;
        return { config: { developer_instructions: own } };
      }
      calls.push([m, p]);
      if (m === "thread/turns/list") return { data: [] };
      return { thread: { id: `t${calls.length}`, path: null } };
    },
  };
  a.promptTurns = async () => [{ id: "1", text: "one" }, { id: "2", text: "two" }];
  const given = async (f: () => Promise<unknown>) => {
    calls.length = 0;
    await f();
    const [m, p] = calls.find(([x]) => /^thread\/(start|resume|fork)$/.test(x))!;
    return [m, p.developerInstructions];
  };
  const both = `Always answer in Swedish.\n\n${START_NOTE}`;
  const id = "019a0000-0000-7000-8000-000000000001";
  assert.deepEqual(await given(() => a.openThread(null)), ["thread/start", both]);
  assert.deepEqual(await given(() => a.openThread(id)), ["thread/resume", both]);
  assert.deepEqual(await given(() => a.newSession()), ["thread/start", both]);
  assert.deepEqual(await given(() => a.switchSession(id)), ["thread/resume", both]);
  assert.deepEqual(await given(() => a.fork("2")), ["thread/fork", both]);
  assert.deepEqual(await given(() => a.openThread(null, "<cp>")), ["thread/start", `Always answer in Swedish.\n\n<cp>\n\n${START_NOTE}`]);
  own = null;
  assert.deepEqual(await given(() => a.newSession()), ["thread/start", START_NOTE]);
  own = new Error("no such method");
  assert.deepEqual(await given(() => a.newSession()), ["thread/start", undefined], "never in the place of theirs");
  own = null;
  note = null;
  assert.deepEqual(await given(() => a.newSession()), ["thread/start", undefined], "a screen that can't show questions");
  assert.deepEqual(await given(() => a.openThread(null, "<cp>")), ["thread/start", "<cp>"], "a chat without a pin: the checkpoint alone");
  assert.equal(a.answer("gone", { cancelled: true }), false);
});

test("codex on the real host: a conversation begun with an old screen has no note, the next one after the new screen has it", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pin-codex-")));
  // The fake, which doesn't know config/read, behind one that answers it.
  const agent = join(dir, "codex.mjs"), home = join(dir, "codex-home");
  writeFileSync(agent, `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const fake = spawn(process.execPath, [${JSON.stringify(FAKE_CODEX)}, ...process.argv.slice(2)], { stdio: ["pipe", "inherit", "inherit"] });
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "config/read") console.log(JSON.stringify({ id: m.id, result: { config: { developer_instructions: "Answer in Swedish." } } }));
  else fake.stdin.write(line + "\\n");
}).on("close", () => fake.stdin.end());
fake.on("exit", (code) => process.exit(code ?? 0));
`, { mode: 0o755 });
  const h = await codexHost({ name: "pin-codex", dir, agent, env: { FAKE_CODEX_HOME: home, CODEX_HOME: home, FAKE_CODEX_LOG: join(dir, "codex-rpc.jsonl"), FAKE_CODEX_SPEED: "4" } });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    install(join(h.dir, "app-home"), NEW_SCREEN);
    await c.req("new_session", {});
    await c.waitFor(idle, 5000);
    assert.deepEqual(h.requests("thread/start").map((m) => m.params.developerInstructions), [undefined, `Answer in Swedish.\n\n${START_NOTE}`]);
  } finally {
    await h.stop();
  }
});

test("codex: a question it marks secret and a server's form are private, others are not", () => {
  const a = new CodexAdapter({ cwd: "/", command: "x", args: [], log: () => {} }) as any;
  const asks: any[] = [];
  a.host = { emit: (e: any) => e.type === "ask" && asks.push(e.ask), log() {}, running: true, working: true };
  a.proc = { exited: false, respond() {} };
  const q = { id: "a", question: "Token?", options: null };
  a.onServerRequest(1, "item/tool/requestUserInput", { questions: [q, { ...q, id: "b", isSecret: true }] });
  a.onServerRequest(2, "item/tool/requestUserInput", { questions: [q] });
  a.onServerRequest(3, "mcpServer/elicitation/request", { serverName: "s", mode: "form", message: "m", requestedSchema: { properties: { token: { type: "string" } } } });
  assert.deepEqual(asks.map((x) => x.private === true), [true, false, true]);
});

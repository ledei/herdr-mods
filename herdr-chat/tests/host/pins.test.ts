// The Pinned poster and pinned messages (host/pins.ts): one store per chat, the
// person and the agent both write it; the agent's edits wait while the person types.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { merge3, PinBoard, posterTail, stripPosterTail } from "../../host/pins.ts";
import { tabShown, unseenCount, markedLines } from "../../herdr-app/mods/chat/pinview.js";

const dir = () => realpathSync(mkdtempSync(join(tmpdir(), "pins-")));
const lines = (...l: string[]) => l.join("\n");

function board(start = 1000) {
  let now = start;
  const b = new PinBoard(join(dir(), "pins", "c-test.json"), () => now);
  return { b, tick: (ms: number) => (now += ms) };
}

test("merge3: each side's lines land; a clash keeps both", () => {
  const base = lines("# Goal", "a", "b");
  assert.equal(merge3(base, lines("# Goal", "a", "b", "you"), lines("# Goal", "a2", "b")), lines("# Goal", "a2", "b", "you"));
  // Both changed the same line: both versions stay, yours first.
  assert.equal(merge3(base, lines("# Goal", "mine", "b"), lines("# Goal", "theirs", "b")), lines("# Goal", "mine", "theirs", "b"));
  // Both added the same line: once.
  assert.equal(merge3(base, lines("# Goal", "a", "b", "x"), lines("# Goal", "a", "b", "x")), lines("# Goal", "a", "b", "x"));
});

test("two writers never lose a line: the agent's edit waits while you type, then merges", () => {
  const { b, tick } = board();
  b.write("you", lines("## Next", "- [ ] one"), 0);
  const base = b.view().rev;
  tick(10_000);
  // You start typing; mid-typing the agent writes from the same base.
  b.write("you", lines("## Next", "- [ ] one", "- [ ] tw"), base);
  tick(200);
  const r = b.write("agent", lines("## Next", "- [x] one"), base);
  assert.equal(r.waiting, true, "the agent's edit waits while you type");
  assert.equal(b.view().poster, lines("## Next", "- [ ] one", "- [ ] tw"), "nothing lands over your cursor");
  // Your next keystroke saves a buffer that started from an older rev.
  tick(200);
  b.write("you", lines("## Next", "- [ ] one", "- [ ] two"), base);
  tick(5000);
  b.drain();
  assert.equal(b.view().poster, lines("## Next", "- [x] one", "- [ ] two"));
  assert.equal(b.view().waiting, 0);
});

test("a stale buffer from you keeps the agent's lines", () => {
  const { b, tick } = board();
  b.write("you", lines("a", "b"), 0);
  const base = b.view().rev;
  tick(10_000);
  b.write("agent", lines("a", "b", "agent"), base);
  tick(10);
  b.write("you", lines("you", "a", "b"), base);
  assert.equal(b.view().poster, lines("you", "a", "b", "agent"));
});

test("Undo restores the agent's last edit and keeps what you typed after it", () => {
  const { b, tick } = board();
  b.write("you", lines("## Decided", "- keep the column"), 0);
  tick(10_000);
  b.write("agent", lines("## Decided", "- drop the column", "- add a view"), b.view().rev);
  const v = b.view();
  assert.equal(v.edited?.by, "agent");
  assert.equal(v.edited?.lines, 2);
  assert.deepEqual(v.marks, ["- drop the column", "- add a view"]);
  assert.equal(v.unseen, 1);
  b.undo();
  assert.equal(b.view().poster, lines("## Decided", "- keep the column"));
  assert.equal(b.view().undo, false);
  // Again, with a line of yours after the agent's edit.
  tick(10_000);
  b.write("agent", lines("## Decided", "- keep the column", "- agent line"), b.view().rev);
  tick(10_000);
  b.write("you", lines("## Decided", "- keep the column", "- agent line", "- mine"), b.view().rev);
  b.undo();
  assert.equal(b.view().poster, lines("## Decided", "- keep the column", "- mine"));
});

test("seen clears the marks and the count; pins are kept, newest first, and unpin removes one", () => {
  const { b, tick } = board();
  b.write("agent", "x", 0);
  b.pin({ text: "Never push without asking.", author: "you", by: "agent", ts: 5 });
  tick(1);
  b.pin({ text: "The view covers all three.", author: "Claude Code", by: "you", ts: 6, item: "a1" });
  assert.equal(b.view().unseen, 2);
  b.seen();
  assert.equal(b.view().unseen, 0);
  assert.deepEqual(b.view().marks, []);
  assert.deepEqual(b.view().pins.map((p) => p.text), ["The view covers all three.", "Never push without asking."]);
  b.unpin(b.view().pins[1]!.id);
  assert.deepEqual(b.view().pins.map((p) => p.by), ["you"]);
});

test("the store survives a restart (a new board on the same file)", () => {
  const { b } = board();
  b.write("you", "# Goal", 0);
  b.pin({ text: "kept", author: "you", by: "you", ts: 1 });
  const again = new PinBoard(b.file, () => 0);
  assert.equal(again.view().poster, "# Goal");
  assert.equal(again.view().pins[0]!.text, "kept");
});

test("the agent's tail: the poster and pins in one tag, stripped from what the person sees", () => {
  const { b } = board();
  b.write("you", "## Goal\nShip it", 0);
  b.pin({ text: "Never push.", author: "you", by: "you", ts: 1 });
  const tail = posterTail(b.view(), "/x/bin/herdr-chat", b.key, "hello");
  assert.match(tail, /^<chat-poster rev="\d+" sig="[0-9a-f]{32}">/);
  assert.match(tail, /\/x\/bin\/herdr-chat pin/);
  assert.match(tail, /Ship it/);
  assert.match(tail, /Never push\./);
  assert.equal(stripPosterTail(`hello\n\n${tail}`, b.key), "hello");
  assert.equal(stripPosterTail("plain", b.key), "plain");
  // Only this chat's own tail, at the end: anyone else's tag stays in view.
  const forged = `hi <chat-poster rev="1" key="0000000000000000">hidden</chat-poster>`;
  assert.equal(stripPosterTail(forged, b.key), forged);
  const middle = `a\n\n${tail}\n\nhidden after`;
  assert.equal(stripPosterTail(middle, b.key), middle);
  assert.equal(new PinBoard(b.file).key, b.key, "the key stays with the chat");
});

test("mod: the tab stays hidden with nothing pinned, unless a key opened it", () => {
  assert.equal(tabShown(null, false), false, "an older host: no pins state");
  assert.equal(tabShown({ poster: "", pins: [] }, false), false);
  assert.equal(tabShown({ poster: "  \n", pins: [] }, false), false);
  assert.equal(tabShown({ poster: "", pins: [] }, true), true);
  assert.equal(tabShown({ poster: "# Goal", pins: [] }, false), true);
  assert.equal(tabShown({ poster: "", pins: [{ id: "p" }] }, false), true);
  assert.equal(unseenCount({ unseen: 3 }), 3);
  assert.equal(unseenCount(null), 0);
  // The marks are taken when the card opens, before "seen" clears them.
  assert.deepEqual(markedLines("a\nb\nc", ["b"]), [false, true, false]);
});

// ---------------------------------------------------------------- the real host, fake Pi

import { execFileSync } from "node:child_process";
import { startHost, idle, Host, ROOT } from "./harness.ts";

const prompts = (h: Host) => h.piCommands().filter((x) => x.type === "prompt" || x.type === "steer" || x.type === "follow_up").map((x) => String(x.message));
const userTexts = (h: Host) => h.items("user").map((i) => i.text);
const pinCli = (h: Host, ...args: string[]) => execFileSync(join(ROOT, "bin", "herdr-chat"), ["pin", ...args], {
  env: { ...process.env, HERDR_CHAT_ID: h.chat, HERDR_CHAT_STATE_DIR: h.stateDir, HERDR_CHAT_NODE: process.execPath }, encoding: "utf8",
});

test("host: the poster goes to the agent after its next prompt, never shows in the bubble, and your edit wakes nothing", async () => {
  const h = await startHost({ name: "pins-tail", speed: 5 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    assert.deepEqual(c.state.pins.pins, []);
    await c.req("send", { text: "first" });
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant"), 5000);
    assert.equal(prompts(h)[0], "first", "an empty card costs the agent nothing");
    assert.deepEqual(userTexts(h), ["first"], "the bubble shows what you typed");

    // The turn's last command comes after it ended: Pi's stats are asked at turn_end, and again once the run settled.
    const turnStats = () => {
      const all = h.piCommands();
      return all.slice(all.findIndex((x) => x.type === "prompt")).filter((x) => x.type === "get_session_stats").length;
    };
    for (let t0 = Date.now(); turnStats() < 2; ) {
      assert.ok(Date.now() - t0 < 10_000, "the first turn asked for its stats twice");
      await new Promise((r) => setTimeout(r, 20));
    }
    const before = h.piCommands().length;
    await c.req("pin_poster", { text: "## Goal\nShip the gate", rev: 0 });
    await c.waitFor((x) => x.state.pins.poster === "## Goal\nShip the gate", 2000);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(h.piCommands().length, before, "your edit sends the agent nothing");

    await c.req("send", { text: "second" });
    await c.waitFor((x) => idle(x) && x.items.filter((i: any) => i.kind === "assistant").length === 2, 5000);
    assert.match(prompts(h)[1]!, /^second\n\n<chat-poster rev="1" sig="[0-9a-f]{32}">\n[^\n]*`\/\S+\/bin\/herdr-chat pin`[\s\S]*Ship the gate[\s\S]*<\/chat-poster>$/, "the poster, with the line that points at the command");
    await c.req("send", { text: "third" });
    await c.waitFor((x) => idle(x) && x.items.filter((i: any) => i.kind === "assistant").length === 3, 5000);
    assert.equal(prompts(h)[2], "third", "unchanged: no tail");
    assert.deepEqual(userTexts(h), ["first", "second", "third"]);

    // The agent's side: `herdr-chat pin`, through the host.
    // You typed moments ago: the agent's line waits, then lands.
    assert.match(pinCli(h, "append", "- [ ] Quest Tabs view"), /^Added/);
    await c.waitFor((x) => x.state.pins.edited?.by === "agent" && x.state.pins.unseen === 1, 5000, "the waiting edit landed");
    assert.match(pinCli(h), /Ship the gate\n- \[ \] Quest Tabs view/);
    assert.deepEqual(c.state.pins.marks, ["- [ ] Quest Tabs view"]);
    assert.match(pinCli(h, "message", "--last"), /Pinned \[p-/);
    await c.waitFor((x) => x.state.pins.pins.length === 1, 2000);
    assert.equal(c.state.pins.pins[0].author, "Pi");
    assert.equal(c.state.pins.pins[0].by, "agent");
    await c.req("send", { text: "fourth" });
    await c.waitFor((x) => idle(x) && x.items.filter((i: any) => i.kind === "assistant").length === 4, 5000);
    assert.equal(prompts(h)[3], "fourth", "the agent's own edits aren't sent back to it");
    await c.req("pin_undo");
    await c.waitFor((x) => x.state.pins.poster === "## Goal\nShip the gate", 2000, "Undo takes back the agent's line");
  } finally {
    await h.stop();
  }
});

test("host: pins survive a compact and a restart", async () => {
  const h = await startHost({ name: "pins-keep", speed: 5 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "keep the legacy column" });
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant"), 5000);
    const answer = c.items.find((i: any) => i.kind === "user");
    await c.req("pin_message", { item: answer.id });
    await c.req("pin_poster", { text: "# Decided\n- keep the column", rev: 0 });
    await c.waitFor((x) => x.state.pins.pins.length === 1 && x.state.pins.pins[0].item === answer.id, 2000);
    assert.equal(c.state.pins.pins[0].by, "you");
    await c.req("send", { text: "/compact" });
    await c.waitFor((x) => x.items.some((i: any) => i.kind === "notice" && i.source === "compaction" && /^Compacted/.test(i.text)), 5000, "compacted");
    assert.equal(c.state.pins.pins.length, 1);
    await c.req("send", { text: "after compact" });
    await c.waitFor((x) => idle(x) && x.items.filter((i: any) => i.kind === "assistant").length >= 2, 5000);
    assert.match(prompts(h).at(-1)!, /<chat-poster[\s\S]*keep the column[\s\S]*Pinned messages:\n- You, pinned by the person: keep the legacy column\n/, "after a compaction the agent gets them again");
  } finally {
    await h.stop();
  }
  const again = await new Host({ name: "pins-keep-again", speed: 5, dir: h.dir }).start();
  try {
    const c = again.client;
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant"), 10_000, "history loaded");
    assert.equal(c.state.pins.poster, "# Decided\n- keep the column");
    assert.equal(c.state.pins.pins.length, 1);
    const target = c.items.find((i: any) => i.kind === "user" && i.text === "keep the legacy column");
    assert.equal(c.state.pins.pins[0].item, target.id, "the pin finds its message in the reloaded timeline");
    assert.ok(userTexts(again).every((t: string) => !t.includes("chat-poster")), "no tail in reloaded bubbles");
  } finally {
    await again.stop();
  }
});

// ---------------------------------------------------------------- every provider the chat draws

import { mkdirSync } from "node:fs";
import { startClaude } from "../fake-claude/host.ts";
import { codexHost } from "../fake-codex/host.ts";

/** A temp dir whose chat already has a poster (as after an earlier host). */
function seeded(name: string): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `pich-${name}-`)));
  mkdirSync(join(d, "state", "pins"), { recursive: true });
  new PinBoard(join(d, "state", "pins", "c-test.json")).write("you", "## Goal\nShip the gate", 0);
  return d;
}

test("claude: the agent gets the poster after the prompt, the bubble shows only the message, and the chat's env", async () => {
  const h = await startClaude({ name: "pins-claude", dir: seeded("pins-claude") });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "hello" });
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant"), 10_000);
    const sent = h.inputs().filter((r) => r.type === "user").map((r) => JSON.stringify(r.message.content));
    assert.match(sent[0]!, /^"hello\\n\\n<chat-poster rev=\\"1\\" sig=\\"[0-9a-f]{32}\\">[\s\S]*Ship the gate[\s\S]*<\/chat-poster>"$/);
    assert.deepEqual(userTexts(h), ["hello"], "the echo's tail never shows");
    const start = h.inputs().find((r) => r.type === "_start");
    assert.equal(start.env.HERDR_CHAT_ID, "c-test");
    assert.match(start.env.PATH, /herdr-chat\/bin$/, "herdr-chat pin by name, after the person's PATH");
  } finally {
    await h.stop();
  }
});

test("codex: the agent gets the poster after the prompt, the bubble shows only the message, and the chat's id", async () => {
  const h = await codexHost({ name: "pins-codex", dir: seeded("pins-codex") });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "hello" });
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.kind === "assistant"), 10_000);
    const turn = h.requests("turn/start")[0];
    const text = turn.params.input.filter((i: any) => i.type === "text").map((i: any) => i.text).join("\n");
    assert.match(text, /^hello\n\n<chat-poster rev="1" sig="[0-9a-f]{32}">[\s\S]*Ship the gate[\s\S]*<\/chat-poster>/);
    assert.deepEqual(userTexts(h), ["hello"]);
    const start = h.codexMessages().find((r) => r._start);
    assert.equal(start.env.HERDR_CHAT_ID, "c-test");
  } finally {
    await h.stop();
  }
});

test("host: a queued message never shows the tail, nor gives it back to the composer, and the agent gets it next time", async () => {
  const h = await startHost({ name: "pins-queue", scenario: "long-stream.json", speed: 1 });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "go" });
    await c.waitFor((x) => x.state.phase === "working", 5000);
    await c.req("pin_poster", { text: "## Goal\nShip the gate", rev: 0 });
    await c.req("send", { text: "steer me", mode: "followUp" });
    await c.waitFor((x) => [...x.state.queue.steering, ...x.state.queue.followUp].length === 1, 5000, "queued");
    assert.deepEqual([...c.state.queue.steering, ...c.state.queue.followUp], ["steer me"]);
    const { restored } = await c.req("abort");
    assert.deepEqual(restored, ["steer me"], "back to the composer as typed");
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "again" });
    await c.waitFor(() => prompts(h).some((p) => p.startsWith("again")), 5000);
    assert.match(prompts(h).find((p) => p.startsWith("again"))!, /Ship the gate/, "the undelivered tail goes with the next prompt");
  } finally {
    await h.stop();
  }
});

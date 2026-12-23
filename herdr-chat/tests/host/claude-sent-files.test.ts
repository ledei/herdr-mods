// Claude's SendUserFile: the person sees the picture and a link to any other file in the conversation, also when
// the chat is opened again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { idle } from "./harness.ts";
import { makePng as png } from "./png.ts";
import { startClaude } from "../fake-claude/host.ts";
import { ClaudeMapper } from "../../host/providers/claude/mapper.ts";

const shown = (items: any[]) => items.filter((i) => i.kind === "assistant" && i.text).map((i) => (i.blocks ?? []).map((b: any) => [b.type, b.type === "image" ? Boolean(b.path) : b.text]));

test("claude: files it sends show in the conversation, live and reopened", async () => {
  const dir = (await import("node:fs")).mkdtempSync(join((await import("node:os")).tmpdir(), "sent-files-"));
  const shot = join(dir, "my shot [1] (a).png");
  const notes = join(dir, "notes.txt");
  writeFileSync(shot, png(40, 20));
  writeFileSync(notes, "hello");
  const h = await startClaude({
    name: "claude-sent-files",
    scenario: { turns: [{ match: "send", steps: [
      { tool: "SendUserFile", ask: false, input: { files: [shot, notes], caption: "Two files" }, result: { content: "2 files delivered to user.",
        tool_use_result: { caption: "Two files", attachments: [{ path: shot, isImage: true }, { path: notes, isImage: false }] } } },
      { tool: "SendUserFile", ask: false, input: { files: ["/nowhere.png"] }, result: { content: "File not found", is_error: true, tool_use_result: "Error: File not found" } },
      { text: "Sent." },
    ] }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "send them" });
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "Sent."), 15_000, "done");
    const live = shown(c.items);
    assert.equal(live.length, 2, JSON.stringify(live));
    assert.deepEqual(live[0]!.map((b: any) => b[0]), ["markdown", "image", "markdown"]);
    assert.equal(live[0]![0]![1], "Two files");
    assert.equal(live[0]![1]![1], true, "the picture has a file to draw");
    assert.match(live[0]![2]![1], /notes\.txt/);
    const order = c.items.filter((i) => i.kind !== "user").map((i) => i.kind);
    assert.deepEqual(order, ["tool", "assistant", "tool", "assistant"]);
    await c.req("resume"); // reads the session again
    await c.waitFor((x) => idle(x) && x.items.some((i) => i.kind === "assistant" && i.text === "Sent."), 15_000, "reopened");
    assert.deepEqual(shown(c.items), live);
    h.artifact("claude-sent-files");
  } finally {
    await h.stop();
  }
});

test("claude: a file sent while a message is still written comes after it, and an aborted message loses none", () => {
  const sentFile = (id: string) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, parent_tool_use_id: null, tool_use_result: { attachments: [{ path: "/a.png", isImage: true }] } });
  const ev = (event: object) => ({ type: "stream_event", parent_tool_use_id: null, event });
  const call = (id: string) => ({ type: "tool_use", id, name: "SendUserFile", input: {} });
  const texts = (events: any[]) => events.filter((e) => e.type === "assistant_end").map((e) => e.content.find((b: any) => b?.type === "text")?.text);
  for (const cut of [false, true]) {
    const m = new ClaudeMapper();
    m.map({ type: "system", subtype: "session_state_changed", state: "running" });
    m.toolNames.set("t1", call("t1").name);
    m.map(ev({ type: "message_start", message: { id: "m1", model: "x" } }));
    m.map(ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
    m.map(ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Here" } }));
    assert.deepEqual(texts(m.map(sentFile("t1"))), []);
    const end = m.map(cut ? { type: "system", subtype: "session_state_changed", state: "idle" } : ev({ type: "message_stop" }));
    assert.deepEqual(texts(end), cut ? ["![a.png](</a.png>)"] : ["Here", "![a.png](</a.png>)"]);
  }
});

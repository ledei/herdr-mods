// Claude's server tools (the advisor, web search…): the API runs them, and their result comes inside the
// assistant's own message, not in a user record. As a chat shows them live, and after it is opened again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeMapper } from "../../host/providers/claude/mapper.ts";
import { historyEvents } from "../../host/providers/claude/history.ts";
import { Timeline } from "../../host/timeline.ts";

const SECRET = "MADE-UP-CIPHERTEXT";
const call = (id: string, name: string, input: object = {}, type = "server_tool_use") => ({ type, id, name, input });
const blocks = [
  call("s1", "advisor"),
  { type: "advisor_tool_result", tool_use_id: "s1", content: { type: "advisor_redacted_result", encrypted_content: SECRET } },
  call("s2", "advisor"),
  { type: "advisor_tool_result", tool_use_id: "s2", content: { type: "advisor_tool_result_error", error_code: "overloaded" } },
  call("s3", "web_search", { query: "pelicans" }),
  { type: "web_search_tool_result", tool_use_id: "s3", content: [{ type: "web_search_result", title: "Pelican", url: "https://example.com/pelican", encrypted_content: SECRET }] },
  call("s4", "lookup", { key: "a" }, "mcp_tool_use"),
  { type: "mcp_tool_result", tool_use_id: "s4", is_error: false, content: [{ type: "text", text: "found it" }] },
  call("s5", "advisor"),
  { type: "text", text: "Done." },
];
const base = { parent_tool_use_id: null, session_id: "x" };
const stream = (event: object) => ({ type: "stream_event", event, ...base });

function tools(t: Timeline) {
  return Object.fromEntries(t.items.filter((i) => i.kind === "tool").map((i) => [i.toolCallId, { status: i.status, noResult: i.noResult === true, output: i.output }]));
}
function check(t: Timeline) {
  const by = tools(t);
  assert.deepEqual(Object.keys(by), ["s1", "s2", "s3", "s4", "s5"]);
  assert.equal(by.s1!.status, "done", "a call with an answer is done");
  assert.match(by.s1!.output, /encrypted/, "it says why there is no text to read");
  assert.equal(by.s2!.status, "error");
  assert.equal(by.s2!.noResult, false);
  assert.match(by.s2!.output, /overloaded/);
  assert.equal(by.s3!.status, "done");
  assert.match(by.s3!.output, /Pelican.*https:\/\/example\.com\/pelican/s);
  assert.deepEqual([by.s4!.status, by.s4!.output], ["done", "found it"]);
  assert.equal(by.s5!.noResult, true, "never answered: not an error the tool reported");
  assert.ok(!JSON.stringify(t.items).includes(SECRET), "the encrypted content is never shown");
}

test("claude: server tools in a live answer", () => {
  const m = new ClaudeMapper();
  const t = new Timeline("/w");
  const feed = (r: object) => { for (const ev of m.map(r as any)) t.apply(ev); };
  feed(stream({ type: "message_start", message: { id: "m1", model: "claude-test" } }));
  blocks.forEach((b, index) => {
    feed(stream({ type: "content_block_start", index, content_block: b.type === "text" ? { type: "text", text: "" } : b }));
    if (b.type === "text") feed(stream({ type: "content_block_delta", index, delta: { type: "text_delta", text: "Done." } }));
    feed({ type: "assistant", message: { id: "m1", model: "claude-test", content: [b] }, ...base });
    feed(stream({ type: "content_block_stop", index }));
  });
  feed(stream({ type: "message_stop" }));
  t.closeOpen("settled", "Claude Code");
  check(t);
});

test("claude: a subagent's server tools", () => {
  const m = new ClaudeMapper();
  const t = new Timeline("/w");
  for (const b of blocks) for (const ev of m.map({ type: "assistant", message: { id: "m2", content: [b] }, parent_tool_use_id: "p1", session_id: "x" })) t.apply(ev);
  t.closeOpen("settled", "Claude Code");
  check(t);
});

test("claude: server tools in a chat opened again", () => {
  const dir = mkdtempSync(join(tmpdir(), "server-tools-"));
  try {
    const file = join(dir, "s.jsonl");
    const recs = [
      { type: "user", uuid: "u0", parentUuid: null, message: { role: "user", content: "hello" } },
      ...blocks.map((b, i) => ({ type: "assistant", uuid: `u${i + 1}`, parentUuid: `u${i}`, message: { id: "m1", model: "claude-test", role: "assistant", content: [b], stop_reason: "end_turn" } })),
    ];
    writeFileSync(file, recs.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const t = new Timeline("/w");
    t.load(historyEvents(file));
    check(t);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a call cut off by Stop or a crash has no result; one the tool failed is an error", () => {
  const t = new Timeline("/w");
  t.apply({ type: "tool_started", callId: "a", name: "Bash", args: { command: "sleep 9" } });
  t.apply({ type: "tool_started", callId: "b", name: "Bash", args: { command: "false" } });
  t.apply({ type: "tool_ended", callId: "b", name: "Bash", isError: true, output: "Exit code 1" });
  t.closeOpen("aborted", "Claude Code");
  const by = tools(t);
  assert.equal(by.a!.noResult, true);
  assert.deepEqual([by.b!.status, by.b!.noResult], ["error", false]);
  t.apply({ type: "tool_ended", callId: "a", name: "Bash", isError: false, output: "late" });
  assert.deepEqual(tools(t).a, { status: "done", noResult: false, output: "late" }, "an answer that comes late counts");
});

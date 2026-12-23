// A Claude session longer than the host reads (32 MiB) opens at its newest messages, not its oldest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forkPoints, historyEvents } from "../../host/providers/claude/history.ts";
import { describeSession } from "../../host/providers/claude/sessions.ts";

test("claude: a very long session shows its newest messages, and offers no fork from a cut", () => {
  const path = join(mkdtempSync(join(tmpdir(), "long-transcript-")), "s.jsonl");
  const pad = "x".repeat(1024 * 1024);
  const lines: string[] = [];
  for (let i = 0; i < 40; i++) {
    const up = i ? `a${i - 1}` : null;
    lines.push(JSON.stringify({ type: "user", uuid: `u${i}`, parentUuid: up, pad, message: { role: "user", content: `question ${i}` } }));
    lines.push(JSON.stringify({ type: "assistant", uuid: `a${i}`, parentUuid: `u${i}`, message: { id: `m${i}`, role: "assistant", content: [{ type: "text", text: `answer ${i}` }] } }));
  }
  writeFileSync(path, lines.join("\n") + "\n");
  const said = historyEvents(path).flatMap((e) => (e.type === "user_message" ? [e.text] : []));
  assert.equal(said.at(-1), "question 39");
  assert.ok(said.length >= 30 && said.length < 40, `${said.length} of 40 read`);
  const forks = forkPoints(path);
  assert.equal(forks.at(-1)!.at, "a38");
  assert.ok(forks.every((f) => f.at), "no prompt poses as the first");
  assert.equal(describeSession(path)!.firstMessage, "question 0", "the session list still names it by its first message");
});

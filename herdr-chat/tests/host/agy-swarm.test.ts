// Antigravity swarm and subagent coordination tool presentation (`AGY_TOOLS`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { presentTool } from "../../host/tools.ts";
import { AGY_TOOLS } from "../../host/providers/agy/tools.ts";

const present = (name: string, args: unknown) => presentTool(AGY_TOOLS, name, args, "/w");

test("AGY_TOOLS.names maps swarm and subagent coordination tools to mcp", () => {
  for (const name of [
    "swarm",
    "post_message",
    "read_board",
    "swarm_wait",
    "send_message",
    "manage_subagents",
    "define_subagent",
  ]) {
    assert.equal(AGY_TOOLS.names[name], "mcp");
  }
  assert.equal(AGY_TOOLS.names.invoke_subagent, "agent");
});

test("swarm actions render generic cards with concise titles", () => {
  assert.deepEqual(present("swarm", { action: "add", name: "agy-cards" }), {
    title: "Swarm add agy-cards",
    detail: { type: "generic", server: "swarm", tool: "swarm" },
  });
  assert.equal(present("swarm", { action: "add" }).title, "Swarm add worker");
  assert.equal(present("swarm", { action: "add", name: "coder", workspace: "share" }).title, "Swarm add coder [share]");
  assert.equal(present("swarm", { action: "add", name: "coder", workspace: "branch" }).title, "Swarm add coder [branch]");
  assert.equal(present("swarm", { action: "add", name: "coder", workspace: "inherit" }).title, "Swarm add coder");
  assert.equal(present("swarm", { action: "add", name: "worker", n: 3 }).title, "Swarm add worker ×3");
  assert.equal(present("swarm", { action: "add", name: "worker", n: 1 }).title, "Swarm add worker");
  assert.equal(
    present("swarm", { action: "add", name: "worker", workspace: "share", n: 2 }).title,
    "Swarm add worker [share] ×2",
  );
  assert.equal(
    present("swarm", { action: "add", name: "worker", workspace: "branch", tasks: ["a", "b", "c"] }).title,
    "Swarm add worker [branch] (3 tasks)",
  );
  assert.equal(present("swarm", { action: "add", name: "worker", tasks: [] }).title, "Swarm add worker");

  assert.equal(present("swarm", { action: "title", title: "Fix swarm UI\nsecond line" }).title, "Swarm title: Fix swarm UI …");
  assert.equal(
    present("swarm", { action: "title", title: "x".repeat(70) }).title,
    `Swarm title: ${"x".repeat(60)}…`,
  );
  assert.equal(present("swarm", { action: "title" }).title, "Swarm title");
  assert.equal(present("swarm", { action: "title", title: "" }).title, "Swarm title");

  assert.equal(present("swarm", { action: "status" }).title, "Swarm status");
  assert.equal(present("swarm", { action: "models" }).title, "Swarm models");

  assert.equal(
    present("swarm", { action: "model", name: "agy-cards", model: "gemini-pro" }).title,
    "Swarm model agy-cards → gemini-pro",
  );
  assert.equal(present("swarm", { action: "model", model: "gemini-flash" }).title, "Swarm model self → gemini-flash");
  assert.equal(present("swarm", { action: "model", name: "agy-cards" }).title, "Swarm model agy-cards");
  assert.equal(present("swarm", { action: "model" }).title, "Swarm model self");

  assert.equal(present("swarm", { action: "kill", name: "agy-cards" }).title, "Swarm kill agy-cards");
  assert.equal(present("swarm", { action: "kill" }).title, "Swarm kill worker");

  assert.equal(present("swarm", { action: "pause" }).title, "Swarm pause");
  assert.equal(present("Swarm", {}).title, "Swarm");
  assert.deepEqual(present("Swarm", {}).detail, { type: "generic", server: "swarm", tool: "swarm" });
});

test("post_message, read_board, and swarm_wait render generic swarm cards", () => {
  assert.deepEqual(present("post_message", { text: "@coordinator [done] finished\ndetails" }), {
    title: "Board post @coordinator [done] finished …",
    detail: { type: "generic", server: "swarm", tool: "post_message" },
  });
  assert.equal(present("post_message", { text: "a".repeat(90) }).title, `Board post ${"a".repeat(80)}…`);
  assert.equal(present("post_message", {}).title, "Board post");

  assert.deepEqual(present("read_board", { status: true }), {
    title: "Board roster",
    detail: { type: "generic", server: "swarm", tool: "read_board" },
  });
  assert.equal(present("read_board", { seqs: [4, 7] }).title, "Board read #4,7");
  assert.equal(present("read_board", { since: 17 }).title, "Board read since #17");
  assert.equal(present("read_board", { since: 0 }).title, "Board read since #0");
  assert.equal(present("read_board", {}).title, "Board read");

  assert.deepEqual(present("swarm_wait", { since: 17 }), {
    title: "Swarm wait since #17",
    detail: { type: "generic", server: "swarm", tool: "swarm_wait" },
  });
  assert.equal(present("swarm_wait", { since: 0, mentions_only: false }).title, "Swarm wait since #0 (all)");
  assert.equal(present("swarm_wait", { mentions_only: false }).title, "Swarm wait (all)");
  assert.equal(present("swarm_wait", { mentions_only: true }).title, "Swarm wait");
  assert.equal(present("swarm_wait", {}).title, "Swarm wait");
});

test("send_message, manage_subagents, and define_subagent render generic subagents cards", () => {
  assert.deepEqual(present("send_message", { recipient: "reviewer", msg: "Check diff\nline 2" }), {
    title: "Message reviewer: Check diff …",
    detail: { type: "generic", server: "subagents", tool: "send_message" },
  });
  assert.equal(
    present("send_message", { recipient: "reviewer", msg: "b".repeat(70) }).title,
    `Message reviewer: ${"b".repeat(60)}…`,
  );
  assert.equal(present("send_message", { recipient: "reviewer" }).title, "Message reviewer");
  assert.equal(present("send_message", { msg: "ping" }).title, "Message agent: ping");
  assert.equal(present("send_message", {}).title, "Message agent");

  assert.deepEqual(present("manage_subagents", { action: "kill", ids: ["s1", "s2"] }), {
    title: "Subagents kill (s1, s2)",
    detail: { type: "generic", server: "subagents", tool: "manage_subagents" },
  });
  assert.equal(present("manage_subagents", { action: "status", ids: [] }).title, "Subagents status");
  assert.equal(present("manage_subagents", {}).title, "Subagents list");

  assert.deepEqual(present("define_subagent", { name: "verifier" }), {
    title: "Define agent verifier",
    detail: { type: "generic", server: "subagents", tool: "define_subagent" },
  });
  assert.equal(present("define_subagent", {}).title, "Define agent");
});

test("invoke_subagent remains unchanged", () => {
  assert.deepEqual(present("invoke_subagent", { Role: "Audit auth\nline 2", TypeName: "Explore" }), {
    title: "Agent Audit auth …",
    detail: { type: "agent", description: "Audit auth\nline 2", agentType: "Explore" },
  });
  assert.deepEqual(present("invoke_subagent", { description: "Run tests" }), {
    title: "Agent Run tests",
    detail: { type: "agent", description: "Run tests" },
  });
});

test("malformed, null, and non-string args are handled safely", () => {
  for (const bad of [null, undefined, "raw", 42, []]) {
    assert.deepEqual(present("swarm", bad), {
      title: "Swarm",
      detail: { type: "generic", server: "swarm", tool: "swarm" },
    });
    assert.equal(present("post_message", bad).title, "Board post");
    assert.equal(present("read_board", bad).title, "Board read");
    assert.equal(present("swarm_wait", bad).title, "Swarm wait");
    assert.equal(present("send_message", bad).title, "Message agent");
    assert.equal(present("manage_subagents", bad).title, "Subagents list");
    assert.equal(present("define_subagent", bad).title, "Define agent");
  }

  assert.equal(
    present("swarm", { action: "add", name: 123, workspace: 99, n: "3", tasks: "bad" }).title,
    "Swarm add worker",
  );
  assert.equal(present("swarm", { action: "add", n: Number.NaN }).title, "Swarm add worker");
  assert.equal(present("swarm", { action: "title", title: 999 }).title, "Swarm title");
  assert.equal(present("swarm", { action: "model", name: null, model: 42 }).title, "Swarm model self");
  assert.equal(present("swarm", { action: 123 }).title, "Swarm");
  assert.equal(present("post_message", { text: { nested: true } }).title, "Board post");
  assert.equal(present("read_board", { status: "true", seqs: [null, undefined], since: Number.NaN }).title, "Board read");
  assert.equal(present("swarm_wait", { since: "12", mentions_only: "false" }).title, "Swarm wait");
  assert.equal(present("send_message", { recipient: 123, msg: false }).title, "Message agent");
  assert.equal(present("manage_subagents", { action: 9, ids: [null, ""] }).title, "Subagents list");
  assert.equal(present("define_subagent", { name: { bad: 1 } }).title, "Define agent");
});

test("multiline or long swarm/subagent names are bounded to single line", () => {
  assert.equal(present("swarm", { action: "add", name: "worker-one\nline2" }).title, "Swarm add worker-one …");
  assert.equal(present("send_message", { recipient: "peer-a\ninjected" }).title, "Message peer-a …");
  assert.equal(present("define_subagent", { name: "x".repeat(80) }).title, `Define agent ${"x".repeat(60)}…`);
  assert.equal(present("read_board", { seqs: Array.from({ length: 25 }, (_, i) => i + 1) }).title, `Board read #${Array.from({ length: 20 }, (_, i) => i + 1).join(",")}`);
});

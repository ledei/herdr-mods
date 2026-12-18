// Claude Code: the chat's running sub-agents and background tasks (state.tasks), from the CLI's task records.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ClaudeTasks, kindOf } from "../../host/providers/claude/tasks.ts";
import { idle } from "./harness.ts";
import { startClaude } from "../fake-claude/host.ts";

const sys = (subtype: string, o: Record<string, unknown>) => ({ type: "system", subtype, ...o });

test("tasks: a started task runs, shows its last tool, and leaves the list when nothing else runs", () => {
  const t = new ClaudeTasks();
  const a = t.observe(sys("task_started", { task_id: "a1", description: "Find the config", subagent_type: "Explore", task_type: "local_agent" }), 1000);
  assert.deepEqual(a?.tasks, [{ id: "a1", label: "Find the config", kind: "subagent", status: "running", startedAt: 1000, detail: "Explore" }]);
  const b = t.observe(sys("task_started", { task_id: "b1", description: "make build", task_type: "local_bash" }), 2000);
  assert.deepEqual(b?.tasks.map((x) => [x.id, x.kind]), [["a1", "subagent"], ["b1", "shell"]]);
  const p = t.observe(sys("task_progress", { task_id: "a1", description: "Running ls", last_tool_name: "Bash" }));
  assert.equal(p?.tasks[0]?.progress, "using Bash");
  assert.equal(t.observe(sys("task_progress", { task_id: "a1", description: "Running ls", last_tool_name: "Bash" })), null, "an unchanged line is not news");
  const done = t.observe(sys("task_notification", { task_id: "a1", status: "completed" }), 5000);
  assert.deepEqual(done?.tasks.map((x) => [x.id, x.status, x.endedAt, x.progress]), [["a1", "done", 5000, undefined], ["b1", "running", undefined, undefined]], "a finished task stays while another runs");
  assert.equal(t.observe(sys("task_notification", { task_id: "a1", status: "completed" })), null, "twice is nothing");
  const last = t.observe(sys("task_updated", { task_id: "b1", patch: { status: "failed" } }), 6000);
  assert.deepEqual(last?.tasks, [], "none running: the list is empty");
  assert.equal(t.clear(), null);
});

test("tasks: kinds, stopped tasks, unknown records and clear", () => {
  assert.equal(kindOf("local_agent"), "subagent");
  assert.equal(kindOf("local_bash"), "shell");
  assert.equal(kindOf("monitor"), "monitor");
  assert.equal(kindOf("local_monitor"), "monitor");
  assert.equal(kindOf("something_new"), "other");
  assert.equal(kindOf(undefined, "Explore"), "subagent");
  const t = new ClaudeTasks();
  assert.equal(t.observe({ type: "assistant" }), null);
  assert.equal(t.observe(sys("task_notification", { task_id: "ghost", status: "completed" })), null);
  t.observe(sys("task_started", { task_id: "m1", description: "Watch logs", task_type: "monitor" }));
  assert.equal(t.clear()?.tasks.length, 0, "a session that ends takes its tasks with it");
  t.observe(sys("task_started", { task_id: "s1", description: "sleep", task_type: "local_bash" }), 1);
  const stopped = t.observe(sys("task_notification", { task_id: "s1", status: "stopped" }), 2);
  assert.deepEqual(stopped?.tasks, [], "stopped is over, not failed");
});

test("claude: a background command shows in state.tasks while they run, and are gone after", async () => {
  const h = await startClaude({
    name: "claude-task-list", speed: 1,
    scenario: { turns: [{ match: "build", steps: [
      { tool: "Bash", ask: false, input: { command: "make build", description: "Build" }, task: { lines: ["a", "b", "c"], everyMs: 500 } },
      { text: "Built." },
    ] }] },
  });
  try {
    const c = h.client;
    await c.waitFor(idle, 10_000);
    await c.req("send", { text: "build it" });
    await c.waitFor((x) => x.state.tasks.some((t: any) => t.kind === "shell" && t.label === "Build" && t.status === "running"), 10_000, "the command shows as a running task");
    await c.waitFor((x) => idle(x) && x.items.some((i: any) => i.text === "Built."), 15_000);
    await c.waitFor((x) => x.state.tasks.length === 0, 5_000, "the list empties once nothing runs");
  } finally {
    await h.stop();
  }
});

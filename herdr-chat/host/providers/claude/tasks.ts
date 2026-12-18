// Claude Code's task records (system: task_started, task_progress, task_updated,
// task_notification) → the chat's running-task list. One tracker per session:
// the sub-agents, background Bash commands and Monitors the agent started.
// Nothing is polled: a task's elapsed time is the client's `startedAt` against
// its own clock, and a task that ends is only a record.
import type { EventOf, TaskInfo, TaskKind } from "../types.ts";

type Rec = Record<string, any>;

/** Finished tasks kept for the expanded list while others still run. */
const KEEP_DONE = 12;

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** `task_type` of a task_started record: local_agent, local_bash, and a monitor's. */
export function kindOf(taskType: unknown, subagentType?: unknown): TaskKind {
  const t = typeof taskType === "string" ? taskType.toLowerCase() : "";
  if (t.includes("monitor")) return "monitor";
  if (t.includes("agent") || t.includes("workflow") || (!t && typeof subagentType === "string")) return "subagent";
  if (t.includes("bash") || t.includes("shell")) return "shell";
  return "other";
}

function statusOf(v: unknown): TaskInfo["status"] | null {
  if (v === "completed" || v === "done") return "done";
  if (v === "failed" || v === "error") return "failed";
  // A task the person or the agent stopped is over, not failed.
  if (v === "stopped" || v === "killed" || v === "cancelled") return "done";
  return null;
}

export class ClaudeTasks {
  private tasks = new Map<string, TaskInfo>();

  /** The list after `rec`, or null when the record changed nothing. */
  observe(rec: Rec, now = Date.now()): EventOf<"tasks"> | null {
    if (rec.type !== "system") return null;
    const id = str(rec.task_id);
    if (!id) return null;
    switch (rec.subtype) {
      case "task_started": {
        const label = str(rec.description) ?? str(rec.subagent_type) ?? "task";
        const kind = kindOf(rec.task_type, rec.subagent_type);
        const prev = this.tasks.get(id);
        this.tasks.set(id, { id, label, kind, status: "running", startedAt: prev?.startedAt ?? now, ...(str(rec.subagent_type) ? { detail: str(rec.subagent_type) } : {}) });
        return this.snapshot();
      }
      case "task_progress": {
        const t = this.tasks.get(id);
        if (!t || t.status !== "running") return null;
        const line = str(rec.last_tool_name) ? `using ${rec.last_tool_name}` : str(rec.description);
        if (!line || line === t.progress) return null;
        t.progress = line;
        return this.snapshot();
      }
      case "task_updated": {
        const status = statusOf(rec.patch?.status);
        return status ? this.finish(id, status, now) : null;
      }
      case "task_notification": {
        const status = statusOf(rec.status);
        return status ? this.finish(id, status, now) : null;
      }
    }
    return null;
  }

  /** The session ended or was replaced: nothing runs any more. */
  clear(): EventOf<"tasks"> | null {
    if (!this.tasks.size) return null;
    this.tasks.clear();
    return this.snapshot();
  }

  private finish(id: string, status: TaskInfo["status"], now: number): EventOf<"tasks"> | null {
    const t = this.tasks.get(id);
    if (!t || t.status !== "running") return null;
    t.status = status;
    t.endedAt = now;
    delete t.progress;
    // Nothing running: the list is gone (the row is hidden), not a list of finished tasks.
    if (![...this.tasks.values()].some((x) => x.status === "running")) this.tasks.clear();
    else this.trim();
    return this.snapshot();
  }

  private trim(): void {
    const done = [...this.tasks.values()].filter((t) => t.status !== "running");
    for (const t of done.slice(0, Math.max(0, done.length - KEEP_DONE))) this.tasks.delete(t.id);
  }

  private snapshot(): EventOf<"tasks"> {
    return { type: "tasks", tasks: [...this.tasks.values()].map((t) => ({ ...t })) };
  }
}

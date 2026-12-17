// Antigravity (`agy acp`) tools → shared ToolMap presentation.
// Antigravity uses PascalCase args (CommandLine, Path, Target, Replacement, Content,
// Query, SearchPath, Url, ServerName, ToolName) alongside camelCase/snake_case.
import { diffFromEdits, firstLine, num, str, type Presented, type Rel, type ToolMap } from "../../tools.ts";

type Rec = Record<string, any>;

function agyPath(a: Rec): string {
  return (
    str(a.Path) ??
    str(a.TargetFile) ??
    str(a.AbsolutePath) ??
    str(a.DirectoryPath) ??
    str(a.SearchPath) ??
    str(a.SearchDirectory) ??
    str(a.path) ??
    str(a.file_path) ??
    str(a.filePath) ??
    ""
  );
}

function editDiff(path: string, a: Rec): string | null {
  if (typeof a.Target === "string" || typeof a.Replacement === "string") {
    return diffFromEdits(path, { oldText: a.Target ?? "", newText: a.Replacement ?? "" });
  }
  if (typeof a.TargetContent === "string" || typeof a.ReplacementContent === "string") {
    return diffFromEdits(path, { oldText: a.TargetContent ?? "", newText: a.ReplacementContent ?? "" });
  }
  if (Array.isArray(a.ReplacementChunks)) {
    const edits = a.ReplacementChunks.map((c: Rec) => ({
      oldText: str(c?.TargetContent) ?? "",
      newText: str(c?.ReplacementContent) ?? "",
    }));
    return diffFromEdits(path, { edits });
  }
  return diffFromEdits(path, a);
}

function generic(server: string, tool: string, title: string): Presented {
  return { title, detail: { type: "generic", server, tool } };
}

function swarmTitle(a: Rec): string {
  const action = str(a.action);
  if (action === "add") {
    const who = firstLine(str(a.name) || "worker", 60);
    const ws = str(a.workspace);
    const scope = ws === "share" || ws === "branch" ? ` [${ws}]` : "";
    const n = num(a.n);
    const tasks = Array.isArray(a.tasks) ? a.tasks.length : 0;
    let count = "";
    if (n !== undefined && n > 1) count = ` ×${n}`;
    else if (tasks > 0) count = ` (${tasks} tasks)`;
    return `Swarm add ${who}${scope}${count}`;
  }
  if (action === "title") {
    const title = str(a.title);
    return title ? `Swarm title: ${firstLine(title, 60)}` : "Swarm title";
  }
  if (action === "status" || action === "models") return `Swarm ${action}`;
  if (action === "model") {
    const who = firstLine(str(a.name) || "self", 60);
    const model = str(a.model);
    return `Swarm model ${who}${model ? ` → ${firstLine(model, 60)}` : ""}`;
  }
  if (action === "kill") return `Swarm kill ${firstLine(str(a.name) || "worker", 60)}`;
  return `Swarm${action ? ` ${firstLine(action, 40)}` : ""}`;
}

function readBoardTitle(a: Rec): string {
  if (a.status === true) return "Board roster";
  const seqs = Array.isArray(a.seqs) ? a.seqs.filter((x) => num(x) !== undefined).slice(0, 20) : [];
  if (seqs.length) return `Board read #${seqs.join(",")}`;
  const since = num(a.since);
  if (since !== undefined) return `Board read since #${since}`;
  return "Board read";
}

export const AGY_TOOLS: ToolMap = {
  names: {
    run_command: "bash",
    read_file: "read",
    view_file: "read",
    edit_file: "edit",
    replace_file_content: "edit",
    multi_replace_file_content: "edit",
    write_file: "write",
    write_to_file: "write",
    grep_search: "search",
    find_by_name: "search",
    list_dir: "search",
    search_web: "web_search",
    read_url_content: "web_fetch",
    invoke_subagent: "agent",
    call_mcp_tool: "mcp",
    swarm: "mcp",
    post_message: "mcp",
    read_board: "mcp",
    swarm_wait: "mcp",
    send_message: "mcp",
    manage_subagents: "mcp",
    define_subagent: "mcp",
  },
  present(name: string, a: Rec, rel: Rel): Presented | null {
    const lower = name.toLowerCase();
    if (lower === "run_command") {
      const command = str(a.CommandLine) ?? str(a.command) ?? "";
      return { title: `$ ${firstLine(command)}`, detail: { type: "bash", command } };
    }
    if (lower === "read_file" || lower === "view_file") {
      const path = agyPath(a);
      const start = num(a.StartLine) ?? num(a.offset);
      const end = num(a.EndLine);
      const limit = start !== undefined && end !== undefined && end >= start ? end - start + 1 : num(a.limit);
      let range = "";
      if (start !== undefined && end !== undefined) range = `:${start}-${end}`;
      else if (start !== undefined) range = `:${start}`;
      return {
        title: `Read ${rel(path)}${range}`,
        detail: { type: "read", path, ...(start !== undefined ? { offset: start } : {}), ...(limit !== undefined ? { limit } : {}) },
      };
    }
    if (lower === "edit_file" || lower === "replace_file_content" || lower === "multi_replace_file_content") {
      const path = agyPath(a);
      return { title: `Edit ${rel(path)}`, detail: { type: "edit", path, diff: editDiff(rel(path), a) } };
    }
    if (lower === "write_file" || lower === "write_to_file") {
      const path = agyPath(a);
      const content = str(a.Content) ?? str(a.CodeContent) ?? str(a.content);
      return {
        title: `Write ${rel(path)}`,
        detail: { type: "write", path, ...(content !== undefined ? { bytes: Buffer.byteLength(content) } : {}) },
      };
    }
    if (lower === "grep_search" || lower === "find_by_name" || lower === "list_dir") {
      const path = agyPath(a);
      const query = str(a.Query) ?? str(a.Pattern) ?? str(a.pattern) ?? str(a.query);
      if (lower === "list_dir") {
        return { title: `List ${rel(path || ".")}`, detail: { type: "search", tool: "ls", ...(path ? { path } : {}) } };
      }
      const verb = lower === "grep_search" ? "Grep" : "Find";
      const tool = lower === "grep_search" ? "grep" : "find";
      return {
        title: `${verb} ${query ?? ""}${path ? ` in ${rel(path)}` : ""}`.trim(),
        detail: { type: "search", tool, ...(query ? { query } : {}), ...(path ? { path } : {}) },
      };
    }
    if (lower === "read_url_content") {
      const url = str(a.Url) ?? str(a.url);
      return { title: `Fetch ${url ?? ""}`.trim(), detail: { type: "web", tool: "fetch", ...(url ? { url } : {}) } };
    }
    if (lower === "search_web") {
      const query = str(a.query) ?? str(a.Query);
      return {
        title: `Search the web${query ? ` for ${firstLine(query, 80)}` : ""}`,
        detail: { type: "web", tool: "search", ...(query ? { query } : {}) },
      };
    }
    if (lower === "invoke_subagent") {
      const description = str(a.Role) ?? str(a.Prompt) ?? str(a.description) ?? "";
      const agentType = str(a.TypeName);
      return {
        title: `Agent ${firstLine(description, 80)}`.trim(),
        detail: { type: "agent", description, ...(agentType ? { agentType } : {}) },
      };
    }
    if (lower === "call_mcp_tool") {
      const server = str(a.ServerName) ?? str(a.server);
      const tool = str(a.ToolName) ?? str(a.tool) ?? name;
      return {
        title: `mcp ${server ? `${server} · ` : ""}${tool}`.trim(),
        detail: { type: "generic", ...(server ? { server } : {}), tool },
      };
    }
    if (lower === "swarm") return generic("swarm", lower, swarmTitle(a));
    if (lower === "post_message") {
      return generic("swarm", lower, `Board post ${firstLine(str(a.text) ?? "", 80)}`.trim());
    }
    if (lower === "read_board") return generic("swarm", lower, readBoardTitle(a));
    if (lower === "swarm_wait") {
      const since = num(a.since);
      return generic(
        "swarm",
        lower,
        `Swarm wait${since !== undefined ? ` since #${since}` : ""}${a.mentions_only === false ? " (all)" : ""}`,
      );
    }
    if (lower === "send_message") {
      const recipient = firstLine(str(a.recipient) || str(a.Recipient) || "", 60);
      const msg = str(a.msg) || str(a.message) || str(a.Message) || "";
      return generic("subagents", lower, `Message ${recipient || "agent"}${msg ? `: ${firstLine(msg, 60)}` : ""}`);
    }
    if (lower === "manage_subagents") {
      const action = firstLine(str(a.action) || str(a.Action) || "list", 40);
      const rawIds = Array.isArray(a.ids) ? a.ids : Array.isArray(a.Ids) ? a.Ids : [];
      const ids = rawIds.filter((x) => (typeof x === "string" && x.length > 0) || num(x) !== undefined).slice(0, 20).map((x) => firstLine(String(x), 40));
      return generic("subagents", lower, `Subagents ${action}${ids.length ? ` (${ids.join(", ")})` : ""}`);
    }
    if (lower === "define_subagent") {
      const agentName = firstLine(str(a.name) || str(a.Name) || "", 60);
      return generic("subagents", lower, `Define agent ${agentName}`.trim());
    }
    return null;
  },
  exitCode(r, isError) {
    if ("exit_code" in r) return num(r.exit_code) ?? null;
    if ("exitCode" in r) return num(r.exitCode) ?? null;
    return isError ? null : 0;
  },
};

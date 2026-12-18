// Antigravity (`agy acp`): its profile for the shared ACP adapter (../acp/adapter.ts), agy's own ways. Its conversations are
// SQLite files, <home>/.gemini/antigravity-cli/conversations/<id>.db, written at the first turn; its TUI opens one
// with `agy --conversation <id>`; `agy acp` ignores the person's settings.json, so the adapter applies its default
// model and mode.
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import type { AcpProfile } from "../acp/adapter.ts";
import { AGY_TOOLS } from "./tools.ts";
import type { AgentCommand, PermissionMode } from "../types.ts";

export const AGY_PERMISSION_MODES: PermissionMode[] = [
  { id: "default", label: "Ask", description: "Ask before edits and commands, per your permission settings" },
  { id: "accept-edits", label: "Accept edits", description: "Approve file edits in the workspace without asking" },
  { id: "auto", label: "Auto", description: "Approve edits and safe commands; ask before irreversible actions" },
  { id: "plan", label: "Plan", description: "Plan carefully before executing a task" },
];

export function agySessionPath(sessionId: string): string {
  return join(homedir(), ".gemini", "antigravity-cli", "conversations", `${sessionId}.db`);
}

export function agySessionIdOf(ref: string): string {
  return basename(ref).replace(/\.db$/, "");
}

/** Read default `model` and `agentMode` from `~/.gemini/antigravity-cli/settings.json` (or `AGY_SETTINGS_PATH`), if set. */
export function readAgyUserSettings(settingsPath?: string): { model?: string; agentMode?: string } {
  const path = settingsPath ?? process.env.AGY_SETTINGS_PATH ?? join(homedir(), ".gemini", "antigravity-cli", "settings.json");
  try {
    const s = JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
    const model = typeof s?.model === "string" ? s.model.trim() : "";
    const agentMode = typeof s?.agentMode === "string" ? s.agentMode.trim() : "";
    return {
      ...(model ? { model } : {}),
      ...(agentMode ? { agentMode } : {}),
    };
  } catch {
    return {};
  }
}

function parseSkillFrontmatter(head: string): { name?: string; description?: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(head);
  if (!m) return {};
  const lines = m[1]!.split(/\r?\n/);
  const out: { name?: string; description?: string } = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]!);
    if (!kv) continue;
    const key = kv[1];
    if (key !== "name" && key !== "description") continue;
    let val = kv[2]!.trim();
    if (val === ">" || val === ">-" || val === "|" || val === "|-" || val === "") {
      const parts: string[] = [];
      let baseIndent = -1;
      for (; i + 1 < lines.length; i++) {
        const next = lines[i + 1]!;
        if (!next.trim()) {
          if (parts.length) parts.push("");
          continue;
        }
        const ind = /^(\s+)/.exec(next)?.[1]!.length ?? 0;
        if (ind === 0) break;
        if (baseIndent < 0) baseIndent = ind;
        parts.push(next.slice(Math.min(ind, baseIndent)).trim());
      }
      val = parts.join(" ");
    }
    val = val.replace(/^(['"])([\s\S]*)\1$/, "$2").replace(/\s+/g, " ").trim();
    if (val) out[key] = val;
  }
  return out;
}

function readHead(path: string, maxBytes = 4096): string {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Discovers installed Antigravity skills across workspace, user, plugin, and built-in directories. */
export function readAgySkills(cwd: string, { homeDir = homedir() }: { homeDir?: string } = {}): AgentCommand[] {
  const dirs: string[] = [];
  if (cwd) dirs.push(join(cwd, ".agents", "skills"));
  dirs.push(join(homeDir, ".agents", "skills"));
  const pluginsDir = join(homeDir, ".gemini", "config", "plugins");
  try {
    for (const plugin of readdirSync(pluginsDir).sort()) {
      const pSkills = join(pluginsDir, plugin, "skills");
      try {
        if (statSync(pSkills).isDirectory()) dirs.push(pSkills);
      } catch {}
    }
  } catch {}
  dirs.push(join(homeDir, ".gemini", "antigravity-cli", "builtin", "skills"));

  const out: AgentCommand[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      const skillMd = join(dir, entry, "SKILL.md");
      try {
        if (!statSync(skillMd).isFile()) continue;
        const meta = parseSkillFrontmatter(readHead(skillMd));
        const name = meta.name || entry;
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const rawDesc = meta.description ?? "";
        const description = rawDesc.length > 200 ? `${rawDesc.slice(0, 199)}…` : rawDesc;
        out.push({ name, description, source: "skill" });
      } catch {}
    }
  }
  return out;
}

export const AGY_PROFILE: AcpProfile = {
  id: "agy",
  name: "Antigravity",
  modelProvider: "antigravity",
  tools: AGY_TOOLS,
  permissionModes: AGY_PERMISSION_MODES,
  thinkingLevels: ["low", "medium", "high", "xhigh"],
  cost: false,
  sessionFiles: (ids) => new Map(ids.map((id) => [id, agySessionPath(id)])),
  sessionIdOf: agySessionIdOf,
  tuiArgs: (id) => ["--conversation", id],
  // Remote Control runs only in agy's interactive TUI (`agy --help`: --remote-control; its changelog: `/remote-control`).
  tuiCommands: [{ name: "remote-control", description: "Control this session from the web or phone (Remote Control)" }],
  defaults: () => readAgyUserSettings(),
  skills: (cwd) => readAgySkills(cwd),
};

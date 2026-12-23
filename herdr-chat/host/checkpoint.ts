// Cross-provider checkpoint preparation (0 LLM tokens until the next user turn):
// scrubs secrets from the live timeline, writes the full redacted Markdown transcript
// to <stateDir>/handoffs/<chat>.md, and builds a bounded <conversation-checkpoint>.
import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { GitState } from "./git.ts";
import { atomicWrite } from "./registry.ts";
import { typedText } from "./skill.ts";
import type { Item, Plan } from "./timeline.ts";

const MAX_CHECKPOINT_BYTES = 16 * 1024;
const MAX_RECENT_TURNS = 30;
const MAX_TURN_CHARS = 1500;
const SESSION_ID_RE = /^[A-Za-z0-9_.-]+$/;
const MAX_SWARM_JSON_BYTES = 4 * 1024 * 1024;
const MAX_SWARM_BOARD_READ_BYTES = 2 * 1024 * 1024;
const MAX_SWARM_BOARD_POSTS = 200;
const MAX_SWARM_POST_CHARS = 2000;

const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, "[REDACTED]"],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g, "[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[REDACTED]"],
  [/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}/g, "[REDACTED]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, "[REDACTED]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[REDACTED]"],
  [/\b(Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token|Digest|ApiKey)\s+)(?:[A-Za-z0-9_.-]+=(?:"[^"\r\n]*"|[^\s,\r\n]+)(?:\s*,\s*[A-Za-z0-9_.-]+=(?:"[^"\r\n]*"|[^\s,\r\n]+))*|[^\s"'`\r\n]{4,})/gi, "$1[REDACTED]"],
  [/([a-z][a-z0-9+.-]*:\/\/)([^:\s/@"'`<>]+):([^@\s/"'`<>]+)@/gi, "$1$2:[REDACTED]@"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[REDACTED JWT]"],
  [/(["']?\b[A-Za-z0-9_-]*(?:api[_-]?key|secret(?:[_-][A-Za-z0-9_-]+)?|token|password|passwd|auth(?:_token)?)\b["']?\s*[:=]\s*["']?)([^\s"'`]{8,})/gi, "$1[REDACTED]"],
];

/** Scrubs common credential, token, and private-key patterns before cross-vendor export. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max) + "\n… [truncated]";
}

function clipBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0 && lo < text.length) {
    const code = text.charCodeAt(lo - 1);
    if (code >= 0xd800 && code <= 0xdbff) lo--;
  }
  return text.slice(0, lo);
}

export function readGitShortStatus(cwd: string): string {
  try {
    return execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8", timeout: 500, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export type SwarmMemberSummary = {
  name: string;
  role: string;
  phase: string;
  workspace: string;
  model: string;
};

export type SwarmBoardPost = {
  seq: number;
  agent: string;
  kind: string;
  time: string;
  text: string;
};

export type AgySwarmState = {
  title: string;
  activeCount: number;
  totalCount: number;
  goalTitle: string;
  goalLine: string;
  tasks: string[];
  roster: SwarmMemberSummary[];
  boardAll: SwarmBoardPost[];
  boardRecent: SwarmBoardPost[];
};

function resolveContainedFile(realDir: string, fileName: string, maxBytes: number): { path: string; size: number } | null {
  const candidate = join(realDir, fileName);
  try {
    const ls = lstatSync(candidate);
    if (ls.isSymbolicLink()) {
      const real = realpathSync(candidate);
      if (!real.startsWith(realDir + sep)) return null;
      const st = statSync(real);
      if (!st.isFile() || st.size > maxBytes) return null;
      return { path: real, size: st.size };
    }
    if (!ls.isFile() || ls.size > maxBytes) return null;
    return { path: candidate, size: ls.size };
  } catch {
    return null;
  }
}

function readJsonSafe(realDir: string, fileName: string): Record<string, any> | null {
  const file = resolveContainedFile(realDir, fileName, MAX_SWARM_JSON_BYTES);
  if (!file) return null;
  try {
    const raw = JSON.parse(readFileSync(file.path, "utf8"));
    return raw && typeof raw === "object" ? (raw as Record<string, any>) : null;
  } catch {
    return null;
  }
}

function escapeAttr(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim();
}

// Spaces and characters that do not show may stand before the name, and the latter also in it: whoever reads it sees the tag all the same.
const HIDDEN = "\\p{C}\\p{Default_Ignorable_Code_Point}";
const OUR_TAGS = ["herdr-swarm-state", "swarm-state", "swarm", "conversation-checkpoint", "summary", "git-status", "transcript-path", "recent-turns"];
const OUR_TAG = new RegExp(`<(?:[\\s${HIDDEN}]*/)?[\\s${HIDDEN}]*(?:${OUR_TAGS.map((name) => [...name].join(`[${HIDDEN}]*`)).join("|")})\\b(?:[^<>]{0,300}>)?`, "giu");

/** One of our tags in a text is only text, also one that is not closed. */
function safeXmlBody(text: string): string {
  return text.replace(OUR_TAG, (tag) => tag.replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
}

function readSwarmRoster(realDir: string): { title: string; roster: SwarmMemberSummary[]; activeCount: number } {
  const json = readJsonSafe(realDir, "members.json");
  const title = typeof json?.title === "string" ? redactSecrets(json.title) : "";
  const roster: SwarmMemberSummary[] = [];
  let activeCount = 0;
  if (json?.members && typeof json.members === "object" && !Array.isArray(json.members)) {
    for (const [name, info] of Object.entries(json.members as Record<string, unknown>)) {
      const m = info && typeof info === "object" ? (info as Record<string, unknown>) : {};
      const phase = redactSecrets(String(m.phase ?? (m.killed ? "KILLED" : "unknown")));
      const killed = Boolean(m.killed) || phase.toUpperCase() === "KILLED";
      if (!killed) activeCount++;
      roster.push({
        name: redactSecrets(name),
        role: redactSecrets(String(m.role ?? "worker")),
        phase,
        workspace: redactSecrets(String(m.workspace_mode ?? "inherit")),
        model: redactSecrets(String(m.applied_model || m.model || m.desired_model || "")),
      });
    }
  }
  return { title, roster, activeCount };
}

function formatTaskItem(v: unknown): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.title === "string" && o.title) return o.title;
    if (typeof o.text === "string" && o.text) return o.text;
    if (typeof o.line === "string" && o.line) return o.line;
    try { return JSON.stringify(v); } catch { return ""; }
  }
  return String(v ?? "");
}

function readSwarmPlan(realDir: string): { goalTitle: string; goalLine: string; tasks: string[] } {
  const json = readJsonSafe(realDir, "plan.json");
  const goalTitle = typeof json?.goal?.title === "string" ? redactSecrets(json.goal.title) : "";
  const goalLine = typeof json?.goal?.line === "string" ? redactSecrets(json.goal.line) : "";
  const tasks: string[] = [];
  if (json?.tasks && typeof json.tasks === "object") {
    if (Array.isArray(json.tasks)) {
      for (const t of json.tasks.slice(0, 50)) tasks.push(redactSecrets(formatTaskItem(t)));
    } else {
      for (const [k, v] of Object.entries(json.tasks as Record<string, unknown>).slice(0, 50)) {
        tasks.push(redactSecrets(`${k}: ${formatTaskItem(v)}`));
      }
    }
  }
  return { goalTitle, goalLine, tasks };
}

function readTailTextBounded(filePath: string, size: number, maxBytes: number): string {
  const readBytes = Math.min(size, maxBytes);
  const offset = Math.max(0, size - readBytes);
  const buf = Buffer.allocUnsafe(readBytes);
  const fd = openSync(filePath, "r");
  let bytesRead = 0;
  try {
    while (bytesRead < readBytes) {
      const n = readSync(fd, buf, bytesRead, readBytes - bytesRead, offset + bytesRead);
      if (n <= 0) break;
      bytesRead += n;
    }
  } finally {
    closeSync(fd);
  }
  let text = buf.toString("utf8", 0, bytesRead);
  if (offset > 0) {
    const firstNl = text.indexOf("\n");
    text = firstNl >= 0 ? text.slice(firstNl + 1) : "";
  }
  return text;
}

function readSwarmBoard(realDir: string): SwarmBoardPost[] {
  const file = resolveContainedFile(realDir, "board.jsonl", Number.MAX_SAFE_INTEGER);
  if (!file || file.size === 0) return [];
  let raw: string;
  try {
    raw = readTailTextBounded(file.path, file.size, MAX_SWARM_BOARD_READ_BYTES);
  } catch {
    return [];
  }
  const posts: SwarmBoardPost[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as Record<string, unknown>;
      if (!e || typeof e !== "object") continue;
      const body = typeof e.text === "string" ? clip(e.text, MAX_SWARM_POST_CHARS) : String(e.text ?? "");
      posts.push({
        seq: typeof e.seq === "number" && Number.isFinite(e.seq) ? e.seq : posts.length + 1,
        agent: redactSecrets(String(e.agent ?? "unknown")),
        kind: typeof e.kind === "string" ? redactSecrets(e.kind) : "",
        time: typeof e.time === "string" ? redactSecrets(e.time) : "",
        text: redactSecrets(body),
      });
      if (posts.length > MAX_SWARM_BOARD_POSTS) posts.shift();
    } catch {}
  }
  return posts;
}

/** Reads and redacts Antigravity swarm state for a validated conversation ID. */
export function readAgySwarmState(agyBrainDir: string, sessionId: string, maxBoardMessages = 10): AgySwarmState | null {
  if (!agyBrainDir || !sessionId || !SESSION_ID_RE.test(sessionId) || sessionId.includes("..")) return null;
  let realSwarm: string;
  try {
    const realBase = realpathSync(resolve(agyBrainDir));
    const convDir = resolve(realBase, sessionId);
    if (!convDir.startsWith(realBase + sep)) return null;
    const realConv = realpathSync(convDir);
    if (!realConv.startsWith(realBase + sep)) return null;
    const swarmDir = resolve(realConv, ".system_generated", "swarm");
    realSwarm = realpathSync(swarmDir);
    if (!realSwarm.startsWith(realConv + sep) || !statSync(realSwarm).isDirectory()) return null;
  } catch {
    return null;
  }

  const { title: rawTitle, roster, activeCount } = readSwarmRoster(realSwarm);
  const { goalTitle, goalLine, tasks } = readSwarmPlan(realSwarm);
  const boardAll = readSwarmBoard(realSwarm);

  const title = rawTitle || goalTitle;
  if (!title && !goalTitle && !goalLine && !tasks.length && !roster.length && !boardAll.length) return null;
  const boardRecent = maxBoardMessages > 0 ? boardAll.slice(-maxBoardMessages) : [];
  return { title, activeCount, totalCount: roster.length, goalTitle, goalLine, tasks, roster, boardAll, boardRecent };
}

export type HerdrSwarmWorker = {
  name: string;
  role: string;
  provider: string;
  model: string;
  workspace: string;
  terminal: string;
  branch: string;
  status: string;
};

export type HerdrSwarmSummary = {
  id: string;
  title: string;
  goalLine: string;
  cwd: string;
  activeCount: number;
  totalCount: number;
  updatedAt: number;
  workers: HerdrSwarmWorker[];
  boardRecent: { seq: number; from: string; to: string[]; kind: string; text: string }[];
};

const HERDR_SWARM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

function samePathOrReal(a: string, b: string): boolean {
  const ra = resolve(a);
  const rb = resolve(b);
  if (ra === rb) return true;
  try {
    return realpathSync(ra) === realpathSync(rb);
  } catch {
    return false;
  }
}

/** Reads and redacts active cross-provider herdr-swarm boards matching the current terminal or workspace. */
export function readHerdrSwarmStates(
  appHome: string,
  match: { cwd?: string | null; terminal?: string | null } = {},
  maxBoardMessages = 8,
): HerdrSwarmSummary[] {
  if (!appHome) return [];
  let realBase: string;
  try {
    realBase = realpathSync(resolve(join(appHome, "data", "herdr-swarm")));
    if (!statSync(realBase).isDirectory()) return [];
  } catch {
    return [];
  }

  let entries;
  try {
    entries = readdirSync(realBase, { withFileTypes: true });
  } catch {
    return [];
  }

  const out: HerdrSwarmSummary[] = [];
  for (const ent of entries) {
    if (!HERDR_SWARM_ID_RE.test(ent.name)) continue;
    let realDir: string;
    try {
      const candidate = resolve(realBase, ent.name);
      if (lstatSync(candidate).isSymbolicLink()) continue;
      realDir = realpathSync(candidate);
      if (!realDir.startsWith(realBase + sep) || !statSync(realDir).isDirectory()) continue;
    } catch {
      continue;
    }

    const plan = readJsonSafe(realDir, "plan.json");
    const membersJson = readJsonSafe(realDir, "members.json");
    if (!plan && !membersJson) continue;

    const rawMembers =
      membersJson?.members && typeof membersJson.members === "object" && !Array.isArray(membersJson.members)
        ? (membersJson.members as Record<string, unknown>)
        : {};
    const workers: HerdrSwarmWorker[] = [];
    let totalCount = 0;
    let activeCount = 0;
    for (const [name, info] of Object.entries(rawMembers)) {
      totalCount++;
      const m = info && typeof info === "object" ? (info as Record<string, unknown>) : {};
      const status = redactSecrets(String(m.status ?? "unknown"));
      if (status === "killed") continue;
      activeCount++;
      workers.push({
        name: redactSecrets(name),
        role: redactSecrets(String(m.role ?? "worker")),
        provider: redactSecrets(String(m.provider ?? "")),
        model: redactSecrets(String(m.model ?? "")),
        workspace: redactSecrets(String(m.workspace ?? "inherit")),
        terminal: redactSecrets(String(m.terminal ?? "")),
        branch: redactSecrets(String(m.branch ?? "")),
        status,
      });
    }
    if (activeCount === 0) continue;

    const coordTerminal = typeof membersJson?.coordinator?.terminal === "string" ? membersJson.coordinator.terminal : null;
    const planCwd = typeof plan?.cwd === "string" && plan.cwd ? plan.cwd : null;
    const matchesTerm = Boolean(match.terminal && coordTerminal && coordTerminal === match.terminal);
    const matchesCwd = Boolean(match.cwd && planCwd && samePathOrReal(match.cwd, planCwd));
    if (!matchesTerm && !matchesCwd) continue;

    const boardFile = resolveContainedFile(realDir, "board.jsonl", Number.MAX_SAFE_INTEGER);
    const posts: { seq: number; from: string; to: string[]; kind: string; text: string }[] = [];
    if (boardFile && boardFile.size > 0) {
      try {
        const rawBoard = readTailTextBounded(boardFile.path, boardFile.size, MAX_SWARM_BOARD_READ_BYTES);
        for (const line of rawBoard.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const e = JSON.parse(line) as Record<string, unknown>;
            if (!e || typeof e !== "object") continue;
            const body = typeof e.text === "string" ? clip(e.text, MAX_SWARM_POST_CHARS) : String(e.text ?? "");
            posts.push({
              seq: typeof e.seq === "number" && Number.isFinite(e.seq) ? e.seq : posts.length + 1,
              from: redactSecrets(String(e.from ?? "unknown")),
              to: Array.isArray(e.to) ? e.to.map((x) => redactSecrets(String(x))) : [],
              kind: typeof e.kind === "string" ? redactSecrets(e.kind) : "",
              text: redactSecrets(body),
            });
            if (posts.length > MAX_SWARM_BOARD_POSTS) posts.shift();
          } catch {}
        }
      } catch {}
    }

    const title = typeof plan?.title === "string" ? redactSecrets(plan.title) : ent.name;
    const goalLine = typeof plan?.goal?.line === "string" ? redactSecrets(plan.goal.line) : "";
    const updatedAt = typeof plan?.updatedAt === "number" && Number.isFinite(plan.updatedAt) ? plan.updatedAt : 0;
    out.push({
      id: ent.name,
      title,
      goalLine,
      cwd: planCwd ? redactSecrets(planCwd) : "",
      activeCount,
      totalCount,
      updatedAt,
      workers,
      boardRecent: maxBoardMessages > 0 ? posts.slice(-maxBoardMessages) : [],
    });
  }

  return out.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3);
}

function formatHerdrSwarmLines(
  swarm: HerdrSwarmSummary,
  boardCount: number,
  maxPostChars: number,
  includeDetails: boolean,
): string[] {
  const lines: string[] = [];
  if (includeDetails) {
    if (swarm.goalLine) lines.push(`Goal: ${clip(swarm.goalLine, 200)}`);
    if (swarm.workers.length) {
      lines.push("Active workers (use swarm_read / swarm_switch MCP to manage):");
      for (const w of swarm.workers.slice(0, 15)) {
        const meta = [
          w.role,
          w.model ? `${w.provider}/${w.model}` : w.provider,
          w.status,
          w.workspace,
          w.branch ? `branch=${w.branch}` : "",
          w.terminal ? `term=${w.terminal}` : "",
        ].filter(Boolean);
        lines.push(`- @${w.name} (${meta.join(", ")})`);
      }
    }
  }
  const posts = boardCount > 0 ? swarm.boardRecent.slice(-boardCount) : [];
  if (posts.length) {
    lines.push(`Recent board posts (${posts.length}):`);
    for (const p of posts) {
      const tag = `#${p.seq} @${p.from}${p.kind ? ` [${p.kind}]` : ""}`;
      lines.push(`[${tag}] ${clip(p.text.replace(/\s+/g, " ").trim(), maxPostChars)}`);
    }
  }
  return lines.map(safeXmlBody);
}

function formatSwarmLines(
  swarm: AgySwarmState,
  boardCount: number,
  maxPostChars: number,
  includeDetails: boolean,
): string[] {
  const lines: string[] = [];
  if (includeDetails) {
    if (swarm.goalTitle || swarm.goalLine) {
      lines.push(`Goal: ${[swarm.goalTitle, swarm.goalLine].filter(Boolean).join(" — ")}`);
    }
    if (swarm.tasks.length) {
      lines.push("Tasks:");
      for (const t of swarm.tasks.slice(0, 15)) lines.push(`- ${clip(t, 200)}`);
    }
    if (swarm.roster.length) {
      lines.push("Roster:");
      for (const m of swarm.roster.slice(0, 20)) {
        lines.push(`- ${m.name} (${m.role}, ${m.phase}, ${m.workspace}${m.model ? `, ${m.model}` : ""})`);
      }
    }
  }
  const posts = boardCount > 0 ? swarm.boardRecent.slice(-boardCount) : [];
  if (posts.length) {
    lines.push(`Board (last ${posts.length} of ${swarm.boardAll.length}):`);
    for (const p of posts) {
      const tag = `#${p.seq} ${p.agent}${p.kind ? ` [${p.kind}]` : ""}`;
      lines.push(`[${tag}] ${clip(p.text.replace(/\s+/g, " ").trim(), maxPostChars)}`);
    }
  }
  return lines.map(safeXmlBody);
}

function renderMarkdown(opts: {
  chat: string;
  fromProvider: string;
  toProvider: string;
  cwd: string;
  sessionName?: string | null;
  git?: GitState | null;
  swarm?: AgySwarmState | null;
  herdrSwarms?: HerdrSwarmSummary[];
  items: Item[];
}): string {
  const lines: string[] = [
    `# Conversation Transcript (${opts.chat})`,
    "",
    `- From provider: ${opts.fromProvider}`,
    `- To provider: ${opts.toProvider}`,
    `- Working directory: ${opts.cwd}`,
    ...(opts.sessionName ? [`- Session: ${redactSecrets(opts.sessionName)}`] : []),
    ...(opts.git ? [`- Git branch: ${opts.git.name}${opts.git.detached ? " (detached)" : ""}`] : []),
    `- Exported at: ${new Date().toISOString()}`,
    "",
  ];
  for (const it of opts.items) {
    switch (it.kind) {
      case "user": {
        const who = it.from ? ` [${it.from}]` : "";
        const text = redactSecrets(typedText(it.text, it.skills));
        lines.push(`## User${who}`, "", text || "(empty)", "");
        break;
      }
      case "assistant": {
        const text = redactSecrets(it.text);
        if (text || it.error) {
          lines.push("## Assistant", "", text || "");
          if (it.error) lines.push(`> Error: ${redactSecrets(it.error)}`);
          lines.push("");
        }
        break;
      }
      case "tool": {
        lines.push(`### Tool: ${redactSecrets(it.title)} (${it.status})`);
        if (it.args) lines.push("```json", redactSecrets(it.args), "```");
        if (it.output) lines.push("```text", redactSecrets(it.output), "```");
        lines.push("");
        break;
      }
      case "notice":
        lines.push(`> [${it.level}/${it.source}] ${redactSecrets(it.text)}`, "");
        break;
      case "custom":
        lines.push(`> [${it.customType}] ${redactSecrets(it.text)}`, "");
        break;
    }
  }
  if (opts.swarm) {
    const s = opts.swarm;
    lines.push("## Swarm State & Board", "");
    if (s.title) lines.push(`- Swarm title: ${s.title}`);
    if (s.goalTitle || s.goalLine) lines.push(`- Goal: ${[s.goalTitle, s.goalLine].filter(Boolean).join(" — ")}`);
    lines.push(`- Members: ${s.activeCount} active / ${s.totalCount} total`, "");
    if (s.tasks.length) {
      lines.push("### Tasks", "");
      for (const t of s.tasks) lines.push(`- ${t}`);
      lines.push("");
    }
    if (s.roster.length) {
      lines.push("### Roster", "");
      for (const m of s.roster) {
        lines.push(`- ${m.name} (${m.role}, ${m.phase}, workspace=${m.workspace}${m.model ? `, model=${m.model}` : ""})`);
      }
      lines.push("");
    }
    if (s.boardAll.length) {
      lines.push(`### Board (${s.boardAll.length} message(s))`, "");
      for (const p of s.boardAll) {
        lines.push(`#### #${p.seq} ${p.agent}${p.kind ? ` [${p.kind}]` : ""}${p.time ? ` (${p.time})` : ""}`, "", p.text || "(empty)", "");
      }
    }
  }
  if (opts.herdrSwarms?.length) {
    lines.push("## Active Herdr Swarm", "");
    for (const hs of opts.herdrSwarms) {
      lines.push(`### ${hs.title} (${hs.id}) - ${hs.activeCount} active / ${hs.totalCount} total`, "");
      if (hs.goalLine) lines.push(`- Goal: ${hs.goalLine}`);
      for (const w of hs.workers) {
        lines.push(`- @${w.name} (${w.role}, ${w.provider}${w.model ? `/${w.model}` : ""}, ${w.status}, ${w.workspace}${w.branch ? `, branch=${w.branch}` : ""})`);
      }
      if (hs.boardRecent.length) {
        lines.push("", "Recent board posts:", "");
        for (const p of hs.boardRecent) {
          lines.push(`- #${p.seq} @${p.from}${p.kind ? ` [${p.kind}]` : ""}: ${p.text}`);
        }
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

function formatTurns(items: Item[]): string[] {
  const turns: string[] = [];
  for (const it of items) {
    if (it.kind === "user") {
      const text = redactSecrets(typedText(it.text, it.skills)).trim();
      if (text) turns.push(`User: ${clip(text, MAX_TURN_CHARS)}`);
    } else if (it.kind === "assistant") {
      const text = redactSecrets(it.text).trim();
      if (text) turns.push(`Assistant: ${clip(text, MAX_TURN_CHARS)}`);
    } else if (it.kind === "tool" && it.status !== "pending") {
      turns.push(`Tool (${it.status}): ${redactSecrets(it.title)}`);
    }
  }
  return turns.slice(-MAX_RECENT_TURNS);
}

export type CheckpointResult = {
  checkpoint: string | null;
  transcriptPath: string | null;
};

/**
 * Prepares a lazy cross-provider handoff checkpoint from the current timeline.
 * Returns `{ checkpoint: null, transcriptPath: null }` when no conversation items exist yet.
 */
export function prepareCheckpoint(opts: {
  chat: string;
  fromProvider: string;
  toProvider: string;
  cwd: string;
  stateDir?: string | null;
  appHome?: string | null;
  terminal?: string | null;
  sessionId?: string | null;
  agyBrainDir?: string | null;
  sessionName?: string | null;
  git?: GitState | null;
  plan?: Plan | null;
  items: Item[];
}): CheckpointResult {
  const hasConversation = opts.items.some((it) => it.kind === "user" || it.kind === "assistant" || it.kind === "tool" || it.kind === "custom");
  if (!hasConversation) return { checkpoint: null, transcriptPath: null };

  const brainDir = opts.agyBrainDir ?? join(homedir(), ".gemini", "antigravity-cli", "brain");
  const swarm = opts.fromProvider === "agy" && opts.sessionId ? readAgySwarmState(brainDir, opts.sessionId) : null;
  const herdrSwarms = opts.appHome ? readHerdrSwarmStates(opts.appHome, { cwd: opts.cwd, terminal: opts.terminal }) : [];

  let transcriptPath: string | null = null;
  if (opts.stateDir) {
    transcriptPath = join(opts.stateDir, "handoffs", `${opts.chat}.md`);
    atomicWrite(transcriptPath, renderMarkdown({ ...opts, swarm, herdrSwarms }), 0o600);
  }

  const users = opts.items.filter((i) => i.kind === "user").length;
  const assistants = opts.items.filter((i) => i.kind === "assistant").length;
  const tools = opts.items.filter((i) => i.kind === "tool").length;
  const summaryLines = [
    `Switched provider from ${opts.fromProvider} to ${opts.toProvider} in ${opts.cwd}.`,
    ...(opts.sessionName ? [`Session name: ${redactSecrets(opts.sessionName)}`] : []),
    `History: ${users} user message(s), ${assistants} assistant response(s), ${tools} tool call(s).`,
  ];
  if (opts.plan?.steps.length) {
    summaryLines.push("Active plan:");
    for (const s of opts.plan.steps.slice(0, 15)) summaryLines.push(`- [${s.status}] ${redactSecrets(s.text)}`);
  }

  const gitLines: string[] = [];
  if (opts.git) gitLines.push(`Branch: ${opts.git.name}${opts.git.detached ? " (detached)" : ""}`);
  const dirty = redactSecrets(readGitShortStatus(opts.cwd));
  if (dirty) {
    const shortLines = dirty.split("\n").slice(0, 20);
    gitLines.push(...shortLines);
  }

  const turns = formatTurns(opts.items).map(safeXmlBody);
  let boardLimit = swarm ? swarm.boardRecent.length : 0;
  let boardMaxChars = 600;
  let includeSwarmDetails = true;
  let includeSwarmSection = Boolean(swarm);
  let herdrBoardLimit = herdrSwarms.reduce((max, s) => Math.max(max, s.boardRecent.length), 0);
  let herdrMaxChars = 400;
  let includeHerdrDetails = true;
  let includeHerdrSection = herdrSwarms.length > 0;

  const build = (recent: string[]) => {
    const swarmSection = includeSwarmSection && swarm
      ? [
          `<swarm-state title="${escapeAttr(clip(swarm.title || "Swarm", 200))}" active="${swarm.activeCount}" total="${swarm.totalCount}">`,
          ...formatSwarmLines(swarm, boardLimit, boardMaxChars, includeSwarmDetails),
          "</swarm-state>",
        ]
      : [];
    const herdrSection = includeHerdrSection && herdrSwarms.length
      ? herdrSwarms.flatMap((hs) => [
          `<herdr-swarm-state id="${escapeAttr(hs.id)}" title="${escapeAttr(clip(hs.title || hs.id, 160))}" active="${hs.activeCount}" total="${hs.totalCount}">`,
          ...formatHerdrSwarmLines(hs, herdrBoardLimit, herdrMaxChars, includeHerdrDetails),
          "</herdr-swarm-state>",
        ])
      : [];
    return [
      `<conversation-checkpoint from="${escapeAttr(opts.fromProvider)}" to="${escapeAttr(opts.toProvider)}">`,
      "<summary>",
      ...summaryLines.map(safeXmlBody),
      "</summary>",
      ...(gitLines.length ? ["<git-status>", ...gitLines.map(safeXmlBody), "</git-status>"] : []),
      ...swarmSection,
      ...herdrSection,
      ...(transcriptPath ? [`<transcript-path>${safeXmlBody(transcriptPath)}</transcript-path>`, "Full redacted transcript is saved at the path above; use Read or Grep if earlier details are needed."] : []),
      ...(recent.length ? ["<recent-turns>", ...recent, "</recent-turns>"] : []),
      "</conversation-checkpoint>",
    ].join("\n");
  };

  let checkpoint = build(turns);
  while (Buffer.byteLength(checkpoint, "utf8") > MAX_CHECKPOINT_BYTES) {
    if (boardLimit > 0 && boardMaxChars > 200) {
      boardMaxChars = 200;
    } else if (boardLimit > 0) {
      boardLimit--;
    } else if (herdrBoardLimit > 0 && herdrMaxChars > 180) {
      herdrMaxChars = 180;
    } else if (herdrBoardLimit > 0) {
      herdrBoardLimit--;
    } else if (turns.length > 1) {
      turns.shift();
    } else if (includeSwarmSection && swarm && includeSwarmDetails) {
      includeSwarmDetails = false;
    } else if (includeSwarmSection) {
      includeSwarmSection = false;
    } else if (includeHerdrSection && includeHerdrDetails) {
      includeHerdrDetails = false;
    } else if (includeHerdrSection) {
      includeHerdrSection = false;
    } else if (turns.length > 0) {
      turns.shift();
    } else {
      break;
    }
    checkpoint = build(turns);
  }
  if (Buffer.byteLength(checkpoint, "utf8") > MAX_CHECKPOINT_BYTES) {
    const closing = "\n</conversation-checkpoint>";
    const suffix = "\n… [truncated]";
    const budget = Math.max(0, MAX_CHECKPOINT_BYTES - Buffer.byteLength(closing) - Buffer.byteLength(suffix));
    checkpoint = clipBytes(checkpoint, budget) + suffix + closing;
  }
  return { checkpoint, transcriptPath };
}

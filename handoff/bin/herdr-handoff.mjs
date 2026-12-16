#!/usr/bin/env node
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_CHECKPOINT_TURNS = 30;
const DEFAULT_BRIEF_TURNS = 15;
const MAX_BRIEF_BYTES = 18 * 1024;
const MAX_SUMMARY_CHARS_CHECKPOINT = 6000;
const MAX_SUMMARY_CHARS_BRIEF = 3500;
const MAX_TURN_CHARS = 900;

export function redactSecrets(input) {
  if (typeof input !== "string" || !input) return "";
  let s = input;
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED:pem_private_key]");
  s = s.replace(/\bsk-ant-[A-Za-z0-9_-]{10,}/g, "[REDACTED:anthropic_key]");
  s = s.replace(/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, "[REDACTED:openai_key]");
  s = s.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}/g, "[REDACTED:github_token]");
  s = s.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED:github_token]");
  s = s.replace(/\bxox[bpas]-[A-Za-z0-9-]{10,}/g, "[REDACTED:slack_token]");
  s = s.replace(/\bAIza[0-9A-Za-z_-]{20,}/g, "[REDACTED:google_api_key]");
  s = s.replace(/\b[sr]k_live_[0-9A-Za-z]{12,}/g, "[REDACTED:stripe_key]");
  s = s.replace(/\bglpat-[A-Za-z0-9_-]{12,}/g, "[REDACTED:gitlab_token]");
  s = s.replace(/\bnpm_[A-Za-z0-9]{12,}/g, "[REDACTED:npm_token]");
  s = s.replace(/\b(?:AKIA|ASIA|AROA|AIDA)[A-Z0-9]{16}\b/g, "[REDACTED:aws_key]");
  s = s.replace(/(\baws_secret_access_key\s*[:=]\s*['"]?)[A-Za-z0-9/+=]{30,}(['"]?)/gi, "$1[REDACTED:aws_secret]$2");
  s = s.replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[REDACTED:jwt]");
  s = s.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+:[^/\s@]*)@/gi, "$1[REDACTED:url_credentials]@");
  s = s.replace(/(\bBearer\s+)(?!\[REDACTED:)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[REDACTED:bearer_token]");
  s = s.replace(
    /(\bAuthorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token|Digest|ApiKey)\s+)(?!\[REDACTED:)([^\r\n"';}\]]{6,})/gi,
    "$1[REDACTED:auth_header]",
  );
  s = s.replace(
    /(?<![A-Za-z0-9_.-])(["']?[A-Za-z0-9_.-]*(?:authorization|x-api-key|api[_-]?key|secret[_-]?(?:access[_-]?)?key|access[_-]?key|private[_-]?key|client[_-]?secret|password|passwd|secret|token)["']?\s*[:=]\s*["']?)(?!\[REDACTED:)([^\s'"`,;}\]]{8,})(["']?)/gi,
    "$1[REDACTED:secret]$3",
  );
  return s;
}

function getHome() {
  return process.env.HOME || os.homedir();
}

function stripUserRequestWrapper(text) {
  const m = /^\s*<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>\s*$/i.exec(text);
  return m ? m[1] : text;
}

function deriveIdFromPath(filePath) {
  const norm = path.resolve(filePath);
  const base = path.basename(norm, path.extname(norm));
  if (base === "transcript" || base === "transcript_full") {
    const parts = norm.split(path.sep);
    const logsIdx = parts.lastIndexOf(".system_generated");
    if (logsIdx > 0) return parts[logsIdx - 1];
  }
  const codexMatch = /^rollout-\d{4}-\d{2}-\d{2}T[\d-]+-([0-9a-f-]{8,})$/i.exec(base);
  if (codexMatch) return codexMatch[1];
  return base || "session";
}

function isSafeSessionId(id) {
  return typeof id === "string" && id.length > 0 && !id.includes("/") && !id.includes("\\") && !id.includes("..") && !id.includes("\0");
}

function sanitizeSessionId(val) {
  return String(val ?? "").replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^\.+/, "") || "session";
}

function findClaudeSession(id, home) {
  if (!isSafeSessionId(id)) return null;
  const root = path.join(home, ".claude", "projects");
  if (!existsSync(root)) return null;
  const direct = path.join(root, `${id}.jsonl`);
  if (existsSync(direct)) return direct;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(root, entry.name, `${id}.jsonl`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function findAgySession(id, home) {
  if (!isSafeSessionId(id)) return null;
  const base = path.join(home, ".gemini", "antigravity-cli", "brain", id, ".system_generated", "logs");
  const primary = path.join(base, "transcript.jsonl");
  if (existsSync(primary)) return primary;
  const full = path.join(base, "transcript_full.jsonl");
  return existsSync(full) ? full : null;
}

function findCodexSession(id, home) {
  if (!isSafeSessionId(id)) return null;
  const root = path.join(home, ".codex", "sessions");
  if (!existsSync(root)) return null;
  const stack = [{ dir: root, depth: 0 }];
  let partialMatch = null;
  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 4) {
        stack.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        if (entry.name === `${id}.jsonl` || entry.name.endsWith(`-${id}.jsonl`)) return full;
        if (!partialMatch && entry.name.includes(id)) partialMatch = full;
      }
    }
  }
  return partialMatch;
}

export function resolveSessionInput(target, home = getHome()) {
  if (!target) return null;
  if (existsSync(target) && statSync(target).isFile()) {
    return path.resolve(target);
  }
  const found = findClaudeSession(target, home) || findAgySession(target, home) || findCodexSession(target, home);
  if (!found) {
    throw new Error(`Session not found for "${target}" (checked file path, ~/.claude/projects, ~/.gemini/antigravity-cli/brain, ~/.codex/sessions)`);
  }
  return found;
}

function detectProvider(filePath, firstRecord) {
  const norm = filePath.replace(/\\/g, "/");
  if (norm.includes("/.codex/")) return "codex";
  if (norm.includes("/.gemini/antigravity-cli/")) return "agy";
  if (firstRecord) {
    if (firstRecord.type === "session_meta" || firstRecord.type === "response_item" || firstRecord.type === "event_msg" || firstRecord.type === "turn_context") {
      return "codex";
    }
    if (firstRecord.type === "USER_INPUT" || firstRecord.type === "PLANNER_RESPONSE" || firstRecord.type === "SYSTEM_MESSAGE" || firstRecord.type === "GENERIC") {
      return "agy";
    }
  }
  return "claude";
}

function extractClaudeBlocks(content) {
  if (typeof content === "string") return { text: content.trim(), tools: [] };
  if (!Array.isArray(content)) return { text: "", tools: [] };
  const texts = [];
  const tools = [];
  for (const b of content) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
      texts.push(b.text.trim());
    } else if (b.type === "tool_use" && b.name) {
      tools.push(String(b.name));
    }
  }
  return { text: texts.join("\n\n"), tools };
}

function extractCodexResponseText(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b && typeof b === "object" && typeof b.text === "string" && b.text.trim())
    .map((b) => b.text.trim())
    .join("\n\n");
}

function pushTurn(ring, maxTurns, turn) {
  ring.push(turn);
  if (ring.length > maxTurns) ring.shift();
}

function writeMdEntry(stream, role, text, ts, tools) {
  const stamp = ts ? ` (${ts})` : "";
  const safeText = redactSecrets(text);
  if (safeText) {
    stream.write(`### ${role}${stamp}\n\n${safeText}\n\n`);
  } else if (tools && tools.length > 0) {
    stream.write(`### ${role}${stamp} [tools]\n\n- ${tools.join(", ")}\n\n`);
  }
}

export async function parseSessionFile(filePath, opts = {}) {
  const resolvedStateDir = path.resolve(opts.stateDir || path.join(getHome(), ".local", "state", "herdr-handoff"));
  const maxRecentTurns = opts.maxRecentTurns ?? DEFAULT_CHECKPOINT_TURNS;
  mkdirSync(resolvedStateDir, { recursive: true, mode: 0o700 });
  chmodSync(resolvedStateDir, 0o700);

  const assertInStateDir = (p) => {
    if (!path.resolve(p).startsWith(resolvedStateDir + path.sep)) {
      throw new Error(`Refusing transcript path outside stateDir: ${p}`);
    }
  };

  const initialId = sanitizeSessionId(opts.sessionId || deriveIdFromPath(filePath));
  const tmpMdPath = path.join(resolvedStateDir, `.${initialId}.${process.pid}.${Date.now()}.tmp.md`);
  assertInStateDir(tmpMdPath);
  const mdStream = createWriteStream(tmpMdPath, { encoding: "utf8", mode: 0o600 });

  let detectedProvider = opts.provider || null;
  let sessionId = initialId;
  let cwd = opts.cwd || "";
  let branch = "";
  let compactSummary = "";
  let turnCount = 0;
  let lineCount = 0;
  let sawCodexEventMsg = false;
  const recentTurns = [];
  const fallbackCodexTurns = [];
  const mentionedTerminals = new Set();

  const recordTurn = (role, rawText, ts, tools) => {
    const mdRole = role === "user" ? "User" : "Assistant";
    const trimmed = typeof rawText === "string" ? rawText.trim() : "";
    if (!trimmed) {
      if (tools?.length) writeMdEntry(mdStream, mdRole, "", ts, tools);
      return "";
    }
    const clean = redactSecrets(trimmed);
    turnCount++;
    pushTurn(recentTurns, maxRecentTurns, { role, text: clean, ts: ts || "" });
    writeMdEntry(mdStream, mdRole, clean, ts, tools);
    return clean;
  };

  mdStream.write(`# Session Transcript: ${initialId}\n\nSource: \`${filePath}\`\n\n---\n\n`);

  const rl = createInterface({
    input: createReadStream(filePath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  try {
    for await (const rawLine of rl) {
      lineCount++;
      const line = rawLine.trim();
      if (!line) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (!rec || typeof rec !== "object") continue;

      if (!detectedProvider) {
        detectedProvider = detectProvider(filePath, rec);
      }

      if (detectedProvider === "claude") {
        if (typeof rec.sessionId === "string" && rec.sessionId) sessionId = rec.sessionId;
        else if (typeof rec.session_id === "string" && rec.session_id) sessionId = rec.session_id;
        if (typeof rec.cwd === "string" && rec.cwd) cwd = rec.cwd;
        if (typeof rec.gitBranch === "string" && rec.gitBranch) branch = rec.gitBranch;
        if (rec.isSidechain || rec.isMeta) continue;

        if (rec.isCompactSummary) {
          const { text } = extractClaudeBlocks(rec.message?.content);
          if (text) {
            compactSummary = redactSecrets(text);
            mdStream.write(`## Compaction Summary${rec.timestamp ? ` (${rec.timestamp})` : ""}\n\n${compactSummary}\n\n---\n\n`);
          }
          continue;
        }

        if (rec.type === "user" || rec.type === "assistant") {
          const { text, tools } = extractClaudeBlocks(rec.message?.content);
          const clean = recordTurn(rec.type, text, rec.timestamp, tools);
          for (const m of clean.matchAll(/<hc[^>]*>(t[0-9a-z]+)\b/gi)) mentionedTerminals.add(m[1]);
        }
      } else if (detectedProvider === "codex") {
        const p = rec.payload && typeof rec.payload === "object" ? rec.payload : {};
        if (rec.type === "session_meta") {
          if (typeof p.id === "string" && p.id) sessionId = p.id;
          if (typeof p.cwd === "string" && p.cwd) cwd = p.cwd;
          continue;
        }
        if (rec.type === "turn_context" && typeof p.cwd === "string" && p.cwd) {
          cwd = p.cwd;
          continue;
        }
        if (rec.type === "event_msg") {
          const role = p.type === "user_message" ? "user" : p.type === "agent_message" ? "assistant" : null;
          if (role && typeof p.message === "string" && p.message.trim()) {
            sawCodexEventMsg = true;
            recordTurn(role, p.message, rec.timestamp);
          }
          continue;
        }
        if (rec.type === "response_item") {
          if ((p.type === "function_call" || p.type === "custom_tool_call") && p.name) {
            writeMdEntry(mdStream, "Assistant", "", rec.timestamp, [String(p.name)]);
          } else if (p.type === "message" && (p.role === "user" || p.role === "assistant")) {
            const raw = extractCodexResponseText(p.content);
            if (!raw || raw.startsWith("# AGENTS.md instructions") || raw.startsWith("<permissions instructions>") || raw.startsWith("<environment_context>")) {
              continue;
            }
            pushTurn(fallbackCodexTurns, maxRecentTurns, { role: p.role, text: redactSecrets(raw), ts: rec.timestamp || "" });
          }
        }
      } else if (detectedProvider === "agy") {
        if (rec.type === "USER_INPUT" && typeof rec.content === "string" && rec.content.trim()) {
          recordTurn("user", stripUserRequestWrapper(rec.content), rec.created_at);
        } else if (rec.type === "PLANNER_RESPONSE") {
          const tools = Array.isArray(rec.tool_calls) ? rec.tool_calls.map((t) => String(t?.name || "")).filter(Boolean) : [];
          recordTurn("assistant", rec.content, rec.created_at, tools);
        }
      }
    }

    if (detectedProvider === "codex" && !sawCodexEventMsg && fallbackCodexTurns.length > 0) {
      for (const t of fallbackCodexTurns) {
        turnCount++;
        pushTurn(recentTurns, maxRecentTurns, t);
        writeMdEntry(mdStream, t.role === "user" ? "User" : "Assistant", t.text, t.ts);
      }
    }
  } finally {
    await new Promise((resolve) => mdStream.end(resolve));
  }

  const finalId = sanitizeSessionId(sessionId || initialId);
  const transcriptPath = path.join(resolvedStateDir, `${finalId}.md`);
  assertInStateDir(transcriptPath);
  chmodSync(tmpMdPath, 0o600);
  renameSync(tmpMdPath, transcriptPath);

  return {
    id: finalId,
    provider: detectedProvider || "claude",
    sourceFile: filePath,
    transcriptPath,
    cwd,
    branch,
    compactSummary,
    recentTurns,
    turnCount,
    lineCount,
    mentionedTerminals: [...mentionedTerminals],
  };
}

function runCmd(bin, args, timeout = 3000) {
  try {
    return execFileSync(bin, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return "";
  }
}

export function getGitInfo(cwd) {
  const dir = cwd && existsSync(cwd) ? cwd : process.cwd();
  const root = runCmd("git", ["-C", dir, "rev-parse", "--show-toplevel"]);
  if (!root) return { root: "", branch: "", status: "" };
  const branch = runCmd("git", ["-C", root, "branch", "--show-current"]) || runCmd("git", ["-C", root, "rev-parse", "--abbrev-ref", "HEAD"]);
  const status = runCmd("git", ["-C", root, "status", "--short"]);
  return { root, branch, status };
}

function isSameOrChildDir(dir, parent) {
  const normParent = path.resolve(parent);
  const normDir = path.resolve(dir);
  return normDir === normParent || normDir.startsWith(normParent.endsWith(path.sep) ? normParent : normParent + path.sep);
}

export function getHcSubAgents({ parentId, sessionCwd, mentionedTerminals = [], execFile = execFileSync } = {}) {
  let raw = "";
  try {
    raw = execFile("hc", ["ls", "--json"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return [];
  }
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const terminals = Array.isArray(parsed?.terminals) ? parsed.terminals : [];
  const mentioned = new Set(mentionedTerminals);
  const effectiveParent = parentId || terminals.find((t) => t.parent && mentioned.has(t.address))?.parent || "";

  return terminals.filter((t) => {
    if (effectiveParent && (t.parent === effectiveParent || t.address === effectiveParent)) return true;
    if (mentioned.has(t.address)) return true;
    if (!effectiveParent && sessionCwd && typeof t.cwd === "string" && isSameOrChildDir(t.cwd, sessionCwd)) return true;
    return false;
  });
}

function truncateText(text, maxChars, suffix = "\n… [truncated; see full transcript]") {
  if (!text || text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - suffix.length)) + suffix;
}

function truncateBytes(text, maxBytes, suffix = "\n… [truncated]") {
  if (!text || Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const target = Math.max(0, maxBytes - suffixBytes);
  if (target === 0) return Buffer.byteLength(suffix, "utf8") <= maxBytes ? suffix : "";
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= target) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0 && text.charCodeAt(lo - 1) >= 0xd800 && text.charCodeAt(lo - 1) <= 0xdbff) lo--;
  return text.slice(0, lo) + suffix;
}

function escapeAttr(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatTurns(turns, maxTurnChars = MAX_TURN_CHARS) {
  return turns
    .map((t) => `[${t.role}] ${truncateText(t.text, maxTurnChars)}`)
    .join("\n\n");
}

export function formatCheckpoint(session, git, subAgents) {
  const summary = session.compactSummary ? truncateText(session.compactSummary, MAX_SUMMARY_CHARS_CHECKPOINT) : "";
  const turnsText = formatTurns(session.recentTurns);
  const subAgentLines = subAgents
    .map((t) => `${t.address} name=${t.name || "-"} agent=${t.agent || "-"} status=${t.status || t.state} parent=${t.parent || "-"} cwd=${t.cwd || "-"}`)
    .join("\n");

  const parts = [
    `<conversation-checkpoint id="${escapeAttr(session.id)}" provider="${escapeAttr(session.provider)}" cwd="${escapeAttr(session.cwd || git.root || "")}">`,
  ];
  if (summary) {
    parts.push(`<summary>\n${summary}\n</summary>`);
  }
  parts.push(`<recent-turns count="${session.recentTurns.length}">\n${turnsText}\n</recent-turns>`);
  parts.push(`<git branch="${escapeAttr(git.branch || session.branch)}" root="${escapeAttr(git.root)}">\n${git.status || "(clean)"}\n</git>`);
  if (subAgentLines) {
    parts.push(`<sub-agents count="${subAgents.length}">\n${subAgentLines}\n</sub-agents>`);
  } else {
    parts.push(`<sub-agents count="0"></sub-agents>`);
  }
  parts.push(`<full-transcript>${session.transcriptPath}</full-transcript>`);
  parts.push(`</conversation-checkpoint>`);
  return parts.join("\n");
}

export function resolveWorktreeLocation(repoRoot, workerName, herdrAppHome) {
  const repoName = path.basename(repoRoot);
  const appHome = herdrAppHome || process.env.HERDR_APP_HOME || path.join(getHome(), ".config", "herdr-app");
  const settingsPath = path.join(appHome, "settings.json");
  let configuredDir = "";
  if (existsSync(settingsPath)) {
    try {
      const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
      if (typeof settings?.worktrees?.directory === "string" && settings.worktrees.directory.trim()) {
        configuredDir = settings.worktrees.directory.trim();
      }
    } catch {}
  }
  const safeName = (workerName || "partner").replace(/[^a-z0-9_-]/gi, "-");
  const branch = `cowork/${safeName}`;
  if (configuredDir) {
    let expanded = configuredDir;
    if (configuredDir === "~") expanded = getHome();
    else if (configuredDir.startsWith("~/")) expanded = path.join(getHome(), configuredDir.slice(2));
    return {
      worktreePath: path.resolve(expanded, repoName, `cowork-${safeName}`),
      branch,
      source: "settings.json",
    };
  }
  return {
    worktreePath: path.resolve(repoRoot, "..", `${repoName}-cowork-${safeName}`),
    branch,
    source: "sibling",
  };
}

function ownershipContract(mode, { cwd, gitRoot, worktreePath, branch, allowFiles }) {
  const baseGuard = "Do not stop/restart shared servers, simulators, or databases you did not start, and do not spawn subagents.";
  if (mode === "worktree") {
    return `Partner owns isolated git worktree at ${worktreePath} (branch ${branch}). Edit ONLY inside ${worktreePath}; MUST NOT modify Lead's main working tree (${gitRoot || cwd}). Do not merge or push unless asked. ${baseGuard}`;
  }
  if (mode === "split") {
    const list = allowFiles.length > 0 ? allowFiles.join(", ") : "(none specified — confirm allowlist with Lead before editing)";
    return `Disjoint file split inside ${cwd}. Partner MAY ONLY edit: ${list}. MUST NOT edit any file outside this allowlist. ${baseGuard}`;
  }
  return `Partner is READ-ONLY reviewer (may inspect files and run read-only checks/tests; MUST NOT edit files, stage, commit, or push). Lead keeps exclusive write ownership of ${gitRoot || cwd}. ${baseGuard}`;
}

export function buildCoworkBrief({ session, git, mode = "reviewer", goal = "", parentId, worktree, allowFiles = [], maxBytes = MAX_BRIEF_BYTES }) {
  const effectiveParent = parentId || process.env.HC_TERMINAL_ID || "$PARENT_ID";
  const cwd = session?.cwd || git.root || process.cwd();
  const ownershipText = ownershipContract(mode, {
    cwd,
    gitRoot: git.root,
    worktreePath: worktree?.worktreePath || "",
    branch: worktree?.branch || "",
    allowFiles,
  });

  const allTurns = (session?.recentTurns || []).slice(-DEFAULT_BRIEF_TURNS);
  let summary = session?.compactSummary ? truncateText(session.compactSummary, MAX_SUMMARY_CHARS_BRIEF) : "";
  let goalText = truncateText(redactSecrets(goal || "Assist Lead according to the ownership contract."), 4000);
  let gitStatus = truncateText(git.status || "(clean)", 3000);
  let turnSlice = [...allTurns];

  const render = (sum, turns, curGoal, curStatus) => {
    const attrs = [
      `parent="${escapeAttr(effectiveParent)}"`,
      `mode="${escapeAttr(mode)}"`,
      ...(worktree ? [`worktree="${escapeAttr(worktree.worktreePath)}"`, `branch="${escapeAttr(worktree.branch)}"`] : []),
      ...(allowFiles.length ? [`allow="${escapeAttr(allowFiles.join(","))}"`] : []),
    ].join(" ");
    const blocks = [`<cowork-brief ${attrs}>`];
    blocks.push(`<goal>${curGoal}</goal>`);
    blocks.push(`<ownership mode="${escapeAttr(mode)}">${ownershipText}</ownership>`);
    if (sum) blocks.push(`<summary>\n${sum}\n</summary>`);
    if (turns.length) blocks.push(`<recent-turns count="${turns.length}">\n${formatTurns(turns, 650)}\n</recent-turns>`);
    blocks.push(`<git branch="${escapeAttr(git.branch || session?.branch || "")}">\n${curStatus || "(clean)"}\n</git>`);
    if (session?.transcriptPath) blocks.push(`<full-transcript>${session.transcriptPath}</full-transcript>`);
    blocks.push(`<reply-channel>hc send ${effectiveParent} "&lt;result or blocker&gt;"</reply-channel>`);
    blocks.push(`</cowork-brief>`);
    return blocks.join("\n");
  };

  let output = render(summary, turnSlice, goalText, gitStatus);
  while (Buffer.byteLength(output, "utf8") > maxBytes && turnSlice.length > 1) {
    turnSlice.shift();
    output = render(summary, turnSlice, goalText, gitStatus);
  }
  if (Buffer.byteLength(output, "utf8") > maxBytes && summary.length > 1200) {
    summary = truncateText(summary, 1200);
    output = render(summary, turnSlice, goalText, gitStatus);
  }
  if (Buffer.byteLength(output, "utf8") > maxBytes && turnSlice.length > 0) {
    turnSlice = [];
    output = render(summary, turnSlice, goalText, gitStatus);
  }
  if (Buffer.byteLength(output, "utf8") > maxBytes && gitStatus) {
    const excess = Buffer.byteLength(output, "utf8") - maxBytes;
    gitStatus = truncateBytes(gitStatus, Math.max(0, Buffer.byteLength(gitStatus, "utf8") - excess));
    output = render(summary, turnSlice, goalText, gitStatus);
  }
  if (Buffer.byteLength(output, "utf8") > maxBytes && summary) {
    const excess = Buffer.byteLength(output, "utf8") - maxBytes;
    summary = truncateBytes(summary, Math.max(0, Buffer.byteLength(summary, "utf8") - excess));
    output = render(summary, turnSlice, goalText, gitStatus);
  }
  if (Buffer.byteLength(output, "utf8") > maxBytes && goalText) {
    const excess = Buffer.byteLength(output, "utf8") - maxBytes;
    goalText = truncateBytes(goalText, Math.max(0, Buffer.byteLength(goalText, "utf8") - excess));
    output = render(summary, turnSlice, goalText, gitStatus);
  }
  return output;
}

export function normalizeTemplateName(to) {
  if (!to) return "";
  if (to.endsWith("-coworker")) return to;
  if (["codex", "agy", "claude"].includes(to)) return `${to}-coworker`;
  return to;
}

export function spawnCoworker({ template, workerName, cwd, parentId, brief, worktree, mode, dryRun, execFile = execFileSync }) {
  const spawnCwd = mode === "worktree" && worktree ? worktree.worktreePath : cwd;
  const hcArgs = ["run", "--bg", "--json"];
  if (workerName) hcArgs.push("--name", workerName);
  if (parentId) hcArgs.push("--parent", parentId);
  hcArgs.push("--cwd", spawnCwd, template, brief);

  if (dryRun) {
    return { dryRun: true, worktree, cmd: "hc", args: hcArgs };
  }

  if (mode === "worktree" && worktree && !existsSync(worktree.worktreePath)) {
    mkdirSync(path.dirname(worktree.worktreePath), { recursive: true });
    execFile("git", ["-C", cwd, "worktree", "add", "-b", worktree.branch, worktree.worktreePath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  const raw = execFile("hc", hcArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  let result;
  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error(`hc run --bg --json returned non-JSON: ${raw}`);
  }
  const sent = result?.first_message?.sent;
  if (sent !== true) {
    const reason = result?.first_message?.reason || "unknown";
    const addr = result?.address || workerName || template;
    throw new Error(`hc run spawned ${addr} but first_message.sent=${String(sent)} (reason: ${reason}). Inspect with: hc read ${addr}`);
  }
  return { dryRun: false, result, worktree };
}

function parseArgs(argv) {
  const opts = {
    target: "",
    file: "",
    provider: "",
    stateDir: "",
    cwd: process.cwd(),
    dryRun: false,
    json: false,
    brief: false,
    to: "",
    mode: "reviewer",
    goal: "",
    name: "",
    parent: "",
    spawn: false,
    allowFiles: [],
    turns: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--brief") opts.brief = true;
    else if (a === "--spawn") opts.spawn = true;
    else if (a === "--file") opts.file = next();
    else if (a === "--provider") opts.provider = next();
    else if (a === "--state-dir") opts.stateDir = next();
    else if (a === "--cwd") opts.cwd = path.resolve(next());
    else if (a === "--to") opts.to = next();
    else if (a === "--mode") opts.mode = next();
    else if (a === "--goal") opts.goal = next();
    else if (a === "--name") opts.name = next();
    else if (a === "--parent") opts.parent = next();
    else if (a === "--turns") opts.turns = Number.parseInt(next(), 10);
    else if (a === "--files" || a === "--allow") {
      opts.allowFiles.push(...next().split(",").map((s) => s.trim()).filter(Boolean));
    } else if (a.startsWith("-")) {
      throw new Error(`Unknown option: ${a}`);
    } else if (!opts.target) {
      opts.target = a;
    } else {
      throw new Error(`Unexpected argument: ${a}`);
    }
  }
  return opts;
}

function usage() {
  return `Usage:
  herdr-handoff <id|file> [--state-dir DIR] [--cwd DIR] [--provider claude|codex|agy] [--turns N] [--json] [--dry-run]
  herdr-handoff [<id|file>] --brief --to <codex|agy|claude>-coworker [--mode reviewer|worktree|split] [--goal TEXT] [--allow f1,f2] [--name NAME] [--parent HC_ID] [--cwd DIR] [--spawn] [--dry-run] [--json]`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (!["reviewer", "worktree", "split"].includes(opts.mode)) {
    throw new Error(`Invalid --mode "${opts.mode}" (expected reviewer, worktree, or split)`);
  }

  const inputRef = opts.file || opts.target;
  let session = null;
  if (inputRef) {
    const filePath = resolveSessionInput(inputRef);
    const maxRecentTurns = Number.isFinite(opts.turns) && opts.turns > 0
      ? opts.turns
      : opts.brief ? DEFAULT_BRIEF_TURNS : DEFAULT_CHECKPOINT_TURNS;
    session = await parseSessionFile(filePath, {
      stateDir: opts.stateDir || undefined,
      provider: opts.provider || undefined,
      cwd: opts.cwd,
      maxRecentTurns,
    });
  } else if (!opts.brief) {
    throw new Error(`Missing session ID or --file.\n\n${usage()}`);
  }

  const effectiveCwd = opts.cwd !== process.cwd() ? opts.cwd : (session?.cwd && existsSync(session.cwd) ? session.cwd : opts.cwd);
  const git = getGitInfo(effectiveCwd);
  const parentId = opts.parent || process.env.HC_TERMINAL_ID || "";

  if (opts.brief) {
    const template = normalizeTemplateName(opts.to || "codex-coworker");
    const workerName = opts.name || `${template.replace(/-coworker$/, "")}-cowork`;
    const worktree = opts.mode === "worktree" ? resolveWorktreeLocation(git.root || effectiveCwd, workerName) : null;
    const brief = buildCoworkBrief({
      session,
      git,
      mode: opts.mode,
      goal: opts.goal,
      parentId,
      worktree,
      allowFiles: opts.allowFiles,
    });
    let spawnResult = null;
    if (opts.spawn) {
      spawnResult = spawnCoworker({
        template,
        workerName,
        cwd: git.root || effectiveCwd,
        parentId: parentId || undefined,
        brief,
        worktree,
        mode: opts.mode,
        dryRun: opts.dryRun,
      });
    }
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ mode: opts.mode, template, workerName, worktree, brief, spawn: spawnResult, transcriptPath: session?.transcriptPath || null }, null, 2)}\n`);
    } else {
      process.stdout.write(`${brief}\n`);
    }
    return;
  }

  const subAgents = getHcSubAgents({
    parentId,
    sessionCwd: session.cwd || effectiveCwd,
    mentionedTerminals: session.mentionedTerminals,
  });
  const checkpoint = formatCheckpoint(session, git, subAgents);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({
      id: session.id,
      provider: session.provider,
      transcriptPath: session.transcriptPath,
      compactSummary: session.compactSummary,
      turns: session.recentTurns,
      git,
      subAgents,
      checkpoint,
    }, null, 2)}\n`);
  } else {
    process.stdout.write(`${checkpoint}\n`);
  }
}

const isCli = (() => {
  try {
    return process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (isCli) {
  main().catch((err) => {
    process.stderr.write(`herdr-handoff: ${err?.message || err}\n`);
    process.exit(1);
  });
}

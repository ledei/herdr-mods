#!/usr/bin/env node
import { chmodSync, closeSync, createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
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
const MAX_SWARM_JSON_BYTES = 4 * 1024 * 1024;
const MAX_SWARM_BOARD_READ_BYTES = 2 * 1024 * 1024;
const MAX_SWARM_BOARD_POSTS = 200;
const MAX_SWARM_POST_CHARS = 2000;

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
  let swarm = null;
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

    if (!detectedProvider) {
      detectedProvider = detectProvider(filePath, null);
    }
    swarm = detectedProvider === "agy" ? readAgySwarmState(filePath) : null;
    if (swarm) {
      mdStream.write(formatSwarmMarkdown(swarm));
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
    swarm: swarm || null,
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

function firstString(...vals) {
  return vals.find((v) => typeof v === "string" && v.trim().length > 0) ?? "";
}

function redactTaskValue(val, depth = 0) {
  if (typeof val === "string") return redactSecrets(val);
  if (!val || typeof val !== "object" || depth > 6) return val;
  if (Array.isArray(val)) return val.slice(0, 50).map((item) => redactTaskValue(item, depth + 1));
  const out = Object.create(null);
  for (const [k, v] of Object.entries(val)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    const cleanKey = redactSecrets(k);
    if (typeof v === "string") {
      const combined = redactSecrets(`${k}: ${v}`);
      const sepIdx = combined.indexOf(": ");
      out[cleanKey] = sepIdx >= 0 ? redactSecrets(combined.slice(sepIdx + 2)) : redactSecrets(v);
    } else {
      out[cleanKey] = redactTaskValue(v, depth + 1);
    }
  }
  return out;
}

function formatTaskDetail(val) {
  if (typeof val === "string") return redactSecrets(val);
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const primary = val.title || val.line || val.text;
    if (typeof primary === "string" && primary) return redactSecrets(primary);
  }
  return redactSecrets(JSON.stringify(val));
}

function formatTaskEntries(tasks) {
  if (Array.isArray(tasks)) {
    return tasks.map((t) => redactSecrets(typeof t === "string" ? t : `${t?.id || t?.title || "task"}: ${formatTaskDetail(t)}`));
  }
  if (tasks && typeof tasks === "object") {
    return Object.entries(tasks).map(([k, v]) => redactSecrets(`${k}: ${formatTaskDetail(v)}`));
  }
  return [];
}

function resolveContainedSwarmFile(realSwarmDir, fileName, maxBytes = MAX_SWARM_JSON_BYTES) {
  const candidate = path.join(realSwarmDir, fileName);
  try {
    const ls = lstatSync(candidate);
    if (ls.isSymbolicLink()) {
      const real = realpathSync(candidate);
      if (!isSameOrChildDir(real, realSwarmDir) || real === realSwarmDir) return null;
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

function resolveAgySwarmDir(transcriptPath) {
  if (!transcriptPath || typeof transcriptPath !== "string") return null;
  const resolvedTranscript = path.resolve(transcriptPath);
  const logsDir = path.dirname(resolvedTranscript);
  const sysGenDir = path.resolve(logsDir, "..");
  const convDir = path.resolve(sysGenDir, "..");
  if (path.basename(logsDir) !== "logs" || path.basename(sysGenDir) !== ".system_generated") {
    return null;
  }

  const swarmDir = path.resolve(sysGenDir, "swarm");
  if (!isSameOrChildDir(swarmDir, convDir) || swarmDir === convDir || !existsSync(swarmDir)) {
    return null;
  }

  try {
    const realConvDir = realpathSync(convDir);
    const realSwarmDir = realpathSync(swarmDir);
    if (!isSameOrChildDir(realSwarmDir, realConvDir) || realSwarmDir === realConvDir || !statSync(realSwarmDir).isDirectory()) {
      return null;
    }
    return realSwarmDir;
  } catch {
    return null;
  }
}

function readJsonObject(realSwarmDir, fileName) {
  const file = resolveContainedSwarmFile(realSwarmDir, fileName, MAX_SWARM_JSON_BYTES);
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file.path, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function parseSwarmRoster(membersJson) {
  const members = membersJson?.members;
  if (!members || typeof members !== "object" || Array.isArray(members)) return [];
  const roster = [];
  for (const [name, raw] of Object.entries(members)) {
    if (!raw || typeof raw !== "object") continue;
    const phase = redactSecrets(raw.phase);
    roster.push({
      name: redactSecrets(name),
      role: redactSecrets(raw.role),
      phase,
      workspace: redactSecrets(raw.workspace_mode),
      model: redactSecrets(firstString(raw.applied_model, raw.model)),
      killed: Boolean(raw.killed) || phase.toUpperCase() === "KILLED",
    });
  }
  return roster;
}

function parseSwarmTasks(rawTasks) {
  if (Array.isArray(rawTasks)) {
    return rawTasks.slice(0, 50).map((t) => redactTaskValue(t));
  }
  if (rawTasks && typeof rawTasks === "object") {
    return redactTaskValue(rawTasks);
  }
  return {};
}

function parseBoardSeq(rawSeq) {
  if (typeof rawSeq === "number") return rawSeq;
  if (rawSeq === null || rawSeq === undefined || rawSeq === "") return null;
  const num = Number(rawSeq);
  return Number.isFinite(num) ? num : null;
}

function readTailTextBounded(filePath, size, maxBytes) {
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

function readSwarmBoard(realSwarmDir, fileName = "board.jsonl") {
  const file = resolveContainedSwarmFile(realSwarmDir, fileName, Number.MAX_SAFE_INTEGER);
  if (!file || file.size === 0) return [];
  let rawBoard;
  try {
    rawBoard = readTailTextBounded(file.path, file.size, MAX_SWARM_BOARD_READ_BYTES);
  } catch {
    return [];
  }

  const posts = [];
  for (const rawLine of rawBoard.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    const seq = parseBoardSeq(rec.seq);
    const agent = redactSecrets(rec.agent);
    const rawText = typeof rec.text === "string" ? truncateText(rec.text, MAX_SWARM_POST_CHARS, "…") : "";
    const text = redactSecrets(rawText);
    if (seq === null && !agent && !text) continue;
    posts.push({
      seq,
      agent,
      kind: redactSecrets(rec.kind),
      text,
      time: redactSecrets(rec.time),
    });
    if (posts.length > MAX_SWARM_BOARD_POSTS) posts.shift();
  }
  return posts;
}

export function readAgySwarmState(transcriptPath, { maxBoardMessages = 10 } = {}) {
  const realSwarmDir = resolveAgySwarmDir(transcriptPath);
  if (!realSwarmDir) return null;

  const membersJson = readJsonObject(realSwarmDir, "members.json");
  const planJson = readJsonObject(realSwarmDir, "plan.json");
  const roster = parseSwarmRoster(membersJson);
  const title = redactSecrets(firstString(membersJson?.title, planJson?.goal?.title));
  const goalTitle = redactSecrets(planJson?.goal?.title);
  const goalLine = redactSecrets(firstString(planJson?.goal?.line, planJson?.goal));
  const tasks = parseSwarmTasks(planJson?.tasks);
  const boardAll = readSwarmBoard(realSwarmDir, "board.jsonl");

  const totalCount = roster.length;
  const activeCount = roster.filter((m) => !m.killed).length;
  const limit = Number.isFinite(maxBoardMessages) && maxBoardMessages > 0 ? Math.floor(maxBoardMessages) : 0;
  const boardRecent = limit > 0 ? boardAll.slice(-limit) : [];
  const hasTasks = Array.isArray(tasks) ? tasks.length > 0 : Object.keys(tasks).length > 0;

  if (!title && !goalTitle && !goalLine && !hasTasks && roster.length === 0 && boardAll.length === 0) {
    return null;
  }

  return {
    title,
    activeCount,
    totalCount,
    goalTitle,
    goalLine,
    tasks,
    roster,
    boardAll,
    boardRecent,
  };
}

// Spaces and characters that do not show may stand before the name, and the latter also in it: whoever reads it sees the tag all the same.
const HIDDEN = "\\p{C}\\p{Default_Ignorable_Code_Point}";
const OUR_TAGS = ["swarm-state", "swarm", "conversation-checkpoint", "cowork-brief", "summary", "recent-turns", "git", "sub-agents", "full-transcript", "goal", "ownership", "reply-channel"];
const OUR_TAG = new RegExp(`<(?:[\\s${HIDDEN}]*/)?[\\s${HIDDEN}]*(?:${OUR_TAGS.map((name) => [...name].join(`[${HIDDEN}]*`)).join("|")})\\b(?:[^<>]{0,300}>)?`, "giu");

// Text that goes into a message to an agent: one of our tags in it is only text, also one that is not closed.
function neutralizeSwarmTags(text) {
  return String(text ?? "").replace(OUR_TAG, (tag) => tag.replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
}

function formatSwarmGoal(swarm) {
  return [swarm.goalTitle, swarm.goalLine].filter(Boolean).join(" — ");
}

function formatSwarmMember(member, sep) {
  return [member.name, member.role || "-", member.phase || "-", member.workspace || "-", member.model || "-"].join(sep);
}

function formatBoardPostHeader(post) {
  return `[#${post.seq ?? "?"} ${post.agent || "-"}${post.kind ? ` ${post.kind}` : ""}]`;
}

function formatSwarmMarkdown(swarm) {
  const lines = ["## Swarm State & Board", ""];
  if (swarm.title) lines.push(`- **Title:** ${swarm.title}`);
  if (swarm.totalCount > 0) lines.push(`- **Members:** ${swarm.activeCount}/${swarm.totalCount} active`);
  const goal = formatSwarmGoal(swarm);
  if (goal) lines.push(`- **Goal:** ${goal}`);

  const taskLines = formatTaskEntries(swarm.tasks);
  if (taskLines.length > 0) {
    lines.push("", "### Tasks", "");
    for (const line of taskLines) lines.push(`- ${line}`);
  }

  if (swarm.roster.length > 0) {
    lines.push("", "### Roster", "");
    for (const m of swarm.roster) {
      lines.push(`- ${formatSwarmMember(m, " | ")}`);
    }
  }

  if (swarm.boardAll.length > 0) {
    lines.push("", "### Board", "");
    for (const post of swarm.boardAll) {
      const stamp = post.time ? ` (${post.time})` : "";
      lines.push(`- ${formatBoardPostHeader(post)}${stamp} ${post.text}`);
    }
  }

  lines.push("", "");
  return lines.join("\n");
}

function formatSwarmXml(swarm, { boardPosts = swarm.boardRecent, maxPostChars = 0, includeDetails = true, maxBodyBytes = null } = {}) {
  const bodyLines = [];
  const goal = formatSwarmGoal(swarm);
  if (goal) bodyLines.push(`goal: ${neutralizeSwarmTags(goal)}`);

  if (includeDetails) {
    const taskLines = formatTaskEntries(swarm.tasks);
    if (taskLines.length > 0) {
      bodyLines.push("tasks:");
      for (const line of taskLines) bodyLines.push(`- ${neutralizeSwarmTags(line)}`);
    }
    if (swarm.roster.length > 0) {
      bodyLines.push("roster:");
      for (const m of swarm.roster) {
        bodyLines.push(`- ${neutralizeSwarmTags(formatSwarmMember(m, " "))}`);
      }
    }
  }

  if (boardPosts.length > 0) {
    bodyLines.push(`board (${boardPosts.length}/${swarm.boardAll.length}):`);
    for (const post of boardPosts) {
      const text = maxPostChars > 0 ? truncateText(post.text, maxPostChars) : post.text;
      bodyLines.push(neutralizeSwarmTags(`${formatBoardPostHeader(post)} ${text}`.trim()));
    }
  }

  let body = bodyLines.join("\n");
  if (typeof maxBodyBytes === "number" && Buffer.byteLength(body, "utf8") > maxBodyBytes) {
    body = maxBodyBytes > 0 ? truncateBytes(body, maxBodyBytes) : "";
  }

  const attrTitle = escapeAttr(truncateText(swarm.title, 240));
  return `<swarm-state title="${attrTitle}" active="${escapeAttr(swarm.activeCount)}" total="${escapeAttr(swarm.totalCount)}">${body ? `\n${body}\n` : ""}</swarm-state>`;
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
    .map((t) => `[${t.role}] ${neutralizeSwarmTags(truncateText(t.text, maxTurnChars))}`)
    .join("\n\n");
}

export function formatCheckpoint(session, git, subAgents) {
  const summary = neutralizeSwarmTags(truncateText(session.compactSummary, MAX_SUMMARY_CHARS_CHECKPOINT));
  const turnsText = formatTurns(session.recentTurns);
  const subAgentLines = neutralizeSwarmTags(subAgents
    .map((t) => `${t.address} name=${t.name || "-"} agent=${t.agent || "-"} status=${t.status || t.state} parent=${t.parent || "-"} cwd=${t.cwd || "-"}`)
    .join("\n"));

  const parts = [
    `<conversation-checkpoint id="${escapeAttr(session.id)}" provider="${escapeAttr(session.provider)}" cwd="${escapeAttr(session.cwd || git.root || "")}">`,
  ];
  if (summary) {
    parts.push(`<summary>\n${summary}\n</summary>`);
  }
  parts.push(`<recent-turns count="${session.recentTurns.length}">\n${turnsText}\n</recent-turns>`);
  parts.push(`<git branch="${escapeAttr(git.branch || session.branch)}" root="${escapeAttr(git.root)}">\n${neutralizeSwarmTags(git.status) || "(clean)"}\n</git>`);
  if (subAgentLines) {
    parts.push(`<sub-agents count="${subAgents.length}">\n${subAgentLines}\n</sub-agents>`);
  } else {
    parts.push(`<sub-agents count="0"></sub-agents>`);
  }
  if (session.swarm) {
    parts.push(formatSwarmXml(session.swarm));
  }
  parts.push(`<full-transcript>${neutralizeSwarmTags(session.transcriptPath)}</full-transcript>`);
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
  const ownershipText = neutralizeSwarmTags(ownershipContract(mode, {
    cwd,
    gitRoot: git.root,
    worktreePath: worktree?.worktreePath || "",
    branch: worktree?.branch || "",
    allowFiles,
  }));

  const allTurns = (session?.recentTurns || []).slice(-DEFAULT_BRIEF_TURNS);
  let summary = neutralizeSwarmTags(truncateText(session?.compactSummary, MAX_SUMMARY_CHARS_BRIEF));
  let goalText = neutralizeSwarmTags(truncateText(redactSecrets(goal || "Assist Lead according to the ownership contract."), 4000));
  let gitStatus = neutralizeSwarmTags(truncateText(git.status || "(clean)", 3000));
  let turnSlice = [...allTurns];
  const swarm = session?.swarm || null;
  let swarmBoardSlice = [...(swarm?.boardRecent || [])];
  let swarmDetails = true;
  let includeSwarm = Boolean(swarm);
  let swarmBodyMaxBytes = null;

  const render = () => {
    const attrs = [
      `parent="${escapeAttr(effectiveParent)}"`,
      `mode="${escapeAttr(mode)}"`,
      ...(worktree ? [`worktree="${escapeAttr(worktree.worktreePath)}"`, `branch="${escapeAttr(worktree.branch)}"`] : []),
      ...(allowFiles.length ? [`allow="${escapeAttr(allowFiles.join(","))}"`] : []),
    ].join(" ");
    const blocks = [`<cowork-brief ${attrs}>`];
    blocks.push(`<goal>${goalText}</goal>`);
    blocks.push(`<ownership mode="${escapeAttr(mode)}">${ownershipText}</ownership>`);
    if (summary) blocks.push(`<summary>\n${summary}\n</summary>`);
    if (turnSlice.length) blocks.push(`<recent-turns count="${turnSlice.length}">\n${formatTurns(turnSlice, 650)}\n</recent-turns>`);
    blocks.push(`<git branch="${escapeAttr(git.branch || session?.branch || "")}">\n${gitStatus || "(clean)"}\n</git>`);
    if (includeSwarm && swarm) {
      blocks.push(
        formatSwarmXml(swarm, {
          boardPosts: swarmBoardSlice,
          maxPostChars: 650,
          includeDetails: swarmDetails,
          maxBodyBytes: swarmBodyMaxBytes,
        }),
      );
    }
    if (session?.transcriptPath) blocks.push(`<full-transcript>${neutralizeSwarmTags(session.transcriptPath)}</full-transcript>`);
    blocks.push(`<reply-channel>hc send ${neutralizeSwarmTags(effectiveParent)} "&lt;result or blocker&gt;"</reply-channel>`);
    blocks.push(`</cowork-brief>`);
    return blocks.join("\n");
  };

  const byteLen = (s) => Buffer.byteLength(s, "utf8");
  const overBudget = () => byteLen(output) > maxBytes;
  const trimToBudget = (val) => truncateBytes(val, Math.max(0, byteLen(val) - (byteLen(output) - maxBytes)));

  let output = render();
  while (overBudget() && swarmBoardSlice.length > 2) {
    swarmBoardSlice.shift();
    output = render();
  }
  while (overBudget() && turnSlice.length > 1) {
    turnSlice.shift();
    output = render();
  }
  while (overBudget() && swarmBoardSlice.length > 0) {
    swarmBoardSlice.shift();
    output = render();
  }
  if (!overBudget()) return output;

  if (summary.length > 1200) {
    summary = truncateText(summary, 1200);
    output = render();
  }
  if (overBudget() && turnSlice.length > 0) {
    turnSlice = [];
    output = render();
  }
  if (overBudget() && swarm && swarmDetails) {
    swarmDetails = false;
    output = render();
  }
  if (overBudget() && gitStatus) {
    gitStatus = trimToBudget(gitStatus);
    output = render();
  }
  if (overBudget() && summary) {
    summary = trimToBudget(summary);
    output = render();
  }
  if (overBudget() && goalText) {
    goalText = trimToBudget(goalText);
    output = render();
  }
  if (overBudget() && includeSwarm && swarm) {
    const swarmBlock = formatSwarmXml(swarm, { boardPosts: swarmBoardSlice, maxPostChars: 650, includeDetails: swarmDetails });
    const excess = byteLen(output) - maxBytes;
    const tagOverhead = byteLen(formatSwarmXml(swarm, { boardPosts: [], includeDetails: false, maxBodyBytes: 0 }));
    swarmBodyMaxBytes = Math.max(0, byteLen(swarmBlock) - tagOverhead - 2 - excess);
    output = render();
    if (overBudget()) {
      swarmBodyMaxBytes = 0;
      output = render();
    }
    if (overBudget()) {
      includeSwarm = false;
      output = render();
    }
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

  let effectiveCwd = opts.cwd !== process.cwd() ? opts.cwd : (session?.cwd && existsSync(session.cwd) ? session.cwd : opts.cwd);
  let git = getGitInfo(effectiveCwd);
  if (!git.root && session?.cwd && existsSync(session.cwd) && path.resolve(session.cwd) !== path.resolve(effectiveCwd)) {
    const sessionGit = getGitInfo(session.cwd);
    if (sessionGit.root) {
      git = sessionGit;
      effectiveCwd = session.cwd;
    }
  }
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
      cwd: git.root || session.cwd || effectiveCwd,
      transcriptPath: session.transcriptPath,
      compactSummary: session.compactSummary,
      turns: session.recentTurns,
      git,
      subAgents,
      swarm: session.swarm ?? null,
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

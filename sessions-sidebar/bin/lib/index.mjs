import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { atomicWriteJson, defaultAppHome, defaultHomeDir } from "./store.mjs";

const require = createRequire(import.meta.url);
let DatabaseSync = null;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch {}

const HEAD_BYTES = 32 * 1024;
const MAX_HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 8 * 1024;
// Claude writes a chat's name again and again, but a long turn can follow it: seen up to 34 KB from the end.
const CLAUDE_TAIL_BYTES = 64 * 1024;
const MAX_TITLE_CHARS = 120;
const DEFAULT_LIMIT = 120;
const CACHE_VERSION = 4;
const MAX_SWARM_MEMBERS_BYTES = 64 * 1024;
const MAX_CHAT_REG_BYTES = 32 * 1024;
const AGY_SETUP_CMD_RE = /^\/(?:thinking|model|effort)\b/i;
const AGY_SETUP_SUMMARY_RE = /^(?:(?:High|Medium|Low)\s+Thinking\b|Thinking\s+(?:Mode|Level|Setting)\b)/i;
const SUBSESSION_PROMPT_RE = /^(?:<swarm\b|This is a side chat \(\/btw\)|Answer the user's brief \/btw|\/swarm\s+(?:Read|Execute)\b|Background \(from the session that started this one\):|Read [^\n]*\/brief-(?:Mapper|Reviewer|Fixer|Prover|Judge)-\d+\.md\b|You are (?:(?:the )?(?:cold )?(?:Final )?(?:Mapper|Reviewer|Fixer|Prover|Judge)\b|(?:research|worker|subagent|reviewer|fixer|prover|judge|mapper|lane) session\b|a UI-comparison reviewer\b)|Reply with just the single word:)/i;
const SUBSESSION_CWD_RE = /(?:[\/\\]herdr-swarm[\/\\]|(?:^|[\/\\])[^\/\\]+-worktrees[\/\\])/i;
const TEMP_EVAL_CWD_RE = /^(?:\/private)?\/(?:var\/folders|tmp)(?:\/|$)/i;

export function cachePath(appHome = defaultAppHome()) {
  return path.join(appHome, "data", "sessions-sidebar", "index-cache.json");
}

function readBytes(fd, offset, length) {
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buf, total, length - total, offset + total);
    if (n <= 0) break;
    total += n;
  }
  return total === length ? buf : buf.subarray(0, total);
}

function readHeadAndTail(filePath, size, onHead = null, tailBytes = TAIL_BYTES) {
  if (!size || size <= 0) {
    if (typeof onHead === "function") onHead([]);
    return { headLines: [], tailLines: [] };
  }
  const fd = fs.openSync(filePath, "r");
  try {
    if (size <= HEAD_BYTES + tailBytes) {
      const full = readBytes(fd, 0, size).toString("utf8");
      const headLines = full.split(/\r?\n/);
      if (typeof onHead === "function") onHead(headLines);
      return { headLines, tailLines: [] };
    }
    let headLen = Math.min(size, HEAD_BYTES);
    const chunks = [readBytes(fd, 0, headLen)];
    let headRaw = chunks[0].toString("utf8");
    let headLines = headRaw.split(/\r?\n/);
    if (headLen < size && !headRaw.endsWith("\n")) headLines.pop();

    let needMore = typeof onHead === "function" ? Boolean(onHead(headLines)) : false;
    while (headLen < size && headLen < MAX_HEAD_BYTES && (headLines.length === 0 || needMore)) {
      const nextLen = Math.min(size, MAX_HEAD_BYTES, headLen * 2);
      chunks.push(readBytes(fd, headLen, nextLen - headLen));
      headLen = nextLen;
      headRaw = Buffer.concat(chunks).toString("utf8");
      headLines = headRaw.split(/\r?\n/);
      if (headLen < size && !headRaw.endsWith("\n")) headLines.pop();
      needMore = typeof onHead === "function" ? Boolean(onHead(headLines)) : false;
    }

    if (headLen >= size) {
      return { headLines, tailLines: [] };
    }

    const tailRaw = readBytes(fd, size - tailBytes, tailBytes).toString("utf8");
    const firstNl = tailRaw.indexOf("\n");
    const tailText = firstNl >= 0 ? tailRaw.slice(firstNl + 1) : "";
    const tailLines = tailText ? tailText.split(/\r?\n/) : [];
    return { headLines, tailLines };
  } finally {
    fs.closeSync(fd);
  }
}

function parseJsonLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed[0] !== "{") return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function cleanTitle(raw) {
  if (typeof raw !== "string") return "";
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  if (collapsed.length <= MAX_TITLE_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
}

function stripAgyTags(text) {
  if (typeof text !== "string") return "";
  let s = text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, " ")
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, " ")
    .replace(/<user_information>[\s\S]*?<\/user_information>/gi, " ")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, " ");
  const userReq = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(s);
  if (userReq) {
    s = userReq[1];
  } else {
    s = s.replace(/<\/?USER_REQUEST>/gi, " ");
  }
  return cleanTitle(s);
}

function extractAgyCwdFromText(text) {
  if (typeof text !== "string" || !text) return null;
  const activeWs = /Active Workspaces:\s*\r?\n\s*-\s*([^\r\n]+)/i.exec(text);
  if (activeWs?.[1]) {
    const candidate = activeWs[1].trim().replace(/^["'`]|["'`]$/g, "");
    if (candidate.startsWith("/") || /^[A-Za-z]:[\\/]/.test(candidate)) return candidate;
  }
  const cmdCwd = /Command Working Directory:\s*([^\r\n]+)/i.exec(text);
  if (cmdCwd?.[1]) {
    const candidate = cmdCwd[1].trim().replace(/^["'`]|["'`]$/g, "");
    if (candidate.startsWith("/") || /^[A-Za-z]:[\\/]/.test(candidate)) return candidate;
  }
  return null;
}

function countSwarmBranches(swarmDir) {
  if (!swarmDir) return undefined;
  const membersFile = path.join(swarmDir, "members.json");
  try {
    const st = fs.lstatSync(membersFile);
    if (!st.isSymbolicLink() && st.isFile() && st.size <= MAX_SWARM_MEMBERS_BYTES) {
      const parsed = JSON.parse(fs.readFileSync(membersFile, "utf8"));
      if (parsed?.members && typeof parsed.members === "object" && !Array.isArray(parsed.members)) {
        return Object.keys(parsed.members).length;
      }
    }
  } catch {}
  try {
    const entries = fs.readdirSync(swarmDir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).length;
  } catch {
    return 0;
  }
}

function parseAgy(candidate) {
  let title = "";
  let fallbackTitle = "";
  let cwd = null;

  const { tailLines } = readHeadAndTail(candidate.filePath, candidate.size, (headLines) => {
    title = "";
    fallbackTitle = "";
    cwd = null;
    for (const line of headLines) {
      const rec = parseJsonLine(line);
      if (!rec) continue;
      if (!cwd) {
        const directCwd = rec.cwd || rec.workspace || rec.workspacePath || rec.workspace_path || rec.metadata?.cwd;
        if (typeof directCwd === "string" && directCwd.trim()) {
          cwd = directCwd.trim();
        } else if (typeof rec.content === "string") {
          cwd = extractAgyCwdFromText(rec.content);
        }
      }
      if (!title && rec.type === "USER_INPUT" && typeof rec.content === "string") {
        const cleaned = stripAgyTags(rec.content);
        if (cleaned) {
          if (AGY_SETUP_CMD_RE.test(cleaned)) {
            if (!fallbackTitle) fallbackTitle = cleaned;
          } else {
            title = cleaned;
          }
        }
      }
      if (title && cwd) break;
    }
    return !title;
  });

  if (!cwd && tailLines.length > 0) {
    for (const line of tailLines) {
      const rec = parseJsonLine(line);
      if (!rec) continue;
      if (typeof rec.cwd === "string" && rec.cwd.trim()) {
        cwd = rec.cwd.trim();
        break;
      }
    }
  }

  const finalTitle = title || fallbackTitle;
  if (!finalTitle) return null;

  const branchCount = countSwarmBranches(candidate.swarmDir);
  return {
    provider: "agy",
    sessionId: candidate.sessionId,
    title: finalTitle,
    cwd,
    resumeTarget: candidate.dbPath || candidate.sessionId,
    ...(branchCount !== undefined ? { branchCount } : {}),
  };
}

function extractClaudePromptText(rec) {
  if (rec.type !== "user" || rec.isSidechain || rec.isMeta || rec.isCompactSummary) return "";
  const content = rec.message?.content;
  let text = "";
  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    if (content.some((b) => b?.type === "tool_result")) return "";
    text = content
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join(" ");
  } else {
    return "";
  }
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (/^<local-command-(stdout|stderr|caveat)>/.test(trimmed)) return "";
  if (/^\[Request interrupted by user/.test(trimmed)) return "";
  const cmd = /^<command-name>\/?([^<]*)<\/command-name>/.exec(trimmed);
  if (cmd) {
    const name = cmd[1].trim();
    if (name === "clear") return "";
    const argsMatch = /<command-args>([\s\S]*?)<\/command-args>/.exec(trimmed.slice(cmd[0].length));
    const args = argsMatch?.[1]?.trim() || "";
    return cleanTitle(`/${name}${args ? ` ${args}` : ""}`);
  }
  return cleanTitle(trimmed);
}

function parseClaude(candidate) {
  let cwd = null;
  let customTitle = "";
  let aiTitle = "";
  let summary = "";
  let firstUser = "";
  let isSidechain = false;
  let hasTeam = false;

  const inspect = (lines, captureFirstUser) => {
    for (const line of lines) {
      const rec = parseJsonLine(line);
      if (!rec) continue;
      if (rec.isSidechain === true) isSidechain = true;
      if (typeof rec.teamName === "string" && rec.teamName.trim()) hasTeam = true;
      if (!cwd && typeof rec.cwd === "string" && rec.cwd.trim()) cwd = rec.cwd.trim();
      if (rec.type === "custom-title" && typeof rec.customTitle === "string" && rec.customTitle.trim()) {
        customTitle = cleanTitle(rec.customTitle);
      }
      if (rec.type === "ai-title" && typeof rec.aiTitle === "string" && rec.aiTitle.trim()) {
        aiTitle = cleanTitle(rec.aiTitle);
      }
      if (rec.type === "summary" && typeof rec.summary === "string" && rec.summary.trim()) {
        summary = cleanTitle(rec.summary);
      }
      if (captureFirstUser && !firstUser) {
        const prompt = extractClaudePromptText(rec);
        if (prompt) firstUser = prompt;
      }
    }
  };

  const { tailLines } = readHeadAndTail(candidate.filePath, candidate.size, (headLines) => {
    cwd = null;
    customTitle = "";
    aiTitle = "";
    summary = "";
    firstUser = "";
    isSidechain = false;
    hasTeam = false;
    inspect(headLines, true);
    return !(customTitle || firstUser || summary);
  }, CLAUDE_TAIL_BYTES);
  if (tailLines.length > 0) inspect(tailLines, false);

  // The same order as the Claude app: the person's own name, Claude's name, then the first message.
  const name = customTitle || aiTitle;
  const title = name || firstUser || summary;
  const isScratchTmp = candidate.isTmpProject || (cwd !== null && (cwd === "/private/tmp" || cwd.startsWith("/private/tmp/")));
  if (isScratchTmp && !title) return null;

  return {
    provider: "claude",
    sessionId: candidate.sessionId,
    title,
    ...(name ? { named: true } : {}),
    ...(firstUser && firstUser !== title ? { firstUser } : {}),
    ...(isSidechain ? { isSidechain: true } : {}),
    ...(hasTeam ? { hasTeam: true } : {}),
    cwd,
    resumeTarget: candidate.filePath,
  };
}

function extractTextContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((b) => b && typeof b === "object" && typeof b.text === "string")
      .map((b) => b.text)
      .join(" ");
  }
  return "";
}

function deriveCodexId(filePath) {
  const base = path.basename(filePath, ".jsonl");
  const m = /^rollout-\d{4}-\d{2}-\d{2}T[\d-]+-([0-9a-f-]{8,})$/i.exec(base);
  return m ? m[1] : base;
}

function parseCodex(candidate) {
  let sessionId = deriveCodexId(candidate.filePath);
  let cwd = null;
  let title = "";
  let fallbackTitle = "";

  readHeadAndTail(candidate.filePath, candidate.size, (headLines) => {
    sessionId = deriveCodexId(candidate.filePath);
    cwd = null;
    title = "";
    fallbackTitle = "";

    for (const line of headLines) {
      const rec = parseJsonLine(line);
      if (!rec) continue;
      const p = rec.payload && typeof rec.payload === "object" ? rec.payload : {};
      if (rec.type === "session_meta") {
        if (typeof p.id === "string" && p.id.trim()) sessionId = p.id.trim();
        if (!cwd && typeof p.cwd === "string" && p.cwd.trim()) cwd = p.cwd.trim();
        continue;
      }
      if (rec.type === "turn_context") {
        if (!cwd && typeof p.cwd === "string" && p.cwd.trim()) cwd = p.cwd.trim();
        continue;
      }
      if (!title && rec.type === "event_msg") {
        if (p.type === "user_message" && typeof p.message === "string") {
          title = cleanTitle(p.message);
        } else if (p.type === "item_completed" && p.item?.type === "UserMessage") {
          title = cleanTitle(extractTextContent(p.item.content));
        }
        continue;
      }
      if (!fallbackTitle && rec.type === "response_item" && p.type === "message" && p.role === "user") {
        const raw = extractTextContent(p.content).trim();
        if (
          raw &&
          !raw.startsWith("# AGENTS.md instructions") &&
          !raw.startsWith("<permissions instructions>") &&
          !raw.startsWith("<environment_context>") &&
          !raw.startsWith("<user_instructions>")
        ) {
          fallbackTitle = cleanTitle(raw);
        }
      }
    }
    return !(title || fallbackTitle);
  });

  return {
    provider: "codex",
    sessionId,
    title: title || fallbackTitle,
    cwd,
    resumeTarget: candidate.filePath,
  };
}

function parsePi(candidate) {
  let sessionId = path.basename(candidate.filePath, ".jsonl");
  let cwd = null;
  let sessionName = "";
  let firstUser = "";

  const inspect = (lines, captureFirstUser) => {
    for (const line of lines) {
      const rec = parseJsonLine(line);
      if (!rec) continue;
      if (rec.type === "session") {
        if (typeof rec.id === "string" && rec.id.trim()) sessionId = rec.id.trim();
        if (!cwd && typeof rec.cwd === "string" && rec.cwd.trim()) cwd = rec.cwd.trim();
      } else if (rec.type === "session_info" && typeof rec.name === "string" && rec.name.trim()) {
        sessionName = cleanTitle(rec.name);
      } else if (captureFirstUser && !firstUser && rec.type === "message" && rec.message?.role === "user") {
        const text = cleanTitle(extractTextContent(rec.message.content));
        if (text) firstUser = text;
      }
    }
  };

  const { tailLines } = readHeadAndTail(candidate.filePath, candidate.size, (headLines) => {
    sessionId = path.basename(candidate.filePath, ".jsonl");
    cwd = null;
    sessionName = "";
    firstUser = "";
    inspect(headLines, true);
    return !(sessionName || firstUser);
  });
  if (tailLines.length > 0) inspect(tailLines, false);

  return {
    provider: "pi",
    sessionId,
    title: sessionName || firstUser,
    cwd,
    resumeTarget: candidate.filePath,
  };
}

function walkJsonlFiles(rootDir, maxDepth) {
  const results = [];
  if (!fs.existsSync(rootDir)) return results;
  const stack = [{ dir: rootDir, depth: 0 }];
  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) stack.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        results.push(full);
      }
    }
  }
  return results;
}

function scanAgyCandidates(homeDir) {
  const brainRoot = path.join(homeDir, ".gemini", "antigravity-cli", "brain");
  const convRoot = path.join(homeDir, ".gemini", "antigravity-cli", "conversations");
  if (!fs.existsSync(brainRoot)) return [];

  let entries;
  try {
    entries = fs.readdirSync(brainRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const uuid = entry.name;
    const logsDir = path.join(brainRoot, uuid, ".system_generated", "logs");
    let filePath = path.join(logsDir, "transcript.jsonl");
    let st;
    try {
      st = fs.lstatSync(filePath);
    } catch {
      filePath = path.join(logsDir, "transcript_full.jsonl");
      try {
        st = fs.lstatSync(filePath);
      } catch {
        continue;
      }
    }
    if (st.isSymbolicLink() || !st.isFile()) continue;

    let dbPath = null;
    let dbMtimeMs = 0;
    const candidateDb = path.join(convRoot, `${uuid}.db`);
    try {
      const dbStat = fs.lstatSync(candidateDb);
      if (!dbStat.isSymbolicLink() && dbStat.isFile()) {
        dbPath = candidateDb;
        dbMtimeMs = dbStat.mtimeMs;
      }
    } catch {}

    let swarmDir = null;
    let swarmMtimeMs = 0;
    const candidateSwarm = path.join(brainRoot, uuid, ".system_generated", "swarm");
    try {
      const swStat = fs.lstatSync(candidateSwarm);
      if (!swStat.isSymbolicLink() && swStat.isDirectory()) {
        swarmDir = candidateSwarm;
        swarmMtimeMs = swStat.mtimeMs;
        try {
          const mStat = fs.lstatSync(path.join(candidateSwarm, "members.json"));
          if (!mStat.isSymbolicLink() && mStat.isFile()) {
            swarmMtimeMs = Math.max(swarmMtimeMs, mStat.mtimeMs);
          }
        } catch {}
      }
    } catch {}

    out.push({
      provider: "agy",
      sessionId: uuid,
      filePath,
      mtimeMs: st.mtimeMs,
      size: st.size,
      modifiedAt: Math.max(st.mtimeMs, dbMtimeMs),
      dbPath,
      swarmDir,
      swarmMtimeMs,
    });
  }
  return out;
}

function scanClaudeCandidates(homeDir) {
  const root = path.join(homeDir, ".claude", "projects");
  if (!fs.existsSync(root)) return [];

  let dirs;
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const out = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const isTmpProject = d.name.startsWith("-private-tmp") || d.name === "-tmp" || d.name.startsWith("-tmp-");
    const projectPath = path.join(root, d.name);
    let files;
    try {
      files = fs.readdirSync(projectPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith(".jsonl") || f.name.startsWith("agent-")) continue;
      const filePath = path.join(projectPath, f.name);
      try {
        const st = fs.lstatSync(filePath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        out.push({
          provider: "claude",
          sessionId: f.name.slice(0, -".jsonl".length),
          filePath,
          mtimeMs: st.mtimeMs,
          size: st.size,
          modifiedAt: st.mtimeMs,
          isTmpProject,
        });
      } catch {}
    }
  }
  return out;
}

function scanCodexCandidates(homeDir) {
  const root = path.join(homeDir, ".codex", "sessions");
  const out = [];
  for (const filePath of walkJsonlFiles(root, 4)) {
    try {
      const st = fs.lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      out.push({
        provider: "codex",
        filePath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        modifiedAt: st.mtimeMs,
      });
    } catch {}
  }
  return out;
}

function scanPiCandidates(homeDir) {
  const root = path.join(homeDir, ".pi", "agent", "sessions");
  const out = [];
  for (const filePath of walkJsonlFiles(root, 4)) {
    try {
      const st = fs.lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      out.push({
        provider: "pi",
        filePath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        modifiedAt: st.mtimeMs,
      });
    } catch {}
  }
  return out;
}

function loadCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.version === CACHE_VERSION &&
      parsed.entries &&
      typeof parsed.entries === "object" &&
      !Array.isArray(parsed.entries)
    ) {
      const entries = Object.create(null);
      for (const k of Object.keys(parsed.entries)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
        entries[k] = parsed.entries[k];
      }
      return { existed: true, entries };
    }
  } catch {}
  return { existed: false, entries: Object.create(null) };
}

function cacheMatches(cached, candidate) {
  if (!cached || typeof cached !== "object") return false;
  if (cached.mtimeMs !== candidate.mtimeMs || cached.size !== candidate.size) return false;
  if (candidate.provider === "agy") {
    if ((cached.dbPath || null) !== (candidate.dbPath || null)) return false;
    if ((cached.swarmMtimeMs || 0) !== (candidate.swarmMtimeMs || 0)) return false;
  }
  if (!cached.skipped) {
    const d = cached.data;
    if (!d || typeof d !== "object" || typeof d.provider !== "string" || typeof d.sessionId !== "string") {
      return false;
    }
  }
  return true;
}

function parseCandidate(candidate) {
  switch (candidate.provider) {
    case "agy":
      return parseAgy(candidate);
    case "claude":
      return parseClaude(candidate);
    case "codex":
      return parseCodex(candidate);
    case "pi":
      return parsePi(candidate);
    default:
      return null;
  }
}

function computeFolderName(cwd, normalizedDefaultFolder, normalizedHomeDir = "") {
  if (!cwd) return "";
  const resolved = path.resolve(cwd);
  if (normalizedDefaultFolder && resolved === normalizedDefaultFolder) return "";
  if (normalizedHomeDir && resolved === normalizedHomeDir) return "";
  return path.basename(resolved) || "";
}

function matchesQuery(session, needle, customTitles) {
  if (!needle) return true;
  const customTitle = customTitles && Object.hasOwn(customTitles, session.key) ? customTitles[session.key] : "";
  const haystack = [
    session.title,
    customTitle,
    session.folderName,
    session.cwd,
    session.provider,
    session.sessionId,
    session.key,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

function collectAgyChildIds(homeDir) {
  const childIds = new Set();
  const brainDir = path.join(homeDir, ".gemini", "antigravity-cli", "brain");
  let entries;
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return childIds;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const parentId = entry.name;
    const sysDir = path.join(brainDir, parentId, ".system_generated");
    const subDir = path.join(sysDir, "subagents");
    try {
      const subSt = fs.lstatSync(subDir);
      if (!subSt.isSymbolicLink() && subSt.isDirectory()) {
        for (const f of fs.readdirSync(subDir)) {
          if (!f.endsWith(".json")) continue;
          const id = f.slice(0, -5);
          if (id && id !== parentId) childIds.add(id);
        }
      }
    } catch {}
    const membersFile = path.join(sysDir, "swarm", "members.json");
    try {
      const st = fs.lstatSync(membersFile);
      if (!st.isSymbolicLink() && st.isFile() && st.size <= MAX_SWARM_MEMBERS_BYTES) {
        const parsed = JSON.parse(fs.readFileSync(membersFile, "utf8"));
        if (parsed?.members && typeof parsed.members === "object" && !Array.isArray(parsed.members)) {
          for (const [name, member] of Object.entries(parsed.members)) {
            const cid = typeof member?.conversation_id === "string" ? member.conversation_id.trim() : "";
            if (!cid || cid === parentId) continue;
            if (name === "coordinator" || member?.role === "coordinator") continue;
            childIds.add(cid);
          }
        }
      }
    } catch {}
  }
  return childIds;
}

function loadHerdrChatRegistry(appHome) {
  const bySessionId = new Map();
  const chatsDir = path.join(appHome, "data", "herdr-chat", "chats");
  let entries;
  try {
    entries = fs.readdirSync(chatsDir, { withFileTypes: true });
  } catch {
    return bySessionId;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.endsWith(".segments.json")) continue;
    const fp = path.join(chatsDir, entry.name);
    try {
      const st = fs.lstatSync(fp);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_CHAT_REG_BYTES) continue;
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
      if (!parsed || typeof parsed !== "object") continue;
      const sessionFile = typeof parsed.sessionFile === "string" ? parsed.sessionFile.trim() : "";
      if (!sessionFile) continue;
      const stem = path.basename(sessionFile).replace(/\.(db|jsonl)$/i, "");
      const uuidMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(stem);
      const sid = uuidMatch ? uuidMatch[1] : stem;
      if (!sid) continue;
      const info = {
        chatId: typeof parsed.chat === "string" ? parsed.chat.trim() : null,
        terminal: typeof parsed.terminal === "string" ? parsed.terminal.trim() : null,
        cwd: typeof parsed.cwd === "string" && parsed.cwd.trim() ? parsed.cwd.trim() : null,
        parent: typeof parsed.parent === "string" && parsed.parent.trim() ? parsed.parent.trim() : null,
        mtimeMs: st.mtimeMs,
      };
      const prev = bySessionId.get(sid);
      if (!prev || info.mtimeMs >= prev.mtimeMs) {
        bySessionId.set(sid, info);
      }
    } catch {}
  }
  return bySessionId;
}

function parseFirstWorkspaceUri(rawUris) {
  if (typeof rawUris !== "string" || !rawUris.trim()) return null;
  try {
    const arr = JSON.parse(rawUris);
    if (!Array.isArray(arr)) return null;
    for (const item of arr) {
      if (typeof item !== "string" || !item.trim()) continue;
      if (item.startsWith("file://")) {
        try {
          return fileURLToPath(item);
        } catch {}
      } else if (item.startsWith("/") || /^[A-Za-z]:[\\/]/.test(item)) {
        return item.trim();
      }
    }
  } catch {}
  return null;
}

function loadAgySummaries(homeDir) {
  const byId = new Map();
  if (!DatabaseSync) return byId;
  const dbPath = path.join(homeDir, ".gemini", "antigravity-cli", "conversation_summaries.db");
  try {
    const st = fs.lstatSync(dbPath);
    if (st.isSymbolicLink() || !st.isFile()) return byId;
  } catch {
    return byId;
  }
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth FROM conversation_summaries",
      )
      .all();
    for (const row of rows) {
      const id = typeof row?.conversation_id === "string" ? row.conversation_id.trim() : "";
      if (!id) continue;
      const title = typeof row.title === "string" ? cleanTitle(row.title) : "";
      const parentId = typeof row.parent_conversation_id === "string" ? row.parent_conversation_id.trim() : "";
      const depth = Number(row.nesting_depth) || 0;
      const cwd = parseFirstWorkspaceUri(row.workspace_uris);
      byId.set(id, {
        title,
        cwd,
        hasParent: depth > 0 || Boolean(parentId),
        isUntitledHeadless: !title,
      });
    }
  } catch {
  } finally {
    try {
      db?.close();
    } catch {}
  }
  return byId;
}

export function classifySubsession({
  provider,
  sessionId,
  title,
  firstUser,
  cwd,
  homeDir,
  agyChildIds,
  agySummary,
  chatRegEntry,
  isSidechain,
  hasTeam,
}) {
  if (provider === "agy" && agyChildIds?.has(sessionId)) return true;
  if (agySummary?.hasParent || agySummary?.isUntitledHeadless) return true;
  if (chatRegEntry?.parent) return true;
  if (isSidechain || hasTeam) return true;
  const prompt = (firstUser || title || "").trim();
  if (prompt && SUBSESSION_PROMPT_RE.test(prompt)) return true;
  if (cwd && SUBSESSION_CWD_RE.test(cwd)) return true;
  if (cwd && TEMP_EVAL_CWD_RE.test(cwd)) {
    const normHome = homeDir ? path.resolve(homeDir) : "";
    const normCwd = path.resolve(cwd);
    if (!normHome || (normCwd !== normHome && !normCwd.startsWith(`${normHome}${path.sep}`))) {
      return true;
    }
  }
  return false;
}

export function indexSessions(opts = {}) {
  const homeDir = opts.homeDir || defaultHomeDir();
  const appHome = opts.appHome || defaultAppHome();
  const resolvedCachePath = opts.cachePath || cachePath(appHome);
  const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? Math.floor(opts.limit) : DEFAULT_LIMIT;
  const queryNeedle = typeof opts.query === "string" ? opts.query.trim().toLowerCase() : "";
  const customTitles = opts.titles || null;
  const normalizedDefaultFolder = opts.defaultFolder ? path.resolve(opts.defaultFolder) : "";
  const normalizedHomeDir = path.resolve(homeDir);
  const stats = opts.stats || null;

  const agyChildIds = collectAgyChildIds(homeDir);
  const agySummaries = loadAgySummaries(homeDir);
  const chatRegistry = loadHerdrChatRegistry(appHome);

  const candidates = [
    ...scanAgyCandidates(homeDir),
    ...scanClaudeCandidates(homeDir),
    ...scanCodexCandidates(homeDir),
    ...scanPiCandidates(homeDir),
  ].sort((a, b) => b.modifiedAt - a.modifiedAt);

  const { existed: cacheExisted, entries: cachedEntries } = loadCache(resolvedCachePath);
  const nextEntries = Object.create(null);
  const candidatePaths = new Set(candidates.map((c) => c.filePath));
  let cacheDirty = !cacheExisted;

  // Keep valid cached entries for discovered files; mark dirty if deleted files are pruned
  for (const key of Object.keys(cachedEntries)) {
    if (candidatePaths.has(key)) {
      nextEntries[key] = cachedEntries[key];
    } else {
      cacheDirty = true;
    }
  }

  const cwdExistsMemo = new Map();
  const checkCwdExists = (cwd) => {
    if (!cwd) return true;
    if (cwdExistsMemo.has(cwd)) return cwdExistsMemo.get(cwd);
    const exists = fs.existsSync(cwd);
    cwdExistsMemo.set(cwd, exists);
    return exists;
  };

  const sessions = [];
  for (const candidate of candidates) {
    if (sessions.length >= limit) break;

    let cached = Object.hasOwn(cachedEntries, candidate.filePath) ? cachedEntries[candidate.filePath] : null;
    let data;
    if (cacheMatches(cached, candidate)) {
      if (stats) stats.cacheHits = (stats.cacheHits || 0) + 1;
      if (cached.skipped) continue;
      data = cached.data;
    } else {
      if (stats) stats.cacheMisses = (stats.cacheMisses || 0) + 1;
      try {
        data = parseCandidate(candidate);
        // A name that a long turn pushed out of reach is still the chat's name.
        if (data?.provider === "claude" && !data.named && cached?.data?.named) {
          data = { ...data, title: cached.data.title, named: true, firstUser: data.firstUser || data.title };
        }
      } catch {
        if (Object.hasOwn(nextEntries, candidate.filePath)) {
          delete nextEntries[candidate.filePath];
          cacheDirty = true;
        }
        continue;
      }
      nextEntries[candidate.filePath] = {
        mtimeMs: candidate.mtimeMs,
        size: candidate.size,
        ...(candidate.provider === "agy"
          ? { dbPath: candidate.dbPath || null, swarmMtimeMs: candidate.swarmMtimeMs || 0 }
          : {}),
        ...(data ? { data } : { skipped: true }),
      };
      cacheDirty = true;
      if (!data) continue;
    }

    const chatRegEntry = chatRegistry.get(data.sessionId) || null;
    const agySummary = data.provider === "agy" ? agySummaries.get(data.sessionId) || null : null;
    const effectiveCwd = data.cwd || chatRegEntry?.cwd || agySummary?.cwd || null;
    const displayTitle =
      agySummary?.title && !AGY_SETUP_SUMMARY_RE.test(agySummary.title)
        ? agySummary.title
        : data.title || "";
    const isSubsession = classifySubsession({
      provider: data.provider,
      sessionId: data.sessionId,
      title: data.title,
      firstUser: data.firstUser,
      cwd: effectiveCwd,
      homeDir: normalizedHomeDir,
      agyChildIds,
      agySummary,
      chatRegEntry,
      isSidechain: data.isSidechain,
      hasTeam: data.hasTeam,
    });

    const session = {
      key: `${data.provider}:${data.sessionId}`,
      provider: data.provider,
      sessionId: data.sessionId,
      title: displayTitle,
      ...(data.named ? { named: true } : {}),
      cwd: effectiveCwd,
      folderName: computeFolderName(effectiveCwd, normalizedDefaultFolder, normalizedHomeDir),
      cwdExists: checkCwdExists(effectiveCwd),
      modifiedAt: candidate.modifiedAt,
      resumeTarget: data.resumeTarget,
      ...(chatRegEntry?.chatId ? { chatId: chatRegEntry.chatId } : {}),
      ...(chatRegEntry?.terminal ? { terminal: chatRegEntry.terminal } : {}),
      ...(isSubsession ? { isSubsession: true } : {}),
      ...(data.branchCount !== undefined ? { branchCount: data.branchCount } : {}),
    };

    if (!matchesQuery(session, queryNeedle, customTitles)) continue;
    sessions.push(session);
  }

  if (cacheDirty) {
    try {
      atomicWriteJson(resolvedCachePath, { version: CACHE_VERSION, entries: nextEntries });
    } catch {}
  }

  return sessions;
}

function normalizeTarget(val) {
  if (typeof val !== "string") return "";
  const trimmed = val.trim();
  if (!trimmed) return "";
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return path.resolve(trimmed);
  }
  return trimmed;
}

export function dedupeWithLive(diskSessions = [], liveSessions = []) {
  const diskList = Array.isArray(diskSessions) ? diskSessions : [];
  const liveList = Array.isArray(liveSessions) ? liveSessions : [];

  const mergedLive = liveList.map((live) => ({ ...live, isLive: true }));
  const byKey = new Map();
  const bySessionId = new Map();
  const byResumeTarget = new Map();
  const byChatId = new Map();

  for (let i = 0; i < mergedLive.length; i++) {
    const live = mergedLive[i];
    if (typeof live.key === "string" && live.key) byKey.set(live.key, i);

    const sids = [live.sessionId, live.providerSessionId].filter((v) => typeof v === "string" && v.trim());
    for (const sid of sids) {
      const clean = sid.trim();
      if (live.provider) bySessionId.set(`${live.provider}:${clean}`, i);
      if (!bySessionId.has(clean)) bySessionId.set(clean, i);
    }

    const targets = [live.resumeTarget, live.sessionFile, live.transcriptPath].map(normalizeTarget).filter(Boolean);
    for (const t of targets) {
      if (!byResumeTarget.has(t)) byResumeTarget.set(t, i);
    }

    const chats = [live.chatId, live.chat].filter((v) => typeof v === "string" && v.trim());
    for (const c of chats) {
      const clean = c.trim();
      if (!byChatId.has(clean)) byChatId.set(clean, i);
    }
  }

  const closed = [];
  for (const disk of diskList) {
    if (!disk || typeof disk !== "object") continue;
    let matchIdx;

    if (disk.key && byKey.has(disk.key)) {
      matchIdx = byKey.get(disk.key);
    } else if (disk.provider && disk.sessionId && bySessionId.has(`${disk.provider}:${disk.sessionId}`)) {
      matchIdx = bySessionId.get(`${disk.provider}:${disk.sessionId}`);
    } else if (disk.sessionId && bySessionId.has(disk.sessionId)) {
      const idx = bySessionId.get(disk.sessionId);
      const liveProv = mergedLive[idx].provider;
      if (!liveProv || !disk.provider || liveProv === disk.provider) matchIdx = idx;
    }

    if (matchIdx === undefined && disk.resumeTarget) {
      const norm = normalizeTarget(disk.resumeTarget);
      if (norm && byResumeTarget.has(norm)) matchIdx = byResumeTarget.get(norm);
    }

    if (matchIdx === undefined) {
      if (disk.sessionId && byChatId.has(disk.sessionId)) matchIdx = byChatId.get(disk.sessionId);
      else if (disk.key && byChatId.has(disk.key)) matchIdx = byChatId.get(disk.key);
    }

    if (matchIdx !== undefined) {
      const live = mergedLive[matchIdx];
      mergedLive[matchIdx] = {
        ...disk,
        ...live,
        provider: live.provider || disk.provider,
        sessionId: live.sessionId || disk.sessionId,
        title: live.title || live.name || disk.title || "",
        cwd: live.cwd || disk.cwd || null,
        folderName: live.folderName ?? disk.folderName ?? "",
        cwdExists: live.cwdExists ?? disk.cwdExists ?? true,
        resumeTarget: live.resumeTarget || disk.resumeTarget,
        modifiedAt: live.modifiedAt ?? disk.modifiedAt,
        matchedDiskKey: disk.key,
        isLive: true,
      };
    } else {
      closed.push({ ...disk, isLive: false });
    }
  }

  return {
    live: mergedLive,
    closed,
    all: [...mergedLive, ...closed],
  };
}

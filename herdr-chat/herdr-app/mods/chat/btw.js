// Client-side `/btw` and split Side Chat helpers: routes `/btw` into a live
// side-chat split pane seeded with a secret-redacted snapshot of the running
// main session, without interrupting or mutating the active turn.
import { typedText } from "./util.js";

const MAX_PROMPT_CHARS = 6144;

export const SIDE_SEED_PREFIX = "herdr-chat:side-seed:";
export const SIDE_ALIVE_PREFIX = "herdr-chat:side-alive:";
export const SIDE_INBOX_PREFIX = "herdr-chat:side-inbox:";
export const MAIN_DRAFT_PREFIX = "herdr-chat:main-draft:";

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, "[REDACTED]"],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g, "[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[REDACTED]"],
  [/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}/g, "[REDACTED]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, "[REDACTED]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[REDACTED JWT]"],
  [/(["']?\b[A-Za-z0-9_-]*(?:api[_-]?key|secret(?:[_-][A-Za-z0-9_-]+)?|token|password|passwd|auth(?:_token)?)\b["']?\s*[:=]\s*["']?)([^\s"'`]{8,})/gi, "$1[REDACTED]"],
];

export function redactClientSecrets(text) {
  let out = String(text ?? "");
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

function clip(text, max) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function summarizeItem(it) {
  if (!it) return null;
  if (it.kind === "user") {
    const who = it.from ? ` [${it.from}]` : "";
    return `User${who}: ${clip(redactClientSecrets(typedText(it)), 380)}`;
  }
  if (it.kind === "assistant") {
    return it.text?.trim() ? `Assistant: ${clip(redactClientSecrets(it.text), 400)}` : null;
  }
  if (it.kind === "tool") {
    const out = it.output ? ` → ${clip(redactClientSecrets(it.output), 160)}` : "";
    return `Tool (${it.status}): ${clip(redactClientSecrets(it.title || it.name), 160)}${out}`;
  }
  return null;
}

function snapshotBody({ provider, phase, cwd, sessionName, model, plan, items = [], terms = [] }) {
  const lines = [
    `Main session — Provider: ${provider} | Phase: ${phase} | CWD: ${redactClientSecrets(cwd || "")}`,
  ];
  if (sessionName) lines.push(`Session: ${clip(redactClientSecrets(sessionName), 120)}`);
  if (model) lines.push(`Model: ${model.provider}/${model.id}`);

  const active = [];
  for (const it of (items ?? []).slice(-24)) {
    if (it.kind === "thinking" && it.streaming) active.push(`- Thinking live: ${clip(redactClientSecrets(it.text || "(reasoning)"), 240)}`);
    else if (it.kind === "assistant" && it.streaming && it.text) active.push(`- Writing live: ${clip(redactClientSecrets(it.text.slice(-260)), 260)}`);
    else if (it.kind === "tool" && (it.status === "running" || it.status === "pending")) active.push(`- Tool ${it.status}: ${clip(redactClientSecrets(it.title || it.name), 200)}`);
  }
  if (active.length) lines.push("", "Active right now:", ...active.slice(-8));

  if (plan?.steps?.length) {
    lines.push("", "Current plan:");
    for (const st of plan.steps.slice(0, 12)) {
      const mark = st.status === "completed" ? "[x]" : st.status === "in_progress" ? "[~]" : "[ ]";
      lines.push(`- ${mark} ${clip(redactClientSecrets(st.text), 140)}`);
    }
  }

  const liveTerms = (terms ?? []).filter((t) => t && t.state === "live" && t.address);
  if (liveTerms.length) {
    lines.push("", "Live Herdr terminals (hc):");
    for (const t of liveTerms.slice(0, 24)) {
      const status = typeof t.status === "string" ? t.status : (t.status?.state ?? t.state);
      const who = [t.name || t.title, t.agent || t.program?.key, status, t.cwd].filter(Boolean).join(" · ");
      lines.push(`- ${t.address}: ${clip(redactClientSecrets(who), 140)}`);
    }
  }

  const turns = (items ?? [])
    .filter((it) => it.kind === "user" || it.kind === "assistant" || it.kind === "tool")
    .slice(-8)
    .map(summarizeItem)
    .filter(Boolean);
  if (turns.length) lines.push("", "Recent timeline:", ...turns);

  return lines;
}

/**
 * Builds the opening context + optional question sent into a split `/btw` Side Chat.
 * Unlike one-shot `/btw`, the Side Chat is allowed to inspect files, `hc` terminals,
 * and read-only CLI state (e.g. `gh pr list`) while leaving the main run untouched.
 */
export function buildSideChatSeed({ question = "", provider, phase, cwd, sessionName, model, plan, items = [], terms = [] }) {
  const intro = [
    "This is a side chat (/btw) linked to the running main session below.",
    "Do not interrupt or modify the main session's active work unless the user explicitly asks; you may read files, inspect hc terminals, or run read-only checks (such as gh pr list or git status) to answer thoroughly and continue the conversation.",
    "",
    ...snapshotBody({ provider, phase, cwd, sessionName, model, plan, items, terms }),
  ];
  const cleanQ = redactClientSecrets(String(question ?? "").trim());
  const footer = cleanQ ? `\n\nUser question: ${cleanQ}` : "";
  const budget = Math.max(400, MAX_PROMPT_CHARS - footer.length);
  let body = intro.join("\n");
  if (body.length > budget) body = `${body.slice(0, budget - 2).trimEnd()}\n…`;
  return `${body}${footer}`;
}

export function buildClientBtwPrompt({ question, provider, phase, cwd, sessionName, model, plan, items = [], terms = [] }) {
  const lines = [
    "Answer the user's brief /btw side question using ONLY the live session snapshot below.",
    "Do not run tools, do not edit files, and do not continue the main task.",
    "Keep your answer direct and concise (1 to 4 sentences or brief bullets).",
    "",
    ...snapshotBody({ provider, phase, cwd, sessionName, model, plan, items, terms }),
  ];

  const footer = `\nSide question: ${redactClientSecrets(String(question ?? "").trim())}`;
  const budget = Math.max(400, MAX_PROMPT_CHARS - footer.length);
  let body = lines.join("\n");
  if (body.length > budget) body = `${body.slice(0, budget - 2).trimEnd()}\n…`;
  return `${body}${footer}`;
}

export function clientBtwArgs(provider, modelId, prompt) {
  const model = modelId ? String(modelId).trim() : "";
  switch (provider) {
    case "agy":
      return [
        "-p", prompt,
        "--disable-slash-commands",
        "--output-format", "text",
        "--print-timeout", "60s",
        ...(model ? ["--model", model] : []),
      ];
    case "claude":
      return [
        "-p", prompt,
        "--no-session-persistence",
        "--tools", "",
        "--output-format", "text",
        ...(model ? ["--model", model] : []),
      ];
    case "codex":
      return [
        "exec",
        "--ephemeral",
        "--sandbox", "read-only",
        "--skip-git-repo-check",
        "--color", "never",
        ...(model ? ["-m", model] : []),
        prompt,
      ];
    case "pi":
      return [
        "-p", prompt,
        "--no-session",
        ...(model ? ["--model", model] : []),
      ];
    default:
      return null;
  }
}

export function formatClientBtwCard(question, answer, error = null) {
  const q = String(question ?? "").trim();
  if (error) return `**${q}**\n\n> Could not answer: ${error}`;
  if (answer === null) return `**${q}**\n\n_Answering side question…_`;
  return `**${q}**\n\n${answer}`;
}

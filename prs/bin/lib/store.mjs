import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync as defaultExecFileSync } from "node:child_process";
import { PrsError } from "./provider.mjs";

const SESSION_KEY_RE = /^[A-Za-z0-9._:-]{1,200}$/;
const FORBIDDEN_SESSION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const EMPTY_STORE = () => ({ version: 1, sessions: Object.create(null) });

export function validateSessionKey(sessionKey) {
  if (typeof sessionKey !== "string") {
    throw new PrsError("INVALID", "Session key must be a string.");
  }
  const trimmed = sessionKey.trim();
  if (!SESSION_KEY_RE.test(trimmed) || FORBIDDEN_SESSION_KEYS.has(trimmed)) {
    throw new PrsError("INVALID", `Invalid session key "${trimmed}".`);
  }
  return trimmed;
}

export function defaultAppHome() {
  return process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
}

export function storePath(appHome = defaultAppHome()) {
  return path.join(appHome, "data", "prs", "sessions.json");
}

function isValidStore(raw) {
  return (
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    raw.sessions !== null &&
    typeof raw.sessions === "object" &&
    !Array.isArray(raw.sessions)
  );
}

function normalizeLink(item) {
  if (!item || typeof item !== "object") return null;
  const host = typeof item.host === "string" && item.host ? item.host : "github";
  const repo = typeof item.repo === "string" ? item.repo.trim() : "";
  const number = Number(item.number);
  if (!repo || !Number.isSafeInteger(number) || number <= 0) return null;
  const linkedAt = Number.isFinite(item.linkedAt) ? item.linkedAt : Date.now();
  return { host, repo, number, linkedAt };
}

export function loadStore(appHome = defaultAppHome()) {
  const file = storePath(appHome);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return EMPTY_STORE();
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
    if (!isValidStore(parsed)) throw new Error("invalid store shape");
  } catch {
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, backup);
    } catch {}
    return EMPTY_STORE();
  }

  const sessions = Object.create(null);
  for (const [key, list] of Object.entries(parsed.sessions)) {
    if (!SESSION_KEY_RE.test(key) || FORBIDDEN_SESSION_KEYS.has(key)) continue;
    if (!Array.isArray(list)) continue;
    const clean = list.map(normalizeLink).filter(Boolean);
    if (clean.length > 0) sessions[key] = clean;
  }
  return { version: 1, sessions };
}

export function saveStore(appHome = defaultAppHome(), data = EMPTY_STORE()) {
  const file = storePath(appHome);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}

  const payload = JSON.stringify({ version: 1, sessions: data?.sessions ?? {} }, null, 2) + "\n";
  const tmp = path.join(dir, `.sessions.json.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    fs.writeFileSync(tmp, payload, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {}
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

function sameRef(a, b) {
  return (
    (a.host || "github") === (b.host || "github") &&
    a.repo.toLowerCase() === b.repo.toLowerCase() &&
    a.number === b.number
  );
}

export function listLinks(appHome, sessionKey) {
  if (!sessionKey) return [];
  const key = validateSessionKey(sessionKey);
  const store = loadStore(appHome);
  const list = Object.hasOwn(store.sessions, key) ? store.sessions[key] : [];
  return list.map((x) => ({ ...x }));
}

export function linkPr(appHome, sessionKey, ref) {
  const key = validateSessionKey(sessionKey);
  const entry = normalizeLink({ ...ref, linkedAt: ref.linkedAt ?? Date.now() });
  if (!entry) throw new PrsError("INVALID", "Invalid PR reference");

  const store = loadStore(appHome);
  const current = Object.hasOwn(store.sessions, key) ? store.sessions[key] : [];
  const existing = current.find((item) => sameRef(item, entry));
  if (existing) {
    return { linked: { ...existing }, added: false, links: current.map((x) => ({ ...x })) };
  }

  const next = [...current, entry];
  store.sessions[key] = next;
  saveStore(appHome, store);
  return { linked: { ...entry }, added: true, links: next.map((x) => ({ ...x })) };
}

export function unlinkPr(appHome, sessionKey, ref) {
  const key = validateSessionKey(sessionKey);
  const target = {
    host: ref.host || "github",
    repo: String(ref.repo || "").trim(),
    number: Number(ref.number),
  };

  const store = loadStore(appHome);
  const current = Object.hasOwn(store.sessions, key) ? store.sessions[key] : [];
  const next = current.filter((item) => !sameRef(item, target));
  const removed = next.length !== current.length;

  if (removed) {
    if (next.length > 0) store.sessions[key] = next;
    else delete store.sessions[key];
    saveStore(appHome, store);
  }
  return { removed, links: next.map((x) => ({ ...x })) };
}

function readChatPanes(appHome) {
  const file = path.join(appHome, "shared.json");
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const panes = raw && typeof raw === "object" ? raw["herdr-chat.panes"] : null;
    return panes && typeof panes === "object" && !Array.isArray(panes) ? panes : {};
  } catch {
    return {};
  }
}

export function resolveActiveSession({ session, appHome = defaultAppHome(), execFileSync = defaultExecFileSync } = {}) {
  if (session !== undefined && session !== null && session !== "") {
    return validateSessionKey(session);
  }
  if (process.env.HERDR_CHAT_ID) return validateSessionKey(`chat:${process.env.HERDR_CHAT_ID}`);

  let status = null;
  try {
    const out = execFileSync("herdr-app", ["status"], { timeout: 3000, encoding: "utf8" });
    status = JSON.parse(String(out || ""));
  } catch {
    return null;
  }
  if (!status || typeof status !== "object") return null;

  const chatPanes = readChatPanes(appHome);
  const focusedPane = status.focused_pane || status.pane || null;
  if (focusedPane && Object.hasOwn(chatPanes, focusedPane) && chatPanes[focusedPane]?.chat) {
    return validateSessionKey(`chat:${chatPanes[focusedPane].chat}`);
  }

  const activePaneIds = Array.isArray(status.panes)
    ? status.panes.map((p) => (typeof p === "string" ? p : p?.id || p?.pane)).filter(Boolean)
    : [];
  for (const paneId of activePaneIds) {
    if (Object.hasOwn(chatPanes, paneId) && chatPanes[paneId]?.chat) {
      return validateSessionKey(`chat:${chatPanes[paneId].chat}`);
    }
  }

  if (status.tab) {
    for (const entry of Object.values(chatPanes)) {
      if (entry && entry.tab === status.tab && entry.chat) {
        return validateSessionKey(`chat:${entry.chat}`);
      }
    }
    return validateSessionKey(`tab:${status.tab}`);
  }

  return null;
}

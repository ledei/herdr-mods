import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const SESSION_KEY_RE = /^[A-Za-z0-9._:/-]{1,220}$/;
const FOLDER_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const VALID_FILTERS = new Set(["active", "all", "closed"]);

export class SessionsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SessionsError";
    this.code = code;
  }
}

export function defaultHomeDir() {
  return process.env.HOME || os.homedir();
}

export function defaultAppHome() {
  return process.env.HERDR_APP_HOME || path.join(defaultHomeDir(), ".config", "herdr-app");
}

function defaultUserFolder() {
  return path.join(defaultHomeDir(), "Documents");
}

export function statePath(appHome = defaultAppHome()) {
  return path.join(appHome, "data", "sessions-sidebar", "state.json");
}

export function expandDirPath(dir) {
  if (typeof dir !== "string") {
    throw new SessionsError("INVALID", "Directory path must be a string.");
  }
  const trimmed = dir.trim();
  if (!trimmed) {
    throw new SessionsError("INVALID", "Directory path cannot be empty.");
  }
  const expanded = trimmed === "~" || trimmed.startsWith("~/")
    ? path.join(defaultHomeDir(), trimmed.slice(2))
    : trimmed;
  return path.resolve(expanded);
}

export function validateSessionKey(sessionKey) {
  if (typeof sessionKey !== "string") {
    throw new SessionsError("INVALID", "Session key must be a string.");
  }
  const trimmed = sessionKey.trim();
  if (!SESSION_KEY_RE.test(trimmed) || FORBIDDEN_KEYS.has(trimmed)) {
    throw new SessionsError("INVALID", `Invalid session key "${trimmed}".`);
  }
  return trimmed;
}

function isValidKey(key) {
  return typeof key === "string" && SESSION_KEY_RE.test(key) && !FORBIDDEN_KEYS.has(key);
}

function uniqueValidKeys(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const key = item.trim();
    if (!isValidKey(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function normalizeFolders(rawFolders) {
  if (!Array.isArray(rawFolders)) return [];
  const seenIds = new Set();
  const out = [];
  for (const raw of rawFolders) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!id || !FOLDER_ID_RE.test(id) || FORBIDDEN_KEYS.has(id) || seenIds.has(id) || !name) continue;
    seenIds.add(id);
    out.push({
      id,
      name: name.slice(0, 120),
      collapsed: Boolean(raw.collapsed),
      sessionIds: uniqueValidKeys(raw.sessionIds),
    });
  }
  return out;
}

function normalizeTitles(rawTitles) {
  const titles = Object.create(null);
  if (!rawTitles || typeof rawTitles !== "object" || Array.isArray(rawTitles)) return titles;
  for (const key of Object.keys(rawTitles)) {
    if (!Object.hasOwn(rawTitles, key)) continue;
    const trimmedKey = key.trim();
    if (!isValidKey(trimmedKey)) continue;
    const val = rawTitles[key];
    if (typeof val !== "string") continue;
    const clean = val.trim().slice(0, 200);
    if (clean) titles[trimmedKey] = clean;
  }
  return titles;
}

function emptyState() {
  return {
    version: 1,
    defaultFolder: defaultUserFolder(),
    defaultFilter: "active",
    showSubsessions: false,
    pins: [],
    folders: [],
    titles: Object.create(null),
    hidden: [],
  };
}

function normalizeState(raw) {
  const defaultFolder = typeof raw?.defaultFolder === "string" && raw.defaultFolder.trim()
    ? raw.defaultFolder.trim()
    : defaultUserFolder();
  const defaultFilter = typeof raw?.defaultFilter === "string" && VALID_FILTERS.has(raw.defaultFilter)
    ? raw.defaultFilter
    : "active";
  return {
    version: 1,
    defaultFolder,
    defaultFilter,
    showSubsessions: Boolean(raw?.showSubsessions),
    pins: uniqueValidKeys(raw?.pins),
    folders: normalizeFolders(raw?.folders),
    titles: normalizeTitles(raw?.titles),
    hidden: uniqueValidKeys(raw?.hidden),
  };
}

export function atomicWriteJson(file, data) {
  const dir = path.dirname(file);
  const base = path.basename(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}

  const payload = JSON.stringify(data, null, 2) + "\n";
  const tmp = path.join(dir, `.${base}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`);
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

export function loadState(appHome = defaultAppHome()) {
  const file = statePath(appHome);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return emptyState();
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid state root");
    }
  } catch {
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, backup);
    } catch {}
    return emptyState();
  }

  return normalizeState(parsed);
}

export function saveState(appHome = defaultAppHome(), state = emptyState()) {
  const normalized = normalizeState(state);
  atomicWriteJson(statePath(appHome), normalized);
  return normalized;
}

export function pinSession(appHome, sessionKey) {
  const key = validateSessionKey(sessionKey);
  const state = loadState(appHome);
  if (!state.pins.includes(key)) {
    state.pins.push(key);
    return saveState(appHome, state);
  }
  return state;
}

export function unpinSession(appHome, sessionKey) {
  const key = validateSessionKey(sessionKey);
  const state = loadState(appHome);
  let changed = false;
  const next = state.pins.filter((k) => k !== key);
  if (next.length !== state.pins.length) {
    state.pins = next;
    changed = true;
  }
  for (const folder of state.folders) {
    const nextIds = folder.sessionIds.filter((k) => k !== key);
    if (nextIds.length !== folder.sessionIds.length) {
      folder.sessionIds = nextIds;
      changed = true;
    }
  }
  if (changed) {
    return saveState(appHome, state);
  }
  return state;
}

export function createFolder(appHome, name) {
  if (typeof name !== "string" || !name.trim()) {
    throw new SessionsError("INVALID", "Folder name cannot be empty.");
  }
  const cleanName = name.trim().slice(0, 120);
  const state = loadState(appHome);
  const existingIds = new Set(state.folders.map((f) => f.id));
  let id = "";
  do {
    id = `fld_${crypto.randomBytes(6).toString("hex")}`;
  } while (existingIds.has(id));

  const folder = { id, name: cleanName, collapsed: false, sessionIds: [] };
  state.folders.push(folder);
  const saved = saveState(appHome, state);
  return { folder: saved.folders.find((f) => f.id === id), state: saved };
}

export function moveSessionToFolder(appHome, sessionKey, folderId = "") {
  const key = validateSessionKey(sessionKey);
  const targetId = typeof folderId === "string" ? folderId.trim() : "";
  const state = loadState(appHome);

  if (targetId) {
    const target = state.folders.find((f) => f.id === targetId);
    if (!target) {
      throw new SessionsError("INVALID", `Folder "${targetId}" not found.`);
    }
  }

  for (const folder of state.folders) {
    folder.sessionIds = folder.sessionIds.filter((k) => k !== key);
    if (targetId && folder.id === targetId) {
      folder.sessionIds.push(key);
    }
  }

  return saveState(appHome, state);
}

export function toggleFolderCollapsed(appHome, folderId) {
  const targetId = typeof folderId === "string" ? folderId.trim() : "";
  if (!targetId) {
    throw new SessionsError("INVALID", "Folder ID is required.");
  }
  const state = loadState(appHome);
  const folder = state.folders.find((f) => f.id === targetId);
  if (!folder) {
    throw new SessionsError("INVALID", `Folder "${targetId}" not found.`);
  }
  folder.collapsed = !folder.collapsed;
  const saved = saveState(appHome, state);
  return { folder: saved.folders.find((f) => f.id === targetId), state: saved };
}

export function renameSession(appHome, sessionKey, title) {
  const key = validateSessionKey(sessionKey);
  if (typeof title !== "string") {
    throw new SessionsError("INVALID", "Title must be a string.");
  }
  const state = loadState(appHome);
  const clean = title.trim().slice(0, 200);
  if (clean) {
    state.titles[key] = clean;
  } else if (Object.hasOwn(state.titles, key)) {
    delete state.titles[key];
  }
  return saveState(appHome, state);
}

export function hideSession(appHome, sessionKey) {
  const key = validateSessionKey(sessionKey);
  const state = loadState(appHome);
  if (!state.hidden.includes(key)) {
    state.hidden.push(key);
    return saveState(appHome, state);
  }
  return state;
}

export function unhideSession(appHome, sessionKey) {
  const key = validateSessionKey(sessionKey);
  const state = loadState(appHome);
  const next = state.hidden.filter((k) => k !== key);
  if (next.length !== state.hidden.length) {
    state.hidden = next;
    return saveState(appHome, state);
  }
  return state;
}

export function setDefaultFolder(appHome, dir) {
  const resolved = expandDirPath(dir);
  const state = loadState(appHome);
  state.defaultFolder = resolved;
  return saveState(appHome, state);
}

export function setDefaultFilter(appHome, filter) {
  const val = typeof filter === "string" ? filter.trim() : "";
  if (!VALID_FILTERS.has(val)) {
    throw new SessionsError("INVALID", `Filter must be one of: active, all, closed (got "${val}").`);
  }
  const state = loadState(appHome);
  state.defaultFilter = val;
  return saveState(appHome, state);
}

export function setShowSubsessions(appHome, value) {
  let next;
  if (typeof value === "boolean") {
    next = value;
  } else if (typeof value === "string") {
    const clean = value.trim().toLowerCase();
    if (clean === "true" || clean === "1" || clean === "yes") next = true;
    else if (clean === "false" || clean === "0" || clean === "no") next = false;
  }
  if (typeof next !== "boolean") {
    throw new SessionsError("INVALID", `showSubsessions must be true or false (got "${value}").`);
  }
  const state = loadState(appHome);
  state.showSubsessions = next;
  return saveState(appHome, state);
}

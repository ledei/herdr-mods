#!/usr/bin/env node
import fs, { realpathSync } from "node:fs";
import { execFileSync as defaultExecFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  SessionsError,
  createFolder,
  defaultAppHome,
  expandDirPath,
  hideSession,
  loadState,
  moveSessionToFolder,
  pinSession,
  renameSession,
  setDefaultFilter,
  setDefaultFolder,
  setShowSubsessions,
  toggleFolderCollapsed,
  unhideSession,
  unpinSession,
} from "./lib/store.mjs";
import { indexSessions } from "./lib/index.mjs";

const VALUE_FLAGS = new Set(["home", "app-home", "limit", "query"]);

const HELP = `herdr-sessions: session index and sidebar state CLI for Herdr

Usage:
  herdr-sessions list [--limit <n>] [--query <q>] [--home <appHome>] [--json]
  herdr-sessions pin <key> [--home <appHome>] [--json]
  herdr-sessions unpin <key> [--home <appHome>] [--json]
  herdr-sessions folder-create <name> [--home <appHome>] [--json]
  herdr-sessions folder-move <key> [folderId] [--home <appHome>] [--json]
  herdr-sessions folder-toggle <folderId> [--home <appHome>] [--json]
  herdr-sessions rename <key> <title> [--home <appHome>] [--json]
  herdr-sessions hide <key> [--home <appHome>] [--json]
  herdr-sessions unhide <key> [--home <appHome>] [--json]
  herdr-sessions set-default-folder <dir> [--home <appHome>] [--json]
  herdr-sessions set-filter <active|all|closed> [--home <appHome>] [--json]
  herdr-sessions set-show-subsessions <true|false> [--home <appHome>] [--json]
  herdr-sessions check-dir <dir> [--json]
`;

export function parseArgs(argv) {
  const positional = [];
  const flags = { json: false, help: false };
  let stopFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (stopFlags) {
      positional.push(arg);
      continue;
    }
    if (arg === "--") {
      stopFlags = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
      continue;
    }
    if (arg === "--json") {
      flags.json = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (!VALUE_FLAGS.has(key)) {
        throw new SessionsError("INVALID", `Unknown option: --${key}`);
      }
      if (eq >= 0) {
        flags[key] = arg.slice(eq + 1);
      } else {
        if (i + 1 >= argv.length) {
          throw new SessionsError("INVALID", `Option --${key} requires a value.`);
        }
        flags[key] = argv[++i];
      }
      continue;
    }
    positional.push(arg);
  }

  return { command: positional[0] || "", positional: positional.slice(1), flags };
}

function requireArg(positional, idx, label) {
  if (positional[idx] === undefined || positional[idx] === "") {
    throw new SessionsError("INVALID", `Missing required argument: ${label}.`);
  }
  return positional[idx];
}

export function checkDir(rawDir, execFn = defaultExecFileSync) {
  const resolved = expandDirPath(rawDir);
  let exists = false;
  try {
    exists = fs.statSync(resolved).isDirectory();
  } catch {
    exists = false;
  }
  if (!exists) {
    return { path: resolved, exists: false, isGitRepo: false, branch: null };
  }

  let isGitRepo = false;
  let branch = null;
  try {
    const inside = String(
      execFn("git", ["--no-optional-locks", "-C", resolved, "rev-parse", "--is-inside-work-tree"], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ).trim();
    if (inside === "true") {
      isGitRepo = true;
      try {
        const current = String(
          execFn("git", ["--no-optional-locks", "-C", resolved, "branch", "--show-current"], {
            encoding: "utf8",
            timeout: 3000,
            stdio: ["ignore", "pipe", "pipe"],
          }),
        ).trim();
        if (current) {
          branch = current;
        } else {
          const head = String(
            execFn("git", ["--no-optional-locks", "-C", resolved, "rev-parse", "--abbrev-ref", "HEAD"], {
              encoding: "utf8",
              timeout: 3000,
              stdio: ["ignore", "pipe", "pipe"],
            }),
          ).trim();
          branch = head || null;
        }
      } catch {
        branch = null;
      }
    }
  } catch {
    isGitRepo = false;
    branch = null;
  }

  return { path: resolved, exists: true, isGitRepo, branch };
}

function formatHuman(command, data) {
  if (command === "list") {
    if (!data.sessions || data.sessions.length === 0) return "No sessions found.";
    return data.sessions
      .map((s) => `${s.key} [${s.provider}] ${s.title || "(untitled)"}${s.folderName ? ` (${s.folderName})` : ""}`)
      .join("\n");
  }
  if (command === "check-dir") {
    if (!data.exists) return `${data.path}: missing`;
    return data.isGitRepo ? `${data.path}: git (${data.branch || "detached"})` : `${data.path}: directory`;
  }
  if (command === "folder-create") {
    return `Created folder ${data.folder.name} (${data.folder.id}).`;
  }
  if (command === "folder-toggle") {
    return `Folder ${data.folder.name}: ${data.folder.collapsed ? "collapsed" : "expanded"}.`;
  }
  return JSON.stringify(data);
}

export async function runCli(argv, opts = {}) {
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  const sepIdx = argv.indexOf("--");
  let wantJson = (sepIdx >= 0 ? argv.slice(0, sepIdx) : argv).includes("--json");

  try {
    const { command, positional, flags } = parseArgs(argv);
    wantJson = flags.json;

    if (flags.help || !command) {
      stdout.write(HELP);
      return 0;
    }

    const appHome = flags.home || flags["app-home"] || opts.appHome || defaultAppHome();

    let result;
    switch (command) {
      case "list": {
        let limit;
        if (flags.limit !== undefined) {
          const parsedLimit = Number(flags.limit);
          if (!Number.isInteger(parsedLimit) || parsedLimit <= 0) {
            throw new SessionsError("INVALID", `Invalid --limit value "${flags.limit}".`);
          }
          limit = parsedLimit;
        }
        const state = loadState(appHome);
        const sessions = indexSessions({
          appHome,
          homeDir: opts.homeDir,
          cachePath: opts.cachePath,
          limit,
          query: flags.query || "",
          defaultFolder: state.defaultFolder,
          titles: state.titles,
        });
        result = { state, sessions, defaultFolder: state.defaultFolder };
        break;
      }
      case "pin": {
        const key = requireArg(positional, 0, "<key>");
        const state = pinSession(appHome, key);
        result = { ok: true, key: key.trim(), state };
        break;
      }
      case "unpin": {
        const key = requireArg(positional, 0, "<key>");
        const state = unpinSession(appHome, key);
        result = { ok: true, key: key.trim(), state };
        break;
      }
      case "folder-create": {
        const name = requireArg(positional, 0, "<name>");
        const { folder, state } = createFolder(appHome, name);
        result = { ok: true, folder, state };
        break;
      }
      case "folder-move": {
        const key = requireArg(positional, 0, "<key>");
        const folderId = positional[1] || "";
        const state = moveSessionToFolder(appHome, key, folderId);
        result = { ok: true, key: key.trim(), folderId: folderId.trim() || null, state };
        break;
      }
      case "folder-toggle": {
        const folderId = requireArg(positional, 0, "<folderId>");
        const { folder, state } = toggleFolderCollapsed(appHome, folderId);
        result = { ok: true, folder, state };
        break;
      }
      case "rename": {
        const key = requireArg(positional, 0, "<key>");
        if (positional.length < 2) {
          throw new SessionsError("INVALID", "Missing required argument: <title>.");
        }
        const title = positional[1];
        const state = renameSession(appHome, key, title);
        result = { ok: true, key: key.trim(), title: title.trim(), state };
        break;
      }
      case "hide": {
        const key = requireArg(positional, 0, "<key>");
        const state = hideSession(appHome, key);
        result = { ok: true, key: key.trim(), state };
        break;
      }
      case "unhide": {
        const key = requireArg(positional, 0, "<key>");
        const state = unhideSession(appHome, key);
        result = { ok: true, key: key.trim(), state };
        break;
      }
      case "set-default-folder": {
        const dir = requireArg(positional, 0, "<dir>");
        const state = setDefaultFolder(appHome, dir);
        result = { ok: true, defaultFolder: state.defaultFolder, state };
        break;
      }
      case "set-filter": {
        const filter = requireArg(positional, 0, "<active|all|closed>");
        const state = setDefaultFilter(appHome, filter);
        result = { ok: true, defaultFilter: state.defaultFilter, state };
        break;
      }
      case "set-show-subsessions": {
        const flag = requireArg(positional, 0, "<true|false>");
        const state = setShowSubsessions(appHome, flag);
        result = { ok: true, showSubsessions: state.showSubsessions, state };
        break;
      }
      case "check-dir": {
        const dir = requireArg(positional, 0, "<dir>");
        result = checkDir(dir, opts.execFileSync);
        break;
      }
      default:
        throw new SessionsError("INVALID", `Unknown command "${command}". Run with --help for usage.`);
    }

    if (flags.json) {
      stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      stdout.write(`${formatHuman(command, result)}\n`);
    }
    return 0;
  } catch (err) {
    const code = err instanceof SessionsError ? err.code : "ERROR";
    const message = err instanceof Error ? err.message : String(err);
    if (wantJson) {
      stdout.write(`${JSON.stringify({ error: message, code })}\n`);
    } else {
      stderr.write(`herdr-sessions: ${message}\n`);
    }
    return code === "INVALID" ? 2 : 1;
  }
}

const isCli = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (isCli) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

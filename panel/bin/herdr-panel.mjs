#!/usr/bin/env node
// Agent-safe CLI to open a Herdr side panel on a specific agent session (never hijacking another focused tab).
// Defaults --terminal to $HC_TERMINAL_ID; refuses to run unguarded unless --active is passed explicitly.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { askFileName, check, tabRows } from "../lib/owners.js";
import { identify, readOwners } from "../lib/guard.mjs";

const VALID_PANELS = new Set(["files", "changes", "browser", "atelier", "simulator", "prs", "swarm"]);
// What an agent or a person is likely to type for a panel.
const ALIASES = { quest: "swarm", quests: "swarm", pr: "prs", "pull-requests": "prs", sim: "simulator", ios: "simulator" };

export function defaultAppHome() {
  return process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
}

export function parseArgs(argv, env = process.env) {
  const args = [...argv];
  const cmd = args.shift();
  if (!cmd || cmd === "-h" || cmd === "--help") return { help: true };
  if (cmd !== "open") throw new Error(`Unknown command: ${cmd}. Use: herdr-panel open|take|release|list`);

  const asked = args.shift();
  const id = ALIASES[asked] ?? asked;
  if (!id || !VALID_PANELS.has(id)) {
    throw new Error(`Invalid panel "${asked ?? ""}". Expected one of: ${[...VALID_PANELS].join(", ")} (quest = swarm)`);
  }

  let terminal = env.HC_TERMINAL_ID || null;
  let active = false;
  let space = null;
  let session = null;
  let canvas = null;
  let url = null;
  let forceNew = false;
  let appHome = env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--active") { active = true; terminal = null; }
    else if (a === "--new") forceNew = true;
    else if (a === "--terminal") terminal = args[++i] ?? null;
    else if (a === "--space") space = args[++i] ?? null;
    else if (a === "--session") session = args[++i] ?? null;
    else if (a === "--canvas") canvas = args[++i] ?? null;
    else if (a === "--url") url = args[++i] ?? null;
    else if (a === "--home") appHome = args[++i] ?? appHome;
    else throw new Error(`Unknown flag: ${a}`);
  }

  if (canvas !== null) {
    if (!path.isAbsolute(canvas)) canvas = path.resolve(canvas);
  }
  if (url !== null && !/^https?:\/\//i.test(url)) {
    throw new Error(`--url must start with http:// or https:// (got "${url}")`);
  }
  if (!active && !terminal && !space && !session) {
    throw new Error(
      "Refusing to open a panel without HC_TERMINAL_ID, --terminal, or --space/--session (pass --active to target the currently focused tab)."
    );
  }

  const op = forceNew ? "new" : "open";
  const req = {
    op,
    id,
    at: Date.now(),
    ...(terminal ? { terminal, by: terminal } : {}),
    ...(space ? { space } : {}),
    ...(session ? { session } : {}),
    ...(canvas ? { canvas } : {}),
    ...(url ? { url } : {}),
  };
  return { help: false, appHome, req };
}

/** One file per request in data/panel/ask/ (so two agents' asks never overwrite each other): written whole, then renamed. */
export function writePanelAsk(appHome, req) {
  const dir = path.join(appHome, "data", "panel", "ask");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
  const rand = crypto.randomBytes(4).toString("hex");
  const target = path.join(dir, askFileName(req.at ?? Date.now(), rand));
  const tmp = path.join(dir, `.${rand}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(req, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, target);
  prune(dir);
  return target;
}

// Old request files are dead weight: drop those over a day old, whenever a new one is written.
function prune(dir) {
  try {
    for (const n of fs.readdirSync(dir)) {
      const f = path.join(dir, n);
      if (Date.now() - fs.statSync(f).mtimeMs > 86400000) fs.rmSync(f, { force: true });
    }
  } catch {}
}

const fail = (err) => ({ code: 1, out: "", err });
const done = (out) => ({ code: 0, out: typeof out === "string" ? out : JSON.stringify(out) + "\n", err: "" });

/** take / release / list / open as one call: {code, out, err}. */
export function runCli(argv, env = process.env) {
  const cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help") return done(HELP);
  try {
    if (cmd === "open") {
      const parsed = parseArgs(argv, env);
      const file = writePanelAsk(parsed.appHome, parsed.req);
      return done({ ok: true, file, request: parsed.req });
    }
    if (!["take", "release", "list"].includes(cmd)) return fail(`Unknown command: ${cmd}. Use: herdr-panel open|take|release|list`);
    const args = argv.slice(1);
    let appHome = env.HERDR_APP_HOME || defaultAppHome(), why = null, target = null;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--home") appHome = args[++i] ?? appHome;
      else if (args[i] === "--why") why = args[++i] ?? null;
      else if (args[i].startsWith("--")) return fail(`Unknown flag: ${args[i]}`);
      else target ??= args[i];
    }
    const terminal = env.HC_TERMINAL_ID || null;
    if (!terminal) return fail("herdr-panel " + cmd + " needs HC_TERMINAL_ID (it is set in every Herdr terminal).");
    const who = identify(appHome, terminal);
    if (!who) return fail(`Terminal ${terminal} is not part of a quest, so there is no one to drive for. Use herdr-panel open for your own chat.`);
    const owners = readOwners(appHome);
    if (cmd === "list") return done({ quest: who.quest, ...tabRows(owners, who.quest, Date.now()) });
    if (!target) return fail(`herdr-panel ${cmd} needs a tab: a panel name (browser, atelier, simulator, prs, files, changes, quest) or a tab id from list.`);
    const id = ALIASES[target] ?? target;
    const kind = id.split(":")[0].replace(/^browser-agent$/, "browser");
    if (!VALID_PANELS.has(kind)) return fail(`Invalid tab "${target}". Expected a panel name or a tab id from herdr-panel list.`);
    if (cmd === "take") {
      const c = check(owners, { ...who, kind, tabId: id.includes(":") ? id : undefined });
      if (!c.ok) return fail(c.reason);
    }
    const req = { op: cmd, id, kind, at: Date.now(), terminal, ...who, ...(why ? { why: String(why).slice(0, 200) } : {}) };
    const file = writePanelAsk(appHome, req);
    return done({ ok: true, file, request: req, note: cmd === "take" ? "Asked. The banner names you in the person's tab until they press Take back." : "Released." });
  } catch (err) {
    return fail(String(err?.message ?? err));
  }
}

const HELP = `Usage: herdr-panel open <panel> [options]
       herdr-panel take <panel|tab> [--why TEXT]   drive the tab the person is looking at (a banner names you; refused when not allowed)
       herdr-panel release <tab>                   give a driven tab back
       herdr-panel list                            this quest's tabs: who uses which, as JSON

Panels: atelier, browser, prs, simulator, files, changes, quest (alias: swarm)

Options:
  --terminal ID   Target the space/tab hosting this Herdr terminal (default: $HC_TERMINAL_ID)
  --space ID      Target a specific space ID
  --session ID    Target a specific tab/session ID
  --active        Explicitly target whichever tab currently has focus (disables agent guard)
  --canvas PATH   (atelier) Open this canvas folder on the target agent's Atelier tab
  --url URL       (browser) Open this http(s) URL on the target agent's Browser tab
  --new           (atelier/browser) Open a new panel tab instance instead of reusing
  --home DIR      Herdr app home (default: $HERDR_APP_HOME or ~/.config/herdr-app)
`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = runCli(process.argv.slice(2));
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exit(r.code);
}

#!/usr/bin/env node
// Agent-safe CLI to open a Herdr side panel on a specific agent session (never hijacking another focused tab).
// Defaults --terminal to $HC_TERMINAL_ID; refuses to run unguarded unless --active is passed explicitly.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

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
  if (cmd !== "open") throw new Error(`Unknown command: ${cmd}. Use: herdr-panel open <panel>`);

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
    ...(terminal ? { terminal } : {}),
    ...(space ? { space } : {}),
    ...(session ? { session } : {}),
    ...(canvas ? { canvas } : {}),
    ...(url ? { url } : {}),
  };
  return { help: false, appHome, req };
}

export function writePanelAsk(appHome, req) {
  const dir = path.join(appHome, "data", "panel");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
  const target = path.join(dir, "ask.json");
  const tmp = path.join(dir, `.ask.json.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(req, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, target);
  return target;
}

const HELP = `Usage: herdr-panel open <panel> [options]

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
  try {
    const parsed = parseArgs(process.argv.slice(2));
    if (parsed.help) { process.stdout.write(HELP); process.exit(0); }
    const file = writePanelAsk(parsed.appHome, parsed.req);
    process.stdout.write(JSON.stringify({ ok: true, file, request: parsed.req }) + "\n");
  } catch (err) {
    process.stderr.write(`${err?.message ?? err}\n`);
    process.exit(1);
  }
}

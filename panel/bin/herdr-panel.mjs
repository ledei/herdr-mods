#!/usr/bin/env node
// Agent-safe CLI to open a Herdr side panel on a specific agent session (never hijacking another focused tab).
// Defaults --terminal to $HC_TERMINAL_ID; refuses to run unguarded unless --active is passed explicitly.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, tabRows, emptyOwners } from "../lib/owners.js";
import { identify, readOwners, writeAskFile, pauseGate, askSize } from "../lib/guard.mjs";
import { shot } from "../lib/shot.mjs";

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
  if (cmd !== "open") throw new Error(`Unknown command: ${cmd}. Use: herdr-panel open|take|release|list|size|shot`);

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

export { writeAskFile as writePanelAsk };

const fail = (err) => ({ code: 1, out: "", err });
const done = (out) => ({ code: 0, out: typeof out === "string" ? out : JSON.stringify(out) + "\n", err: "" });

/** take / release / list / open as one call: {code, out, err}. */
export function runCli(argv, env = process.env) {
  const cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help") return done(HELP);
  try {
    if (cmd === "open") {
      const parsed = parseArgs(argv, env);
      const who = parsed.req.terminal ? identify(parsed.appHome, parsed.req.terminal) : null; // an open by a quest agent says who
      const req = who ? { ...parsed.req, ...who } : parsed.req;
      // It would navigate a tab where this agent is paused: wait. (--new opens another one.)
      if (req.op === "open" && (req.url || req.canvas)) {
        const held = Object.entries(readOwners(parsed.appHome)?.paused ?? {}).find(([k, p]) => k.startsWith(`${req.id}:`) && p.held.some((h) => h.by === req.terminal));
        if (held) return fail(pauseGate(parsed.appHome, held[0], { terminal: req.terminal }).reason);
      }
      const file = writeAskFile(parsed.appHome, req);
      // What the header will do (it decides again from members.json and the map): only an allowed take of a quest agent
      // navigates the person's tab; otherwise the page opens in a tab of the agent's own.
      if (!req.url && !req.canvas) return done({ ok: true, file, request: req });
      const c = who && req.op === "open" ? check(readOwners(parsed.appHome), { ...who, kind: req.id }) : { ok: false, reason: "not a quest agent's take" };
      return done({ ok: true, file, request: req, note: c.ok ? "Opens in the person's tab as a take: a banner names you until they press Take back."
        : `Opens in a tab of your own; the person's tab is untouched (${c.reason}).` });
    }
    if (!["take", "release", "list"].includes(cmd)) return fail(`Unknown command: ${cmd}. Use: herdr-panel open|take|release|list|size|shot`);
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
    const owners = readOwners(appHome); // null: no valid map, and then a take is refused (check)
    if (cmd === "list") return done({ quest: who.quest, ...tabRows(owners ?? emptyOwners(), who.quest, Date.now()) });
    if (!target) return fail(`herdr-panel ${cmd} needs a tab: a panel name (browser, atelier, simulator, prs, files, changes, quest) or a tab id from list.`);
    const id = ALIASES[target] ?? target;
    const kind = id.split(":")[0].replace(/^browser-agent$/, "browser");
    if (!VALID_PANELS.has(kind)) return fail(`Invalid tab "${target}". Expected a panel name or a tab id from herdr-panel list.`);
    if (cmd === "take") {
      const c = check(owners, { ...who, kind, tabId: id.includes(":") ? id : undefined });
      if (!c.ok) return fail(c.reason);
    }
    const req = { op: cmd, id, kind, at: Date.now(), terminal, ...who, ...(why ? { why: String(why).slice(0, 200) } : {}) };
    const file = writeAskFile(appHome, req);
    return done({ ok: true, file, request: req, note: cmd === "take" ? "Asked. The banner names you in the person's tab until they press Take back. Run herdr-panel list to confirm it was recorded." : "Released." });
  } catch (err) {
    return fail(String(err?.message ?? err));
  }
}

/** shot as one call: a promise of {code, out, err}. Any terminal may ask, in a quest or not, paused or not: it only reads. */
export async function runShot(argv, env = process.env) {
  let appHome = env.HERDR_APP_HOME || defaultAppHome(), window = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--home") appHome = argv[++i] ?? appHome;
    else if (argv[i] === "--window") window = true;
    else return fail(`Unknown argument: ${argv[i]}. Use: herdr-panel shot [--window]`);
  }
  try { return done(await shot(appHome, { window, env })); } catch (err) { return fail(String(err?.message ?? err)); }
}

/** size as one call: a promise of {code, out, err}. panel-header decides and answers (mods/panel-header/main.js, lib/width.js). */
export async function runSize(argv, env = process.env, wait) {
  const use = "Use: herdr-panel size [<px>|phone|half|back]";
  let appHome = env.HERDR_APP_HOME || defaultAppHome(), width, asked = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--home") appHome = argv[++i] ?? appHome;
    else if (argv[i] === "--asked") asked = true;
    else if (width === undefined && /^([1-9]\d{0,4}|phone|half|back)$/.test(argv[i])) width = Number(argv[i]) || argv[i];
    else return fail(`Unknown argument: ${argv[i]}. ${use}`);
  }
  const set = width !== undefined && width !== "back", terminal = env.HC_TERMINAL_ID || null;
  if (asked && !set) return fail(`--asked goes with a width. ${use}`);
  if (set && !terminal) return fail("herdr-panel size needs HC_TERMINAL_ID to set a width (it is set in every Herdr terminal).");
  try {
    const a = await askSize(appHome, { ...(width === undefined ? {} : { width }), ...(asked ? { asked } : {}), ...(terminal ? { terminal } : {}) }, wait);
    if (!a) return fail("Herdr did not answer. Is it running, and does the layout on screen have the side panel of herdr-mods? If herdr-mods was just updated, wait a few seconds and try once more.");
    if (a.lost) return fail("The side panel was reloaded while it worked on this, or Herdr was closed, so it is not known whether the width changed. Run herdr-panel size to see it.");
    return a.ok ? done(a) : fail(a.reason);
  } catch (err) { return fail(String(err?.message ?? err)); }
}

const HELP = `Usage: herdr-panel open <panel> [options]
       herdr-panel take <panel|tab> [--why TEXT]   drive the tab the person is looking at (a banner names you; refused when not allowed)
       herdr-panel release <tab>                   give a driven tab back
       herdr-panel list                            this quest's tabs: who uses which, as JSON
       herdr-panel size [<px>|phone|half|back]     the side panel's width: print it, set it, or give the person's own back
       herdr-panel shot [--window]                 a picture (PNG) of the side panel as the person sees it, page included

Panels: atelier, browser, prs, simulator, files, changes, quest (alias: swarm)

Options:
  --terminal ID   Target the space/tab hosting this Herdr terminal (default: $HC_TERMINAL_ID)
  --space ID      Target a specific space ID
  --session ID    Target a specific tab/session ID
  --active        Explicitly target whichever tab currently has focus (disables agent guard)
  --canvas PATH   (atelier) Open this canvas folder on the target agent's Atelier tab
  --url URL       (browser) Open this http(s) URL on the target agent's Browser tab
  --new           (atelier/browser) Open a new panel tab instance instead of reusing
  --window        (shot) The whole Herdr window instead. It can show the person's other chats and terminals: use it only
                  when you need more than the side panel
  --home DIR      Herdr app home (default: $HERDR_APP_HOME or ~/.config/herdr-app)

size prints {shown, width, saved}: the width the panel has now, and the one saved for it. A number is always the panel's width,
in points; phone is 390, half is half of what the chat and the panel share. The panel keeps at least 280 and the chat 360.
With Atelier shown the chat's width changes and Atelier takes the rest. Setting is refused, with the reason, when the person
does not have your chat open, when the panel is hidden, and when you have no tab of your own. It waits up to 10 seconds
while the person types or drags the edge. back gives the person's own width back and works from any chat; a layout that is not on
screen gets it when it is next shown.

shot prints {path, width, height, panel, scale, missing}. "missing" says what the picture leaves out, and so does the
picture: a Browser tab the person has not shared (they share it with Select in the Browser panel), a popped-out Atelier, a
page whose helper does not answer in time. It takes 30 seconds at most. It only reads: it works while you are paused, but
does not count as having looked at the page again. Only you can read the file; each shot removes those older than an hour
and all but the newest 20.
`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const later = { shot: runShot, size: runSize }[args[0]], help = args.some((a) => a === "-h" || a === "--help");
  const r = later && !help ? await later(args.slice(1)) : runCli(later ? ["--help"] : args);
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exit(r.code);
}

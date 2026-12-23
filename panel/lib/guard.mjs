// What an agent's tools (herdr-panel, the MCP servers) know about the ownership map: who a terminal is in a quest, and
// whether a drive is allowed. Node only (fs). The map itself is written by panel-header into data/panel/owners.json.
// Fails closed for quest agents: a missing or broken map refuses a drive of the person's tab (their own work passes).
// A terminal in no quest is not the map's business and is never blocked here.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { check, whoAmong, askFileName, validOwners, isPaused, USE_MS } from "./owners.js";

export const mirrorPath = (appHome) => path.join(appHome, "data", "panel", "owners.json");
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

/** The map, or null when it is missing or not the shape panel-header writes. */
export function readOwners(appHome) {
  const o = readJson(mirrorPath(appHome));
  return validOwners(o) ? o : null;
}

/** {by, name, provider, role, quest, quests} for a herdr terminal over every quest it is in (owners.js whoAmong), else null. */
export function identify(appHome, terminal) {
  if (!terminal) return null;
  const root = path.join(appHome, "data", "herdr-swarm");
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return null; }
  return whoAmong(dirs.map((quest) => ({ quest, members: readJson(path.join(root, quest, "members.json")) })), terminal);
}

/** The MCP servers' gate: may this terminal act on a panel of this kind now? opts: {terminal, own?, tabId?}. */
export function gate(appHome, kind, { terminal, own = false, tabId } = {}) {
  const who = identify(appHome, terminal);
  if (!who) return { ok: true };
  try {
    const c = check(readOwners(appHome), { ...who, kind, own, tabId });
    return c.ok ? { ok: true } : { ok: false, reason: c.reason };
  } catch (e) { return { ok: false, reason: `The side panel's ownership check failed (${e?.message ?? e}); no drive of the person's tab.` }; }
}

/** One file per request in data/panel/ask/ (so two agents' asks never overwrite each other): written whole, then renamed.
 *  filed: the time in the file name. A report filed again keeps its `at` and needs a new one, or the header takes it for old. */
export function writeAskFile(appHome, req, filed = req.at ?? Date.now()) {
  const dir = path.join(appHome, "data", "panel", "ask");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
  const rand = crypto.randomBytes(4).toString("hex");
  const target = path.join(dir, askFileName(filed, rand));
  const tmp = path.join(dir, `.${rand}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(req, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, target);
  try {
    for (const n of fs.readdirSync(dir)) { // a day-old request is dead weight
      const f = path.join(dir, n);
      if (Date.now() - fs.statSync(f).mtimeMs > 86400000) fs.rmSync(f, { force: true });
    }
  } catch {}
  return target;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A width request (width.js) and panel-header's answer to it, null when nobody took it, or {lost} when it was taken and
 *  never answered (the panel was reloaded). panel-header takes the request within `ack` ms (and says so: {waiting}), and answers within `ms`, also when it waits for the person. Nothing is left behind. */
export async function askSize(appHome, req, { ack = 6000, ms = 20000 } = {}) {
  const ref = crypto.randomBytes(8).toString("hex"), dir = path.join(appHome, "data", "panel", "size"), file = path.join(dir, `${ref}.json`);
  try { for (const n of fs.readdirSync(dir)) if (Date.now() - fs.statSync(path.join(dir, n)).mtimeMs > 60000) fs.rmSync(path.join(dir, n), { force: true }); } catch { /* none yet */ }
  const ask = writeAskFile(appHome, { op: "size", ...req, ref, at: Date.now() }), start = Date.now();
  let taken = false;
  try {
    for (; Date.now() - start < (taken ? ms : ack); await sleep(25)) {
      const a = readJson(file);
      if (a && "ok" in a) return a;
      taken ||= Boolean(a);
    }
    return taken ? { lost: true } : null;
  } finally { for (const f of [ask, file]) fs.rmSync(f, { force: true }); }
}

const filed = new Map(); // "<terminal>|<kind>" -> when this process last filed a take for it
const REFILE_MS = 10000;
/** Acting in the person's Simulator is a drive: file a take when the map lists none for this agent (banner, row, log),
 *  at most once per 10 s while the header records it. So after a Take back and Allow, the next drive files a fresh take.
 *  Atelier's tools work on the agent's own canvas files, not the person's tab, so only the role rule applies to them (a
 *  drive of the person's Atelier tab is `open --canvas`, which the header records). */
export function drive(appHome, kind, { terminal } = {}, now = Date.now()) {
  const g = gate(appHome, kind, { terminal, own: kind === "atelier" });
  if (!g.ok || kind !== "simulator") return g;
  const key = `${terminal}|${kind}`;
  try {
    const who = identify(appHome, terminal);
    const listed = Object.values(readOwners(appHome)?.tabs ?? {}).some((t) => t?.driver === terminal && t.kind === kind);
    if (who && !listed && !(now - (filed.get(key) ?? -Infinity) < REFILE_MS)) {
      writeAskFile(appHome, { op: "take", id: kind, kind, at: now, terminal, ...who });
      filed.set(key, now);
    }
  } catch { /* the drive is allowed; recording it is best effort */ }
  return g;
}

/** The pause check (owners.js, "the pause"), for every door: MCP, `call` and the command line, in a quest or not. Call it
 *  before each action on a key; {ok: false, reason} means do nothing and give the agent the reason. It also files what the
 *  header needs: this agent uses that device or canvas (at most once a minute), or was refused (once per pause). No readable
 *  map: nothing is known to be paused. */
export function pauseGate(appHome, key, { terminal } = {}, now = Date.now()) {
  const o = readOwners(appHome), g = isPaused(o, key);
  const p = g.ok ? null : o.paused[key];
  const known = p ? p.held.some((h) => h.by === terminal && h.refused) : /^browser/.test(key) || now - (o?.uses?.[key]?.[terminal]?.at ?? -Infinity) < USE_MS / 5;
  const once = `${terminal}|${key}|${p?.at ?? "used"}`;
  if (terminal && !known && !(now - (filed.get(once) ?? -Infinity) < REFILE_MS)) {
    try {
      writeAskFile(appHome, { op: p ? "refused" : "used", key, at: now, terminal });
      filed.set(once, now);
    } catch { /* reporting it is best effort; the answer stands */ }
  }
  return g;
}

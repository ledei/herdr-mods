// What an agent's tools (herdr-panel, the MCP servers) know about the ownership map: who a terminal is in a quest, and
// whether a drive is allowed. Node only (fs). The map itself is written by panel-header into data/panel/owners.json.
// Safe by default: a missing or broken map, or a terminal that is in no quest, never blocks anyone.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { check, memberOf, askFileName } from "./owners.js";

export const mirrorPath = (appHome) => path.join(appHome, "data", "panel", "owners.json");
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

export function readOwners(appHome) {
  const o = readJson(mirrorPath(appHome));
  return o && typeof o === "object" && o.tabs ? o : { tabs: {}, quests: {}, earlier: [] };
}

/** {by, name, provider, role, quest} for a herdr terminal that is the coordinator or a member of a swarm, else null. */
export function identify(appHome, terminal) {
  if (!terminal) return null;
  const root = path.join(appHome, "data", "herdr-swarm");
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return null; }
  for (const quest of dirs) {
    const who = memberOf(readJson(path.join(root, quest, "members.json")), terminal);
    if (who) return { ...who, quest };
  }
  return null;
}

/** The MCP servers' gate: may this terminal act on a panel of this kind now? opts: {terminal, own?, tabId?}. */
export function gate(appHome, kind, { terminal, own = false, tabId } = {}) {
  try {
    const who = identify(appHome, terminal);
    if (!who) return { ok: true };
    const c = check(readOwners(appHome), { ...who, kind, own, tabId });
    return c.ok ? { ok: true } : { ok: false, reason: c.reason };
  } catch { return { ok: true }; }
}

/** One file per request in data/panel/ask/ (so two agents' asks never overwrite each other): written whole, then renamed. */
export function writeAskFile(appHome, req) {
  const dir = path.join(appHome, "data", "panel", "ask");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
  const rand = crypto.randomBytes(4).toString("hex");
  const target = path.join(dir, askFileName(req.at ?? Date.now(), rand));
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

const filed = new Set(); // this process already filed its take for these
/** Acting in the person's Simulator is a drive: file a take the first time (banner, row, log). Atelier's tools work on the
 *  agent's own canvas files, not the person's tab, so only the role rule applies to them (a drive of the person's Atelier
 *  tab is `open --canvas`, which the header records). */
export function drive(appHome, kind, { terminal } = {}) {
  const g = gate(appHome, kind, { terminal, own: kind === "atelier" });
  if (!g.ok || kind !== "simulator" || filed.has(`${terminal}|${kind}`)) return g;
  try {
    const who = identify(appHome, terminal);
    if (who && !Object.values(readOwners(appHome).tabs).some((t) => t.driver === terminal && t.kind === kind)) {
      writeAskFile(appHome, { op: "take", id: kind, kind, at: Date.now(), terminal, ...who });
      filed.add(`${terminal}|${kind}`);
    }
  } catch { /* the drive is allowed; recording it is best effort */ }
  return g;
}

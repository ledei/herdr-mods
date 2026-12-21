// What an agent's tools (herdr-panel, the MCP servers) know about the ownership map: who a terminal is in a quest, and
// whether a drive is allowed. Node only (fs). The map itself is written by panel-header into data/panel/owners.json.
// Safe by default: a missing or broken map, or a terminal that is in no quest, never blocks anyone.
import fs from "node:fs";
import path from "node:path";
import { check, memberOf } from "./owners.js";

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

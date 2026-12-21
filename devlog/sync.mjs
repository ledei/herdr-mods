#!/usr/bin/env node
// Copies devlog/devlog.js into every folder listed in devlog/targets.json (paths from the repo root).
// --check: change nothing, exit 1 when a copy is missing or differs.
// Other workers may add folders to targets.json (for example herdr-chat, atelier).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const source = readFileSync(join(here, "devlog.js"), "utf8");
const targets = JSON.parse(readFileSync(join(here, "targets.json"), "utf8"));

export function stale() {
  return targets.filter((t) => {
    const f = join(root, t, "devlog.js");
    return !existsSync(f) || readFileSync(f, "utf8") !== source;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bad = stale();
  if (process.argv.includes("--check")) {
    for (const t of bad) console.error(`out of sync: ${t}/devlog.js`);
    process.exit(bad.length ? 1 : 0);
  }
  for (const t of targets) writeFileSync(join(root, t, "devlog.js"), source);
  console.log(`synced devlog.js into ${targets.length} folders`);
}

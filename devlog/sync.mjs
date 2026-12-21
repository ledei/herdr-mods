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
const redact = readFileSync(join(here, "redact.js"), "utf8");
const targets = JSON.parse(readFileSync(join(here, "targets.json"), "utf8"));

// [folder, file name, source text]: devlog.js and redact.js go into every target; redact.js also feeds the quest log (Node, so .mjs).
const copies = [
  ...targets.flatMap((t) => [[t, "devlog.js", source], [t, "redact.js", redact]]),
  ["swarm/lib", "redact.mjs", redact],
];

export function stale() {
  return copies.filter(([t, name, text]) => {
    const f = join(root, t, name);
    return !existsSync(f) || readFileSync(f, "utf8") !== text;
  }).map(([t, name]) => `${t}/${name}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bad = stale();
  if (process.argv.includes("--check")) {
    for (const t of bad) console.error(`out of sync: ${t}`);
    process.exit(bad.length ? 1 : 0);
  }
  for (const [t, name, text] of copies) writeFileSync(join(root, t, name), text);
  console.log(`synced ${copies.length} files`);
}

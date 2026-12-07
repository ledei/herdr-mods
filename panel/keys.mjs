// Merges a package's keys.json into the person's Herdr keys.json (install.sh runs it):
//   node keys.mjs <home>/keys.json <package>/keys.json
// New keys are added. A key the person already uses for something else (in global or the same section) is replaced
// only when they answer y on stdin; no answer (not a terminal, or Enter) keeps theirs. The old file is kept as
// keys.json.bak-<time> before the first change. No keys.json yet: nothing is written (Herdr's file holds its default
// keys too, and a file with only ours would drop them), and it prints what to add.
import fs from "node:fs";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

// "shift-cmd-b" and "cmd-shift-b" are the same chord.
const norm = (chord) => { const p = chord.toLowerCase().split("-"), key = p.pop(); return [...p.sort(), key].join("-"); };
const lookup = (section, chord) => Object.entries(section ?? {}).find(([k]) => norm(k) === norm(chord));

/** {keys (the merged copy), added, same, conflicts, shadowed}; replace(conflict) says yes to one conflict. */
export function mergeKeys(user, ours, replace = () => false) {
  const keys = structuredClone(user), added = [], same = [], conflicts = [], shadowed = [];
  for (const [section, binds] of Object.entries(ours)) {
    for (const [key, action] of Object.entries(binds)) {
      const own = lookup(keys[section], key), global = lookup(keys.global, key);
      const clash = own && own[1] !== action ? [own, section] : !own && global && global[1] !== action ? [global, "global"] : null;
      if (lookup(keys.terminal, key)) shadowed.push({ section, key });
      if (own && own[1] === action) { same.push({ section, key }); continue; }
      if (clash) {
        const c = { section, key, action, theirs: clash[0][1], where: clash[1] };
        conflicts.push(c);
        if (!replace(c)) continue;
        if (own) delete keys[section][own[0]];
      } else added.push({ section, key, action });
      (keys[section] ??= {})[key] = action;
    }
  }
  return { keys, added, same, conflicts, shadowed };
}

async function main([file, oursFile]) {
  const ours = JSON.parse(fs.readFileSync(oursFile, "utf8"));
  if (!fs.existsSync(file)) {
    console.log(`No ${file} yet (start Herdr once to make it). Then run this again, or add these keys to it:\n${JSON.stringify(ours, null, 2)}`);
    return;
  }
  const text = fs.readFileSync(file, "utf8"), user = JSON.parse(text);
  const yes = new Set(), conflicts = mergeKeys(user, ours).conflicts;
  if (conflicts.length) {
    const rl = readline.createInterface({ input: process.stdin }), lines = rl[Symbol.asyncIterator]();
    for (const c of conflicts) {
      process.stdout.write(`${c.key} is your key for ${c.theirs} (${c.where}). Use it for ${c.action} in ${c.section}? [y/N] `);
      const { value = "" } = await lines.next();
      if (!process.stdin.isTTY) console.log(value);
      if (/^y(es)?$/i.test(value.trim())) yes.add(`${c.section} ${c.key}`);
    }
    rl.close();
  }
  const r = mergeKeys(user, ours, (c) => yes.has(`${c.section} ${c.key}`));
  for (const a of r.added) console.log(`Added ${a.key} (${a.action}) to ${a.section} in ${file}.`);
  for (const c of r.conflicts) {
    if (yes.has(`${c.section} ${c.key}`)) console.log(`Set ${c.key} to ${c.action} in ${c.section}.`);
    else console.log(`Kept your ${c.key} (${c.theirs}); to use it for ${c.action}, set it in "${c.section}" yourself.`);
  }
  for (const s of r.shadowed) console.log(`Note: your "terminal" section also binds ${s.key}, so it does not reach ${s.section} while a terminal has focus.`);
  if (JSON.stringify(r.keys) === JSON.stringify(user)) return;
  // A backup, then a new file renamed into place. (Herdr then treats keys.json as edited: new default keys from a
  // Herdr update are no longer added to it by itself.)
  fs.writeFileSync(`${file}.bak-${new Date().toISOString().replace(/\D/g, "").slice(0, 17)}`, text);
  fs.writeFileSync(`${file}.new`, JSON.stringify(r.keys, null, 2) + "\n");
  fs.renameSync(`${file}.new`, file);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));

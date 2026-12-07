// install.sh merges a package's keys.json into the person's: new keys are added, a key the person already uses for
// something else is replaced only on a yes.   node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mergeKeys } from "../keys.mjs";

const OURS = { "layout:herdr-mods": { "cmd-.": "layout.toggle:panel", "cmd-shift-b": "herdr-mods-tabs.browser" } };

test("new keys are added in their own section; nothing else changes", () => {
  const user = { global: { "ctrl-shift-t": "tab.new" }, "layout:browser": { "cmd-shift-b": "tabs-browser.browser" } };
  const r = mergeKeys(user, OURS);
  assert.deepEqual(r.keys, { ...user, "layout:herdr-mods": OURS["layout:herdr-mods"] });
  assert.deepEqual(r.added.map((a) => a.key), ["cmd-.", "cmd-shift-b"]);
  assert.deepEqual(r.conflicts, []);
  assert.equal(user["layout:herdr-mods"], undefined, "the input is not changed");
});

test("a second merge finds everything in place", () => {
  const r = mergeKeys(mergeKeys({ global: {} }, OURS).keys, OURS);
  assert.deepEqual([r.added, r.conflicts], [[], []]);
  assert.equal(r.same.length, 2);
});

test("a key the person uses for something else, in global or the same section, is a conflict, whatever the modifier order", () => {
  const user = { global: { "shift-cmd-b": "my.thing" }, "layout:herdr-mods": { "cmd-.": "other.cmd" } };
  const r = mergeKeys(user, OURS);
  assert.deepEqual(r.conflicts.map((c) => [c.key, c.theirs, c.where]), [["cmd-.", "other.cmd", "layout:herdr-mods"], ["cmd-shift-b", "my.thing", "global"]]);
  assert.deepEqual(r.keys, user, "a conflict is not written without a yes");
  const yes = mergeKeys(user, OURS, () => true);
  assert.deepEqual(yes.keys["layout:herdr-mods"], OURS["layout:herdr-mods"]);
  assert.equal(yes.keys.global["shift-cmd-b"], "my.thing", "global keeps the person's key; the layout's wins only in that layout");
});

test("a terminal key with the same chord shadows ours: a warning, not a conflict", () => {
  const r = mergeKeys({ terminal: { "cmd-.": "terminal" } }, OURS);
  assert.deepEqual(r.shadowed.map((s) => s.key), ["cmd-."]);
  assert.equal(r.keys["layout:herdr-mods"]["cmd-."], "layout.toggle:panel");
});

// The CLI install.sh runs: node keys.mjs <home keys.json> <package keys.json>, answers on stdin.
function cli(user, input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keys-"));
  const file = path.join(dir, "keys.json"), ours = path.join(dir, "ours.json");
  fs.writeFileSync(ours, JSON.stringify(OURS));
  if (user !== null) fs.writeFileSync(file, user);
  const out = execFileSync(process.execPath, [new URL("../keys.mjs", import.meta.url).pathname, file, ours], { input, encoding: "utf8" });
  const after = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const backups = fs.readdirSync(dir).filter((f) => f.startsWith("keys.json.bak"));
  fs.rmSync(dir, { recursive: true });
  return { out, after, backups };
}

test("cli: adds, backs up the old file once, and a second run writes nothing", () => {
  const first = cli('{ "global": { "ctrl-shift-t": "tab.new" } }', "");
  assert.equal(JSON.parse(first.after)["layout:herdr-mods"]["cmd-."], "layout.toggle:panel");
  assert.equal(first.backups.length, 1);
  assert.match(first.out, /Added cmd-\. /);
  const again = cli(first.after, "");
  assert.equal(again.after, first.after);
  assert.equal(again.backups.length, 0);
});

test("cli: a conflict is skipped without a yes (no input), replaced with one", () => {
  const user = '{ "global": { "cmd-shift-b": "my.thing" } }';
  const no = cli(user, "");
  assert.equal(JSON.parse(no.after)["layout:herdr-mods"]["cmd-shift-b"], undefined);
  assert.match(no.out, /Kept your cmd-shift-b/);
  const yes = cli(user, "y\n");
  assert.equal(JSON.parse(yes.after)["layout:herdr-mods"]["cmd-shift-b"], "herdr-mods-tabs.browser");
});

test("cli: no keys.json yet: none is made (Herdr's own defaults would be lost); it prints what to add", () => {
  const r = cli(null, "");
  assert.equal(r.after, null);
  assert.match(r.out, /layout:herdr-mods/);
});

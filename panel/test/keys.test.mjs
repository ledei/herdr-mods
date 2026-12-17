// install.sh merges a package's keys.json into the person's: new keys are added, a key the person already uses for
// something else is replaced only on a yes.   node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mergeKeys } from "../keys.mjs";

const OURS = { global: { "cmd-.": "mod.open:panel-toggle", "cmd-shift-b": "mod.open:panel-browser" } };

test("new keys are added in their own section; nothing else changes", () => {
  const user = { global: { "ctrl-shift-t": "tab.new" }, "layout:kaiju": { "cmd-b": "kaiju.toggle" } };
  const r = mergeKeys(user, OURS);
  assert.deepEqual(r.keys, { ...user, global: { ...user.global, ...OURS.global } });
  assert.deepEqual(r.added.map((a) => a.key), ["cmd-.", "cmd-shift-b"]);
  assert.deepEqual(r.conflicts, []);
  assert.equal(user.global["cmd-."], undefined, "the input is not changed");
});

test("a second merge finds everything in place", () => {
  const r = mergeKeys(mergeKeys({ global: {} }, OURS).keys, OURS);
  assert.deepEqual([r.added, r.conflicts], [[], []]);
  assert.equal(r.same.length, 2);
});

test("a key the person uses for something else is a conflict, whatever the modifier order; a yes replaces it", () => {
  const user = { global: { "shift-cmd-b": "my.thing", "cmd-.": "other.cmd" } };
  const r = mergeKeys(user, OURS);
  assert.deepEqual(r.conflicts.map((c) => [c.key, c.theirs, c.where]), [["cmd-.", "other.cmd", "global"], ["cmd-shift-b", "my.thing", "global"]]);
  assert.deepEqual(r.keys, user, "a conflict is not written without a yes");
  const yes = mergeKeys(user, OURS, () => true);
  assert.deepEqual(yes.keys.global, OURS.global, "one binding per chord: the person's spelling goes");
});

test("a terminal key with the same chord shadows ours: a warning, not a conflict", () => {
  const r = mergeKeys({ terminal: { "cmd-.": "terminal" } }, OURS);
  assert.deepEqual(r.shadowed.map((s) => s.key), ["cmd-."]);
  assert.equal(r.keys.global["cmd-."], "mod.open:panel-toggle");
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
  assert.equal(JSON.parse(first.after).global["cmd-."], "mod.open:panel-toggle");
  assert.equal(first.backups.length, 1);
  assert.match(first.out, /Added cmd-\. /);
  const again = cli(first.after, "");
  assert.equal(again.after, first.after);
  assert.equal(again.backups.length, 0);
});

test("cli: a conflict is skipped without a yes (no input), replaced with one", () => {
  const user = '{ "global": { "cmd-shift-b": "my.thing" } }';
  const no = cli(user, "");
  assert.equal(JSON.parse(no.after).global["cmd-shift-b"], "my.thing");
  assert.match(no.out, /Kept your cmd-shift-b/);
  const yes = cli(user, "y\n");
  assert.equal(JSON.parse(yes.after).global["cmd-shift-b"], "mod.open:panel-browser");
});

test("cli: no keys.json yet: none is made (Herdr's own defaults would be lost); it prints what to add", () => {
  const r = cli(null, "");
  assert.equal(r.after, null);
  assert.match(r.out, /mod\.open:panel-toggle/);
});

test("shipped panel/keys.json binds cmd-shift-g to panel-prs and merges cleanly", () => {
  const shipped = JSON.parse(fs.readFileSync(new URL("../keys.json", import.meta.url), "utf8"));
  assert.equal(shipped.global["cmd-shift-g"], "mod.open:panel-prs");
  const r = mergeKeys({ global: {} }, shipped);
  assert.equal(r.keys.global["cmd-shift-g"], "mod.open:panel-prs");
  assert.deepEqual(r.conflicts, []);
});

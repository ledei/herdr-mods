// The Quest panel's Tabs view keeps its own copy of panel/lib/owners.js (a mod cannot import another's files).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("swarm/mod/owners.js is the same file as panel/lib/owners.js", () => {
  assert.equal(fs.readFileSync(new URL("../mod/owners.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../../panel/lib/owners.js", import.meta.url), "utf8"));
});

test("Quest Tabs lists the members' own agent browser tabs with Open (rows from owners.js ownRows)", () => {
  const view = fs.readFileSync(new URL("../mod/tabs-view.js", import.meta.url), "utf8");
  assert.match(view, /ownRows\(shared\("browser\.tabs"\)\?\.agents/);
  assert.match(view, /"Open", \(\) => ask\(\{ op: "select", id: r\.id \}\)/);
  const main = fs.readFileSync(new URL("../mod/main.js", import.meta.url), "utf8");
  assert.match(main, /renderTabs\(st\.swarmId, p, st\.allNodes\)/);
});

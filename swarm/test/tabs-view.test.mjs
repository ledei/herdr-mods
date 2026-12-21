// The Quest panel's Tabs view keeps its own copy of panel/lib/owners.js (a mod cannot import another's files).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("swarm/mod/owners.js is the same file as panel/lib/owners.js", () => {
  assert.equal(fs.readFileSync(new URL("../mod/owners.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../../panel/lib/owners.js", import.meta.url), "utf8"));
});

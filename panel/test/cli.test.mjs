// herdr-panel take / release / list, the identity an agent has in a quest, and the MCP gate.   node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCli, writePanelAsk } from "../bin/herdr-panel.mjs";
import { identify, readOwners, gate, mirrorPath } from "../lib/guard.mjs";
import { emptyOwners, take, takeBack, setAllow } from "../lib/owners.js";

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-"));
  const q = path.join(h, "data", "herdr-swarm", "gate");
  fs.mkdirSync(q, { recursive: true });
  fs.writeFileSync(path.join(q, "members.json"), JSON.stringify({ swarmId: "gate", coordinator: { name: "coordinator", terminal: "t1" },
    members: { "fe-dev": { name: "fe-dev", role: "worker", provider: "claude", terminal: "t21" }, "reviewer-1": { name: "reviewer-1", role: "reviewer", provider: "agy", terminal: "t22" } } }));
  return h;
}
const mirror = (h, o) => { fs.mkdirSync(path.dirname(mirrorPath(h)), { recursive: true }); fs.writeFileSync(mirrorPath(h), JSON.stringify(o)); };
const asks = (h) => fs.readdirSync(path.join(h, "data", "panel", "ask")).filter((n) => n.endsWith(".json")).sort();

test("identify: a terminal is a worker, reviewer or the coordinator of a quest; unknown is nobody", () => {
  const h = home();
  assert.deepEqual(identify(h, "t21"), { by: "t21", name: "fe-dev", provider: "claude", role: "worker", quest: "gate", quests: ["gate"] });
  assert.equal(identify(h, "t22").role, "reviewer");
  assert.equal(identify(h, "t1").role, "coordinator");
  assert.equal(identify(h, "t99"), null);
  assert.equal(identify(h, null), null);
});

test("take without permission is refused by the CLI and writes no request", () => {
  const h = home();
  mirror(h, setAllow(emptyOwners(), "gate", false));
  const r = runCli(["take", "browser", "--home", h], { HC_TERMINAL_ID: "t21" });
  assert.equal(r.code, 1);
  assert.match(r.err, /turned off agent drives/);
  assert.equal(fs.existsSync(path.join(h, "data", "panel", "ask")), false);
});

test("take after the person took the tab back is refused; a reviewer is refused for Atelier", () => {
  const h = home();
  const o = takeBack(take(emptyOwners(), { by: "t21", name: "fe-dev", quest: "gate", tabId: "browser:1", kind: "browser" }, 1).owners, "browser:1", 2).owners;
  mirror(h, o);
  assert.match(runCli(["take", "browser", "--home", h], { HC_TERMINAL_ID: "t21" }).err, /took this tab back/);
  assert.match(runCli(["take", "atelier", "--home", h], { HC_TERMINAL_ID: "t22" }).err, /approved designs in the Plan tab/);
});

test("take, release: allowed takes write one file each; two at once leave two files", () => {
  const h = home();
  assert.match(runCli(["take", "browser", "--home", h], { HC_TERMINAL_ID: "t21" }).err, /ownership map/, "no map: no take");
  mirror(h, emptyOwners());
  const a = runCli(["take", "browser", "--why", "checking export", "--home", h], { HC_TERMINAL_ID: "t21" });
  const b = runCli(["take", "simulator", "--home", h], { HC_TERMINAL_ID: "t22" });
  assert.equal(a.code, 0); assert.equal(b.code, 0);
  assert.equal(asks(h).length, 2);
  // Two takes in the same millisecond sort by chance, so find the browser's by its id.
  const first = asks(h).map((n) => JSON.parse(fs.readFileSync(path.join(h, "data", "panel", "ask", n), "utf8"))).find((r) => r.id === "browser");
  assert.deepEqual({ op: first.op, id: first.id, by: first.by, name: first.name, quest: first.quest, role: first.role, why: first.why },
    { op: "take", id: "browser", by: "t21", name: "fe-dev", quest: "gate", role: "worker", why: "checking export" });
  assert.equal(runCli(["release", "browser:1", "--home", h], { HC_TERMINAL_ID: "t21" }).code, 0);
  assert.equal(asks(h).length, 3);
});

test("take needs an agent in a quest; release needs a tab", () => {
  const h = home();
  assert.match(runCli(["take", "browser", "--home", h], { HC_TERMINAL_ID: "t99" }).err, /not part of a quest/);
  assert.match(runCli(["take", "browser", "--home", h], {}).err, /HC_TERMINAL_ID/);
  assert.match(runCli(["release", "--home", h], { HC_TERMINAL_ID: "t21" }).err, /tab/);
});

test("list prints this quest's tabs from the mirror", () => {
  const h = home();
  mirror(h, take(emptyOwners(), { by: "t21", name: "fe-dev", provider: "claude", role: "worker", quest: "gate", tabId: "browser:1", kind: "browser", label: "Example: Admin" }, Date.now()).owners);
  const out = JSON.parse(runCli(["list", "--home", h], { HC_TERMINAL_ID: "t21" }).out);
  assert.equal(out.quest, "gate");
  assert.deepEqual(out.inUse.map((r) => [r.agent, r.mode]), [["fe-dev", "driving yours"]]);
});

test("open keeps working and now writes one file per request (legacy ask.json is still read by the header)", () => {
  const h = home();
  const r = runCli(["open", "quest", "--home", h], { HC_TERMINAL_ID: "t21" });
  assert.equal(r.code, 0);
  assert.equal(asks(h).length, 1);
  assert.equal(fs.existsSync(path.join(h, "data", "panel", "ask.json")), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h, "data", "panel", "ask", asks(h)[0]), "utf8")).by, "t21", "an open by an agent says who");
  assert.equal(typeof writePanelAsk, "function");
});

test("gate (what the MCP servers call): refuses a drive the map does not allow, passes everything else", () => {
  const h = home();
  assert.equal(gate(h, "browser", { terminal: "t21" }).ok, false, "no map yet: no drive of the person's tab (fail closed)");
  assert.equal(gate(h, "browser", { terminal: "t21", own: true }).ok, true, "its own tab needs no map");
  mirror(h, setAllow(emptyOwners(), "gate", false));
  const off = gate(h, "browser", { terminal: "t21" });
  assert.equal(off.ok, false); assert.match(off.reason, /turned off/);
  assert.equal(gate(h, "browser", { terminal: "t21", own: true }).ok, true, "its own tab is never refused");
  assert.equal(gate(h, "browser", { terminal: "t99" }).ok, true, "not an agent of a quest");
  assert.equal(gate(h, "browser", {}).ok, true, "no terminal at all");
  mirror(h, emptyOwners());
  assert.equal(gate(h, "simulator", { terminal: "t22" }).ok, true, "a reviewer may drive the Simulator");
  assert.match(gate(h, "atelier", { terminal: "t22" }).reason, /Plan tab/);
  fs.writeFileSync(mirrorPath(h), "{not json");
  assert.match(gate(h, "browser", { terminal: "t21" }).reason, /ownership map/, "a broken mirror refuses the drive");
  assert.equal(gate(h, "browser", { terminal: "t99" }).ok, true, "and still never blocks a terminal in no quest");
  assert.equal(readOwners(h), null);
});

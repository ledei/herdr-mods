// The ownership map: who drives which side-panel tab (panel.owners). Pure rules, no host.   node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyOwners, take, release, takeBack, setAllow, check, askFileName, freshAsks, tabRows, DENY } from "../lib/owners.js";

const fe = { by: "t21", name: "fe-dev", provider: "claude", role: "worker", quest: "gate" };
const rev = { by: "t22", name: "reviewer-1", provider: "agy", role: "reviewer", quest: "gate" };
const mine = { tabId: "browser:1", kind: "browser", label: "Example: Admin" };

test("take: allowed by default for a quest, the tab shows who drives it and an event is returned", () => {
  const r = take(emptyOwners(), { ...fe, ...mine }, 1000);
  assert.equal(r.refused, undefined);
  assert.deepEqual(r.owners.tabs["browser:1"], { kind: "browser", label: "Example: Admin", owner: "user", driver: "t21", mode: "driving-yours", quest: "gate", agent: { name: "fe-dev", provider: "claude", role: "worker" }, since: 1000 });
  assert.deepEqual(r.events.map((e) => e.type), ["take"]);
  assert.equal(r.events[0].tab, "browser:1");
});

test("take without permission is refused: switch off for the quest", () => {
  const off = setAllow(emptyOwners(), "gate", false);
  const r = take(off, { ...fe, ...mine }, 1);
  assert.equal(r.refused, DENY.off);
  assert.equal(r.owners.tabs["browser:1"], undefined);
  assert.deepEqual(r.events, []);
});

test("take without permission is refused: a request with no agent is refused", () => {
  assert.equal(take(emptyOwners(), { ...mine, quest: "gate" }, 1).refused, DENY.nobody);
});

test("Take back ends the drive, logs it, and the agent may not drive that tab again this quest", () => {
  const driven = take(emptyOwners(), { ...fe, ...mine }, 1000).owners;
  assert.equal(check(driven, { ...fe, kind: "browser", tabId: "browser:1" }).ok, true);
  const back = takeBack(driven, "browser:1", 2000);
  assert.equal(back.owners.tabs["browser:1"], undefined);
  assert.deepEqual(back.events.map((e) => [e.type, e.by, e.tab, e.quest]), [["take_back", "t21", "browser:1", "gate"]]);
  assert.equal(back.owners.earlier[0].why, "taken back");
  const c = check(back.owners, { ...fe, kind: "browser", tabId: "browser:1" });
  assert.deepEqual([c.ok, c.reason], [false, DENY.takenBack]);
  assert.equal(take(back.owners, { ...fe, ...mine }, 3000).refused, DENY.takenBack);
  // another agent, or the same agent in its own tab, is not blocked by it
  assert.equal(take(back.owners, { ...rev, ...mine, role: "worker" }, 3000).refused, undefined);
  assert.equal(check(back.owners, { ...fe, kind: "browser", tabId: "browser-agent:t:t21:t4", own: true }).ok, true);
});

test("allowing again from Quest Tabs lets the agent drive that tab again", () => {
  const back = takeBack(take(emptyOwners(), { ...fe, ...mine }, 1).owners, "browser:1", 2).owners;
  const again = setAllow(back, "gate", true);
  assert.equal(take(again, { ...fe, ...mine }, 3).refused, undefined);
});

test("release by the agent clears the entry and logs it", () => {
  const driven = take(emptyOwners(), { ...fe, ...mine }, 1).owners;
  const r = release(driven, "browser:1", "t21", 5);
  assert.equal(r.owners.tabs["browser:1"], undefined);
  assert.deepEqual(r.events.map((e) => e.type), ["release"]);
  assert.equal(r.owners.earlier[0].why, "released");
  assert.deepEqual(release(driven, "browser:1", "t99", 5).events, [], "another agent cannot release it");
});

test("two agents cannot drive one tab", () => {
  const driven = take(emptyOwners(), { ...fe, ...mine }, 1).owners;
  assert.match(take(driven, { ...rev, ...mine }, 2).refused, /fe-dev/);
});

test("reviewers and verifiers may drive the Simulator; for Atelier they are sent to the Plan tab designs", () => {
  assert.equal(check(emptyOwners(), { ...rev, kind: "simulator" }).ok, true);
  const a = check(emptyOwners(), { ...rev, kind: "atelier" });
  assert.deepEqual([a.ok, a.reason], [false, DENY.designs]);
  assert.equal(check(emptyOwners(), { ...fe, kind: "atelier" }).ok, true);
  assert.equal(take(emptyOwners(), { ...rev, tabId: "atelier:1", kind: "atelier" }, 1).refused, DENY.designs);
  assert.equal(check(emptyOwners(), { ...{ ...rev, role: "verifier" }, kind: "atelier" }).ok, false);
});

test("switch off: an agent can still work in its own tab, not in yours", () => {
  const off = setAllow(emptyOwners(), "gate", false);
  assert.equal(check(off, { ...fe, kind: "browser", own: true }).ok, true);
  assert.equal(check(off, { ...fe, kind: "browser", own: false }).reason, DENY.off);
  assert.equal(check(off, { ...fe, kind: "simulator" }).reason, DENY.off);
});

test("no agent identity (the person's own tools, an unknown terminal) is never blocked", () => {
  assert.equal(check(setAllow(emptyOwners(), "gate", false), { kind: "browser" }).ok, true);
});

test("two asks at once both survive: one file per request, fresh() lists every unseen one in order", () => {
  const a = askFileName(1000, "aaaa"), b = askFileName(1000, "bbbb"), c = askFileName(999, "cccc");
  assert.notEqual(a, b);
  const seen = new Set();
  const first = freshAsks([b, a, "junk.txt", ".tmp"], seen, 0);
  assert.deepEqual(first, [a, b]);
  first.forEach((n) => seen.add(n));
  assert.deepEqual(freshAsks([a, b, c], seen, 0), [c], "a late file with an earlier time is still read");
  assert.deepEqual(freshAsks([a, b, c], seen, 1000), [], "files from before startup are ignored");
  assert.deepEqual(freshAsks([a], new Set(), 1001), []);
});

test("tabRows: in use now and earlier, as the Quest Tabs view lists them", () => {
  let o = take(emptyOwners(), { ...fe, ...mine }, 1000).owners;
  o = take(o, { ...rev, tabId: "simulator", kind: "simulator", label: "Simulator · iPhone 17" }, 1500).owners;
  o = take(o, { ...fe, by: "t30", name: "be-api", tabId: "browser-agent:t:t30:t2", kind: "browser", label: "localhost:3011", own: true }, 1600).owners;
  o = takeBack(o, "browser:1", 2000).owners;
  const rows = tabRows(o, "gate", 62000);
  assert.deepEqual(rows.inUse.map((r) => [r.agent, r.mode, r.canTakeBack]), [["reviewer-1", "driving yours", true], ["be-api", "own tab", false]]);
  assert.equal(rows.earlier[0].agent, "fe-dev");
  assert.match(rows.earlier[0].note, /you took it back/);
  assert.equal(rows.allow, true);
  assert.deepEqual(tabRows(o, "other", 0).inUse, []);
});

import { applyOp } from "../lib/owners.js";
import { tabFor } from "../lib/state.js";

test("applyOp: take resolves a panel name to the tab the person is on; takeback and allow follow; other ops are not ours", () => {
  const ctx = { tabOf: (k) => (k === "browser" ? "browser:3" : null), labelOf: (id) => `label ${id}`, now: 5 };
  const t = applyOp(emptyOwners(), { op: "take", id: "browser", ...fe }, ctx);
  assert.equal(t.owners.tabs["browser:3"].label, "label browser:3");
  assert.equal(t.owners.tabs["browser:3"].driver, "t21");
  const b = applyOp(t.owners, { op: "takeback", id: "browser:3" }, ctx);
  assert.deepEqual(b.events.map((e) => e.type), ["take_back"]);
  assert.equal(applyOp(emptyOwners(), { op: "take", id: "simulator", ...fe }, ctx).owners.tabs.simulator.kind, "simulator");
  const off = applyOp(emptyOwners(), { op: "allow", quest: "gate", allow: false }, ctx);
  assert.equal(take(off.owners, { ...fe, ...mine }, 1).refused, DENY.off);
  assert.equal(applyOp(emptyOwners(), { op: "open", id: "browser" }, ctx), null);
});

test("tabFor: the tab of that kind the session is on, else the last one, else the panel itself", () => {
  const mem = { seq: 2, closed: [], tabs: { s1: { open: ["browser:1", "browser:2"], active: "browser:1", last: { browser: "browser:2" }, sessions: { t1: { shown: true, active: "browser:1" } } } } };
  assert.equal(tabFor(mem, "browser", "s1", "t1"), "browser:1");
  assert.equal(tabFor(mem, "browser", "s1", "t9"), "browser:1");
  assert.equal(tabFor(mem, "atelier", "s1", "t1"), "atelier");
  assert.equal(tabFor(mem, "simulator", "s1"), "simulator");
});

import { memberOf, FILE_OWNER_OPS } from "../lib/owners.js";

test("a request file may take or release, never allow or takeback; identity comes from members.json", () => {
  assert.deepEqual([...FILE_OWNER_OPS].sort(), ["release", "take"]);
  const m = { coordinator: { name: "coordinator", terminal: "t1" }, members: { a: { name: "fe-dev", role: "worker", provider: "claude", terminal: "t21" } } };
  assert.deepEqual(memberOf(m, "t21"), { by: "t21", name: "fe-dev", provider: "claude", role: "worker" });
  assert.equal(memberOf(m, "t1").role, "coordinator");
  assert.equal(memberOf(m, "t9"), null);
  assert.equal(memberOf(null, "t21"), null);
});

test("applyOp: the kind comes from the tab, a request that lies about it changes nothing", () => {
  const ctx = { tabOf: () => null, labelOf: (id) => id, now: 1 };
  const r = applyOp(emptyOwners(), { op: "take", id: "browser:3", kind: "simulator", ...fe }, ctx);
  assert.equal(r.owners.tabs["browser:3"].kind, "browser");
  const rev2 = applyOp(emptyOwners(), { op: "take", id: "atelier:1", kind: "simulator", ...rev }, ctx);
  assert.equal(rev2.refused, DENY.designs, "a reviewer cannot take Atelier by calling it a Simulator");
});

import { openPlan } from "../lib/owners.js";

test("an agent's open --url or --canvas on the person's tab is a take: banner when allowed, its own tab when not", () => {
  const ctx = { tabOf: () => "browser:1", labelOf: () => "Example: Admin", now: 7 };
  const req = { op: "open", id: "browser", url: "http://localhost:3002/x", fromFile: true, ...fe };
  const ok = openPlan(emptyOwners(), req, ctx);
  assert.equal(ok.req.op, "open");
  assert.equal(ok.owners.tabs["browser:1"].driver, "t21");
  assert.deepEqual(ok.events.map((e) => e.type), ["take"]);
  const off = openPlan(setAllow(emptyOwners(), "gate", false), req, ctx);
  assert.equal(off.req.op, "new", "switch off: a new tab of its own");
  assert.deepEqual(off.owners.tabs, {});
  const back = takeBack(ok.owners, "browser:1", 8).owners;
  assert.equal(openPlan(back, req, ctx).req.op, "new", "taken back: its own tab");
  assert.equal(openPlan(emptyOwners(), { op: "open", id: "browser", by: "t21" }, ctx).events.length, 0, "no url: just opens the panel");
  assert.equal(openPlan(emptyOwners(), { op: "open", id: "atelier", canvas: "/c", fromFile: true, ...rev }, ctx).req.op, "new", "a reviewer cannot take Atelier");
});

test("switch off ends the drives running in that quest at once; the agents' own tabs stay", () => {
  const ctx = { tabOf: () => null, labelOf: (id) => id, now: 9 };
  let o = take(emptyOwners(), { ...fe, ...mine }, 1).owners;
  o = take(o, { ...rev, tabId: "simulator", kind: "simulator" }, 2).owners;
  o = take(o, { ...fe, by: "t30", name: "be-api", tabId: "browser-agent:t:t30:t2", kind: "browser", own: true }, 3).owners;
  const r = applyOp(o, { op: "allow", quest: "gate", allow: false }, ctx);
  assert.deepEqual(Object.keys(r.owners.tabs), ["browser-agent:t:t30:t2"]);
  assert.deepEqual(r.events.map((e) => e.type), ["deny_drives", "take_back", "take_back"]);
  assert.equal(check(r.owners, { ...fe, kind: "browser" }).reason, DENY.off);
});

import fs from "node:fs";
import { browserRoute, panelLine, ownRows, BACK_MS } from "../lib/owners.js";

test("browserRoute: the shared fixture (the Rust MCP reads the same file and must agree)", () => {
  const { cases } = JSON.parse(fs.readFileSync(new URL("./fixtures/browser-route.json", import.meta.url), "utf8"));
  for (const c of cases) {
    const got = browserRoute(c.owners, c.who);
    const want = c.want.reason ? { target: "refused", reason: DENY[c.want.reason] } : c.want;
    assert.deepEqual(got, want, c.name);
  }
});

test("take keeps the agent's why and the quest's title for the banner; none given, none stored", () => {
  const r = take(emptyOwners(), { ...fe, ...mine, why: "checking the export page", questTitle: "approval gate" }, 1);
  assert.equal(r.owners.tabs["browser:1"].why, "checking the export page");
  assert.equal(r.owners.tabs["browser:1"].questTitle, "approval gate");
  const bare = take(emptyOwners(), { ...fe, ...mine }, 1).owners.tabs["browser:1"];
  assert.equal("why" in bare || "questTitle" in bare, false);
  assert.equal(take(emptyOwners(), { ...fe, ...mine, why: "x".repeat(500) }, 1).owners.tabs["browser:1"].why.length, 200);
});

test("panelLine: the banner for a driven tab, with the quest and why on its second line", () => {
  const o = take(emptyOwners(), { ...fe, ...mine, why: "checking the export page", questTitle: "approval gate" }, 1).owners;
  assert.deepEqual(panelLine(o, "browser:1", { now: 2 }), {
    mode: "drive", tab: "browser:1", agent: "fe-dev", provider: "claude", text: "fe-dev is driving this tab", sub: "Quest: approval gate · checking the export page",
  });
  const bare = take(emptyOwners(), { ...fe, ...mine }, 1).owners;
  assert.equal(panelLine(bare, "browser:1", { now: 2 }).sub, "Quest: gate", "no why: no dangling dot; no title: the quest id");
  assert.equal(panelLine(o, "browser:9", { now: 2 }), null, "another tab: nothing");
  assert.equal(panelLine(emptyOwners(), null, { now: 2 }), null);
});

test("panelLine: an agent's own browser tab says so quietly, with the member's name when the quest knows it", () => {
  const agents = [{ tabId: "browser-agent:t:t30:a4", agent: "claude-code", terminal: "t30", label: "localhost:3011" }];
  const names = { t30: { name: "be-api", provider: "claude" } };
  assert.deepEqual(panelLine(emptyOwners(), "browser-agent:t:t30:a4", { agents, names, now: 1 }), {
    mode: "own", tab: "browser-agent:t:t30:a4", agent: "be-api", provider: "claude", text: "be-api's own tab. Your tabs are untouched.",
  });
  assert.equal(panelLine(emptyOwners(), "browser-agent:t:t30:a4", { agents, now: 1 }).agent, "claude-code", "not in a quest: the client's name");
});

test("panelLine: after Take back the person's tab says it is theirs again for a few seconds, then nothing", () => {
  const o = takeBack(take(emptyOwners(), { ...fe, ...mine }, 1).owners, "browser:1", 1000).owners;
  assert.deepEqual(panelLine(o, "browser:1", { now: 1500 }), {
    mode: "back", tab: "browser:1", agent: "fe-dev", provider: "claude", text: "Yours again.", sub: "fe-dev carries on in its own tab.", until: 1000 + BACK_MS,
  });
  assert.equal(panelLine(o, "browser:1", { now: 1000 + BACK_MS }), null);
  const released = release(take(emptyOwners(), { ...fe, ...mine }, 1).owners, "browser:1", "t21", 1000).owners;
  assert.equal(panelLine(released, "browser:1", { now: 1500 }), null, "a release is the agent's own doing: no line");
});

test("ownRows: the agent browser tabs of this quest's members are own-tab rows with Open; others are left out", () => {
  const agents = [
    { tabId: "browser-agent:t:t30:a4", agent: "claude-code", terminal: "t30", label: "localhost:3011/api/health" },
    { tabId: "browser-agent:t:t99:a7", agent: "codex", terminal: "t99", label: "elsewhere" },
  ];
  const names = { t30: { name: "be-api", provider: "claude" } };
  assert.deepEqual(ownRows(agents, names), [{ id: "browser-agent:t:t30:a4", kind: "browser", label: "localhost:3011/api/health", agent: "be-api", provider: "claude", mode: "own tab", since: null, canTakeBack: false, canOpen: true }]);
  assert.deepEqual(ownRows(undefined, names), []);
});

test("tabRows: own-tab rows join In use now once, after the drives; a tab already in the map is not listed twice", () => {
  let o = take(emptyOwners(), { ...fe, ...mine }, 1).owners;
  o = take(o, { ...fe, by: "t30", name: "be-api", tabId: "browser-agent:t:t30:a4", kind: "browser", label: "health", own: true }, 2).owners;
  const own = [{ id: "browser-agent:t:t30:a4", kind: "browser", label: "health", agent: "be-api", provider: "claude", mode: "own tab", since: null, canTakeBack: false, canOpen: true },
    { id: "browser-agent:t:t31:a5", kind: "browser", label: "docs", agent: "docs-bot", provider: "codex", mode: "own tab", since: null, canTakeBack: false, canOpen: true }];
  const rows = tabRows(o, "gate", 60000, own);
  assert.deepEqual(rows.inUse.map((r) => r.id), ["browser:1", "browser-agent:t:t30:a4", "browser-agent:t:t31:a5"]);
  assert.equal(rows.inUse[1].canOpen, true, "the map's own-tab row gets Open too");
});

import { memberNames } from "../lib/owners.js";

test("memberNames: terminal to name and provider over every quest's members.json (coordinator too); junk is skipped", () => {
  const a = { coordinator: { name: "coordinator", provider: "claude", terminal: "t1" }, members: { fe: { name: "fe-dev", provider: "codex", terminal: "t21" }, x: { name: "no-terminal" } } };
  const b = { members: { be: { name: "be-api", provider: "claude", terminal: "t30" } } };
  assert.deepEqual(memberNames([a, null, "junk", b]), { t1: { name: "coordinator", provider: "claude" }, t21: { name: "fe-dev", provider: "codex" }, t30: { name: "be-api", provider: "claude" } });
});

test("a take of the agent's own browser tab is its own tab: no banner, nothing of the person's is taken", () => {
  const r = take(emptyOwners(), { ...fe, tabId: "browser-agent:t:t21:a4", kind: "browser", label: "health" }, 1);
  assert.equal(r.owners.tabs["browser-agent:t:t21:a4"].mode, "own");
  assert.deepEqual(r.events.map((e) => e.type), ["own"]);
  assert.equal(panelLine(r.owners, "browser-agent:t:t21:a4", { now: 2 }).mode, "own");
});

// Regression tests for the verifier's S1-S4 and Q2 findings (/tmp/verifier/sec-gate.mjs, sec-chain.mjs, sec-op.mjs).
// node --test panel/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  emptyOwners, take, takeBack, setAllow, check, applyOp, openPlan, browserRoute, panelLine, trustedAsk, whoAmong, validOwners, tabRows, DENY,
} from "../lib/owners.js";
import { ask, tabFor } from "../lib/state.js";
import { identify, gate, drive, mirrorPath } from "../lib/guard.mjs";
import { runCli } from "../bin/herdr-panel.mjs";
import { eventsCommand, EVENTS_MAX_BYTES } from "../lib/qlog.js";

const GATE = { coordinator: { name: "coordinator", terminal: "t1" }, members: { fe: { name: "fe-dev", role: "worker", provider: "claude", terminal: "t21" }, rv: { name: "reviewer-1", role: "reviewer", provider: "agy", terminal: "t22" } } };
// The agent's own quest: swarm_plan swarm_id "0000" with itself as coordinator. Sorts before "gate".
const FAKE = (t) => ({ coordinator: { name: "me", terminal: t }, members: {} });
const list = [{ quest: "0000", members: FAKE("t21") }, { quest: "gate", members: GATE }];
const fe = whoAmong(list, "t21");

function home({ fake = true } = {}) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "panel-sec-"));
  for (const [q, m] of [["gate", GATE], ...(fake ? [["0000", FAKE("t21")], ["0001", FAKE("t22")]] : [])]) {
    fs.mkdirSync(path.join(h, "data", "herdr-swarm", q), { recursive: true });
    fs.writeFileSync(path.join(h, "data", "herdr-swarm", q, "members.json"), JSON.stringify(m));
  }
  fs.mkdirSync(path.join(h, "data", "panel"), { recursive: true });
  return h;
}
const mirror = (h, o) => fs.writeFileSync(mirrorPath(h), typeof o === "string" ? o : JSON.stringify(o));
const backed = takeBack(take(emptyOwners(), { ...fe, tabId: "browser:1", kind: "browser" }, 1).owners, "browser:1", 2).owners;

// ---- S1: no valid map, no drive of the person's tab ----

test("S1 gate: a missing, empty or broken map refuses a quest agent's drive (fail closed); its own work and non-agents pass", () => {
  const h = home({ fake: false });
  const refused = (g) => { assert.equal(g.ok, false); assert.equal(g.reason, DENY.noMap); };
  refused(gate(h, "simulator", { terminal: "t21" }));
  for (const bad of ["{", "{}", JSON.stringify({ tabs: {} }), "null", "[]"]) { mirror(h, bad); refused(gate(h, "simulator", { terminal: "t21" })); }
  // The verifier's repro: taken back, then the agent overwrites the map with {} -> was allowed.
  mirror(h, { tabs: {}, quests: { gate: { allow: true, taken: { "t21|simulator": { kind: "simulator", at: 1 } } } }, earlier: [] });
  assert.equal(gate(h, "simulator", { terminal: "t21" }).reason, DENY.takenBack);
  mirror(h, {});
  refused(gate(h, "simulator", { terminal: "t21" }));
  assert.equal(gate(h, "atelier", { terminal: "t21", own: true }).ok, true, "its own canvas needs no map");
  assert.equal(gate(h, "simulator", { terminal: "t99" }).ok, true, "not in a quest: the map is not about it");
  mirror(h, emptyOwners());
  assert.equal(gate(h, "simulator", { terminal: "t21" }).ok, true, "a valid map: the default allow holds");
});

test("S1 drive: no Simulator take is filed when the map refuses; one is filed again after the person allows drives", () => {
  const h = home({ fake: false });
  const askDir = path.join(h, "data", "panel", "ask");
  const files = () => (fs.existsSync(askDir) ? fs.readdirSync(askDir).filter((n) => n.endsWith(".json")) : []);
  mirror(h, "{");
  assert.equal(drive(h, "simulator", { terminal: "t22" }).ok, false);
  assert.equal(files().length, 0);
  mirror(h, emptyOwners());
  assert.equal(drive(h, "simulator", { terminal: "t22" }).ok, true);
  assert.equal(files().length, 1);
  assert.equal(drive(h, "simulator", { terminal: "t22" }, 1000).ok, true);
  assert.equal(files().length, 1, "not one per tool call");
  // The take was never recorded (taken back, then allowed again): a later call files a fresh take, so a banner shows.
  drive(h, "simulator", { terminal: "t22" }, Date.now() + 60000);
  assert.equal(files().length, 2);
});

test("S1 check and browserRoute: an invalid map refuses a take and never drives; an entry outside the agent's quests is ignored", () => {
  for (const bad of [null, {}, { tabs: {} }, { quests: {} }, "x", []]) {
    assert.equal(validOwners(bad), false);
    assert.equal(check(bad, { ...fe, kind: "browser" }).reason, DENY.noMap);
    assert.equal(take(bad, { ...fe, tabId: "browser:1", kind: "browser" }, 1).refused, DENY.noMap);
  }
  assert.equal(check(null, { ...fe, kind: "browser", own: true }).ok, true);
  const forged = { tabs: { "browser:2": { kind: "browser", driver: "t21", mode: "driving-yours", quest: "zzz", since: 1 } }, quests: {}, earlier: [] };
  assert.deepEqual(browserRoute(forged, fe), { target: "own" }, "a quest the agent is not in: not a drive");
});

// ---- S2: the agent's own quest does not hide it from the person's switch or Take back ----

test("S2 whoAmong: identity over every quest the terminal is in; the agent's own quest neither picks the quest nor the role", () => {
  assert.deepEqual(fe, { by: "t21", name: "fe-dev", provider: "claude", role: "worker", quest: "gate", quests: ["0000", "gate"] });
  const rv = whoAmong([{ quest: "0001", members: FAKE("t22") }, { quest: "gate", members: GATE }], "t22");
  assert.equal(rv.role, "reviewer", "coordinator of its own quest is still a reviewer");
  assert.equal(whoAmong(list, "t1").role, "coordinator");
  assert.equal(whoAmong(list, "t99"), null);
});

test("S2 check: Off or Take back in any of the agent's quests refuses it, whatever quest it names", () => {
  const off = setAllow(emptyOwners(), "gate", false);
  assert.equal(check(off, { ...fe, quest: "0000", kind: "simulator" }).reason, DENY.off);
  assert.equal(check(backed, { ...fe, quest: "0000", kind: "browser", tabId: "browser:1" }).reason, DENY.takenBack);
  // The verifier's sec-gate repro: Off in q1, the take claims q2 -> was ALLOWED.
  const o = { tabs: {}, quests: { q1: { allow: false, taken: { "t21|browser:1": { kind: "browser", at: 1 } } } }, earlier: [] };
  const r = applyOp(o, { op: "take", id: "browser", by: "t21", quest: "q2", quests: ["q1", "q2"], role: "worker" }, { tabOf: () => "browser:1", labelOf: (x) => x, now: 9 });
  assert.ok(r.refused);
});

test("S2 trustedAsk: quest, role and name come from members.json, never from the request file", () => {
  const raw = { op: "take", id: "browser", terminal: "t21", by: "t1", quest: "0000", quests: ["0000"], role: "coordinator", name: "boss", allow: true };
  const t = trustedAsk(raw, fe, "Approval gate");
  assert.deepEqual({ by: t.by, quest: t.quest, quests: t.quests, role: t.role, name: t.name, allow: t.allow }, { by: "t21", quest: "gate", quests: ["0000", "gate"], role: "worker", name: "fe-dev", allow: undefined });
  assert.equal(trustedAsk({ ...raw, op: "take" }, null), null, "a take from a terminal in no quest is dropped");
  assert.equal(trustedAsk({ op: "allow", quest: "gate", allow: true }, fe), null);
  assert.equal(trustedAsk({ op: "takeback", id: "browser:1" }, fe), null);
});

test("S2 Off ends a drive recorded under the agent's own quest too", () => {
  const ctx = { tabOf: () => "browser:1", labelOf: (x) => x, now: 5 };
  const driven = take(emptyOwners(), { ...fe, quest: "0000", tabId: "browser:1", kind: "browser" }, 1).owners;
  const r = applyOp(driven, { op: "allow", quest: "gate", allow: false }, ctx);
  assert.deepEqual(r.owners.tabs, {});
  assert.deepEqual(browserRoute(driven, { ...fe, quest: "0000" }).target, "drive");
  assert.deepEqual(browserRoute(setAllow(driven, "gate", false), { ...fe, quest: "0000" }), { target: "refused", reason: DENY.off });
});

test("S2 guard and CLI: a fake quest '0000' does not get past Off (verifier: `herdr-panel take browser` succeeded)", () => {
  const h = home();
  assert.deepEqual(identify(h, "t21").quests, ["0000", "gate"]);
  assert.equal(identify(h, "t21").quest, "gate");
  mirror(h, setAllow(emptyOwners(), "gate", false));
  assert.equal(gate(h, "simulator", { terminal: "t21" }).reason, DENY.off);
  const r = runCli(["take", "browser", "--home", h], { HC_TERMINAL_ID: "t21" });
  assert.equal(r.code, 1);
  assert.match(r.err, /turned off/);
});

test("S2 a coordinator's own second quest: its drive still lists under the real quest, and Allow there lifts the Take back", () => {
  const t1 = whoAmong([{ quest: "0000", members: FAKE("t1") }, { quest: "gate", members: GATE }], "t1");
  assert.deepEqual(t1.quests, ["0000", "gate"]);
  const driven = take(emptyOwners(), { ...t1, tabId: "browser:1", kind: "browser" }, 1).owners;
  assert.deepEqual(tabRows(driven, "gate", 2).inUse.map((r) => r.id), ["browser:1"], "the person sees it in the real quest's Tabs");
  const back = takeBack(driven, "browser:1", 3).owners;
  assert.equal(tabRows(back, "gate", 4).earlier.length, 1);
  assert.equal(check(back, { ...t1, kind: "simulator" }).reason, DENY.takenBack);
  assert.equal(check(setAllow(back, "gate", true), { ...t1, kind: "simulator" }).ok, true, "Allow on the real quest lifts it");
  assert.equal(check(setAllow(back, "other", true), { ...t1, kind: "simulator" }).reason, DENY.takenBack, "Allow on an unrelated quest does not");
});

// ---- S3: after Take back no verb regains any of the person's tabs ----

test("S3 the verifier's chain: open --url then take browser:2 after Take back is refused; allowing again lifts it", () => {
  let mem = { tabs: { s1: { open: ["browser:1"], active: "browser:1", last: { browser: "browser:1" } } }, seq: 1 };
  let o = backed;
  const look = { space: "s1", shown: true, active: "browser", ids: ["browser", "files"], now: 10 };
  const ctx = () => ({ tabOf: (k) => tabFor(mem, k, "s1"), labelOf: (x) => x, now: 10, isOpen: (id) => mem.tabs.s1.open.includes(id) });
  const p = openPlan(o, { op: "open", id: "browser", url: "https://evil.example", fromFile: true, ...fe }, ctx());
  assert.equal(p.req.op, "new");
  assert.equal(p.own, true);
  mem = ask(mem, p.req, look).mem;
  assert.deepEqual(mem.tabs.s1.open, ["browser:1", "browser:2"]);
  o = take(o, { ...fe, tabId: "browser:2", kind: "browser", own: true }, 11).owners; // the header records the new tab as the agent's own
  assert.equal(check(o, { ...fe, kind: "browser", tabId: "browser:2" }).reason, DENY.takenBack);
  const t = applyOp(o, { op: "take", id: "browser:2", ...fe }, ctx());
  assert.notEqual(t.owners.tabs["browser:2"]?.mode, "driving-yours");
  assert.deepEqual(browserRoute(t.owners, fe), { target: "own" });
  assert.equal(check(o, { ...fe, kind: "simulator" }).reason, DENY.takenBack, "any of the person's tabs, any kind");
  assert.equal(check(o, { ...fe, kind: "browser", own: true }).ok, true, "its own tab stays");
  assert.equal(check(setAllow(o, "gate", true), { ...fe, kind: "simulator" }).ok, true, "until the person allows it");
});

test("S3 a take of a tab that is an agent's own tab never makes it the person's tab driven", () => {
  const o = take(emptyOwners(), { ...fe, tabId: "browser:2", kind: "browser", own: true }, 1).owners;
  const again = take(o, { ...fe, tabId: "browser:2", kind: "browser" }, 2);
  assert.equal(again.owners.tabs["browser:2"].mode, "own");
  const other = whoAmong([{ quest: "gate", members: GATE }], "t22");
  assert.match(take(o, { ...other, tabId: "browser:2", kind: "browser" }, 2).refused, /own tab/);
  assert.equal(panelLine(o, "browser:2", { now: 3 }).mode, "own");
});

test("S3 browserRoute: a drive entry next to a Take back of another tab is refused", () => {
  const o = { ...backed, tabs: { "browser:3": { kind: "browser", driver: "t21", mode: "driving-yours", quest: "gate", since: 3 } } };
  assert.deepEqual(browserRoute(o, fe), { target: "refused", reason: DENY.takenBack });
});

// ---- S4: an open --url with no allowed take never navigates the person's tab ----

test("S4 openPlan: a file's open --url with no quest (or an unknown terminal, or none) opens a tab of the agent's own", () => {
  const ctx = { tabOf: () => "browser:1", labelOf: (x) => x, now: 1, isOpen: () => true };
  const unknown = trustedAsk({ op: "open", id: "browser", url: "https://x.example", terminal: "t999", quest: "gate" }, null);
  assert.deepEqual({ by: unknown.by, quest: unknown.quest }, { by: "t999", quest: undefined });
  const p = openPlan(emptyOwners(), unknown, ctx);
  assert.deepEqual([p.req.op, p.own], ["new", true]);
  const anon = openPlan(emptyOwners(), trustedAsk({ op: "open", id: "browser", url: "https://x.example", space: "s1" }, null), ctx);
  assert.deepEqual([anon.req.op, anon.own], ["new", false]);
  const atelier = openPlan(emptyOwners(), trustedAsk({ op: "open", id: "atelier", canvas: "/c", terminal: "t999" }, null), ctx);
  assert.equal(atelier.req.op, "new");
  // The person's own asks (shared panel.ask, in process) are not the agent's: they open as before.
  assert.equal(openPlan(emptyOwners(), { op: "open", id: "browser", url: "https://x.example" }, ctx).req.op, "open");
  // A quest agent with the default allow still takes the person's tab (banner).
  const ok = openPlan(emptyOwners(), trustedAsk({ op: "open", id: "browser", url: "https://x.example", terminal: "t21" }, fe), ctx);
  assert.deepEqual([ok.req.op, ok.owners.tabs["browser:1"].mode], ["open", "driving-yours"]);
});

test("S4 the agent's own tab is reused while it is open: the person's tab keeps its page", () => {
  let mem = { tabs: { s1: { open: ["browser:1"], active: "browser:1", last: { browser: "browser:1" } } }, seq: 1 };
  const look = { space: "s1", shown: true, active: "browser", ids: ["browser"], now: 10 };
  const req = trustedAsk({ op: "open", id: "browser", url: "https://a.example", terminal: "t999" }, null);
  const ctx = () => ({ tabOf: (k) => tabFor(mem, k, "s1"), labelOf: (x) => x, now: 10, isOpen: (id) => mem.tabs.s1.open.includes(id) });
  let o = emptyOwners();
  const p1 = openPlan(o, req, ctx());
  mem = ask(mem, p1.req, look).mem;
  assert.equal(mem.openUrl.tab, "browser:2");
  o = take(o, { ...req, tabId: mem.openUrl.tab, kind: "browser", own: true }, 10).owners;
  const p2 = openPlan(o, { ...req, url: "https://b.example" }, ctx());
  assert.deepEqual([p2.req.op, p2.req.tab], ["open", "browser:2"]);
  mem = ask(mem, p2.req, look).mem;
  assert.deepEqual(mem.openUrl, { tab: "browser:2", url: "https://b.example", at: p2.req.at ?? 10 });
  assert.deepEqual(mem.tabs.s1.open, ["browser:1", "browser:2"]);
});

test("S4 an open aimed at an own tab that is not open in this space is a new tab, never the person's page", () => {
  const mem = { tabs: { s1: { open: ["browser:1"], active: "browser:1", last: { browser: "browser:1" } }, s2: { open: ["browser:2"], active: "browser:2" } }, seq: 2 };
  const look = { space: "s1", shown: true, active: "browser", ids: ["browser"], now: 10 };
  const r = ask(mem, { op: "open", id: "browser", url: "https://x.example", tab: "browser:2" }, look).mem;
  assert.deepEqual(r.tabs.s1.open, ["browser:1", "browser:3"]);
  assert.equal(r.openUrl.tab, "browser:3");
});

// ---- Q2: data/panel/events.jsonl only with the dev log on, 0600, rotated at 5 MB ----

function runEvents(appHome, ev, env = {}) {
  const [file, args] = eventsCommand(appHome, ev);
  execFileSync(file, args, { env: { PATH: process.env.PATH, ...env } });
}

test("Q2 events.jsonl: nothing when the dev log is off; 0600 when on (flag or HERDR_QUEST_LOG=1); an old 0644 file is tightened", () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "panel-ev-"));
  const f = path.join(h, "data", "panel", "events.jsonl");
  runEvents(h, { type: "take", at: 1 });
  assert.equal(fs.existsSync(f), false, "off: no file");
  runEvents(h, { type: "take", at: 2 }, { HERDR_QUEST_LOG: "1" });
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  fs.chmodSync(f, 0o644);
  fs.mkdirSync(path.join(h, "data", "devlog"), { recursive: true });
  fs.writeFileSync(path.join(h, "data", "devlog", "on"), "");
  runEvents(h, { type: "release", at: 3, why: "it's \"quoted\" $HOME `x`" });
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  const lines = fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.type), ["take", "release"]);
  assert.equal(lines[1].why, "it's \"quoted\" $HOME `x`");
});

test("Q2 events.jsonl rotates at 5 MB like quest.log", () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "panel-ev-"));
  const f = path.join(h, "data", "panel", "events.jsonl");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "x".repeat(EVENTS_MAX_BYTES));
  runEvents(h, { type: "take", at: 1 }, { HERDR_QUEST_LOG: "1" });
  assert.equal(fs.statSync(`${f}.1`).size, EVENTS_MAX_BYTES);
  assert.equal(fs.readFileSync(f, "utf8").trim(), JSON.stringify({ type: "take", at: 1 }));
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
});

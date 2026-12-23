// panel-header itself (the one writer of the map), run in node with a faked host: files in, map and `hc send` out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { host } from "./host.mjs";
import { emptyOwners, take, used, askFileName } from "../lib/owners.js";
const { default: PanelHeader } = await import("../mods/panel-header/main.js");

const TAB = "browser:1", SIM = "simulator:UDID-1", OWN = "browser-agent:g:a1";
const fe = { by: "t21", name: "fe-dev", provider: "codex", role: "worker", quest: "gate" };
const driven = take(emptyOwners(), { ...fe, tabId: TAB, kind: "browser" }, 1).owners;
const live = (...a) => a.map((address) => ({ address, state: "live", agent: "claude", status: "working", program: { key: "claude", name: "Claude Code", shell: false, agent: true } }));
const later = () => new Promise((r) => setTimeout(r, 5));
let n = 0;

function start(owners, { fresh = true, open = [TAB] } = {}) {
  const at = "/h/data/herdr-swarm/gate/members.json";
  if (fresh) Object.assign(host, { home: "/h", shared: {}, hc: [], runs: [], stored: { owners: JSON.stringify(owners), tabs: JSON.stringify({ seq: 5, closed: [], tabs: { s1: { open, active: open[0], last: {} } } }) },
    files: { [at]: JSON.stringify({ coordinator: { terminal: "t1", name: "coordinator" }, members: { fe: { name: "fe-dev", role: "worker", provider: "codex", terminal: "t21" } } }) }, terminals: live("t1", "t21", "t99") });
  host.spaces = [{ id: "s1", active: true, tabs: [{ id: "tab1", active: true }] }];
  host.panes = [{ pane: "p1", tab: "tab1", terminal: "t21" }];
  host.layout = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", active: "browser", children: ["browser", "atelier", "simulator", "prs"].map((id) => ({ id })) }] }] };
  const h = new PanelHeader(), cx = { notify() {}, spawn: (f) => { void f(cx); }, timer: { every() {} } };
  h.init({}, cx);
  h.look_ = async (ticks = 1) => { await h.scanAsks(); await later(); for (let i = 0; i < ticks; i++) h.tick(cx); await later(); };
  return h;
}
const file = (req, at = Date.now()) => { host.files[`/h/data/panel/ask/${askFileName(at, `a${++n}`)}`] = JSON.stringify({ at, ...req }); };
const map = () => JSON.parse(host.files["/h/data/panel/owners.json"]);

test("a helper's pause file, with no terminal, pauses the tab; the bar and the file mirror say so", async () => {
  const h = start(driven);
  file({ op: "pause", key: TAB, why: "person" });
  await h.look_();
  assert.equal(map().paused[TAB].why, "person");
  assert.equal(host.shared["panel.drive"].text, "fe-dev is paused");
  assert.equal(host.shared["panel.drive"].kind, "browser");
});

test("a pause file that could not be read is read again; one that is not JSON is not", async () => {
  const h = start(driven);
  file({ op: "pause", key: TAB, why: "person" });
  const f = Object.keys(host.files).find((x) => x.includes("/panel/ask/"));
  host.unreadable = new Set([f]);
  await h.look_();
  assert.equal(map().paused?.[TAB], undefined);
  host.unreadable = null;
  await h.look_();
  assert.equal(map().paused[TAB].why, "person");
  const bad = `/h/data/panel/ask/${askFileName(Date.now(), "bad")}`;
  host.files[bad] = "{";
  await h.look_();
  host.files[bad] = JSON.stringify({ op: "take", id: "simulator", terminal: "t21" });
  await h.look_();
  assert.equal(map().tabs.simulator, undefined);
});

test("every pause is answered in the map: also one nobody can be held for; filed again after Continue it stays over", async () => {
  const h = start(emptyOwners());
  const at = Date.now() - 90000; // the header was away for long: the body keeps the click's time, the name is new
  file({ op: "pause", key: TAB, why: "person", at });
  await h.look_();
  assert.deepEqual([map().paused ?? {}, map().cleared[TAB]], [{}, at]);
  const h2 = start(driven);
  file({ op: "pause", key: TAB, why: "person", at });
  file({ op: "pause", key: TAB, why: "person", at });
  await h2.look_();
  assert.equal(map().paused[TAB].at, at);
  host.shared["panel.continue"] = { [TAB]: at };
  file({ op: "pause", key: TAB, why: "person", at }); // Continue races with a repeat
  await h2.look_();
  file({ op: "pause", key: TAB, why: "person", at });
  await h2.look_();
  assert.deepEqual(map().paused, {});
  assert.ok(map().cleared[TAB] >= at);
});

test("Continue from a request file, by both file routes, is dropped; the bar's own ends it", async () => {
  const h = start(driven);
  file({ op: "pause", key: TAB, why: "person" });
  await h.look_();
  const at = map().paused[TAB].at;
  for (const op of ["continue", "resume"]) file({ op, id: TAB, key: TAB, terminal: "t21", "panel.continue": { [TAB]: at } });
  host.files["/h/data/panel/ask.json"] = JSON.stringify({ op: "continue", id: TAB, key: TAB, at: Date.now() + 1000 });
  await h.look_(8);
  await h.look_(8);
  assert.ok(map().paused[TAB]);
  host.shared["panel.continue"] = { [TAB]: at };
  host.shared["panel.ask"] = { op: "select", id: "prs", at: 42 }; // the same tick
  await h.look_();
  assert.deepEqual(map().paused, {});
  assert.equal(host.shared["panel.continue"], null);
  assert.deepEqual(host.hc, [], "nobody was refused: nobody is woken");
});

test("Continue wakes a refused agent with hc send, its arguments a list; never one that is not live, or a plain shell", async () => {
  const h = start(used(emptyOwners(), { by: "t99", key: SIM }, Date.now()).owners, { open: ["simulator"] });
  file({ op: "pause", key: SIM, why: "person" });
  await h.look_();
  file({ op: "refused", key: SIM, terminal: "t99" }, Date.now() + 1);
  file({ op: "refused", key: SIM, terminal: "--force" }, Date.now() + 1);
  // As `hc ls --all --json` lists them: `agent` is any program's name, a shell's too.
  const notAgents = [
    { address: "t50", state: "live", agent: "zsh", program: { key: "shell", name: "zsh", shell: true, agent: false } },
    { address: "t51", state: "live", agent: "env", program: { key: "program", name: "env", shell: false, agent: false } },
    { address: "t52", state: "live", agent: "sh", labels: { "herdr-chat.chat": "c-1" }, program: { key: "shell", name: "sh", shell: true, agent: false } },
    { address: "t53", state: "live", agent: "zsh" },
  ];
  for (const t of notAgents) file({ op: "refused", key: SIM, terminal: t.address }, Date.now() + 1);
  host.terminals = [...host.terminals, ...notAgents];
  await h.look_();
  host.shared["panel.continue"] = { [SIM]: map().paused[SIM].at };
  await h.look_();
  assert.equal(host.hc.length, 1);
  assert.deepEqual(host.hc[0].slice(0, 2), ["send", "t99"]);
  assert.equal(host.hc[0].length, 3);
});

test("a reload or restart keeps the pause, reads a pause filed while it was down, and is no Continue", async () => {
  let h = start(driven);
  file({ op: "pause", key: TAB, why: "person" });
  await h.look_();
  host.terminals = [];
  h = start(null, { fresh: false });
  await h.look_(60);
  assert.ok(map().paused[TAB]);
  assert.deepEqual(host.hc, []);
  // Filed just before the start: a pause counts, a take from then does not.
  start(driven);
  file({ op: "pause", key: TAB, why: "person" }, Date.now() - 3000);
  file({ op: "take", id: "simulator", terminal: "t21" }, Date.now() - 3000);
  h = start(null, { fresh: false });
  await h.look_();
  assert.ok(map().paused[TAB]);
  assert.equal(map().tabs.simulator, undefined);
});

test("Take back, a closed tab, and an ended agent each end the pause", async () => {
  const begin = async () => { const h = start(driven); file({ op: "pause", key: TAB, why: "person" }); await h.look_(); assert.ok(map().paused[TAB]); return h; };
  let h = await begin();
  host.shared["panel.ask"] = { op: "takeback", id: TAB, at: 7 };
  await h.look_();
  assert.deepEqual(map().paused, {});
  h = await begin();
  h.close_(TAB);
  await h.look_();
  assert.deepEqual(map().paused, {});
  h = await begin();
  host.terminals = [...live("t1"), { address: "t21", state: "finished" }];
  await h.look_(25);
  assert.deepEqual([map().paused, map().tabs], [{}, {}]);
});

test("a file cannot end a pause by closing the panel tab; the person can", async () => {
  const h = start(used(emptyOwners(), { by: "t99", key: SIM }, Date.now()).owners, { open: ["simulator", TAB] });
  host.layout.children[0].children[0].active = "simulator";
  file({ op: "pause", key: SIM, why: "person" });
  await h.look_();
  file({ op: "close", id: "simulator", terminal: "t21" });
  await h.look_(2);
  assert.ok(map().paused[SIM]);
  h.close_("simulator");
  host.layout.children[0].children[0].active = "browser"; // the layout follows the header's command
  await h.look_(2);
  assert.deepEqual(map().paused, {});
});

test("an agent's own tab: paused through its helper, dropped when a new browser helper starts", async () => {
  const h = start(emptyOwners());
  host.shared["browser.tabs"] = { titles: {}, agents: [], helper: "h1", own: [OWN] };
  file({ op: "pause", key: OWN, why: "person", terminal: "t99", helper: "h1" });
  await h.look_(2);
  assert.ok(map().paused[OWN]);
  file({ op: "pause", key: OWN, why: "person", terminal: "t99", helper: "forged" });
  await h.look_(2);
  assert.equal(map().paused[OWN].helper, "h1", "a made-up helper does not end it");
  host.shared["browser.tabs"] = { titles: {}, agents: [], helper: "h2", own: [OWN] };
  file({ op: "pause", key: OWN, why: "person", terminal: "t99", helper: "h2" });
  h.tick({ notify() {}, spawn() {} }); // the old pause is dropped before the new click's file is read
  assert.deepEqual(h.owners.paused, {});
  await h.look_(2);
  assert.equal(map().paused[OWN].helper, "h2");
  host.shared["browser.tabs"] = { titles: {}, agents: [], helper: "h3", own: [OWN] };
  await h.look_();
  assert.deepEqual(map().paused, {});
});

test("a new browser helper's stuck agent is paused and answered while the panel is hidden, also after a restart of Herdr", async () => {
  const report = () => { file({ op: "pause", key: OWN, why: "stuck", tried: "3 clicks", terminal: "t99", helper: "h2" }); file({ op: "refused", key: OWN, terminal: "t99" }, Date.now() + 1); };
  const holds = async (h) => {
    report();
    await h.look_(25); // through dropGone, which ends what an earlier helper left
    assert.deepEqual([map().paused[OWN]?.helper, map().paused[OWN]?.tried, map().paused[OWN]?.held[0].refused], ["h2", "3 clicks", true]);
    host.shared["browser.tabs"] = { titles: {}, agents: [], helper: "h2", own: [OWN] }; // the panel shows again
    await h.look_(25);
    assert.equal(map().paused[OWN]?.helper, "h2");
  };
  const h = start(emptyOwners());
  host.shared["browser.tabs"] = { titles: {}, agents: [] }; // as the browser mod leaves it when h1 is gone
  await holds(h);
  start(emptyOwners());
  host.shared["browser.tabs"] = { titles: { a: "A" }, agents: [], helper: "h1", own: [] }; // kept in shared.json from before
  const again = start(emptyOwners(), { fresh: false });
  assert.deepEqual(host.shared["browser.tabs"].titles, { a: "A" });
  await holds(again);
});

test("an open --url on a paused tab is not run; Continue then wakes the agent that asked", async () => {
  const h = start(driven);
  file({ op: "pause", key: TAB, why: "person" });
  await h.look_();
  file({ op: "open", id: "browser", url: "http://localhost:3000", terminal: "t21" });
  await h.look_();
  assert.equal(h.mem.openUrl, undefined);
  host.shared["panel.continue"] = { [TAB]: map().paused[TAB].at };
  await h.look_();
  assert.deepEqual(host.hc.map((a) => a.slice(0, 2)), [["send", "t21"]]);
});

test("a chat whose host restarts is the same agent: the pause and the drive stay, and Continue wakes its new terminal", async () => {
  const h = start(driven);
  const chat = (address) => ({ ...live(address)[0], labels: { "herdr-chat.chat": "c-7" } });
  host.terminals = [...live("t1"), chat("t21")];
  file({ op: "pause", key: TAB, why: "person" });
  await h.look_();
  file({ op: "refused", key: TAB, terminal: "t21" });
  await h.look_();
  host.terminals = [...live("t1"), { address: "t21", state: "finished", agent: "herdr-chat-subagent" }];
  await h.look_(45);
  assert.ok(map().paused[TAB], "between the two hosts: still paused");
  host.terminals = [...live("t1"), chat("t30")];
  await h.look_(25);
  assert.deepEqual([map().paused[TAB].held.map((x) => x.by), map().tabs[TAB].driver], [["t30"], "t30"]);
  host.shared["panel.continue"] = { [TAB]: map().paused[TAB].at };
  await h.look_();
  assert.deepEqual(host.hc.map((a) => a.slice(0, 2)), [["send", "t30"]]);
});

test("a chat its quest has stopped is really gone: its pause ends", async () => {
  const h = start(driven);
  host.terminals = [...live("t1"), { ...live("t21")[0], labels: { "herdr-chat.chat": "c-7" } }];
  file({ op: "pause", key: TAB, why: "person" });
  await h.look_();
  host.terminals = [...live("t1"), { address: "t21", state: "finished", agent: "herdr-chat-subagent" }];
  const f = "/h/data/herdr-swarm/gate/members.json", m = JSON.parse(host.files[f]);
  m.members.fe.status = "killed";
  host.files[f] = JSON.stringify(m);
  await h.look_(210); // members are read every 200 ticks
  await h.look_(25);
  assert.deepEqual([map().paused, map().tabs], [{}, {}]);
});

test("Continue pressed while the chat's host is between terminals wakes the new one when it comes, once", async () => {
  const h = start(driven);
  const chat = (address) => ({ ...live(address)[0], labels: { "herdr-chat.chat": "c-7" } });
  host.terminals = [...live("t1"), chat("t21")];
  file({ op: "pause", key: TAB, why: "person" });
  await h.look_();
  file({ op: "refused", key: TAB, terminal: "t21" });
  await h.look_();
  host.terminals = live("t1");
  host.shared["panel.continue"] = { [TAB]: map().paused[TAB].at };
  await h.look_(25);
  assert.deepEqual(host.hc, []);
  host.terminals = [...live("t1"), chat("t30")];
  await h.look_(45);
  assert.deepEqual(host.hc.map((a) => a.slice(0, 2)), [["send", "t30"]]);
});

// Step 15: ask about a part of the plan, the table "Who does what", one Atelier tab for a canvas, small text, and what stops
// an approval. The engine's half runs on a made-up quest in a temporary home; the panel's half on stand-ins for the kit.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { switchText } from "../lib/decisions.mjs";
import { drawingOf, tableOf } from "../lib/diagram.mjs";
import { layout } from "../lib/diagram/layout.mjs";
import { updateMembers } from "../lib/store.mjs";
import { planText, setup } from "./fake/side-run.mjs";

// ---- The table's rows, from the engine ----

const TEAM = ["size: large", "build (builder): claude opus high, because it builds", "ui (builder): codex default default, because it draws", "check (tester): agy gemini-4-neon-high high, because it tries it", "review (reviewer): claude sonnet high, because it reads all of it", "read (researcher): claude sonnet low, because it only reads", "tests: @check 1, 2, 3"];
const STEPS = [{ id: 1 }, { id: 2, owner: "ui" }, { id: 3, after: "Step 1, Step 2" }];
const planWith = (agents, steps = STEPS) => planText({ steps }).replace(/## Agents\n[^]*?\n\n/, `## Agents\n${agents.map((a) => `- ${a}`).join("\n").replace("- tests:", "tests:")}\n\n`);
const made = async (agents = TEAM, steps) => { const s = setup(); s.write(planWith(agents, steps)); return s.approve(); };
const tableIn = async (s) => (await s.srv.runStudioSnapshot({ swarm_id: s.id })).selected.whoDoesWhat;
const said = (cells) => cells.map((c) => [c.maker, c.model, c.effort].join(" ").trim());
/** Changes what is saved about one agent. */
const record = (s, name, change) => updateMembers(s.appHome, s.id, (d) => { Object.assign(d.members[name], change); });
/** What the drawing's file says it draws. */
const drawn = async (s) => JSON.parse(/^ *const D = (.*);$/m.exec(fs.readFileSync(path.join((await s.srv.diagram(s.id)).canvas, "Who.dc.html"), "utf8"))[1]);

test("table: each step with who builds it and who checks it, in the order they run, and who looks at all of it last", async () => {
  const { rows } = await tableIn(await made());
  assert.deepEqual(rows.map((r) => r.group ?? [r.id, r.name, said(r.builds), said(r.checks)]), [
    "First, at the same time",
    ["1", "part-1", ["claude Opus high"], ["agy Gemini 4 Neon high"]],
    ["2", "part-2", ["codex Default model"], ["agy Gemini 4 Neon high"]],
    "Then",
    ["3", "part-3", ["claude Opus high"], ["agy Gemini 4 Neon high"]],
    "Last",
    [null, "Everything together", [], ["claude Sonnet high"]],
  ]);
});

test("table: steps that follow each other one by one stand under one heading; a ring of steps does not hang it", () => {
  const line = { role: "builder", provider: "claude", model: "opus", effort: "high", by: "plan" };
  const groups = (afters) => {
    const ids = afters.map((_, i) => String(i + 1));
    return tableOf(drawingOf({ planNow: { steps: ids.map((id, i) => ({ id, after: afters[i], builders: ["build"], testers: [] })), lines: { build: line }, waiting: [] }, steps: ids.map((id) => ({ id, title: `S${id}`, owner: "" })) })).rows.map((r) => r.group ?? r.id);
  };
  assert.deepEqual(groups([[], ["1"], ["2"]]), ["First", "1", "Then", "2", "3"]);
  assert.deepEqual(groups([[], ["1"], ["1"], ["2", "3"]]), ["First", "1", "Then, at the same time", "2", "3", "Then", "4"]);
  assert.deepEqual(groups([["2"], ["1"]]).filter((x) => /^\d$/.test(x)).sort(), ["1", "2"]);
  // Twenty-six steps that each wait for all before them: every way through them is not walked.
  assert.equal(groups(Array.from({ length: 26 }, (_, i) => Array.from({ length: i }, (_x, j) => String(j + 1)))).length, 28);
});

test("table: what an agent runs now, what the ended ones ran last, and what waits, all as the drawing has it", async () => {
  const s = await made();
  await s.add("build", { step: "1" });
  record(s, "build", { provider: "codex", model: "default", effort: "default" }); // as a switch leaves it
  await s.add("ui", { step: "2" });
  s.status("ui", "working");
  const person_post = (await s.make("t77").personPost(s.id, switchText([{ agent: "ui", maker: "claude", model: "opus", effort: "high", why: "it is hard" }]), { terminal: "t77", to: ["coordinator"] })).seq;
  await s.call("swarm_switch", { name: "ui", provider: "claude", model: "opus", effort: "high", person_post });
  const same = async () => { const table = await tableIn(s); assert.deepEqual(table, tableOf(await drawn(s))); return table.rows; };
  const rows = await same(), ui = rows.find((r) => r.id === "2").builds;
  assert.deepEqual([said(ui), ui[0].waits], [["codex Default model"], ["Waits to switch to Claude · Opus · high when its turn ends."]]);
  const board = fs.readFileSync(path.join((await s.srv.diagram(s.id)).canvas, "Who.dc.html"), "utf8");
  assert.ok(board.includes("when its turn ends") && layout(await drawn(s), () => 0).boxes.some((x) => x.rows.some((r) => r.cls === "wait" && ui[0].waits[0].startsWith(r.text))), "the words are the drawing's");
  assert.equal(rows.find((r) => r.id === "1").builds[0].maker, "codex", "not the plan's line");
  await s.post("build", "It is in.");
  await s.call("swarm_kill", { name: "build", force: true });
  assert.equal((await same()).find((r) => r.id === "1").builds[0].maker, "codex", "ended: what it ran last");
});

test("table: a fault in it never takes the quest off the panel", async () => {
  const s = await made();
  await s.add("build", { step: "1" });
  record(s, "build", { model: 5 }); // a record no reader of it expects
  const { selected } = await s.srv.runStudioSnapshot({ swarm_id: s.id });
  assert.equal(selected?.swarmId, s.id);
  assert.ok(selected.planNow.steps.length);
  assert.ok(selected.whoDoesWhat.error);
});

test("table: a plan file that is gone is an error, never 'it doesn't say'; before there are steps there are no rows", async () => {
  const s = setup(); // not approved yet: later the engine has a copy of its own
  await s.start();
  fs.rmSync(s.planFile);
  const { selected } = await s.srv.runStudioSnapshot({ swarm_id: s.id });
  assert.ok(selected.planNow.error);
  assert.deepEqual(selected.whoDoesWhat, { error: selected.planNow.error });
  assert.deepEqual(tableOf(drawingOf({ planNow: { steps: [], lines: { critic: { role: "reviewer", provider: "claude", model: "opus", effort: "high", by: "plan" } }, waiting: [] } })), { rows: [] });
});

test("table: asking for it changes nothing in the drawing, and asks hc nothing more", async () => {
  const s = await made();
  await s.add("build", { step: "1" });
  const file = path.join((await s.srv.diagram(s.id)).canvas, "Who.dc.html"), was = fs.readFileSync(file);
  s.calls.length = 0;
  await tableIn(s);
  assert.equal(s.calls.filter((c) => c[0] === "hc" && c[1] === "ls").length, 2, "as before the table was there");
  assert.ok(was.equals(fs.readFileSync(file)));
});

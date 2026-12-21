// The MCP servers refuse a drive the ownership map does not allow (real servers, as child processes, in a temp app home).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { emptyOwners, take, takeBack } from "../lib/owners.js";

const SIM = new URL("../../ios-sim/agent/herdr-simulator.mjs", import.meta.url).pathname;
const ATELIER = new URL("../../atelier/bin/atelier-mcp.mjs", import.meta.url).pathname;

function appHome(owners) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-gate-"));
  const q = path.join(h, "data", "herdr-swarm", "gate");
  fs.mkdirSync(q, { recursive: true });
  fs.writeFileSync(path.join(q, "members.json"), JSON.stringify({ coordinator: { name: "coordinator", terminal: "t1" },
    members: { "fe-dev": { name: "fe-dev", role: "worker", provider: "claude", terminal: "t21" }, "reviewer-1": { name: "reviewer-1", role: "reviewer", provider: "agy", terminal: "t22" } } }));
  fs.mkdirSync(path.join(h, "data", "panel"), { recursive: true });
  fs.writeFileSync(path.join(h, "data", "panel", "owners.json"), JSON.stringify(owners));
  return h;
}

async function call(script, args, env, tool, toolArgs) {
  const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: toolArgs } }) + "\n");
  for (let i = 0; i < 100 && !out.includes('"id":2'); i++) await new Promise((r) => setTimeout(r, 50));
  child.kill();
  const line = out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 2);
  return line?.result?.content?.[0]?.text ?? "";
}

test("Simulator MCP: a drive the person took back is refused; a reviewer is not blocked; reads pass", async () => {
  const taken = takeBack(take(emptyOwners(), { by: "t21", name: "fe-dev", quest: "gate", tabId: "simulator", kind: "simulator" }, 1).owners, "simulator", 2).owners;
  const h = appHome(taken);
  const env = { HERDR_APP_HOME: h, HOME: h };
  const refused = await call(SIM, ["mcp"], { ...env, HC_TERMINAL_ID: "t21" }, "simulator_tap", { device: "x", x: 1, y: 1 });
  assert.match(refused, /took this tab back/);
  const reviewer = await call(SIM, ["mcp"], { ...env, HC_TERMINAL_ID: "t22" }, "simulator_tap", { device: "x", x: 1, y: 1 });
  assert.doesNotMatch(reviewer, /took this tab back|turned off|Plan tab/, "a reviewer may drive the Simulator (it fails later: no such device)");
  const anon = await call(SIM, ["mcp"], env, "simulator_tap", { device: "x", x: 1, y: 1 });
  assert.doesNotMatch(anon, /took this tab back/);
});

test("Atelier MCP: reviewers and verifiers are sent to the Plan tab designs; a worker is not blocked", async () => {
  const h = appHome(emptyOwners());
  const env = { HERDR_APP_HOME: h, ATELIER_HOME: path.join(h, "data", "atelier"), HOME: h };
  const rev = await call(ATELIER, [], { ...env, HC_TERMINAL_ID: "t22" }, "atelier_view", {});
  assert.match(rev, /approved designs in the Plan tab/);
  const worker = await call(ATELIER, [], { ...env, HC_TERMINAL_ID: "t21" }, "atelier_view", {});
  assert.doesNotMatch(worker, /Plan tab/);
});

test("Simulator MCP: a drive files one take (banner and row), not one per tool call; Atelier tools file none", async () => {
  const h = appHome(emptyOwners());
  const env = { HERDR_APP_HOME: h, HOME: h, HC_TERMINAL_ID: "t22" };
  await call(SIM, ["mcp"], env, "simulator_tap", { device: "x", x: 1, y: 1 });
  const dir = path.join(h, "data", "panel", "ask");
  const files = () => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".json")) : []);
  assert.equal(files().length, 1);
  const ask = JSON.parse(fs.readFileSync(path.join(dir, files()[0]), "utf8"));
  assert.deepEqual({ op: ask.op, id: ask.id, name: ask.name, role: ask.role, quest: ask.quest }, { op: "take", id: "simulator", name: "reviewer-1", role: "reviewer", quest: "gate" });
  const h2 = appHome(emptyOwners());
  await call(ATELIER, [], { HERDR_APP_HOME: h2, ATELIER_HOME: path.join(h2, "a"), HOME: h2, HC_TERMINAL_ID: "t21" }, "atelier_view", {});
  assert.equal(fs.existsSync(path.join(h2, "data", "panel", "ask")), false);
});

test("Atelier MCP: Take back of the person's Atelier tab does not stop the agent's own canvas tools", async () => {
  const taken = takeBack(take(emptyOwners(), { by: "t21", name: "fe-dev", quest: "gate", tabId: "atelier:1", kind: "atelier" }, 1).owners, "atelier:1", 2).owners;
  const h = appHome(taken);
  const out = await call(ATELIER, [], { HERDR_APP_HOME: h, ATELIER_HOME: path.join(h, "a"), HOME: h, HC_TERMINAL_ID: "t21" }, "atelier_view", {});
  assert.doesNotMatch(out, /took this tab back/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readNativeAgySwarms, postNativeAgyBoard } from "../lib/store.mjs";

function fixture() {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), "brain-"));
  const dir = path.join(brain, "abcd1234-0000-4000-8000-000000000000", ".system_generated", "swarm");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "members.json"), JSON.stringify({ members: { worker: { role: "worker", model: "m" } } }));
  fs.writeFileSync(path.join(dir, "board.jsonl"), JSON.stringify({ seq: 1, agent: "worker", text: "hi @coordinator", time: "2026-12-17 12:49:13" }) + "\n");
  return { brain, dir };
}

test("native board posts keep their agent, mentions and time", () => {
  const { brain } = fixture();
  const [s] = readNativeAgySwarms({ brainDir: brain });
  assert.equal(s.posts[0].from, "worker");
  assert.deepEqual(s.posts[0].to, ["coordinator"]);
  assert.equal(new Date(s.posts[0].ts).getFullYear(), 2026);
  assert.equal(s.canPost, true);
});

test("posting appends the next seq as agy's own line format", () => {
  const { brain, dir } = fixture();
  const [s] = readNativeAgySwarms({ brainDir: brain });
  const e = postNativeAgyBoard({ swarmId: s.swarmId, text: "@worker status?", brainDir: brain });
  assert.equal(e.seq, 2);
  const lines = fs.readFileSync(path.join(dir, "board.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(lines.length, 2);
  assert.deepEqual(Object.keys(lines[1]).sort(), ["agent", "kind", "request_id", "seq", "text", "time"]);
  assert.equal(lines[1].agent, "user");
  assert.throws(() => postNativeAgyBoard({ swarmId: "agy:zzzz", text: "x", brainDir: brain }));
});

test("short or ambiguous native ids are refused", () => {
  const { brain } = fixture();
  assert.throws(() => postNativeAgyBoard({ swarmId: "agy:abcd", text: "x", brainDir: brain }), /Bad native/);
  const dir2 = path.join(brain, "abcd1234-0000-4000-8000-111111111111", ".system_generated", "swarm");
  fs.mkdirSync(dir2, { recursive: true });
  assert.throws(() => postNativeAgyBoard({ swarmId: "agy:abcd1234-000", text: "x", brainDir: brain }), /ambiguous/);
});

import { nativeAgyConversation } from "../lib/store.mjs";
test("native member resolves to its agy conversation; killed members show as killed", () => {
  const { brain, dir } = fixture();
  const id = "11111111-2222-4333-8444-555555555555";
  fs.writeFileSync(path.join(dir, "members.json"), JSON.stringify({ members: {
    coordinator: { conversation_id: id, role: "coordinator" },
    worker: { conversation_id: "66666666-2222-4333-8444-555555555555", killed: true, phase: "KILLED" },
  } }));
  const [s] = readNativeAgySwarms({ brainDir: brain });
  assert.equal(s.plan.coordinator.conversationId, id);
  assert.equal(s.members.worker.status, "killed");
  assert.equal(nativeAgyConversation({ swarmId: s.swarmId, member: "coordinator", brainDir: brain }).conversationId, id);
  assert.throws(() => nativeAgyConversation({ swarmId: s.swarmId, member: "nobody", brainDir: brain }));
});

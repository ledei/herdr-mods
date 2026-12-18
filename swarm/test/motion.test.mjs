import test from "node:test";
import assert from "node:assert/strict";
import { stepActors, LOUNGE, SPEED } from "../mod/motion.js";

const bay = { x: 200, y: 108 };
const node = (status) => [{ name: "w", status, bay }];

test("working agent stays at desk", () => {
  const a = new Map();
  for (let i = 0; i < 50; i++) assert.equal(stepActors(a, node("working"), 0.1), false);
  assert.deepEqual([a.get("w").x, a.get("w").y], [200, 108]);
});

test("idle agent leaves the desk, walks at SPEED and pauses", () => {
  const a = new Map();
  let maxStep = 0; let prev = { x: 200, y: 108 }; let moved = 0;
  for (let i = 0; i < 600; i++) {
    stepActors(a, node("idle"), 0.1);
    const p = a.get("w");
    maxStep = Math.max(maxStep, Math.hypot(p.x - prev.x, p.y - prev.y));
    if (p.x !== prev.x || p.y !== prev.y) moved++;
    prev = { x: p.x, y: p.y };
  }
  assert.ok(moved > 20 && moved < 590, `moved ${moved}`);
  assert.ok(maxStep <= SPEED * 0.1 + 1e-6);
});

test("going back to work walks the agent to its desk", () => {
  const a = new Map();
  for (let i = 0; i < 200; i++) stepActors(a, node("idle"), 0.1);
  for (let i = 0; i < 400; i++) stepActors(a, node("working"), 0.1);
  assert.deepEqual([a.get("w").x, a.get("w").y], [200, 108]);
});

test("removed agents are dropped; lounge has stops", () => {
  const a = new Map();
  stepActors(a, node("idle"), 0.1);
  stepActors(a, [], 0.1);
  assert.equal(a.size, 0);
  assert.ok(LOUNGE.length > 3);
});

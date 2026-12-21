import test from "node:test";
import assert from "node:assert/strict";
import { flushGate } from "../../herdr-app/mods/chat/flushgate.js";

test("an error storm flushes once per window, then again after it", () => {
  let t = 1000;
  let n = 0;
  const gate = flushGate({ flush: () => { n++; } }, 10000, () => t);
  for (let i = 0; i < 50; i++) gate();
  assert.equal(n, 1);
  t += 9999; gate();
  assert.equal(n, 1);
  t += 1; gate();
  assert.equal(n, 2);
});

test("a log without flush, or one that throws, never breaks the caller", () => {
  assert.doesNotThrow(() => flushGate({})());
  assert.doesNotThrow(() => flushGate({ flush: () => { throw new Error("x"); } })());
});

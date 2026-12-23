// The refusal an agent reads is owners.js isPaused's, word for word. herdr-web (Swift) builds it itself; the native
// selftest compares herdr-web's answers with the texts pinned here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isPaused, stuckText, TRY_ELSE } from "../../panel/lib/owners.js";

test("the native selftest expects owners.js's own refusal texts", () => {
  const src = readFileSync(new URL("../helpers/chrome/src/selftest_native.rs", import.meta.url), "utf8");
  const text = (p) => isPaused({ paused: { "browser:1": { kind: "browser", held: [], ...p } } }, "browser:1").reason;
  assert.ok(src.includes(`"${text({ why: "person" })}"`));
  assert.ok(src.includes(`"${text({ why: "stuck", tried: "3 clicks" })}"`));
  assert.ok(src.includes(`"${stuckText("browser", "3 clicks")}"`));
  assert.ok(src.includes(`"${TRY_ELSE}"`));
});

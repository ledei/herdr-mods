// End-anchored whitespace on text an agent can shape runs in linear time (verifier N2: /\s+$/ and friends were quadratic).
import { test } from "node:test";
import assert from "node:assert/strict";
import { flattenSvg } from "../../host/mermaid.ts";

test("a CSS variable with a long run of spaces inside is read in linear time", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" style="--a: x${" ".repeat(80_000)}y ;--b: red"><rect fill="var(--b)"/></svg>`;
  const t0 = performance.now();
  const out = flattenSvg(svg, "#fff");
  assert.ok(performance.now() - t0 < 50, `took ${(performance.now() - t0).toFixed(0)} ms`);
  assert.match(out, /fill="red"/, "the variables still resolve");
});

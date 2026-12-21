// End-anchored whitespace on text an agent can shape runs in linear time (verifier N2: /\s+$/ and friends were quadratic).
import { test } from "node:test";
import assert from "node:assert/strict";
import { flattenSvg } from "../../host/mermaid.ts";

test("a CSS variable with a long run of spaces inside is read in linear time", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" style="--a: x${" ".repeat(80_000)}y ;--b: red"><rect fill="var(--b)"/></svg>`;
  flattenSvg(svg.replace(/ {2,}/, " "), "#fff"); // the first call warms up (~40 ms); time the second
  const t0 = performance.now();
  const out = flattenSvg(svg, "#fff");
  assert.ok(performance.now() - t0 < 50, `took ${(performance.now() - t0).toFixed(0)} ms`);
  assert.match(out, /fill="red"/, "the variables still resolve");
});

import { typedSkills, stackedSkills } from "../../host/providers/claude/skills.ts";
import { withLine } from "../../host/pins.ts";
import { commandSource, displayName } from "../../host/providers/claude/adapter.ts";

const fast = (label: string, f: () => void) => {
  const t0 = performance.now();
  f();
  const ms = performance.now() - t0;
  assert.ok(ms < 50, `${label}: took ${ms.toFixed(0)} ms`);
};

test("a stacked-skills message read back: linear on \"/a/a/a…\" (was exponential: 22 slashes 36 ms, doubling)", () => {
  const lead = stackedSkills(["x"], "").slice(0, -" /x".length);
  const bad = `${lead} ${"/a".repeat(40_000)}\nx`;
  fast("typedSkills", () => assert.equal(typedSkills(bad), bad, "not a stacked message: kept as it is"));
  assert.equal(typedSkills(stackedSkills(["a", "b"], "do it")), "/a /b do it");
  assert.equal(typedSkills(stackedSkills(["a/b", "c"], "")), "/a/b /c");
});

test("appending a line to a poster with a long run of newlines inside is linear", () => {
  fast("withLine", () => assert.equal(withLine("x" + "\n".repeat(80_000) + "y\n\n", "z"), "x" + "\n".repeat(80_000) + "y\nz"));
  assert.equal(withLine("", "z"), "z");
  assert.equal(withLine("\n\n", "z"), "z");
});

test("Claude's model names and command sources are read in linear time", () => {
  fast("displayName", () => assert.equal(displayName({ displayName: "x" + " ".repeat(80_000) + "y" }), "x" + " ".repeat(80_000) + "y"));
  assert.equal(displayName({ displayName: "Opus (Recommended) " }), "Opus");
  fast("commandSource", () => assert.equal(commandSource("(plugin".repeat(12_000)), "extension"));
  assert.equal(commandSource("Does a thing (plugin foo@bar)  "), "skill");
  assert.equal(commandSource("Does a thing (user)"), "skill");
  assert.equal(commandSource("Does a thing"), "extension");
});

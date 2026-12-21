// The line above a side-panel tab's page: one source (panel/lib/drivebar.js), copied into each panel that draws it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const src = fs.readFileSync(new URL("../lib/drivebar.js", import.meta.url), "utf8");
const MODS = ["browser/mod", "atelier/mod", "ios-sim/mod"];

test("browser, atelier and ios-sim keep the same drivebar.js as panel/lib, and a check.svg beside it", () => {
  for (const m of MODS) {
    assert.equal(fs.readFileSync(new URL(`../../${m}/drivebar.js`, import.meta.url), "utf8"), src, m);
    assert.ok(fs.existsSync(new URL(`../../${m}/check.svg`, import.meta.url)), `${m}/check.svg`);
  }
});

test("each panel draws the line above its page and counts it in the native page's rect", () => {
  for (const m of MODS) {
    const main = fs.readFileSync(new URL(`../../${m}/main.js`, import.meta.url), "utf8");
    assert.match(main, /from "\.\/drivebar\.js"/, `${m} imports drivebar.js`);
    assert.match(main, /driveBar\(/, `${m} draws it`);
    assert.match(main, /driveHeight\(/, `${m} moves its page below it`);
  }
});

test("the copy has no em dashes", () => {
  assert.equal(/\u2014/.test(src), false);
});

// Where the simulator block is, from the shown layout tree: in the shared side panel (herdr-mods layout) and in the
// old ios-sim layout (a block at the right of the root row).   node --test ios-sim/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { placement, origin, tooWide, inPanel } from "../mod/place.js";

const load = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), "utf8"));
const PANEL = load("../../panel/layouts/herdr-mods.json"), OLD = load("../layouts/ios-sim.json");
const find = (n, id) => (n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean));
const shownOn = (tree, child) => {
  const t = structuredClone(tree);
  find(t, "panel").hidden = false;
  find(t, "panel-body").active = child;
  return t;
};

test("panel: shown only while the panel shows and its stack has the simulator active", () => {
  assert.equal(placement(PANEL, "simulator").shown, false, "the panel starts hidden");
  assert.equal(placement(shownOn(PANEL, "browser"), "simulator").shown, false);
  assert.equal(placement(shownOn(PANEL, "simulator"), "simulator").shown, true);
});

test("panel: the block's top and right edges are the tab bar, the padding and the panel's header", () => {
  const p = placement(shownOn(PANEL, "simulator"), "simulator");
  assert.deepEqual([p.top, p.right], [42 + 8 + 36, 8]);
  // the block's top-left in window points: zoom 1.25, a 1600x1000 window, a 368 px wide block
  assert.deepEqual(origin(shownOn(PANEL, "simulator"), "simulator", { width: 460, height: 800 }, { width: 1600, height: 1000 }, 1.25),
    { x: 1600 - 8 * 1.25 - 460, y: 86 * 1.25 });
});

test("old layout: the block is flush with the window's top and right edges", () => {
  const p = placement(OLD, "ios-sim");
  assert.deepEqual([p.shown, p.top, p.right], [true, 0, 0]);
  assert.deepEqual(origin(OLD, "ios-sim", { width: 420, height: 900 }, { width: 1400, height: 900 }, 1), { x: 980, y: 0 });
  const hidden = structuredClone(OLD);
  find(hidden, "ios-sim").hidden = true;
  assert.equal(placement(hidden, "ios-sim").shown, false);
});

test("too wide: the blocks left of it can't shrink below their px (sidebar 268 + divider, then the padding and gap)", () => {
  // old layout: 268 + 1 (divider) + 0 (work: no px or min) + 1 = 270 left of the block
  assert.equal(tooWide(OLD, "ios-sim", { width: 420 }, { width: 690 }, 1), false);
  assert.equal(tooWide(OLD, "ios-sim", { width: 420 }, { width: 680 }, 1), true);
  // panel: 268 + 1 + 8 (padding) + 0 (main) + 8 (gap) = 285 on the left, 8 on the right
  const t = shownOn(PANEL, "simulator");
  assert.equal(tooWide(t, "simulator", { width: 368 }, { width: 285 + 368 + 8 }, 1), false);
  assert.equal(tooWide(t, "simulator", { width: 368 }, { width: 285 + 368 + 8 - 10 }, 1), true);
});

test("inPanel: the shared panel's stack holds the block, the old layout's root row does not; unknown block: null", () => {
  assert.equal(inPanel(PANEL, "simulator"), true);
  assert.equal(inPanel(OLD, "ios-sim"), false);
  assert.equal(placement(OLD, "nope"), null);
  assert.equal(origin(OLD, "nope", { width: 1, height: 1 }, { width: 1, height: 1 }, 1), null);
});

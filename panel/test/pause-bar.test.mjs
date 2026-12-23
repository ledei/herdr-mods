// The bar above the page (drivebar.js), drawn for real with a faked host: StepIn.dc.html states 1 to 4.
import { test } from "node:test";
import assert from "node:assert/strict";
import { host, all, texts, call, byId } from "./host.mjs";
const { driveBar, driveHeight, driveLine, DRIVE_H, LINE_H } = await import("../lib/drivebar.js");

const T = { raised: "raised", border: "border", foreground: "fg", background: "bg", muted: "muted", solid: "solid", solid_foreground: "solid-fg", hover: "hover", accent: "accent" };
const KEY = "browser:1";
const drive = { mode: "drive", kind: "browser", tab: KEY, agent: "fe-dev", provider: "codex", text: "fe-dev is driving this tab", sub: "Quest: x" };
const paused = { ...drive, text: "fe-dev is paused", sub: "You stepped in. It waits for you.", paused: { key: KEY, why: "person", at: 100 } };
const own = { ...drive, mode: "own", tab: "browser-agent:g:a1", text: "be-api's own tab. Your tabs are untouched." };
const ownPaused = { ...own, text: "be-api is paused. It waits for you.", paused: { key: own.tab, why: "person", at: 7 } };
const cx = { notify() {} };
const bar = (d) => driveBar(d, T, { check: "check.svg" });
// Buttons in order: [label, primary?].
const buttons = (d) => all(bar(d)).filter((e) => call(e, "on_click")).map((e) => [texts(e).join(""), call(e, "bg")[0] === "solid"]);

test("paused and stuck on the person's tab: Take back secondary, Continue primary, both lines of text", () => {
  for (const d of [paused, { ...paused, text: "fe-dev is stuck", sub: "3 clicks, nothing changed", paused: { ...paused.paused, why: "stuck" } }]) {
    assert.deepEqual(buttons(d), [["Take back", false], ["Continue", true]]);
    assert.ok(texts(bar(d)).includes(d.text) && texts(bar(d)).includes(d.sub));
  }
});

test("paused on the agent's own tab: Continue only; not paused: no button", () => {
  assert.deepEqual(buttons(ownPaused), [["Continue", true]]);
  assert.ok(texts(bar(ownPaused)).includes(ownPaused.text));
  assert.deepEqual(buttons(own), []);
});

test("a drive has Take back; with marks also Clear marks, beside it as the secondary", () => {
  assert.deepEqual(buttons(drive), [["Take back", true]]);
  assert.deepEqual(buttons({ ...drive, marks: true }), [["Clear marks", false], ["Take back", true]]);
});

test("the quiet line with marks has Clear marks at its right end, for its own tab; not while paused", () => {
  const using = { ...own, tab: "atelier:3", text: "be-api is using this canvas." };
  for (const d of [own, using]) {
    const line = bar({ ...d, marks: true }), clear = byId(line, "panel-drive-clear-marks");
    assert.deepEqual(buttons({ ...d, marks: true }), [["Clear marks", false]]);
    assert.equal(texts(line).at(-1), "Clear marks", "after the text");
    assert.ok(all(line).some((e) => call(e, "truncate") && call(e, "flex_1") && texts(e).join("") === d.text), "the text gives way");
    host.shared = {};
    call(clear, "on_click")[0]({}, cx);
    assert.equal(host.shared["panel.clearMarks"].tab, d.tab);
  }
  assert.deepEqual(buttons({ ...ownPaused, marks: true }), [["Continue", true]]);
});

test("the height is the same before and after a pause, at every zoom, as drawn and as counted", () => {
  for (const zoom of [1, 1.25]) {
    host.zoom = zoom;
    for (const [before, after, h] of [[drive, paused, DRIVE_H], [own, ownPaused, LINE_H], [{ ...own, marks: true }, ownPaused, LINE_H]]) {
      assert.equal(driveHeight(before), h * zoom);
      assert.equal(driveHeight(after), h * zoom);
      assert.deepEqual([call(bar(before), "h"), call(bar(after), "h")], [[h], [h]]);
    }
  }
  host.zoom = 1;
});

test("Continue names its own pause in panel.continue; an ask in the same tick, or another Continue, does not lose it", () => {
  host.shared = {};
  const press = (d, id) => call(byId(bar(d), id), "on_click")[0]({}, cx);
  press(paused, "panel-drive-continue");
  press(ownPaused, "panel-drive-continue");
  host.shared["panel.ask"] = { op: "select", id: "prs", at: 1 };
  assert.deepEqual(host.shared["panel.continue"], { [KEY]: 100, [own.tab]: 7 });
  press(paused, "panel-drive-takeback");
  assert.deepEqual([host.shared["panel.ask"].op, host.shared["panel.ask"].id], ["takeback", KEY]);
  host.shared["panel.drive"] = paused;
  assert.equal(driveLine("browser"), paused);
});

test("the secondary button is the board's .btn-sec: raised fill, 1 px border that does not show, medium weight; the primary has none", () => {
  const css = (d, id) => { const e = byId(bar(d), id); return [call(e, "bg")[0], call(e, "border")?.[0], call(e, "border_color")?.[0], Boolean(call(e, "font_medium")), Boolean(call(e, "font_semibold"))]; };
  for (const [d, id] of [[paused, "panel-drive-takeback"], [{ ...drive, marks: true }, "panel-drive-clear-marks"]]) assert.deepEqual(css(d, id), ["raised", 1, "raised", true, false]);
  assert.deepEqual(css(paused, "panel-drive-continue"), ["solid", undefined, undefined, false, true]);
});

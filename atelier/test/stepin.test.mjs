// What counts as the person stepping in on the open canvas (shell/stepin.js), by the classes of the shell's own controls.
import test from "node:test";
import assert from "node:assert/strict";
import { stepsIn } from "../shell/stepin.js";

// An element inside the named containers, innermost last: ".lpanel .ladd", "input" for a tag.
const inside = (chain) => ({ closest: (sel) => (sel.split(",").some((s) => chain.split(" ").includes(s.trim())) ? {} : null) });
const press = (chain, o = {}, s = {}) => stepsIn({ type: "pointerdown", isTrusted: true, button: 0, target: inside(chain), ...o }, { marking: false, undo: false, ...s });
const key = (k, chain = "body", o = {}, s = {}) => stepsIn({ type: "keydown", isTrusted: true, key: k, target: inside(chain), ...o }, { marking: false, undo: false, ...s });

test("selecting, moving, playing and editing step in", () => {
  for (const c of [".board", ".lbl", ".vboard", ".lbl .play", ".pmenu", ".lpanel .lrow", ".ipanel input", ".tweaks", ".vpanel", ".vmarks .vbar"]) assert.equal(press(c), true, c);
  assert.equal(key("a", ".ipanel input"), true);
  assert.equal(key("Enter", ".pmenu"), true);
  assert.equal(key("z", "body", { metaKey: true }, { undo: true }), true, "undoes a move");
});

test("looking around and giving the agent something do not", () => {
  for (const c of ["#view", "#toolbar", "#tb-more", "#pages", "#zoom", "#errcard", "#popstrip", ".cpanel textarea", ".marks .pin", ".cpop textarea", ".smarks .scopechip", ".cap-tray", ".cap-edit input", ".lpanel .ladd", ".lpanel .ltwist", ".ipanel .pclose", ".vclose"]) assert.equal(press(c), false, c);
  for (const c of [".board", ".lbl", ".vboard"]) assert.equal(press(c, {}, { marking: true }), false, `${c} with Comment, Area, Add to chat or Mark up`);
  assert.equal(press(".lbl .play", {}, { marking: true }), true, "Play is Play with any tool");
  assert.equal(press(".board", { button: 1 }), false, "a middle drag pans");
  for (const k of ["v", "c", "R", "Escape", "Shift", "Meta", "z"]) assert.equal(key(k), false, k);
  assert.equal(key("a", ".cpop textarea"), false);
  for (const k of ["Escape", "Shift", "Tab"]) assert.equal(key(k, ".ipanel input"), false, k);
  assert.equal(key("l", ".lpanel"), false, "a shortcut with the focus left in a panel");
});

test("an untrusted event never does", () => {
  assert.equal(press(".board", { isTrusted: false }), false);
  assert.equal(key("a", ".ipanel input", { isTrusted: false }), false);
});

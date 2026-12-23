// What counts as the person stepping in on the open canvas (shell/stepin.js), by the classes of the shell's own controls.
import test from "node:test";
import assert from "node:assert/strict";
import { stepsIn } from "../shell/stepin.js";

// An element inside the named containers, outermost first: ".vpanel button.restore". A selector matches when its parts are there in order.
const inside = (chain) => ({ closest: (sel) => (sel.split(",").some((s) => { let from = 0; const c = chain.split(" "); return s.trim().split(" ").every((p) => { const i = c.indexOf(p, from); from = i + 1; return i >= 0; }); }) ? {} : null) });
const on = (type) => (chain, o = {}) => stepsIn({ type, isTrusted: true, target: inside(chain), ...o });
const click = on("click"), input = on("input"), drag = on("dragstart");

test("operating or changing something steps in", () => {
  for (const c of [".lbl .play", ".pmenu button", ".vmarks .vbar button", ".vboard .vbar button", ".vpanel .restore", ".tweaks .tbody button"]) assert.equal(click(c), true, c);
  for (const c of [".ipanel input", ".tweaks .tbody input", ".tweaks .tbody select"]) assert.equal(input(c), true, c);
  assert.equal(drag(".lpanel .lrow"), true, "a layer dragged to another place");
});

test("selecting, browsing and giving the agent something do not", () => {
  for (const c of ["#view", ".board", ".lbl", ".vboard", ".elsel", ".lpanel .lrow", ".lpanel .ladd", ".lpanel .ltwist", ".ipanel input", ".ipanel .pclose", ".tweaks .sh", ".tweaks .tbody input",
    ".vpanel .vrow", ".vpanel .vacts button", ".vpanel .pclose", "#toolbar button", "#tb-more button", "#pages", ".cpanel button", ".marks .pin", ".cap-tray button"]) assert.equal(click(c), false, c);
  for (const c of [".cpop textarea", ".cap-edit input", ".vpanel .vname", "#pages-pop input"]) assert.equal(input(c), false, c);
  for (const type of ["pointerdown", "keydown", "wheel"]) assert.equal(on(type)(".tweaks .tbody button"), false, type);
});

test("an untrusted event never does", () => {
  assert.equal(click(".pmenu button", { isTrusted: false }), false);
  assert.equal(input(".ipanel input", { isTrusted: false }), false);
});

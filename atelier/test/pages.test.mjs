import test from "node:test";
import assert from "node:assert/strict";
import { SEARCH_THRESHOLD, createPagePicker, filterPages, pageBoardCounts } from "../shell/pages.js";

test("pageBoardCounts counts boards per page and attributes unassigned boards to firstPageId", () => {
  const boards = [
    { file: "A.dc.html", page: "workflow" },
    { file: "B.dc.html", page: "workflow" },
    { file: "C.dc.html", page: "hood" },
    { file: "D.dc.html" },
  ];
  const counts = pageBoardCounts(boards, "workflow");
  assert.equal(counts.get("workflow"), 3);
  assert.equal(counts.get("hood"), 1);
  assert.equal(counts.get("empty"), undefined);
});

test("filterPages handles 100+ pages cleanly by name or id and preserves order", () => {
  assert.equal(SEARCH_THRESHOLD, 6);
  const pages = Array.from({ length: 120 }, (_, i) => ({
    id: `p-${i + 1}`,
    name: i === 41 ? "Billing Flow" : i === 99 ? "Auth States" : `Screen ${i + 1}`,
  }));

  assert.equal(filterPages(pages, "").length, 120);
  assert.equal(filterPages(pages, "   ").length, 120);
  assert.deepEqual(filterPages(pages, "billing").map((p) => p.id), ["p-42"]);
  assert.deepEqual(filterPages(pages, "P-100").map((p) => p.id), ["p-100"]);
  assert.deepEqual(filterPages(pages, "Screen 12").map((p) => p.id), ["p-12", "p-120"]);
  assert.deepEqual(filterPages(pages, "nonexistent-xyz"), []);
});

test("createPagePicker manages visibility, search threshold, selection, and counts", () => {
  const docListeners = new Map();
  const winListeners = new Map();
  const makeEl = (tag = "div", id = "") => {
    const attrs = new Map();
    const cls = new Set();
    const node = {
      tagName: tag.toUpperCase(),
      id,
      hidden: false,
      value: "",
      textContent: "",
      innerHTML: "",
      children: [],
      dataset: {},
      className: "",
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k); },
      append(...nodes) { node.children.push(...nodes); },
      replaceChildren(...nodes) { node.children = [...nodes]; },
      addEventListener(ev, fn) { (node._ev[ev] ??= []).push(fn); },
      _ev: {},
      focus() { globalThis.document.activeElement = node; },
      click() { node.onclick?.(); },
      contains(target) {
        if (target === node) return true;
        return node.children.some((c) => c?.contains?.(target));
      },
      querySelector(sel) {
        if (sel === ".page-cur") return node._cur ?? null;
        if (sel === ".ppop-search") return node._searchRow ?? null;
        if (sel === "#pages-filter") return node._filterInput ?? null;
        if (sel === "#pages-list") return node._listEl ?? null;
        if (sel === "#pages-empty") return node._emptyEl ?? null;
        if (sel === '[aria-selected="true"]') return node.children.find((c) => c.getAttribute("aria-selected") === "true") ?? null;
        if (sel === ".ppop-item") return node.children[0] ?? null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === ".ppop-item") return node.children;
        return [];
      },
      scrollIntoView() {},
    };
    return node;
  };

  globalThis.requestAnimationFrame = (fn) => fn();
  globalThis.addEventListener = (ev, fn) => { winListeners.set(ev, fn); };
  globalThis.document = {
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    addEventListener: (ev, fn) => { docListeners.set(ev, fn); },
  };

  const button = makeEl("button", "pages");
  button._cur = makeEl("span");
  const searchRow = makeEl("div");
  const filterInput = makeEl("input", "pages-filter");
  const listEl = makeEl("div", "pages-list");
  const emptyEl = makeEl("div", "pages-empty");
  const popover = makeEl("div", "pages-pop");
  popover.hidden = true;
  popover._searchRow = searchRow;
  popover._filterInput = filterInput;
  popover._listEl = listEl;
  popover._emptyEl = emptyEl;
  popover.children = [searchRow, listEl, emptyEl];

  const tips = [];
  const selected = [];
  const picker = createPagePicker({
    button,
    popover,
    tooltips: { setTip: (_el, label, key) => tips.push({ label, key }), hide() {} },
    onSelect: (pid) => selected.push(pid),
  });

  // 2 pages: switcher visible, search hidden
  picker.update({
    pages: [{ id: "workflow", name: "Swarm UI & States" }, { id: "hood", name: "Under the Hood" }],
    boards: [{ file: "S1.dc.html", page: "workflow" }, { file: "U1.dc.html", page: "hood" }],
    activePage: "workflow",
  });
  assert.equal(button.hidden, false);
  assert.equal(button._cur.textContent, "Swarm UI & States");
  assert.deepEqual(tips.at(-1), { label: "Switch page · 2 pages", key: "P" });

  picker.setOpen(true);
  assert.equal(picker.isOpen(), true);
  assert.equal(searchRow.hidden, true);
  assert.equal(listEl.children.length, 2);

  // 100 pages: search auto-shown and Enter picks first filtered item
  const pages100 = Array.from({ length: 100 }, (_, i) => ({ id: `p${i + 1}`, name: i === 74 ? "Onboarding Edge" : `Page ${i + 1}` }));
  picker.setOpen(false);
  picker.update({ pages: pages100, boards: [{ file: "X.dc.html", page: "p75" }], activePage: "p1" });
  picker.setOpen(true);
  assert.equal(searchRow.hidden, false);
  assert.equal(listEl.children.length, 100);
  filterInput.focus();
  filterInput.value = "onboard";
  filterInput._ev.input[0]();
  assert.equal(listEl.children.length, 1);
  popover._ev.keydown[0]({ key: "Enter", preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(selected, ["p75"]);
  assert.equal(picker.isOpen(), false);
});

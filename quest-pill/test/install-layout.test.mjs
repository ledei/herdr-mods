import test from "node:test";
import assert from "node:assert/strict";
import { patch, PILL } from "../install-layout.mjs";

const tree = { id: "root", type: "row", children: [{ id: "main", type: "block", content: { tab: "active", pane: {} } }] };

test("adds the pill to the chat tab block once", () => {
  const a = patch(tree).tree, b = patch(a).tree;
  assert.deepEqual(a.children[0].floating, [PILL]);
  assert.deepEqual(b, a);
  assert.equal(tree.children[0].floating, undefined);
});
test("keeps other floating blocks; remove takes only the pill", () => {
  const t = structuredClone(tree); t.children[0].floating = [{ id: "x", content: { mod: "x" } }];
  const a = patch(t).tree;
  assert.equal(a.children[0].floating.length, 2);
  assert.deepEqual(patch(a, { remove: true }).tree, t);
  assert.deepEqual(patch(tree, { remove: true }).tree, tree);
});
test("no chat tab block: left alone with a note", () => {
  const r = patch({ id: "r", type: "row", children: [] });
  assert.ok(r.note);
});

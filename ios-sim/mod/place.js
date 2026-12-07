// Where the simulator block is, from the shown layout tree (layout()): no mod API gives an element's position without a
// pointer event, and the helper's window covers the screen area. Works for the block in a layout's side panel
// (panel > panel-body stack, under its header) and for a block at the right of the root row.
// From atelier/mod/native.js placement(), plus the left edge for tooWide. No imports: tested in node.
// shortcut: dividers count only on the left (tooWide), as the old ios-sim math did; a sibling sized by weight on the
// top or right makes the edge unknown, and the screen then stays hidden.

// padding: n, [vertical, horizontal] or [top, right, bottom, left].
function pad(p) {
  if (typeof p === "number") return { t: p, r: p, l: p };
  if (Array.isArray(p) && p.length === 4) return { t: p[0], r: p[1], l: p[3] };
  if (Array.isArray(p) && p.length >= 2) return { t: p[0], r: p[1], l: p[1] };
  return { t: 0, r: 0, l: 0 };
}

function pathTo(node, id) {
  if (node?.id === id) return [node];
  for (const c of node?.children ?? []) {
    const p = pathTo(c, id);
    if (p) return [node, ...p];
  }
  return null;
}

/** {shown, top, right, left} for the block `id`: whether it is on screen, its top and right edges (layout px from the
 *  window's top and right, null when unknown) and the least room left of it. Null when the layout has no such block. */
export function placement(tree, id) {
  const path = pathTo(tree, id);
  if (!path) return null;
  let shown = !path.some((n) => n.hidden), top = 0, right = 0, left = 0;
  const add = (edge, padding, sibs, gap) => {
    const shownSibs = sibs.filter((s) => !s.hidden);
    if (edge === null || shownSibs.some((s) => typeof s.size?.px !== "number")) return null;
    return shownSibs.reduce((a, s) => a + s.size.px + gap, edge + padding);
  };
  for (let i = 0; i < path.length - 1; i++) {
    const parent = path[i], child = path[i + 1], kids = parent.children, at = kids.indexOf(child);
    if (parent.type === "stack") {
      if ((parent.active ?? kids[0]?.id) !== child.id) shown = false;
      // A header mod (the side panel's tabs) sits above the shown child; the built-in "tabs" strip's height isn't known.
      const h = parent.header;
      if (h) top = top !== null && typeof h.height === "number" ? top + h.height : null;
      continue;
    }
    const p = pad(parent.padding), gap = parent.gap ?? 0;
    top = add(top, p.t, parent.type === "column" ? kids.slice(0, at) : [], gap);
    right = add(right, p.r, parent.type === "row" ? kids.slice(at + 1) : [], gap);
    if (parent.type === "row") {
      const sep = gap + (parent.divider?.width ?? 0);
      left += p.l + kids.slice(0, at).filter((s) => !s.hidden).reduce((a, s) => a + (s.size?.px ?? s.min ?? 0) + sep, 0);
    }
  }
  return { shown, top, right, left };
}

/** The block's top-left in window points; `size` is its on_size_change size (points), `vp` the viewport, `z` points per
 *  layout px (Herdr's zoom). Null when unknown. */
export function origin(tree, id, size, vp, z) {
  const p = placement(tree, id);
  if (!p || p.top === null || p.right === null || !size || !vp) return null;
  return { x: vp.width - p.right * z - size.width, y: p.top * z };
}

/** Whether the block runs off the window's right edge: the blocks left of it don't shrink below their px (or min). */
export function tooWide(tree, id, size, vp, z) {
  const p = placement(tree, id);
  if (!p || p.right === null || !size || !vp) return false;
  return vp.width - p.right * z - size.width < p.left * z - 1;
}

/** Whether the block is a child of the shared side panel's stack (its close is the panel's tab close). */
export const inPanel = (tree, id) => pathTo(tree, id)?.at(-2)?.id === "panel-body";

/** The id of the first block showing `mod`. */
export function blockOf(node, mod) {
  if (!node) return null;
  if (node.content?.mod === mod) return node.id;
  for (const c of node.children ?? []) { const id = blockOf(c, mod); if (id) return id; }
  return null;
}

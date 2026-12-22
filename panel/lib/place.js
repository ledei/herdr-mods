// Where the side panel is in Herdr's window, from the shown layout tree (layout()): no mod API gives an element's position.
// Like ios-sim/mod/place.js, for the whole `panel-body` stack. install.sh copies this file into each panel mod. No imports:
// tested in node.

function pathTo(node, id) {
  if (node?.id === id) return [node];
  for (const c of node?.children ?? []) {
    const p = pathTo(c, id);
    if (p) return [node, ...p];
  }
  return null;
}

// padding: n, [vertical, horizontal] or [top, right, bottom, left].
const pad = (p) => (typeof p === "number" ? [p, p, p] : !Array.isArray(p) ? [0, 0, 0] : p.length === 4 ? p : [p[0] ?? 0, p[1] ?? 0, p[0] ?? 0]);

/** The panel (its header included) in window points, or null when that cannot be told: a neighbour above, below or right of
 *  it has no px size. `width` is the header's on_size_change width (points), `vp` the viewport, `zoom` points per layout px. */
export function panelRect(tree, width, vp, zoom) {
  const path = pathTo(tree, "panel-body");
  if (!path || !vp || !(width > 0)) return null;
  const edge = [0, 0, 0]; // top, right, bottom, in layout px
  for (let i = 0; i < path.length - 1; i++) {
    const parent = path[i], kids = parent.children, at = kids.indexOf(path[i + 1]);
    if (parent.type === "stack") return null; // a panel inside another stack: its header's height is not known here
    const beside = parent.type === "column" ? [kids.slice(0, at), [], kids.slice(at + 1)] : [[], kids.slice(at + 1), []];
    pad(parent.padding).slice(0, 3).forEach((p, k) => {
      edge[k] += p + beside[k].filter((s) => !s.hidden).reduce((a, s) => a + (s.size?.px ?? NaN) + (parent.gap ?? 0), 0);
    });
  }
  const [top, right, bottom] = edge.map((e) => e * zoom);
  const r = { x: vp.width - right - width, y: top, w: width, h: vp.height - top - bottom };
  return Object.values(r).every(Number.isFinite) && r.x > -1 && r.h > 8 ? r : null;
}

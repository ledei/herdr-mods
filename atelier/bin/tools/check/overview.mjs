// One page with every board's screenshot in a grid, at most 4000 × 4000, each with its name and number of faults.
const MAX = 4000, GAP = 12, NAME = 22, CELL = 360;

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** shots: [{src, file, w, h, faults}] → {html, w, h} */
export function sheet(shots) {
  const aspects = shots.map((s) => s.h / s.w).sort((a, b) => a - b);
  const aspect = Math.min(Math.max(aspects[Math.floor(aspects.length / 2)] ?? 1, 0.5), 2.5);
  let best = { cell: 0, cols: 1 };
  for (let cols = 1; cols <= shots.length; cols++) {
    const rows = Math.ceil(shots.length / cols);
    const cell = Math.floor(Math.min(CELL, (MAX - GAP * (cols + 1)) / cols, ((MAX - GAP) / rows - NAME - GAP) / aspect));
    if (cell > best.cell) best = { cell, cols };
  }
  const { cell, cols } = best, tall = Math.floor(cell * aspect), rows = Math.ceil(shots.length / cols);
  const w = Math.max(cols * (cell + GAP) + GAP, 600), h = rows * (tall + NAME + GAP) + GAP;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#2b2b2b;color:#fff;font:13px system-ui,sans-serif}
#dc-root>div{display:grid;grid-template-columns:repeat(${cols},${cell}px);gap:${GAP}px;padding:${GAP}px}
figure{margin:0;min-width:0}
img{display:block;width:${cell}px;height:${tall}px;object-fit:contain;object-position:top;background:#444}
figcaption{height:${NAME}px;line-height:${NAME}px;white-space:nowrap;overflow:hidden}
b{background:#d93025;border-radius:9px;padding:0 6px;margin-right:4px}
</style></head><body><div id="dc-root"><div>${shots.map((s) => `<figure>${s.src ? `<img src="${escape(s.src)}" alt="">` : '<img alt="">'}<figcaption>${s.faults ? `<b>${s.faults}</b>` : ''}${escape(s.file.replace(/\.dc\.html$/, ''))}</figcaption></figure>`).join('')}</div></div></body></html>`;
  return { html, w: Math.min(w, MAX), h: Math.min(Math.max(h, 200), MAX) };
}

// From what each board showed to the lines a person reads: the same fault is one line, the worst come first.

const KINDS = {
  start: 'board did not start', error: 'script error', missing: 'missing picture or file', sideways: 'sideways scroll',
  text: "text doesn't fit", button: 'small button', contrast: 'low contrast', cut: 'cut with "…"',
};
const ORDER = Object.keys(KINDS);
const quote = (s) => (s ? ` "${s}"` : '');
export const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

/** An error without what differs between runs and boards: the server's address, the canvas id, line numbers. */
export const plain = (text) => text.replace(/https?:\/\/127\.0\.0\.1:\d+\/c\/[0-9a-f]{12}\//g, '').replace(/https?:\/\/127\.0\.0\.1:\d+\//g, '')
  .replace(/ \([^()]*:\d+(:\d+)?\)$/, '').replace(/:\d+:\d+/g, '');

export function errorText(raw) {
  const t = plain(raw);
  const hole = /^\[dc-runtime\].*?(\{\{.*?\}\}).*never resolved/.exec(t);
  if (hole) return `text never filled in: ${hole[1]}`;
  return t.startsWith('[dc-runtime]') ? `runtime warning: ${t.slice(12).trim()}` : t;
}

/** [what makes two faults the same, the words that say what it is] */
function describe(f) {
  const what = `${f.tag}${quote(f.label)}`;
  switch (f.kind) {
    case 'start': return ['start', ''];
    case 'error': return [f.message, f.message];
    case 'missing': return [f.path, f.path];
    case 'sideways': return f.fixed
      // At other widths the line lists them; at the board's own size it names that one.
      ? [`fixed ${f.fixed} ${f.widths.join() || f.at}`, `board is ${f.fixed} px wide${f.widths.length ? '' : ` at width ${f.at}`}`]
      : f.page
        ? [`page ${what} ${f.by}`, `the page scrolls ${f.by} px to the side (${what})`]
        : [what, `${what} goes ${f.by} px past the side`];
    case 'text': return [what, `${what} by ${f.by} px`];
    case 'button': return [`${what} ${f.w}×${f.h} ${f.min}`, `${what} is ${f.w}×${f.h}, needs ${f.min}`];
    case 'contrast': return [`${f.fg} ${f.bg} ${f.large}`, `${(Math.floor(f.ratio * 10) / 10).toFixed(1)} (needs ${f.large ? '3' : '4.5'}) ${f.fg} on ${f.bg}${quote(f.label)}`];
    default: return [what, what];
  }
}

/** found: [{file, width, …fault}], in the order the boards were checked (own size before other widths). */
export function group(found, order) {
  // A board that already has the fault at its own size says nothing new at another width.
  const once = new Map();
  for (const f of found) {
    const at = `${f.file} ${f.kind} ${f.id ?? f.message ?? f.path ?? ''}`;
    const was = once.get(at);
    if (!was) once.set(at, { ...f, widths: f.width ? [f.width] : [] });
    else if (f.width && was.widths.length && !was.widths.includes(f.width)) was.widths.push(f.width);
  }
  const faults = new Map();
  for (const f of once.values()) {
    const [same, words] = describe(f);
    const key = `${f.kind} ${same}`;
    const g = faults.get(key) ?? faults.set(key, { kind: f.kind, words, value: f.value ?? 0, where: [] }).get(key);
    if ((f.value ?? 0) < g.value) { g.value = f.value; g.words = words; }
    g.where.push({ file: f.file, id: f.id ?? undefined, imported: f.imported, widths: f.widths.length ? f.widths : undefined });
  }
  const boards = (g) => new Set(g.where.map((w) => w.file)).size;
  return [...faults.values()]
    .map((g) => ({ ...g, where: g.where.sort((a, b) => order.indexOf(a.file) - order.indexOf(b.file)) }))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || boards(b) - boards(a) || a.value - b.value)
    .map((g) => {
      const first = g.where[0], more = boards(g) - 1;
      const at = g.where.every((w) => w.widths) ? ` at width ${[...new Set(g.where.flatMap((w) => w.widths))].sort((a, b) => a - b).join(', ')}` : '';
      const line = `${KINDS[g.kind]}  ${g.words}${at}${g.words ? ' — ' : ''}${first.id ?? first.file}${first.imported ? ` (in ${first.imported})` : ''}`
        + `${more ? ` — and ${more} more board${more > 1 ? 's' : ''}` : ''}`;
      return { kind: g.kind, line, where: g.where };
    });
}

// The drawing in the board: D (what drawingOf() says) as a page. Runs inside componentDidMount, after layout() and
// explore(). Every text goes in as text, never as markup. An Atelier that swaps a newer board in runs this again on the
// same element, so it builds everything anew and keeps what the person had open.
const SVG = 'http://www.w3.org/2000/svg';
const STATE_WORDS = { waiting: 'Not started yet.', working: 'Working now.', blocked: 'Waits for an answer.', resting: 'Resting.', stopped: 'Its chat is not running now.', done: 'Done.' };
const WAIT_WORDS = { turn: 'when its turn ends', paused: 'when the quest is resumed', quota: 'when there is quota again', job: 'when its running job has ended' };
const FILTERS = [['work', 'Handing out work'], ['check', 'Checking'], ['wait', 'Waiting'], ['last', 'The last look']];

function make(parent, tag, attrs = {}, text = '') {
  const svg = parent.namespaceURI === SVG || tag === 'svg';
  const el = svg ? document.createElementNS(SVG, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text) el.textContent = text;
  parent.append(el);
  return el;
}
const logoUse = (parent, maker, attrs) => make(parent, 'use', { href: `#logo-${maker}`, width: 24, height: 24, ...attrs });
const sentence = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}` : '');
const some = (word, list) => `${word}${list.length === 1 ? '' : 's'} ${list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`}`;

/** What "Why each one" says about a box, and the status line repeats when it is pressed. */
function about(node) {
  if (node.kind === 'you') return 'Press a box to see who it is, how it stands and why.';
  if (node.kind === 'coordinator') return 'The chat you write in. It hands out the work, puts the parts together and writes the report.';
  if (node.kind === 'end') return 'The coordinator writes it when the work is checked. The quest waits for you.';
  const testers = D.steps.filter((s) => node.steps.includes(s.id)).flatMap((s) => s.testers);
  if (node.kind === 'step') return `Nothing is built here.${testers.length ? ` Checked by ${[...new Set(testers)].join(', ')}.` : ''}`;
  const after = [...new Set(D.steps.filter((s) => node.steps.includes(s.id)).flatMap((s) => s.after))].filter((id) => !node.steps.includes(id));
  const planned = node.by === 'plan' ? sentence(node.reason) : '';
  // A tester's reason in the plan often names its steps already: they are not said twice.
  const checks = node.check.length ? some('step', node.check) : '';
  const waits = (w) => `${w.members.length < node.members.length ? `${w.members.map((m) => `@${m}`).join(' and ')} wait${w.members.length === 1 ? 's' : ''}` : 'Waits'} to switch to ${w.words} ${WAIT_WORDS[w.reason] ?? ''}`.trim() + '.';
  return [
    STATE_WORDS[node.state],
    ...node.runs.map((r) => `${MAKERS[r.maker] ?? r.maker}, ${r.modelName}${r.effort ? `, thinks ${r.effort}` : ''}, as ${r.members.join(' and ')}.`),
    ...(node.waiting ?? []).map(waits),
    node.by === 'person' ? 'You asked for this.' : node.by !== 'coordinator' ? '' : node.post ? 'You asked for someone else, and the coordinator chose.' : 'The coordinator chose this.',
    node.why ? `Your reason: ${sentence(node.why)}` : '',
    planned,
    checks && !new RegExp(`${checks}(?!\\d)`, 'i').test(planned) ? `Checks ${checks}.` : '',
    after.length ? `Waits until ${some('step', after)} ${after.length === 1 ? 'is' : 'are'} done.` : '',
  ].filter(Boolean).join(' ');
}

function measurer() {
  const ctx = document.createElement('canvas').getContext('2d');
  return (text, size, weight) => {
    ctx.font = `${weight} ${size}px Geist, system-ui, sans-serif`;
    return ctx.measureText(text).width;
  };
}

function build(host) {
  // What the person had open stays open in the new one.
  const off = [...host.querySelectorAll('input[data-filter]')].filter((i) => !i.checked).map((i) => i.dataset.filter);
  const held = host.contains(document.activeElement) ? document.activeElement.closest('[data-node]')?.dataset.node : null;
  const made = layout(D, measurer());
  const byKey = new Map(D.nodes.map((n) => [n.key, n]));

  host.replaceChildren();
  const main = make(host, 'main');
  const header = make(main, 'header');
  make(header, 'h1', { id: 'who-h1' }, 'Who does what in this quest');
  const models = make(header, 'p', { class: 'models' });
  for (const maker of Object.keys(MAKERS)) {
    // Each agent counts, also two of one line; a line whose agents were all ended counts none.
    const n = D.nodes.reduce((sum, x) => sum + (x.kind === 'coordinator' && x.maker === maker ? 1 : x.kind === 'agent' && !x.ended ? x.runs.filter((r) => r.maker === maker).reduce((of, r) => of + r.members.length, 0) : 0), 0);
    if (!n) continue;
    const span = make(models, 'span');
    logoUse(make(span, 'svg', { width: 20, height: 20, 'aria-hidden': 'true' }), maker, { width: 20, height: 20 });
    make(span, 'span', {}, `${MAKERS[maker]}, ${n} agent${n === 1 ? '' : 's'}`);
  }
  if (D.error) make(main, 'p', { class: 'error', role: 'alert' }, `The plan could not be read now: ${D.error}`);

  const root = make(main, 'div', { 'data-explore-root': '' });
  make(root, 'p', { class: 'instructions', 'data-explore-ui': '' }, 'Point at a box to see who it works with. Press it to read more. Press an empty spot or Escape to let go.');
  const map = make(root, 'div', { class: 'map' });
  const controls = make(map, 'div', { class: 'controls', 'data-explore-ui': '' });
  const set = make(controls, 'fieldset');
  make(set, 'legend', {}, 'Show arrows for');
  for (const [kind, words] of FILTERS) {
    const label = make(set, 'label');
    make(label, 'input', { type: 'checkbox', 'data-filter': kind }).checked = true;
    label.append(` ${words}`);
  }
  make(controls, 'button', { type: 'button', 'data-reset': '' }, 'Show everything');
  make(map, 'p', { role: 'status', 'data-status': '', 'data-explore-ui': '', 'data-overview': 'All arrows are shown.', 'data-none': 'No arrows are shown.' });

  const svg = make(make(map, 'div', { class: 'diagram-container' }), 'svg', { class: 'graph', viewBox: `0 0 ${made.width} ${made.height}`, width: made.width, height: made.height, 'aria-labelledby': 'who-h1' });
  const defs = make(svg, 'defs');
  // These are the tool's own picture files, so they are read as markup.
  for (const maker of Object.keys(MAKERS)) make(defs, 'symbol', { id: `logo-${maker}`, viewBox: '0 0 24 24' }).innerHTML = LOGOS[maker];
  for (const [id, fill] of [['who-arrow', 'var(--color-muted)'], ['who-arrow-wait', 'var(--color-accent)']]) {
    const marker = make(defs, 'marker', { id, markerWidth: 7, markerHeight: 6, refX: 7, refY: 3, orient: 'auto', markerUnits: 'userSpaceOnUse' });
    make(marker, 'polygon', { points: '0 0,7 3,0 6', fill });
  }
  for (const h of made.heads) make(svg, 'text', { class: 'eye', x: h.x, y: h.y }, h.text);
  for (const z of made.zones) {
    make(svg, 'rect', { class: 'zone', x: z.x, y: z.y, width: z.w, height: z.h, rx: 8 });
    for (const t of z.title) make(svg, 'text', { class: 'zt', x: t.x, y: t.y }, t.text);
  }
  for (const e of made.edges) {
    const g = make(svg, 'g', { 'data-from': e.from, 'data-to': e.to, 'data-kind': e.kind });
    if (e.d) {
      make(g, 'path', { class: 'under', d: e.d });
      make(g, 'path', { d: e.d, 'marker-end': `url(#who-arrow${e.kind === 'wait' ? '-wait' : ''})` });
    }
    if (e.mark) {
      make(g, 'rect', { class: 'mark', x: e.mark.x, y: e.mark.y, width: e.mark.w, height: 14, rx: 2 });
      make(g, 'text', { class: 'edge-label', x: e.mark.x + 6, y: e.mark.y + 11 }, e.mark.text);
    }
  }
  for (const b of made.boxes) {
    const node = byKey.get(b.key);
    const g = make(svg, 'g', { 'data-node': b.key, 'data-role': node.kind === 'you' || node.kind === 'end' ? 'you' : 'agent', ...(node.state ? { 'data-state': node.state } : {}), 'aria-label': b.label });
    make(g, 'rect', { class: 'node-box', x: b.x, y: b.y, width: b.w, height: b.h, rx: 6 });
    if (b.numbered) {
      for (const n of b.nums) make(g, 'text', { class: 'num', x: n.x, y: n.y, 'text-anchor': 'middle' }, n.text);
      make(g, 'path', { class: 'cut', d: `M ${b.x + 40} ${b.y + 12} V ${b.y + b.h - 12}` });
    }
    for (const t of b.texts) make(g, 'text', { class: t.cls, x: t.x, y: t.y }, t.text);
    for (const l of b.logos) logoUse(g, l.maker, { class: 'logo', x: l.x, y: l.y, width: l.size, height: l.size });
  }

  make(root, 'h2', {}, 'Why each one');
  const list = make(root, 'dl');
  // In the order one reads the picture: you, the hand-out, what is built, then who leads, reads, checks and looks.
  const place = (node) => ['you', 'coordinator', 'build', 'lead', 'research', 'check', 'last', 'also', 'end'].indexOf(node.col ?? (node.kind === 'step' ? 'build' : node.kind));
  for (const b of [...made.boxes].sort((a, c) => place(byKey.get(a.key)) - place(byKey.get(c.key)) || a.y - c.y)) {
    const row = make(list, 'div', { 'data-detail': b.key });
    make(row, 'dt', {}, b.label);
    make(row, 'dd', {}, about(byKey.get(b.key)));
  }

  explore();
  for (const input of root.querySelectorAll('input[data-filter]')) {
    if (off.includes(input.dataset.filter)) { input.checked = false; input.dispatchEvent(new Event('change')); }
  }
  // Which box is pinned is remembered on the element the next build gets too.
  const boxes = [...svg.querySelectorAll('g[data-node]')];
  for (const g of boxes) g.addEventListener('click', () => { host.whoPinned = g.dataset.node; });
  for (const g of boxes) g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') host.whoPinned = g.dataset.node; });
  svg.addEventListener('click', (e) => { if (!e.target.closest('[data-node]')) host.whoPinned = null; });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') host.whoPinned = null; });
  root.querySelector('[data-reset]').addEventListener('click', () => { host.whoPinned = null; });
  boxes.find((g) => g.dataset.node === host.whoPinned)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  boxes.find((g) => g.dataset.node === held)?.focus();
}

function start() {
  const host = document.querySelector('[data-who]');
  const run = (host.whoRun ?? 0) + 1;
  host.whoRun = run;
  build(host);
  // Its own fonts may arrive later, and words are measured with them.
  Promise.all(['400 13px Geist', '600 14px Geist', '600 16px Geist'].map((f) => document.fonts.load(f)))
    .then((got) => { if (host.whoRun === run && got.some((faces) => faces.length)) build(host); }, () => {});
}

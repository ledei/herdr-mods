// Where everything in the drawing stands. Pure: `measure(text, size, weight)` says how wide a text is. It runs in the board's
// own script (the tool inlines this file, without "export") and in the tool, which only asks how high the drawing gets.
// Columns: the coordinator | leads | builds | checks | looks at all of it. A line bends only between two columns, where no
// box stands. The one line that passes a column, from the coordinator to a step nobody leads, never meets a box there:
// such a step starts below every box of the leads' column.

const COL = { main: { x: 32, w: 184 }, lead: { x: 300, w: 248 }, build: { x: 640, w: 344 }, check: { x: 1144, w: 232 }, last: { x: 1456, w: 432, one: 232, two: 208 } };
const LINE = 17;
export const MAKERS = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
const LAST_ORDER = [/^prover\b/i, /^reviewer\b/i, /^challenger\b/i, /^judge\b/i];
const SAYS = [[/^prover\b/i, 'Breaks it on purpose'], [/^reviewer\b/i, 'Reads the whole change'], [/^challenger\b/i, 'Looks for faults'], [/^judge\b/i, 'Uses it as you would']];

/** `text` as lines no wider than `width`. A word that is wider by itself is cut where it has to be. */
export function wrap(text, width, measure, size = 13, weight = 400) {
  const wide = (t) => measure(t, size, weight);
  const lines = [''];
  for (const word of String(text).replace(/\s+/g, ' ').trim().split(' ')) {
    const joined = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (wide(joined) <= width) { lines[lines.length - 1] = joined; continue; }
    if (lines.at(-1)) lines.push('');
    for (const letter of word) {
      if (lines.at(-1) && wide(lines.at(-1) + letter) > width) lines.push('');
      lines[lines.length - 1] += letter;
    }
  }
  return lines;
}

const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** What a box says it does: the big words of a box that has no step number. */
export function jobOf(node, zones) {
  if (node.col === 'lead') {
    const name = zones.find((z) => z.lead === node.key)?.name ?? '';
    return name ? `Leads ${/^the /i.test(name) ? `the ${name.slice(4)}` : name}` : 'Leads a part';
  }
  if (node.col === 'research') return 'Reads the code first';
  if (node.col === 'check') return node.check.length ? `Checks ${node.check.length} step${node.check.length === 1 ? '' : 's'}` : 'Checks the work';
  return SAYS.find(([re]) => re.test(node.role))?.[1] ?? (capital(node.role) || node.key);
}

/** "AFTER 1", "AFTER 1, 3", "AFTER 2 TO 5". */
function afterText(ids) {
  const n = ids.map(Number);
  if (n.length > 2 && n.every((x, i) => !i || x === n[i - 1] + 1)) return `AFTER ${ids[0]} TO ${ids.at(-1)}`;
  const all = `AFTER ${ids.join(', ')}`;
  return all.length > 34 ? `AFTER ${ids.length} STEPS` : all;
}

export function layout(D, measure) {
  const byKey = new Map(D.nodes.map((n) => [n.key, n]));
  const stepOf = new Map(D.steps.map((s, i) => [s.id, { ...s, i }]));
  const boxes = new Map();
  const zones = [];
  const edges = [];

  /** A box of `w` at `x`, with its texts; where it stands (y) is set afterwards by place(). */
  function box(node, x, w, { min = 72 } = {}) {
    const numbered = node.kind === 'step' || node.col === 'build';
    const tx = numbered ? 54 : 14;
    const tw = w - tx - 12;
    // Two side by side are narrow: the logo stands beside their name, and the lines under it get the whole width.
    const beside = w === COL.last.two && !(node.runs?.length > 1);
    const nameW = beside ? tw - 28 : tw, restW = beside ? tw : tw - 30;
    const rows = []; // { cls, text, num? }
    const label = [];
    const add = (cls, text, width, size, weight) => wrap(text, width, measure, size, weight).forEach((t) => rows.push({ cls, text: t }));
    /** A row that says who runs it, with the maker's logo beside it. */
    const who = (by, text) => { const at = rows.length; add('who', text, restW); rows[at].logo = by; };
    const name = (text, num) => { label.push(text); const at = rows.length; add('name', text, nameW, 14, 600); if (num !== undefined) rows[at].num = num; };
    let maker = null;
    if (node.kind === 'you') { name('You approve the plan'); add('purpose', 'then building starts', tw); }
    else if (node.kind === 'end') { name('You read the report'); add('purpose', 'the quest waits for you', tw); }
    else if (node.kind === 'coordinator') {
      maker = node.maker;
      name('Hands out the work');
      who(maker, `${MAKERS[maker] ?? maker} · coordinator`);
      add('purpose', 'this chat', restW);
    } else {
      if (numbered) for (const id of node.steps) name(stepOf.get(id)?.name ?? id, id);
      else name(jobOf(node, D.zones));
      if (node.kind === 'step') add('purpose', 'nothing is built here', tw);
      else {
        maker = node.maker;
        for (const run of node.runs) {
          const [first, ...others] = run.members;
          who(run.maker, `${MAKERS[run.maker] ?? run.maker} · ${first}${others.length ? ` and ${others.join(', ')}` : ''}`);
          add('purpose', [run.modelName, run.effort].filter(Boolean).join(' · '), restW);
        }
        for (const w of node.waiting ?? []) {
          const some = w.members.length < node.members.length;
          add('wait', `${some ? `${w.members.join(' and ')} wait${w.members.length === 1 ? 's' : ''}` : 'Waits'} to switch to ${w.words}`, restW);
        }
      }
    }
    const h = Math.max(min, rows.length * LINE + 24);
    return { key: node.key, label: label.join(' · '), x, y: 0, w, h, tx, rows, maker, numbered, beside };
  }
  function place(b, y) {
    b.y = Math.round(y);
    const ty = b.y + Math.round((b.h - b.rows.length * LINE) / 2) + 13;
    b.texts = b.rows.map((r, i) => ({ cls: r.cls, text: r.text, x: b.x + b.tx, y: ty + i * LINE }));
    b.nums = b.rows.flatMap((r, i) => (r.num === undefined ? [] : [{ text: r.num, x: b.x + 26, y: ty + i * LINE + 1 }]));
    if (b.nums.length === 1) b.nums[0].y = b.y + Math.round(b.h / 2) + 6; // one number stands in the middle of its box
    const size = b.beside ? 20 : 24;
    b.logos = b.rows.flatMap((r, i) => (r.logo ? [{ maker: r.logo, size, x: b.x + b.w - size - 14, y: b.beside ? ty - 16 : ty + i * LINE - 9 }] : []));
    boxes.set(b.key, b);
    return b;
  }
  const centre = (key) => boxes.get(key).y + boxes.get(key).h / 2;
  const bottom = (key) => boxes.get(key).y + boxes.get(key).h;

  // ---- The leads' and the builds' columns ----
  const inBuild = D.nodes.filter((n) => n.kind === 'step' || n.col === 'build').sort((a, b) => stepOf.get(a.steps[0]).i - stepOf.get(b.steps[0]).i);
  const zoneOf = (n) => D.zones.find((z) => z.steps.includes(n.steps[0]));
  const groups = [...D.zones].sort((a, b) => b.steps.length - a.steps.length).map((zone) => ({ zone, nodes: inBuild.filter((n) => zoneOf(n) === zone) }));
  // Leads none of whose part has a step come before the steps nobody leads: the lines to those cross the leads' column.
  const loose = D.nodes.filter((n) => n.col === 'lead' && !D.zones.some((z) => z.lead === n.key && (z.steps.length)));
  groups.push({ zone: null, nodes: inBuild.filter((n) => !zoneOf(n)), loose });

  let y = 40;
  let free = 40; // the next free place in the leads' column
  for (const n of D.nodes.filter((x) => x.col === 'research')) free = bottom(place(box(n, COL.lead.x, COL.lead.w), free).key) + 16;
  const led = new Map(); // lead -> the boxes it hands work to
  const unled = [];
  for (const { zone, nodes, loose: first = [] } of groups) {
    for (const n of first) free = bottom(place(box(n, COL.lead.x, COL.lead.w), free).key) + 16;
    const leadKey = zone?.lead && byKey.has(zone.lead) ? zone.lead : null;
    const lead = leadKey && !boxes.has(leadKey) ? byKey.get(leadKey) : null; // its box stands at its first part
    if (!nodes.length && !lead) continue;
    if (!leadKey) y = Math.max(y, free);
    const top = y;
    const title = zone ? wrap(zone.name, COL.build.w - 8, measure, 14, 600) : [];
    if (zone) y += 27 + title.length * LINE;
    let above = null;
    for (const n of nodes) {
      const b = box(n, COL.build.x, COL.build.w, { min: 88 });
      const own = new Set(n.steps);
      const after = [...new Set(n.steps.flatMap((s) => stepOf.get(s)?.after ?? []))].filter((s) => !own.has(s));
      if (after.length) y += 28;
      place(b, y);
      if (after.length) {
        const follows = above && byKey.get(above).steps.some((s) => after.includes(s));
        const text = afterText(after);
        const mark = { text, x: b.x + (follows ? 50 : 0), y: b.y - 24, w: text.length * 7.3 + 12 }; // Geist Mono: 0.6 em and its spacing
        // A step it waits for that does not stand right above it has no line: the words alone say it.
        const from = follows ? above : inBuild.find((x) => x.steps.includes(after[0])).key;
        edges.push({ from, to: n.key, kind: 'wait', d: follows ? `M ${b.x + 40} ${bottom(above)} V ${b.y}` : '', mark });
      }
      if (n.kind === 'agent') (leadKey ? led.set(leadKey, [...(led.get(leadKey) ?? []), n.key]) : unled.push(n.key));
      y += b.h + 16;
      above = n.key;
    }
    if (lead) {
      const b = box(lead, COL.lead.x, COL.lead.w, { min: 96 });
      place(b, Math.max(free, (top + y) / 2 - b.h / 2, top));
      free = b.y + b.h + 16;
      y = Math.max(y, free);
    }
    if (zone) { zones.push({ x: COL.build.x - 16, y: top, w: COL.build.w + 32, h: y - top, title: title.map((text, i) => ({ text, x: COL.build.x, y: top + 25 + i * LINE })) }); y += 20; }
  }
  const built = Math.max(y, free);

  // ---- Who checks, placed near what they check ----
  const sources = (key) => inBuild.filter((b) => b.steps.some((s) => stepOf.get(s).testers.includes(key)));
  const checkers = D.nodes.filter((n) => n.col === 'check').map((n) => {
    const from = sources(n.key);
    return { n, from, near: from.length ? from.reduce((sum, b) => sum + centre(b.key), 0) / from.length : Infinity };
  }).sort((a, b) => a.near - b.near);
  let under = 40;
  for (const c of checkers) {
    const b = box(c.n, COL.check.x, COL.check.w);
    b.h = Math.max(b.h, Math.ceil((c.from.length + 1) * 12));
    under = bottom(place(b, Math.max(under, Number.isFinite(c.near) ? c.near - b.h / 2 : under)).key) + 24;
  }

  // ---- Who looks at all of it, one under the other; two of a kind side by side ----
  const kind = (n) => { const i = LAST_ORDER.findIndex((re) => re.test(n.role)); return i < 0 ? 2.5 : i; };
  const last = D.nodes.filter((n) => n.col === 'last').sort((a, b) => kind(a) - kind(b));
  const rows = [];
  for (const n of last) { const row = rows.at(-1); if (row && row.length < 2 && kind(row[0]) === kind(n)) row.push(n); else rows.push([n]); }
  rows.push([byKey.get('@end')]);
  const middle = COL.last.x + COL.last.w / 2;
  const mean = checkers.length ? checkers.reduce((sum, c) => sum + centre(c.n.key), 0) / checkers.length : 0;
  let row = Math.max(40, mean - 40);
  for (const list of rows) {
    const w = list.length > 1 ? COL.last.two : COL.last.one;
    const made = list.map((n, i) => box(n, list.length > 1 ? COL.last.x + i * (w + COL.last.w - 2 * w) : middle - w / 2, w));
    const h = Math.max(...made.map((b) => b.h));
    for (const b of made) { b.h = h; place(b, row); }
    row += h + 40;
  }

  // ---- The coordinator, and you above it ----
  const out = [...D.nodes.filter((n) => n.col === 'research' || n.col === 'lead').map((n) => n.key), ...unled];
  const hands = box(byKey.get('@coordinator'), COL.main.x, COL.main.w, { min: 96 });
  hands.h = Math.max(hands.h, (out.length + 1) * 10);
  place(hands, Math.max(152, built / 2 - hands.h / 2));
  const you = box(byKey.get('@you'), COL.main.x, COL.main.w, { min: 64 });
  place(you, hands.y - you.h - 48);

  // ---- Who has a line of the plan but no step, no check and no look at it all ----
  let low = Math.max(...[...boxes.values()].map((b) => b.y + b.h), built);
  const also = D.nodes.filter((n) => n.col === 'also');
  const heads = [['LEADS', COL.lead.x], ['BUILDS', COL.build.x], ['CHECKS', COL.check.x], ['LOOKS AT ALL OF IT', COL.last.x]].map(([text, x]) => ({ text, x, y: 24 }));
  if (also.length) {
    heads.push({ text: 'ALSO IN THE PLAN', x: COL.main.x, y: low + 40 });
    let at = low + 56;
    for (let i = 0; i < also.length; i += 7) {
      const made = also.slice(i, i + 7).map((n, j) => box(n, COL.main.x + j * 264, 248));
      const h = Math.max(...made.map((b) => b.h));
      for (const b of made) { b.h = h; place(b, at); }
      at += h + 16;
    }
    low = at - 16;
  }

  // ---- Lines ----
  const mid = (key) => boxes.get(key).x + boxes.get(key).w / 2;
  const down = (from, to, kindOf) => {
    const a = mid(from), b = mid(to), turn = bottom(from) + (boxes.get(to).y - bottom(from)) / 2;
    edges.push({ from, to, kind: kindOf, d: Math.abs(a - b) < 1 ? `M ${a} ${bottom(from)} V ${boxes.get(to).y}` : `M ${a} ${bottom(from)} V ${turn} H ${b} V ${boxes.get(to).y}` });
  };
  down('@you', '@coordinator', 'work');
  for (let i = 1; i < rows.length; i++) for (const a of rows[i - 1]) for (const b of rows[i]) down(a.key, b.key, 'last');
  fan(out.map((to) => ['@coordinator', to]), 228, 288, 'work');
  for (const [lead, list] of led) fan(list.map((to) => [lead, to]), 560, 616, 'work');
  fan(inBuild.flatMap((b) => [...new Set(b.steps.flatMap((s) => stepOf.get(s).testers))].filter((t) => byKey.get(t)?.col === 'check').map((t) => [b.key, t])), 1012, 1128, 'check');
  if (last.length) fan(checkers.map((c) => [c.n.key, last[0].key]), 1392, 1440, 'check');

  /** Lines from the right side of a box to the left side of another. Each has its own place on both sides, and its own track between them; the tracks are ordered so that few lines cross. */
  function fan(list, x0, x1, kindOf) {
    const spot = (key, other, peers) => {
      const b = boxes.get(key), sorted = [...peers].sort((p, q) => centre(p) - centre(q));
      return Math.round(b.y + (b.h * (sorted.indexOf(other) + 1)) / (sorted.length + 1));
    };
    const ends = list.map(([a, b]) => ({ a, b, sx: boxes.get(a).x + boxes.get(a).w, sy: spot(a, b, list.filter((e) => e[0] === a).map((e) => e[1])), tx: boxes.get(b).x, ty: spot(b, a, list.filter((e) => e[1] === b).map((e) => e[0])) }));
    const bend = ends.filter((e) => Math.abs(e.sy - e.ty) > 1);
    const step = (x1 - x0) / Math.max(1, bend.length - 1);
    const crossings = (order) => bend.reduce((sum, p, i) => sum + bend.reduce((n, q, j) => {
      if (i === j) return n;
      const lo = Math.min(p.sy, p.ty), hi = Math.max(p.sy, p.ty);
      return n + (lo < q.sy && q.sy < hi && order[i] < order[j]) + (lo < q.ty && q.ty < hi && order[i] > order[j]);
    }, 0), 0);
    // Downwards the higher one bends further right, upwards the higher one further left; then pairs are swapped while that helps.
    const sorted = [...bend.keys()].sort((i, j) => (bend[i].ty > bend[i].sy) - (bend[j].ty > bend[j].sy) || (bend[i].ty > bend[i].sy ? bend[j].sy - bend[i].sy : bend[i].sy - bend[j].sy));
    const order = [];
    sorted.forEach((i, n) => { order[i] = n; });
    let least = crossings(order);
    for (let better = bend.length < 40; better;) {
      better = false;
      for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
        [order[i], order[j]] = [order[j], order[i]];
        const n = crossings(order);
        if (n < least) { least = n; better = true; } else [order[i], order[j]] = [order[j], order[i]];
      }
    }
    for (const e of ends) {
      const i = bend.indexOf(e);
      if (i < 0) { edges.push({ from: e.a, to: e.b, kind: kindOf, d: `M ${e.sx} ${e.sy} H ${e.tx}` }); continue; }
      const x = Math.round(x0 + order[i] * step), r = Math.min(8, Math.abs(e.ty - e.sy) / 2), u = e.ty > e.sy ? r : -r;
      edges.push({ from: e.a, to: e.b, kind: kindOf, d: `M ${e.sx} ${e.sy} H ${x - r} Q ${x} ${e.sy} ${x} ${e.sy + u} V ${e.ty - u} Q ${x} ${e.ty} ${x + r} ${e.ty} H ${e.tx}` });
    }
  }

  const rank = { work: 0, check: 1, wait: 2, last: 3 };
  edges.sort((a, b) => rank[a.kind] - rank[b.kind]);
  return { width: 1920, height: Math.max(820, Math.ceil(low + 24)), heads, zones, edges, boxes: D.nodes.map((n) => boxes.get(n.key)).filter(Boolean) };
}

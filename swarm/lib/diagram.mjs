// The drawing of who does what: an Atelier canvas in <quest folder>/drawing with one board, something to read. drawingOf()
// says what is drawn, from facts the tool has read; writeDrawing() makes the files. The board lays out and draws itself from
// that data alone (diagram/layout.mjs, draw.js and the explore controller), so no name of the quest is ever read as markup.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isChecker, plannedName } from './agents.mjs';
import { layout, MAKERS } from './diagram/layout.mjs';

export const BOARD = 'Who.dc.html';
const WIDE = 1986; // the board is 1920 px of drawing and its frame
const LAST = /^(prover|reviewer|challenger|judge)\b/i;
const AGY_LEVEL = /^(.+)-(low|medium|high|xhigh)$/;
/** A model id as the approved board writes it: "gemini-4-neon" is "Gemini 4 Neon". */
const titled = (id) => (id === 'default' ? 'Default model' : id.split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' '));
const STATES = ['blocked', 'working', 'resting', 'stopped', 'done']; // of a line's members, the first of these says how it stands
const unique = (list) => [...new Set(list)];

/** A line's model and effort as a box says them: an agy id ends in its level, which is the effort there. */
const picked = (maker, model, effort) => {
  const m = maker === 'agy' ? AGY_LEVEL.exec(model ?? '') : null;
  const id = m ? m[1] : model || 'default', level = m ? m[2] : effort || 'default';
  return { model: id, modelName: titled(id), effort: ['default', 'none'].includes(level) ? '' : level };
};
const words = (id) => id.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** Whether `run` is what `choice` says, the model compared as where the tool switches: "opus" is "claude-opus-5-6" there. */
const isChoice = (run, choice) => {
  const said = picked(choice.provider, choice.model, choice.effort);
  const [a, b] = [words(run.model), words(said.model)];
  return run.maker === choice.provider && run.effort === said.effort && (a.every((w) => b.includes(w)) || b.every((w) => a.includes(w)));
};
/** Those there of one line by what they run, each with its names; nobody there: the line's own. */
function runsOf(line, there, name) {
  const runs = new Map();
  for (const m of there) {
    // A member without a maker of its own goes by the line.
    const [maker, model, effort] = m.provider ? [m.provider, m.model, m.effort] : [line.provider, line.model, line.effort];
    const run = { maker, ...picked(maker, model, effort) };
    const key = [maker, run.model, run.effort].join(' ');
    if (!runs.has(key)) runs.set(key, { ...run, members: [] });
    runs.get(key).members.push(m.name);
  }
  return runs.size ? [...runs.values()] : [{ maker: line.provider, ...picked(line.provider, line.model, line.effort), members: [name] }];
}
/**
 * Who of a line's ended agents say what it ran: of those who had finished, the newest one for each step; when none had,
 * the newest one.
 */
function lastOf(gone) {
  const inOrder = [...gone].sort((a, b) => a.brief - b.brief);
  const done = inOrder.filter((m) => m.state === 'done');
  return done.length ? [...new Map(done.map((m) => [m.step, m])).values()] : inOrder.slice(-1);
}
/**
 * How a line stands when all who were on it have been ended: done, unless one of them had not finished. One whose step a
 * later one finished had its place taken.
 */
const endedAs = (gone) => (gone.some((u) => u.state !== 'done' && !gone.some((f) => f.state === 'done' && f.step === u.step && f.brief > u.brief)) ? 'stopped' : 'done');
/** "Sonnet · low"; with its maker when that changes too. */
const switchedTo = (from, to) => {
  const { modelName, effort } = picked(to.provider, to.model, to.effort);
  return [to.provider === from ? '' : MAKERS[to.provider] ?? to.provider, modelName, effort].filter(Boolean).join(' · ');
};

/**
 * What is drawn. `facts`: { planNow (what the panel gets), reasons: { name: the plan's reason }, steps: the plan
 * file's steps, members: [{ name, role, provider, model, effort, state, ended?, step?, brief? }], lists: the side quests or
 * null, coordinator: { provider } }. One box for each line of the plan; other members of a line are named in it. A box
 * says what those who are there run now; when all were ended, what they ran last; the plan's line only when nobody of it
 * ever started.
 */
export function drawingOf({ planNow, reasons = {}, steps = [], members = [], lists = null, coordinator = {} }) {
  const now = planNow?.error ? { steps: [], lines: {}, waiting: [], error: planNow.error } : planNow;
  const lines = { ...now.lines };
  const lineOf = (name) => (Object.hasOwn(lines, name) ? name : plannedName({ agents: lines }, name) ?? name);
  // One who was added later has no line in the plan: it has its box all the same.
  for (const m of members) if (!m.ended && !Object.hasOwn(lines, lineOf(m.name))) lines[m.name] = { role: m.role, provider: m.provider, model: m.model ?? 'default', effort: m.effort ?? 'default', by: 'coordinator' };
  delete lines.coordinator;
  const stepName = Object.fromEntries(steps.map((s) => [s.id, s.title]));
  const planned = steps.length ? now.steps : [];
  const drawnSteps = planned.map((s) => {
    const owner = steps.find((x) => x.id === s.id)?.owner.toLowerCase();
    // A plan from before the list of who builds names only an owner.
    const builders = s.builders.length || planned.some((x) => x.builders.length) || !lines[owner] || isChecker(lines[owner].role) ? s.builders : [owner];
    return { id: s.id, name: stepName[s.id] || `Step ${s.id}`, after: s.after, builders: unique(builders.map(lineOf)).filter((n) => lines[n]), testers: unique(s.testers.map(lineOf)).filter((n) => lines[n]) };
  });
  const leads = new Set((lists?.quests ?? []).map((q) => q.coordinator).filter(Boolean).map(lineOf));

  const agents = Object.entries(lines).map(([name, line]) => {
    const all = members.filter((m) => lineOf(m.name) === name);
    const theirs = all.filter((m) => !m.ended);
    const builds = drawnSteps.filter((s) => s.builders.includes(name)).map((s) => s.id);
    const check = drawnSteps.filter((s) => s.testers.includes(name)).map((s) => s.id);
    const role = line.role ?? theirs[0]?.role ?? '';
    const col = builds.length ? 'build' : LAST.test(role) ? 'last' : check.length || isChecker(role) ? 'check' : leads.has(name) ? 'lead' : /^research/i.test(role) ? 'research' : 'also';
    const state = theirs.length ? STATES.find((s) => theirs.some((m) => m.state === s)) : all.length ? endedAs(all) : 'waiting';
    const named = theirs.length ? theirs : lastOf(all); // who the box speaks of
    const runs = runsOf(line, named, name);
    const waits = new Map(); // what one waits to switch to and why -> who
    let coming = false; // one of them waits to switch to what the line says
    for (const w of now.waiting) {
      const run = runs.find((r) => theirs.some((m) => m.name === w.name) && r.members.includes(w.name));
      if (!run) continue;
      coming ||= isChoice({ maker: w.to.provider, ...picked(w.to.provider, w.to.model, w.to.effort) }, line);
      const words = switchedTo(run.maker, w.to), key = `${words} ${w.reason}`;
      if (!waits.has(key)) waits.set(key, { words, reason: w.reason, members: [] });
      waits.get(key).members.push(w.name);
    }
    const { maker, model, modelName, effort } = runs[0];
    // Who chose, and why, is said only of what the line says: what runs may be the tool's or the coordinator's own switch.
    const chosen = !line.by || line.by === 'plan' || coming || runs.every((r) => isChoice(r, line));
    return {
      key: name, kind: 'agent', role, col, members: named.length ? named.map((m) => m.name) : [name],
      steps: builds, check, maker, model, modelName, effort, runs, reason: reasons[name] ?? '', state,
      ...(chosen ? { by: line.by ?? 'plan', ...(line.post ? { post: line.post } : {}), ...(line.why ? { why: line.why } : {}) } : {}),
      ...(all.length && !theirs.length ? { ended: true } : {}), // all of them were ended: the top counts nobody
      ...(waits.size ? { waiting: [...waits.values()] } : {}),
    };
  });
  const zones = (lists?.quests ?? []).map((q) => ({
    name: q.name,
    lead: q.coordinator && agents.some((a) => a.key === lineOf(q.coordinator) && a.col === 'lead') ? lineOf(q.coordinator) : null,
    steps: lists.tasks.filter((t) => t.quest === q.id).map((t) => String(t.id)).filter((s) => drawnSteps.some((x) => x.id === s)),
  }));
  const nodes = [
    { key: '@you', kind: 'you' },
    { key: '@coordinator', kind: 'coordinator', maker: coordinator.provider ?? 'claude' },
    ...agents,
    ...drawnSteps.filter((s) => !s.builders.length).map((s) => ({ key: `@step-${s.id}`, kind: 'step', steps: [s.id] })),
    { key: '@end', kind: 'end' },
  ];
  return { error: now.error ?? null, nodes, steps: drawnSteps, zones };
}

// ---- The same as a table, for the Quest panel ----

let sentences = null;
/** The sentences under a box about what it waits to switch to, made by the board's own words. */
function waitsOf(node, waiting) {
  if (!waiting.length) return [];
  sentences ??= new Function('D', 'MAKERS', `${part('draw.js')}\nreturn about;`)({ steps: [] }, MAKERS);
  return waiting.map((w) => sentences({ kind: 'agent', members: node.members, steps: [], check: [], runs: [], waiting: [w] }));
}

/**
 * What drawingOf() says as rows: { rows: [{ group } | { id, name, builds: [cell], checks: [cell] }] }, a cell { names, maker,
 * model, effort, waits: [sentence] }. The steps stand in the order they can run; who looks at everything comes last. No rows
 * when nobody is named for anything. { error } when the plan could not be read.
 */
export function tableOf({ error, nodes, steps }) {
  if (error) return { error };
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const cells = (names) => names.map((n) => byKey.get(n)).flatMap((n) => n.runs.map((r) => ({
    names: r.members, maker: r.maker, model: r.modelName, effort: r.effort,
    waits: waitsOf(n, (n.waiting ?? []).filter((w) => w.members.some((m) => r.members.includes(m)))),
  })));
  const waves = new Map(); // step -> how many must be done before it, one after the other
  const waveOf = (s) => {
    if (!waves.has(s.id)) {
      waves.set(s.id, 0); // a ring of steps ends here
      waves.set(s.id, Math.max(0, ...steps.filter((x) => x.id !== s.id && s.after.includes(x.id)).map((x) => waveOf(x) + 1)));
    }
    return waves.get(s.id);
  };
  steps.forEach(waveOf);
  const rows = [];
  let under = null;
  const group = (words) => { if (under !== words) rows.push({ group: under = words }); };
  for (const wave of [...new Set(waves.values())].sort((a, b) => a - b)) {
    const now = steps.filter((s) => waves.get(s.id) === wave);
    group(`${rows.length ? 'Then' : 'First'}${now.length > 1 ? ', at the same time' : ''}`);
    rows.push(...now.map((s) => ({ id: s.id, name: s.name, builds: cells(s.builders), checks: cells(s.testers) })));
  }
  const last = steps.length ? nodes.filter((n) => n.col === 'last' || (n.col === 'check' && !n.check.length)).map((n) => n.key) : [];
  if (last.length) rows.push({ group: 'Last' }, { id: null, name: 'Everything together', builds: [], checks: cells(last) });
  return { rows: rows.some((r) => r.builds?.length || r.checks?.length) ? rows : [] };
}

// ---- The files ----

/** The drawing's own lock, held under another id than the quest's: no post, approval or pause waits for it. */
export const drawingLock = (id) => `drawing-${createHash('sha256').update(id).digest('hex').slice(0, 32)}`;

const part = (name) => fs.readFileSync(new URL(`./diagram/${name}`, import.meta.url), 'utf8');
/** A value inside the board's script: with no "<" it can end no tag, whatever it says. */
const json = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
const logo = (maker) => part(`${maker}.svg`).replace(/^[^]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<title>[^]*?<\/title>/g, '');

export function boardOf(data) {
  const script = `class Component extends DCLogic {
  renderVals() { return {}; }
  componentDidMount() {
    const D = ${json(data)};
    const LOGOS = ${json(Object.fromEntries(['claude', 'codex', 'agy'].map((m) => [m, logo(m)])))};
${part('layout.mjs').replace(/^export /gm, '')}
function explore() {
// the explore controller of diagram-design (MIT), word for word
${part('explore.js')}}
${part('draw.js')}
    start();
  }
}
`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Who does what in this quest</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif&amp;family=Geist:wght@400;500;600&amp;family=Geist+Mono:wght@400;500&amp;display=swap" rel="stylesheet">
<style>
${part('board.css')}</style>
</helmet>
<div data-who></div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{}'>
${script}</script>
</body>
</html>
`;
}

/**
 * At least as high as the board draws itself, without a browser: a letter counts as two thirds of its size, wider than
 * the font's own average, and each row of "Why each one" counts its lines. A board too low would cut the page.
 */
export function heightOf(data) {
  const { height } = layout(data, (text, size) => [...text].length * size * 0.66);
  // The list stands in two columns of about 85 letters a line; around the two are header, controls and the line under them.
  // Each further maker or model on a line, and each switch that waits, says about a line more.
  const rows = data.nodes.reduce((sum, n) => sum + 20 + 21 * (3 + Math.ceil((String(n.reason ?? '').length + String(n.why ?? '').length) / 70) + Math.max(0, (n.runs?.length ?? 1) - 1) + (n.waiting?.length ?? 0)), 0);
  return Math.ceil(height + rows / 2 + 500);
}

function atomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/**
 * Makes or renews the drawing in `dir`. The board is written only when its text differs. canvas.json is Atelier's own file:
 * it is made once, and later only made higher, keeping whatever else is in it. Returns the folder.
 */
export function writeDrawing(dir, data) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const board = path.join(dir, BOARD), text = boardOf(data);
  let had = null;
  try { had = fs.readFileSync(board, 'utf8'); } catch {}
  if (had !== text) atomic(board, text);
  const file = path.join(dir, 'canvas.json'), h = Math.max(900, heightOf(data));
  let canvas = null, unread = null;
  try {
    canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!canvas || typeof canvas !== 'object' || Array.isArray(canvas)) unread = 'it holds no canvas';
  } catch (e) { if (e.code !== 'ENOENT') unread = e.message; }
  // It may hold boards the person added: it is put aside, and where that fails it stays as it is.
  if (unread) { fs.renameSync(file, `${file}.broken-${Date.now()}`); canvas = null; }
  if (!canvas?.boards?.[BOARD]) {
    atomic(file, `${JSON.stringify({ v: 3, title: 'Who does what', launch: { play: BOARD }, ...canvas, boards: { ...canvas?.boards, [BOARD]: { x: 0, y: 0, w: WIDE, h, title: 'Who does what in this quest', is_interactive: true } } }, null, 2)}\n`);
  } else if (canvas.boards[BOARD].h < h) {
    canvas.boards[BOARD].h = h;
    atomic(file, `${JSON.stringify(canvas, null, 2)}\n`);
  }
  return dir;
}

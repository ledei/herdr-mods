// The drawing of who does what: an Atelier canvas in <quest folder>/drawing with one board, something to read. drawingOf()
// says what is drawn, from facts the tool has read; writeDrawing() makes the files. The board lays out and draws itself from
// that data alone (diagram/layout.mjs, draw.js and the explore controller), so no name of the quest is ever read as markup.
import fs from 'node:fs';
import path from 'node:path';
import { isChecker, plannedName } from './agents.mjs';
import { layout } from './diagram/layout.mjs';

export const BOARD = 'Who.dc.html';
const WIDE = 1986; // the board is 1920 px of drawing and its frame
const LAST = /^(prover|reviewer|challenger|judge)\b/i;
const AGY_LEVEL = /^(.+)-(low|medium|high|xhigh)$/;
const MODEL = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', default: 'default model' };
const MAKER = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
const STATES = ['blocked', 'working', 'resting', 'stopped', 'done']; // of a line's members, the first of these says how it stands
const unique = (list) => [...new Set(list)];

/** A line's model and effort as a box says them: an agy id ends in its level, which is the effort there. */
const picked = (maker, model, effort) => {
  const m = maker === 'agy' ? AGY_LEVEL.exec(model ?? '') : null;
  const id = m ? m[1] : model || 'default', level = m ? m[2] : effort || 'default';
  return { model: id, modelName: Object.hasOwn(MODEL, id) ? MODEL[id] : id, effort: ['default', 'none'].includes(level) ? '' : level };
};
/** "Sonnet · low"; with its maker when that changes too. */
const switchedTo = (from, to) => {
  const { modelName, effort } = picked(to.provider, to.model, to.effort);
  return [to.provider === from ? '' : MAKER[to.provider] ?? to.provider, modelName, effort].filter(Boolean).join(' · ');
};

/**
 * What is drawn. `facts`: { planNow (what the panel gets), reasons: { name: the plan's reason }, steps: the plan
 * file's steps, members: [{ name, role, provider, model, effort, state }] that are not stopped, lists: the side quests or
 * null, over: lines whose steps are finished, coordinator: { provider } }. One box for each line of the plan; other members
 * of a line are named in it.
 */
export function drawingOf({ planNow, reasons = {}, steps = [], members = [], lists = null, over = [], coordinator = {} }) {
  const now = planNow?.error ? { steps: [], lines: {}, waiting: [], error: planNow.error } : planNow;
  const lines = { ...now.lines };
  const lineOf = (name) => (Object.hasOwn(lines, name) ? name : plannedName({ agents: lines }, name) ?? name);
  // One who was added later has no line in the plan: it has its box all the same.
  for (const m of members) if (!Object.hasOwn(lines, lineOf(m.name))) lines[m.name] = { role: m.role, provider: m.provider, model: m.model ?? 'default', effort: m.effort ?? 'default', by: 'coordinator' };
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
    const theirs = members.filter((m) => lineOf(m.name) === name);
    const builds = drawnSteps.filter((s) => s.builders.includes(name)).map((s) => s.id);
    const check = drawnSteps.filter((s) => s.testers.includes(name)).map((s) => s.id);
    const role = line.role ?? theirs[0]?.role ?? '';
    const col = builds.length ? 'build' : LAST.test(role) ? 'last' : check.length || isChecker(role) ? 'check' : leads.has(name) ? 'lead' : /^research/i.test(role) ? 'research' : 'also';
    const state = theirs.length ? STATES.find((s) => theirs.some((m) => m.state === s)) : over.includes(name) ? 'done' : 'waiting';
    const waits = now.waiting.find((w) => w.line === name);
    return {
      key: name, kind: 'agent', agent: name, role, col, members: unique([...(theirs.some((m) => m.name === name) || !theirs.length ? [name] : []), ...theirs.map((m) => m.name)]),
      steps: builds, check, maker: line.provider, ...picked(line.provider, line.model, line.effort), by: line.by ?? 'plan',
      ...(line.post ? { post: line.post } : {}), ...(line.why ? { why: line.why } : {}), reason: reasons[name] ?? '', state,
      ...(waits ? { waiting: { words: switchedTo(line.provider, waits.to), reason: waits.reason } } : {}),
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

// ---- The files ----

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
  const rows = data.nodes.reduce((sum, n) => sum + 20 + 21 * (3 + Math.ceil((String(n.reason ?? '').length + String(n.why ?? '').length) / 70)), 0);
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
  let canvas = null;
  try { canvas = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (!canvas?.boards?.[BOARD]) {
    atomic(file, `${JSON.stringify({ v: 3, title: 'Who does what', launch: { play: BOARD }, ...canvas, boards: { ...canvas?.boards, [BOARD]: { x: 0, y: 0, w: WIDE, h, title: 'Who does what in this quest', is_interactive: true } } }, null, 2)}\n`);
  } else if (canvas.boards[BOARD].h < h) {
    canvas.boards[BOARD].h = h;
    atomic(file, `${JSON.stringify(canvas, null, 2)}\n`);
  }
  return dir;
}

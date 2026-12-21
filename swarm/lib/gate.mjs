// Quest approval gate: stages and the Council's plan check.
export const STAGES = ['summons', 'archive', 'council', 'forge', 'keep'];
export const MAX_PARALLEL = 5;

// No stage means a quest that predates the gate: it runs as a forge.
export const stageOf = (plan) => plan?.stage ?? 'forge';
export const beforeApproval = (plan) => ['summons', 'archive', 'council'].includes(stageOf(plan));

const HEAD = /^#{2,4}\s+(?:step\s*)?(\d+)\s*[.):\-]?\s*(.*)$/i;
const FIELD = /^\s*(?:[-*]\s*)?\**\s*(owner|owns|done check|done|after)\s*\**\s*:\s*\**\s*(.*?)\s*$/i;
const clean = (s) => String(s).toLowerCase().replace(/^step\s*/, '').replace(/[`*]/g, '').trim();
const dir = (p) => p.replace(/\/\*\*?$|\/+$/g, '');

export function parseSteps(text) {
  const steps = [];
  let cur = null;
  for (const line of String(text ?? '').split('\n')) {
    const h = HEAD.exec(line);
    if (h) { cur = { id: h[1], title: h[2].trim(), owner: '', owns: [], done: '', after: [] }; steps.push(cur); continue; }
    if (/^#{1,4}\s/.test(line)) { cur = null; continue; }
    const f = cur && FIELD.exec(line);
    if (!f) continue;
    const key = f[1].toLowerCase();
    const list = f[2].split(',').map((x) => x.replace(/[`*]/g, '').trim()).filter(Boolean);
    if (key === 'owner') cur.owner = f[2].replace(/[`*@]/g, '').trim();
    else if (key === 'owns') cur.owns = list.map(dir);
    else if (key === 'after') cur.after = list;
    else cur.done = f[2].trim();
  }
  return steps;
}

const overlaps = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

// Returns { ok, failures, warnings }. Failures block the proposal; warnings are for the Council to raise.
export function checkPlanFile(text) {
  const failures = [];
  const warnings = [];
  const steps = parseSteps(text);
  if (!steps.length) return { ok: false, failures: ['no steps found: write each step as "### Step N: name" with owner, owns and done lines'], warnings };
  const label = (s) => `Step ${s.id}${s.title ? ` (${s.title})` : ''}`;
  for (const s of steps) {
    if (!s.owner) failures.push(`${label(s)} has no owner`);
    if (!s.owns.length) failures.push(`${label(s)} has no owns (the paths it may change)`);
    if (!s.done) failures.push(`${label(s)} has no done check`);
  }
  const find = (ref) => steps.find((s) => clean(ref) === s.id || clean(ref) === s.owner.toLowerCase() || clean(ref) === s.title.toLowerCase());
  const before = new Map(steps.map((s) => [s, new Set()]));
  for (const s of steps) {
    for (const ref of s.after) {
      const t = find(ref);
      if (!t) failures.push(`${label(s)} runs after "${ref}", which is not a step`);
      else before.get(s).add(t);
    }
  }
  const reaches = (from, to, seen = new Set()) => [...before.get(from)].some((n) => n === to || (!seen.has(n) && seen.add(n) && reaches(n, to, seen)));
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      const [a, b] = [steps[i], steps[j]];
      const hit = a.owns.find((p) => b.owns.some((q) => overlaps(p, q)));
      if (hit && !reaches(a, b) && !reaches(b, a)) failures.push(`${label(a)} and ${label(b)} both own ${hit} but neither runs after the other: add an after line`);
    }
  }
  const free = steps.filter((s) => !before.get(s).size).length;
  if (free > MAX_PARALLEL) warnings.push(`${free} independent steps but at most ${MAX_PARALLEL} workers run at once: ask the person to confirm the order`);
  return { ok: !failures.length, failures, warnings };
}

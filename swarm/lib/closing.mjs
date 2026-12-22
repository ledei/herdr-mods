// What a quest leaves behind when it closes: its plan, report, decisions, test results and side quests, as files for the
// project's own notes. No logs, no chats and no pictures, and no secrets.
import fs from 'node:fs';
import path from 'node:path';
import { decisionsOf } from './decisions.mjs';
import { beforeApproval } from './gate.mjs';
import { SECRET_PATTERNS } from './redact.mjs';
import { parseVerdict } from './verdicts.mjs';

/** The project whose row in the table of ~/.nova/home/projects/README.md names the repository: "name (repo, other repo) | ...", or null. */
export function projectIn(table, repo) {
  const wanted = String(repo ?? '').toLowerCase();
  for (const line of String(table ?? '').split('\n')) {
    const [, name, repos = ''] = /^\|\s*(\w[\w.-]*)\s*(?:\(([^)|]*)\))?\s*\|/.exec(line) ?? [];
    if (wanted && name && name !== 'Workflow' && [name, ...repos.split(',').map((r) => r.trim().split(/\s/)[0])].some((r) => r.toLowerCase() === wanted)) return name;
  }
  return null;
}

// redactSecrets cuts what is longer than a log line should be; here every line has to be kept.
const clean = (text) => SECRET_PATTERNS.reduce((t, [secret, instead]) => t.replace(secret, instead), String(text));

/** The lists stay JSON: a pattern over the finished text could take a quote or a bracket along. */
const cleanJson = (text) => {
  let data;
  try { data = JSON.parse(text, (key, value) => (typeof value === 'string' ? clean(value) : value)); } catch { return clean(text); }
  return JSON.stringify(data, null, 2);
};

const addition = (a) => `## Question #${a.question}, your yes in #${a.post}, ${new Date(a.at).toISOString().slice(0, 16).replace('T', ' ')} UTC\n\nThe question as you saw it:\n\n${a.asked}\n\nWhat your yes added:\n\n${a.parts.map((p) => p.text).join('\n\n')}`;

const day = (ts) => (Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : 'not known');

/**
 * { "<file>": "<text>" } to keep. `approvedText` is the plan as the person approved it, null for a quest older than that,
 * and `changed` says that `planText`, the plan file at close, is another one. `additions` are what they said yes to later, each
 * { question, post, at, asked, parts }. null when nothing was approved or answered, or
 * there is nothing to learn from. The same quest always gives the same text.
 */
export function recordOf({ plan, posts, planText = null, approvedText = null, changed = false, additions = [], lists = null }) {
  const reports = posts.filter((p) => p.kind === 'report');
  if (beforeApproval(plan) && !reports.some((p) => p.answer)) return null;
  const delivered = posts.filter((p) => p.kind === 'delivered');
  const decided = posts.filter((p) => (p.kind === 'decision' && p.decision) || p.kind === 'switched');
  const tested = posts.filter((p) => p.verdict || p.evidence?.proofs?.length || parseVerdict(p.text));
  const approved = (planText ?? approvedText) && posts.some((p) => p.kind === 'approved'); // a quest without a plan of its own has a file with only its title
  if (!approved && !lists && !reports.length && !delivered.length && !decided.length && !tested.length) return null;
  const late = posts.filter((p) => p.findings && p.seq > (reports.at(-1)?.seq ?? 0));
  const answers = new Map(decisionsOf(posts).answered.map((d) => [d.seq, posts.find((p) => p.seq === d.person_post)]));
  const proof = (p) => [
    `- ${p.red ? 'Before the change: ' : ''}${p.check ? `${p.check}: ` : ''}${p.what ? `${p.what}: ` : ''}\`${p.command ?? 'no command'}\` ended with ${p.exit ?? 'no exit code'}${p.commit ? ` on ${p.commit}` : ''}`,
    ...(p.output ? [`  ${p.output.replace(/\n/g, '\n  ')}`] : []),
  ].join('\n');
  const files = {
    'report.md': [`# ${plan.title}`, `Quest ${plan.id}, started ${day(plan.createdAt)}, in ${plan.cwd ?? 'no folder'}.${plan.goalLine ? `\n${plan.goalLine}` : ''}`, reports.at(-1)?.text ?? 'There was no report.', ...(delivered.length ? ['# Delivered on the way', ...delivered.map((p) => p.text)] : []), ...(late.length ? [`# Found ${reports.length ? 'after the report' : 'on the way'}`, ...late.map((p) => `#${p.seq} by @${p.from}\n${p.text}`)] : [])],
    ...(changed || additions.length ? { ...(approvedText ? { 'plan-approved.md': [approvedText] } : {}), ...(additions.length ? { 'plan-additions.md': ['# Added after the approval', ...additions.map(addition)] } : {}), ...(planText ? { 'plan-at-close.md': [planText] } : {}) } : planText ?? approvedText ? { 'plan.md': [planText ?? approvedText] } : {}),
    ...(decided.length ? { 'decisions.md': ['# Decisions', ...decided.map((p) => { const said = answers.get(p.seq); return `#${p.seq} by @${p.from}\n${p.text}${said ? `\nYou wrote in #${said.seq}: "${said.text}"` : ''}`; })] } : {}),
    ...(tested.length ? { 'tests.md': ['# Test results', ...tested.map((p) => [`#${p.seq} @${p.from}`, p.text, ...(p.evidence?.proofs ?? []).map(proof)].join('\n'))] } : {}),
    ...(lists ? { 'side-quests.json': [cleanJson(lists)] } : {}),
  };
  return Object.fromEntries(Object.entries(files).map(([name, parts]) => [name, `${parts.map(name.endsWith('.json') ? String : clean).join('\n\n').trim()}\n`]));
}

const holds = (dir, files) => {
  try { return fs.readdirSync(dir).length === Object.keys(files).length && Object.entries(files).every(([name, text]) => fs.readFileSync(path.join(dir, name), 'utf8') === text); } catch { return false; }
};

const WHY = { EACCES: 'it is locked', EPERM: 'it is locked', EROFS: 'it is locked', ENOSPC: 'the disk is full', EEXIST: 'a file is where the folder should be', ENOTDIR: 'a file is where the folder should be' };

/**
 * Writes the files to `<base>/<id>` in the first of `places` ([{ base, name, note }]; `name` is what the person reads) that takes them: { dir, note }. A folder
 * with other content stays, and this copy goes beside it. Throws when no place takes them; never leaves half a copy.
 */
export function saveRecord(places, id, files) {
  const failed = [];
  const said = []; // what the system said, for an agent
  for (const { base, name = 'the folder', note } of places) {
    const fresh = path.join(base, `.${id}-${process.pid}`);
    try {
      fs.mkdirSync(base, { recursive: true });
      for (let n = 1; ; n++) {
        const dir = path.join(base, n === 1 ? id : `${id}-${n}`);
        const notes = [...failed, note, n > 1 && `${name} already had another copy of this quest, which was left as it is`].filter(Boolean);
        const done = { dir, ...(notes.length ? { note: notes.join('; ') } : {}) };
        if (holds(dir, files)) return done;
        if (fs.lstatSync(dir, { throwIfNoEntry: false })) continue;
        fs.mkdirSync(fresh, { mode: 0o700 });
        for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(fresh, file), text, { mode: 0o600 });
        fs.renameSync(fresh, dir);
        return done;
      }
    } catch (e) {
      try { fs.rmSync(fresh, { recursive: true, force: true }); } catch {}
      failed.push(`${name} could not be written: ${WHY[e.code] ?? 'the Mac refused it'}`);
      said.push(`${base}: ${e.message}`);
    }
  }
  throw Object.assign(new Error(failed.join('; ')), { todo: said.join('; ') });
}

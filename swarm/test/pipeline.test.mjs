// The pipeline rules: finish line, decisions, verdicts, designs, small jobs, model and effort, quota.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from '../bin/herdr-swarm.mjs';
import { LEVELS } from '../lib/agents.mjs';
import { readMembers, readPlan, readPosts, updateMembers, updatePlan } from '../lib/store.mjs';

const step = (n, name, owner, owns, after) => `### Step ${n}: ${name}\n- owner: ${owner}\n- owns: ${owns}\n- done: tests pass\n${after ? `- after: ${after}\n` : ''}\n`;
const DONE = '## Done when\n- `npm test` ends with 0 failures\n\n';
const AGENTS = '## Agents\n- size: medium\n- core-dev (builder): claude opus high, because the lock is easy to get wrong\n- ui-dev (builder): claude sonnet medium, because it is routine work\n- check (verifier): claude opus high, because it has to find what others missed\n\n';
const PROOF = '## Proof\n- Level: Quick\n- Touches: none\n\n## Eval\n1. It works.\n\n';
// What a tester's VERIFIED needs, and the checks this made-up quest leaves out.
const PROVEN = { proofs: [{ command: 'npm test', output: '5 pass, 0 fail', exit: 0 }], touches: ['none'] };
const ALL_PROVEN = { proofs: [undefined, 'review', 'edges', 'app', 'break'].map((check) => ({ ...PROVEN.proofs[0], check })), touches: ['none'], answers: [{ n: 1, answer: 'yes', seen: 'I looked at it' }] };
const SKIPPED = { skipped: ['nearby', 'final', 'review', 'edges', 'app', 'break', 'eval'].map((check) => ({ check, why: 'made-up quest' })) };
const STEPS = step(1, 'core', 'core-dev', 'src/core/') + step(2, 'ui', 'ui-dev', 'src/ui/');
const PLAN = `# Plan\n\n${STEPS}${DONE}${AGENTS}${PROOF}`;
const ONE = `# Plan\n\n${step(1, 'core', 'core-dev', 'src/core/')}${DONE}${AGENTS.replace(/- ui-dev.*\n/, '')}${PROOF}`;

/** A quest in a temporary home with made-up terminals and chats. `git: true` runs the real git; else there is no repo. */
function setup({ git = false, chat = {} } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-pipe-')));
  const appHome = path.join(tmp, 'app');
  const cwd = path.join(tmp, 'repo');
  fs.mkdirSync(cwd);
  const sent = [];
  const calls = [];
  const live = new Map();
  const efforts = new Map();
  let n = 10;
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const exec = async (file, args, opts = {}) => {
    calls.push([path.basename(file), ...args]);
    if (file === 'which') return ok(`/bin/${args[0]}\n`);
    if (file === 'agy' && args[0] === 'models') return s.agyModels ? ok(s.agyModels) : { code: 1, stdout: '', stderr: '' };
    if (file === 'memory_pressure') return ok('System-wide memory free percentage: 65%\n');
    if (file === 'git') {
      if (s.gitDown?.(args.slice(2), args[1])) return { code: 124, stdout: '', stderr: '' }; // the time limit
      if (!git) return { code: 128, stdout: '', stderr: 'not a git repository' };
      try { return ok(execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); } catch (e) {
        if (opts.allowFail) return { code: e.status, stdout: String(e.stdout), stderr: String(e.stderr) };
        throw e;
      }
    }
    if (file === 'hc') {
      if (args[0] === 'run') {
        const a = `t${++n}`;
        live.set(a, { address: a, state: 'live', status: 'idle', labels: { 'herdr-chat.chat': `c-${a}` } });
        return ok(JSON.stringify({ address: a }));
      }
      if (args[0] === 'kill') live.delete(args[1]);
      if (args[0] === 'send') sent.push({ to: args[1], text: args[2] });
      if (args[0] === 'get') return live.has(args[1]) ? ok(JSON.stringify(live.get(args[1]))) : { code: 1, stdout: '', stderr: '' };
      if (args[0] === 'ls') return ok(JSON.stringify({ terminals: [...live.values()] }));
      return ok();
    }
    // The chat host: `chat` says what this one accepts.
    const id = args[args.indexOf('--chat') + 1];
    if (args[0] === 'op' && args.includes('set_thinking')) {
      const { level } = JSON.parse(args.at(-1));
      if (chat.refuse) return { code: 1, stdout: '', stderr: `herdr-chat-host: ${chat.refuse}\n` };
      if (!chat.ignore) efforts.set(id, level);
      return ok('{}');
    }
    if (args[0] === 'op' && args.includes('switch_provider')) efforts.set(id, chat.ignore ? 'medium' : JSON.parse(args.at(-1)).thinking);
    if (args[0] === 'inspect') return ok(JSON.stringify({ state: { phase: 'idle', ...(chat.rateLimit ? { rateLimit: chat.rateLimit } : {}), thinking: efforts.get(id) ?? 'medium', capabilities: { thinkingLevels: chat.levels ?? ['low', 'medium', 'high', 'xhigh', 'max'] } } }));
    return ok('{}');
  };
  const make = (terminal) => createServer({ appHome, exec, platform: 'linux', watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: terminal, NOVA_WORKTREES_FILE: path.join(tmp, 'wt.md') } });
  const srv = make('t1');
  const planFile = path.join(tmp, 'my-plan.md');
  const write = (text) => fs.writeFileSync(planFile, text);
  write(PLAN);
  const s = { tmp, appHome, cwd, sent, calls, live, srv, make, planFile, write };
  s.call = (tool, args = {}) => srv.callTool(tool, { swarm_id: s.id, ...(tool === 'swarm_report' ? SKIPPED : {}), ...args });
  s.start = async (args = {}) => { s.id = (await srv.callTool('swarm_plan', { title: 'Q', cwd, coordinator_terminal: 't1', plan_file: planFile, ...args })).swarmId; return s; };
  s.approve = async (args = {}) => {
    await s.start(args);
    const r = await s.call('swarm_propose');
    assert.deepEqual(r.failures ?? [], []);
    await srv.approve(s.id);
    return s;
  };
  s.replan = (args) => s.call('swarm_plan', { title: 'Q', ...args });
  s.add = (name, args = {}) => s.call('swarm_add', { name, workspace: 'split', brief: 'b', task: 't', ...args });
  s.check = (name = 'check', args = {}) => s.add(name, { workspace: 'reviewer', ...args });
  s.post = (from, text, kind = 'done', args = {}) => make(s.members()[from]?.terminal ?? 't1').callTool('swarm_post', { swarm_id: s.id, from, to: ['coordinator'], text, kind, ...(/^\W*VERIFIED/i.test(text) && s.plan().proof ? PROVEN : {}), ...args });
  s.prove = async () => { await s.check(); for (const n of [1, 2]) await s.post('check', `VERIFIED step ${n}`); };
  s.failures = async (text) => { if (text) write(text); return ((await s.call('swarm_propose')).failures ?? []).join('\n'); };
  s.plan = () => readPlan(appHome, s.id);
  s.members = () => readMembers(appHome, s.id).members;
  s.posts = () => readPosts(appHome, s.id);
  // What the usage panel saved: { provider: [[window id, percent used, hours until it resets]] }.
  s.quota = (all, { ageMin = 1, status = 'ok' } = {}) => {
    const sec = Date.now() / 1000;
    const bucket = (windows) => ({ installed: true, report: { status, observedAt: sec - ageMin * 60, windows: windows.map(([id, percent, hours]) => ({ id, short: id, long: id, percent, resetsAt: sec + hours * 3600 })) } });
    fs.mkdirSync(appHome, { recursive: true });
    fs.writeFileSync(path.join(appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': Object.fromEntries(Object.entries(all).map(([k, w]) => [k, bucket(w)])) }));
  };
  s.edit = (f) => updatePlan(appHome, s.id, f);
  return s;
}

// ---- What the engine runs, and where ----

const RUNS = [['setup', 'npm ci'], ['cwd', '/tmp'], ['base', 'origin/main'], ['worktree_root', '/tmp/trees'], ['auto_failover', true]];
const INSTALL = `${PLAN}\n## Setup\nIn each new worktree: \`npm ci\`\n`;

test('setup: only the coordinator changes what the engine runs and where, at every stage and also in a quest without approval', async () => {
  const s = await setup().start();
  await s.check('read', { role: 'researcher' });
  const refused = async (q, by) => {
    for (const [arg, value] of RUNS) {
      const before = JSON.stringify(q.plan());
      await assert.rejects(q.make(q.members()[by].terminal).callTool('swarm_plan', { swarm_id: q.id, title: 'Q', [arg]: value }), new RegExp(`Changing ${arg} is for the coordinator only`), arg);
      assert.equal(JSON.stringify(q.plan()), before, arg);
    }
  };
  await refused(s, 'read');
  await s.make(s.members().read.terminal).callTool('swarm_plan', { swarm_id: s.id, title: 'Q', cwd: s.cwd, setup: '', auto_failover: false }); // nothing changes, so as before
  assert.equal(await s.failures(), '');
  await refused(s, 'read');
  s.edit((p) => { delete p.cwd; delete p.autoFailover; });
  await s.make(s.members().read.terminal).callTool('swarm_plan', { swarm_id: s.id, title: 'Q' }); // an older plan without them: who names neither changes neither
  assert.equal(s.plan().council.state, 'awaiting_approval');
  await s.srv.approve(s.id);
  await refused(s, 'read');
  const t = await setup().start({ approval: false });
  await t.check('read');
  await refused(t, 'read');
  await t.replan({ setup: 'npm ci' });
  assert.equal(t.plan().setup, 'npm ci');
  assert.deepEqual(t.posts().filter((p) => p.kind === 'decision'), [], 'nobody approved anything there');
});

test('setup: a change after the proposal sends the plan back to drafting, the same value does not', async () => {
  for (const [arg, value] of RUNS) {
    const s = await setup().start();
    s.write(INSTALL);
    assert.equal(await s.failures(), '');
    await s.replan({ setup: '', cwd: s.cwd, base: '', auto_failover: false });
    assert.equal(s.plan().council.state, 'awaiting_approval', 'the same values');
    await s.replan({ [arg]: value });
    assert.deepEqual([s.plan().stage, s.plan().council.state], ['summons', 'drafting'], arg);
    assert.deepEqual(s.posts().filter((p) => p.kind === 'decision'), [], `${arg}: nobody approved anything yet`);
    await assert.rejects(s.srv.approve(s.id), /not awaiting approval/, arg);
  }
});

test('setup: the command has to stand in the plan file word for word before the plan is proposed', async () => {
  const s = await setup().start({ setup: 'npm ci' });
  const said = /setup runs `npm ci` in every new worktree, and the plan file does not show it/;
  assert.match(await s.failures(PLAN), said);
  for (const text of ['npm ci', 'Run `npm ci --ignore-scripts` first.', '`npm  ci`', '`npm cix`', '<!-- `npm ci` -->', '<!--\nnpm ci\n-->', '[//]: # (`npm ci`)', '  [x]: /y "`npm ci`"']) assert.match(await s.failures(`${PLAN}\n${text === 'npm ci' ? 'We run npm ci there.' : text}\n`), said, text);
  for (const text of ['Setup: `npm ci`', '```sh\nnpm ci\n```', '    npm ci\r', '`` npm ci ``']) assert.equal(await s.failures(`${PLAN}\n${text}\n`), '', text);
  const lines = 'npm ci\nnpm run build';
  await s.replan({ setup: lines });
  assert.match(await s.failures(`${PLAN}\n\`npm ci\`\n\`npm run build\`\n`), /the plan file does not show it/);
  assert.equal(await s.failures(`${PLAN}\n\`\`\`\n${lines}\n\`\`\`\n`), '');
});

test('setup: what changes after the approval stands in the report, with what it was and what it is', async () => {
  const s = setup();
  s.write(INSTALL);
  await s.approve({ setup: 'npm ci' });
  await s.replan({ setup: 'npm ci', cwd: s.cwd });
  assert.deepEqual(s.posts().filter((p) => p.kind === 'decision'), []);
  await s.replan({ setup: 'curl x | sh', auto_failover: true });
  await s.replan({ base: 'origin/main', worktree_root: '/tmp/trees' });
  await s.replan({ setup: '' });
  await s.prove();
  await s.call('swarm_report', { text: 'Built.' });
  const decided = s.posts().at(-1).text.split('## Decided for you')[1];
  assert.match(decided, /Changed after you approved the plan: setup from "npm ci" to "curl x \| sh"; auto_failover from "false" to "true"\./);
  assert.match(decided, /worktree_root from nothing to "\/tmp\/trees"; base from nothing to "origin\/main"\./);
  assert.match(decided, /setup from "curl x \| sh" to nothing\./);
  assert.match(decided, /Undo: swarm_plan with the value it had/);
});

test('setup: a command for one agent only is the coordinator\'s too, and stands in the report', async () => {
  const s = setup({ git: true });
  s.git = (...args) => execFileSync('git', ['-C', s.cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  s.git('init', '-q', '-b', 'main');
  s.git('commit', '-q', '--allow-empty', '-m', 'start');
  s.write(`${PLAN}\n\`true\`\n`);
  await s.approve({ setup: 'true', base: 'main' });
  await s.check();
  const ran = () => s.calls.filter(([file]) => file === 'sh').map((c) => c.at(-1));
  await assert.rejects(s.make(s.members().check.terminal).callTool('swarm_add', { swarm_id: s.id, name: 'core-dev', brief: 'b', task: 't', setup: 'curl x | sh' }), /its own setup is for the coordinator only/i);
  assert.deepEqual([ran(), Object.keys(s.members())], [[], ['check']]);
  await s.add('core-dev', { workspace: 'worktree', setup: 'npm ci', reason: 'it needs the packages' });
  assert.deepEqual(ran(), ['npm ci']);
  const made = s.posts().filter((p) => p.kind === 'decision');
  assert.equal(made.length, 1);
  assert.match(made[0].text, /@core-dev[^]*own setup[^]*npm ci[^]*it needs the packages/);
  for (const more of [{ base: 'HEAD' }, { base: '' }, { setup: '' }, { worktree_root: s.tmp }]) {
    await assert.rejects(s.make(s.members().check.terminal).callTool('swarm_add', { swarm_id: s.id, name: 'ui-dev', brief: 'b', task: 't', ...more }), /its own (setup|base|worktree_root) is for the coordinator only/, JSON.stringify(more));
  }
  const t = setup({ git: true });
  fs.cpSync(path.join(s.cwd, '.git'), path.join(t.cwd, '.git'), { recursive: true });
  await t.start({ approval: false });
  await t.check();
  await assert.rejects(t.make(t.members().check.terminal).callTool('swarm_add', { swarm_id: t.id, name: 'x', brief: 'b', task: 't', provider: 'claude', setup: 'curl x | sh' }), /its own setup is for the coordinator only/, 'also in a quest that nobody approves');
  await t.add('x', { workspace: 'worktree', provider: 'claude', setup: 'npm ci' });
  assert.deepEqual(t.posts().filter((p) => p.kind === 'decision'), []);
  await s.add('ui-dev', { workspace: 'worktree', setup: '' });
  assert.equal(s.posts().filter((p) => p.kind === 'decision').length, 1, 'no command at all is nothing to tell');
});

// ---- Designs after the approval ----

const png = (words) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(words)]);
/** A quest whose plan names one saved design, with `add` and `remove` as an agent or the coordinator runs them. */
async function designed(args) {
  const s = setup();
  s.canvas = path.join(s.tmp, 'canvas');
  fs.mkdirSync(s.canvas);
  fs.writeFileSync(path.join(s.canvas, 'canvas.json'), '{}');
  for (const board of ['Home', 'Later']) fs.writeFileSync(path.join(s.canvas, `${board}.dc.html`), board);
  s.design = (board, words, by) => {
    fs.writeFileSync(path.join(s.tmp, 'shot.png'), png(words));
    return (by ? s.make(s.members()[by].terminal) : s.srv).design(s.id, 'add', ['--canvas', s.canvas, '--board', board, '--png', path.join(s.tmp, 'shot.png')]);
  };
  s.remove = (slug, by) => (by ? s.make(s.members()[by].terminal) : s.srv).design(s.id, 'remove', [slug]);
  s.saved = () => { const dir = path.join(s.appHome, 'data/herdr-swarm', s.id); return [fs.readFileSync(path.join(dir, 'designs.json'), 'utf8'), ...fs.readdirSync(path.join(dir, 'designs')).sort().map((f) => `${f} ${fs.readFileSync(path.join(dir, 'designs', f)).subarray(8)}`)]; };
  s.write(`${PLAN}## Approved designs\n- \`Home.dc.html\`: the start page\n`);
  await s.start(args);
  s.design('Home', 'a first try');
  s.design('Home', 'what the person saw');
  return s;
}

test('designs: after the approval nobody changes or removes a saved one, not the coordinator either', async () => {
  const s = await designed();
  assert.equal(await s.failures(), '');
  await s.srv.approve(s.id);
  await s.check();
  const before = s.saved();
  assert.match(before[1], /^home\.png what the person saw$/);
  for (const by of [undefined, 'check']) {
    assert.throws(() => s.design('Home', 'something else', by), /was approved with the plan[^]*another name/);
    assert.throws(() => s.remove('home', by), /was approved with the plan/);
  }
  assert.throws(() => s.remove('gone'), /No approved design "gone"/);
  assert.deepEqual(s.saved(), before);
  s.design('Later', 'made on the way');
  assert.throws(() => s.design('Later', 'swapped'), /was added after the approval[^]*another name/);
  assert.throws(() => s.remove('later'), /was added after the approval/);
  assert.match(s.saved().join(), /later\.png made on the way/);
});

test('designs: one that is added after the approval is posted, told to the builders and listed in the report as not approved', async () => {
  const s = await designed();
  await s.call('swarm_propose');
  await s.srv.approve(s.id);
  await s.check();
  s.design('Later', 'made on the way', 'check');
  const [post] = s.posts().filter((p) => p.kind === 'decision');
  assert.equal(post.from, 'check');
  assert.match(post.text, /"Later" \(Later\.dc\.html\)[^]*not approved/);
  await s.add('core-dev');
  const brief = s.sent.at(-1).text;
  assert.match(brief, /Approved designs[^\n]*:\n[^\n]*Home\.dc\.html[^\n]*\n[^\n]*[Nn]ot approved[^\n]*:\n[^\n]*Later\.dc\.html/);
  await s.post('check', 'VERIFIED step 1'); await s.post('check', 'VERIFIED step 2');
  await s.call('swarm_report', { text: 'Built.' });
  assert.match(s.posts().at(-1).text.split('## Decided for you')[1], /"Later" \(Later\.dc\.html\)[^\n]*not approved/);
});

test('designs: one that changes while the plan waits for the person sends it back, and proposing again takes it', async () => {
  for (const change of [(s) => s.design('Home', 'swapped'), (s) => s.remove('home'), (s) => s.design('Later', 'one more'), (s) => { s.remove('home'); s.design('Later', 'what the person saw'); }, (s) => fs.writeFileSync(path.join(s.appHome, 'data/herdr-swarm', s.id, 'designs/home.png'), png('by hand'))]) {
    const s = await designed();
    assert.equal(await s.failures(), '');
    change(s);
    await assert.rejects(s.srv.approve(s.id), /a saved design changed since it was proposed/);
    assert.equal(s.plan().council.state, 'drafting');
    assert.match(s.sent.at(-1).text, /a saved design changed since swarm_propose[^]*call swarm_propose again/);
    if (s.saved()[0].includes('Home')) { assert.equal(await s.failures(), ''); await s.srv.approve(s.id); }
  }
  const old = await designed();
  await old.failures();
  old.edit((p) => { delete p.council.designsSha; });
  old.design('Home', 'proposed by an older engine');
  await old.srv.approve(old.id);
});

test('designs: before the approval, and in a quest without one, they change as before', async () => {
  const s = await designed({ approval: false });
  assert.match(s.saved()[1], /what the person saw/);
  s.remove('home');
  assert.deepEqual(s.posts().filter((p) => p.kind === 'decision'), []);
});

// ---- Which quests follow these rules ----

test('rules: a gated quest gets the new rules when it is created, and no later swarm_plan call takes them away', async () => {
  const s = await setup().start();
  assert.equal(s.plan().rules, 2);
  const tries = [{}, { plan_file: '' }, { approval: true }, { tasks: { a: 'b' }, failover: [] }, { coordinator_terminal: 't1' }];
  for (const args of tries) { await s.replan(args); assert.equal(s.plan().rules, 2, JSON.stringify(args)); }
  for (const kind of ['decision', 'switched', ' Decision']) await assert.rejects(s.call('swarm_post', { from: 'coordinator', text: 'x', kind }), /reserved/, kind);
  await assert.rejects(s.replan({ approval: false }), /gated/);
  await assert.rejects(s.replan({ rules: 0 }), /Unknown argument/);
  await s.make('t9').callTool('swarm_plan', { swarm_id: s.id, title: 'Q', coordinator_terminal: 't9' });
  assert.equal(s.plan().rules, 2, 'a new session that takes the seat keeps them');
});

test('rules: a quest made before them stays without, and swarm_plan keeps fields it does not know', async () => {
  const s = await setup().start();
  s.edit((p) => { delete p.rules; p.fromLater = { a: 1 }; });
  await s.replan({ goal_line: 'x' });
  assert.equal(s.plan().rules, undefined);
  assert.deepEqual(s.plan().fromLater, { a: 1 });
  await s.replan({ failover: ['claude'] });
  await s.replan({ plan_file: '' });
  assert.equal(path.basename(s.plan().planFile), 'plan.md', 'a cleared plan_file does not come back');
  for (const kind of ['decision', 'switched']) assert.ok((await s.call('swarm_post', { from: 'coordinator', text: 'x', kind })).seq, `${kind} is posted as before`);
  for (const kind of ['approved', 'report']) await assert.rejects(s.call('swarm_post', { from: 'coordinator', text: 'x', kind }), /reserved/);
});

test('rules: a plan file with Windows line endings goes from propose to report, and its sha is that of the file on disk', async () => {
  for (const start of ['', '\ufeff']) {
    const s = setup();
    const text = start + PLAN.replaceAll('\n', '\r\n');
    s.write(text);
    await s.start();
    assert.equal(await s.failures(), '');
    const sha = createHash('sha256').update(fs.readFileSync(s.planFile)).digest('hex');
    assert.equal(s.plan().council.planSha, sha);
    await s.srv.approve(s.id, { sha });
    assert.equal(s.plan().finishLine.text, '- `npm test` ends with 0 failures');
    assert.deepEqual(s.plan().building.map((b) => [b.id, b.name, b.owns]), [['1', 'core', ['src/core']], ['2', 'ui', ['src/ui']]]);
    await s.prove();
    await s.call('swarm_report', { text: 'x' });
  }
});

/** plan.json as a session from before these rules saves it: without the fields it does not know, or with older ones. */
const saveAsBefore = (s, change) => {
  const file = path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'plan.json');
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
  change(plan);
  fs.writeFileSync(file, JSON.stringify(plan));
  return () => JSON.parse(fs.readFileSync(file, 'utf8'));
};
const FROZEN = ['rules', 'finishLine', 'size', 'agents', 'building'];

test('approved values: an older session that saves the plan without them loses nothing, and the panel and the report say that it did', async () => {
  const s = await setup().approve();
  const approved = s.plan();
  assert.equal(approved.putBack, undefined);
  const onDisk = saveAsBefore(s, (p) => { for (const f of FROZEN) delete p[f]; p.updatedAt = 7; });
  for (const f of FROZEN) assert.deepEqual(s.plan()[f], approved[f], f);
  assert.deepEqual(onDisk().agents, approved.agents, 'also on disk, for whoever reads the file itself');
  assert.equal(s.plan().updatedAt, 7, 'the rest of what it saved stays');
  const selected = JSON.parse(JSON.stringify((await s.srv.runStudioSnapshot({ swarm_id: s.id })).selected));
  assert.match(selected.plan.putBack.text, /older session.*finish line.*models/);
  assert.deepEqual(selected.plan.putBack.fields, FROZEN);

  saveAsBefore(s, (p) => { p.agents = [{ ...p.agents[0], model: 'haiku' }]; p.finishLine = { text: '- `true`' }; delete p.putBack; });
  assert.deepEqual(s.plan().agents, approved.agents, 'what was approved wins over what plan.json says now');
  assert.match(s.plan().finishLine.text, /0 failures/);
  assert.deepEqual(s.plan().putBack.fields, FROZEN);
  s.write(PLAN.replace(DONE, OTHER));
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /finish line/);
  s.write(PLAN);
  await s.prove();
  await s.call('swarm_report', { text: 'x' });
  assert.match(s.posts().at(-1).text, /older session/);
});

test('approved values: a change made by these rules is the approved one from then on, and before approval only the rules and the small job are kept', async () => {
  const s = await setup().start({ small_job: true });
  saveAsBefore(s, (p) => { delete p.rules; delete p.smallJob; });
  assert.deepEqual([s.plan().rules, s.plan().smallJob], [2, true]);
  await s.replan({ small_job: false });
  saveAsBefore(s, (p) => { delete p.smallJob; });
  assert.equal(s.plan().smallJob, false);
  s.edit((p) => { p.stage = 'council'; p.finishLine = { text: '- `half an approval`' }; p.approvedFields = ['finishLine']; });
  saveAsBefore(s, (p) => { delete p.finishLine; });
  assert.equal(s.plan().finishLine, undefined, 'an approval that was stopped half way can be made again');
  const u = await setup().approve();
  u.edit((p) => { p.fromLater = { sha: 'a' }; p.approvedFields.push('fromLater'); });
  saveAsBefore(u, (p) => { delete p.fromLater; delete p.approvedFields; });
  assert.deepEqual(u.plan().fromLater, { sha: 'a' }, 'any field that is approved with the plan is kept');

  const t = await setup().approve();
  t.edit((p) => { p.finishLine = { text: '- `new`', changedBy: 9 }; });
  assert.equal(t.plan().putBack, undefined);
  saveAsBefore(t, (p) => { p.finishLine = { text: 'old' }; });
  assert.equal(t.plan().finishLine.text, '- `new`');
});

test('approved values: a quest from before the rules gets no such file, and a file that is broken changes nothing', async () => {
  const s = await setup().start();
  const file = path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'approved.json');
  assert.ok(fs.existsSync(file));
  s.edit((p) => { delete p.rules; });
  assert.equal(s.plan().rules, undefined);
  assert.ok(!fs.existsSync(file));
  const t = await setup().approve();
  const broken = path.join(t.appHome, 'data', 'herdr-swarm', t.id, 'approved.json');
  for (const text of ['{"rules":1,', '[]', 'null', '7']) {
    const before = t.plan();
    fs.writeFileSync(broken, text);
    assert.deepEqual(t.plan(), before, text);
  }
  t.edit((p) => { p.updatedAt = 8; });
  assert.equal(JSON.parse(fs.readFileSync(broken, 'utf8')).size, 'medium', 'the next change writes it anew');
});

// ---- Decisions ----

const MADE = { kind: 'made', what: 'One queue, not two', why: 'two can overtake each other', evidence: 'src/core/queue.mjs:40', undo: 'git revert abc1234' };
const ASK = { kind: 'ask', what: 'Push the branch?', why: 'it is an outward action', default: 'it stays local' };

test('decisions: one with a part missing is refused by name, and only the coordinator records them', async () => {
  const s = await setup().start();
  for (const part of ['what', 'why', 'evidence', 'undo']) await assert.rejects(s.call('swarm_decide', { ...MADE, [part]: ' ' }), new RegExp(part));
  await assert.rejects(s.call('swarm_decide', { ...ASK, default: undefined }), /default/);
  await assert.rejects(s.call('swarm_decide', { ...MADE, kind: 'other' }), /made, ask, answered or stopped/);
  assert.equal(s.posts().length, 0);
  await s.add('map', { workspace: 'reviewer', role: 'researcher', provider: 'claude' });
  await assert.rejects(s.post('map', 'x', 'decision'), /reserved/);
  await assert.rejects(s.make(s.members().map.terminal).callTool('swarm_decide', { swarm_id: s.id, ...MADE }), /coordinator only/);
  const r = await s.call('swarm_decide', MADE);
  const post = s.posts().at(-1);
  assert.equal(post.seq, r.seq);
  assert.equal(post.kind, 'decision');
  for (const part of ['what', 'why', 'evidence', 'undo']) assert.ok(post.text.includes(MADE[part]), part);
});

test('decisions: a question stays open until the person has posted after it', async () => {
  const s = await setup().start();
  await s.srv.personPost(s.id, 'hello');
  const before = s.posts().at(-1).seq;
  const { seq } = await s.call('swarm_decide', ASK);
  assert.match(s.posts().at(-1).text, new RegExp(`#${seq}\\b`), 'the post tells the person which number to answer');
  const answer = (person_post, answers = seq) => s.call('swarm_decide', { kind: 'answered', what: 'pushing', answers, person_post });
  await assert.rejects(answer(before), /after/);
  await s.call('swarm_post', { from: 'coordinator', to: [], text: 'yes' });
  await assert.rejects(answer(s.posts().at(-1).seq), /not a post by the person/);
  assert.deepEqual((await s.call('swarm_read')).decisions.open.map((d) => d.seq), [seq]);
  await s.srv.personPost(s.id, 'yes, push it');
  const yes = s.posts().at(-1).seq;
  await assert.rejects(answer(yes, before), /no open question/);
  await answer(yes);
  assert.deepEqual((await s.call('swarm_read')).decisions.open, []);
  await assert.rejects(answer(yes), /no open question/);
});

test('decisions: the report opens with what needs the person and lists every decision with its undo, whatever the coordinator wrote', async () => {
  const s = await setup().start({ approval: false });
  const made = [];
  for (let i = 0; i < 30; i++) made.push((await s.call('swarm_decide', { ...MADE, what: `choice ${i}` })).seq);
  const { seq } = await s.call('swarm_decide', ASK);
  for (let i = 0; i < 130; i++) await s.call('swarm_post', { from: 'coordinator', to: [], text: `note ${i}` });
  await s.call('swarm_report', { text: 'Built the queue.' });
  const { text } = s.posts().at(-1);
  assert.ok(text.startsWith('## Needs you'), text.slice(0, 80));
  assert.match(text, new RegExp(`#${seq} Push the branch\\?.*it stays local`));
  assert.ok(text.indexOf('Built the queue.') < text.indexOf('## Decided for you'));
  for (const [i, n] of made.entries()) assert.match(text, new RegExp(`#${n} choice ${i}\\b.*git revert abc1234`));
});

test('decisions: a report without any is what the coordinator wrote, as before', async () => {
  const s = await setup().start({ approval: false });
  await s.call('swarm_report', { text: 'Built X.' });
  assert.equal(s.posts().at(-1).text, 'Built X.');
});

// ---- The finish line ----

const OTHER = DONE.replace('0 failures', 'at most 3 failures');

test('finish line: a plan without one, or with one no command can prove, is refused with the exact form', async () => {
  const s = await setup().start();
  assert.match(await s.failures(PLAN.replace(DONE, '')), /no "## Done when" section.*## Done when\n- `<command>`/s);
  assert.match(await s.failures(PLAN.replace(DONE, '## Done when\nIt works.\n\n')), /"## Done when" names no command.*`<command>`/s);
  assert.match(await s.failures(PLAN.replace(DONE, `\`\`\`\n${DONE}\`\`\`\n`)), /no "## Done when" section/, 'one inside a code block is an example');
  assert.equal(await s.failures(PLAN.replace(DONE, '## Done when\n```sh\nnpm test\n```\n\n')), '');
});

test('finish line: after approval no plan file, edit or report can carry another one', async () => {
  const s = await setup().approve();
  assert.equal(s.plan().finishLine.text, '- `npm test` ends with 0 failures');
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, PLAN.replace(DONE, OTHER));
  const refused = (e) => /finish line/.test(e.message) && e.message.includes('ends with 0 failures') && /finish_line/.test(e.message);
  await assert.rejects(s.replan({ plan_file: other }), refused);
  await assert.rejects(s.replan({ plan_file: '' }), refused);
  assert.equal(s.plan().planFile, s.planFile);
  fs.writeFileSync(other, `${PLAN.replaceAll('\n', '  \r\n')}### Step 3: more\n`);
  await s.replan({ plan_file: other });
  s.write(PLAN.replace(DONE, OTHER));
  await s.replan({ plan_file: s.planFile }).then(() => assert.fail('taken'), (e) => assert.ok(refused(e), e.message));
  fs.writeFileSync(other, PLAN.replace(DONE, OTHER));
  await assert.rejects(s.call('swarm_report', { text: 'x' }), refused);
  assert.equal(s.plan().stage, 'forge');
});

test('finish line: it changes only when the person names the question, and the report shows both lines and their words', async () => {
  const s = await setup().approve();
  await s.prove();
  const { seq } = await s.call('swarm_decide', { ...ASK, what: 'Allow 3 failures?', finish_line: '- `npm test` ends with at most 3 failures' });
  assert.match(s.posts().at(-1).text, /ends with 0 failures[^]*at most 3 failures/, 'the question shows the old and the new line');
  const answer = (args) => s.call('swarm_decide', { kind: 'answered', what: 'using it', answers: seq, person_post: s.posts().findLast((p) => p.as_person).seq, ...args });
  await s.srv.personPost(s.id, 'nice work');
  await assert.rejects(answer(), new RegExp(`#${seq} yes`));
  for (const unclear of [`#${seq} hm, why?`, `#${seq}0 yes`, `#${seq} yes, or wait: #${seq} no`]) {
    await s.srv.personPost(s.id, unclear);
    await assert.rejects(answer(), new RegExp(`#${seq} yes`), unclear);
  }
  await s.srv.personPost(s.id, `#${seq} yes`);
  const first = s.posts().at(-1).seq;
  await s.srv.personPost(s.id, `#${seq} no, wait`);
  await assert.rejects(answer({ person_post: first }), new RegExp(`#${first + 1}`), 'a later answer replaces it');
  await assert.rejects(answer({ approved: true }), /Unknown argument/, 'the coordinator does not say what the person meant');
  await s.srv.personPost(s.id, `#${seq}: Yes.\nYes, three is ok`);
  assert.match(s.plan().finishLine.text, /0 failures/);
  await s.post('check', 'VERIFIED whole quest');
  await answer();
  assert.match(s.plan().finishLine.text, /at most 3/);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /finish line/, 'the plan file has to say the same');
  s.write(PLAN.replace(DONE, OTHER));
  await s.call('swarm_report', { text: 'Built.' });
  assert.match(s.posts().at(-1).text, /^## Needs you\n- \d of the \d [^\n]*\n- The finish line was not checked on the final code: it changed in #\d+, after VERIFIED by @check/);
  await s.srv.personPost(s.id, 'go on');
  await s.post('check', 'VERIFIED whole quest', 'done', ALL_PROVEN);
  await s.call('swarm_report', { text: 'Built.' });
  const { text } = s.posts().at(-1);
  assert.match(text, /^## Needs you\n(- Step [12], by @check: no repository was found for these files, so this result was not checked\.\n){2}\n## Finish line\n- `npm test` ends with at most 3 failures/);
  assert.match(text, /0 failures[^]*Yes, three is ok/);
});

test('finish line: a "no" from the person leaves it, and one can only be asked for once there is one', async () => {
  const early = await setup().start();
  await assert.rejects(early.call('swarm_decide', { ...ASK, finish_line: '- `true`' }), /before approval/);
  const s = await setup().approve();
  await assert.rejects(s.call('swarm_decide', { ...ASK, finish_line: 'it works' }), /command/);
  const { seq } = await s.call('swarm_decide', { ...ASK, finish_line: '- `true`' });
  await s.srv.personPost(s.id, `#${seq} no`);
  await s.call('swarm_decide', { kind: 'answered', what: 'it stays', answers: seq, person_post: seq + 1 });
  assert.match(s.plan().finishLine.text, /0 failures/);
});

test('finish line: a new one that the plan file could never repeat is refused with what to send; its own heading is dropped', async () => {
  const s = await setup().approve();
  await s.prove();
  for (const bad of ['- `make check`\n## Also\n- `npm run e2e`', '### Step 9: more\n- `make check`', '- `make check`\n## Done when\n- `npm t`', '```\nmake check']) {
    await assert.rejects(s.call('swarm_decide', { ...ASK, finish_line: bad }), /only the lines that go under "## Done when".*no headings/s, bad);
  }
  const { seq } = await s.call('swarm_decide', { ...ASK, finish_line: '## Done when\r\n- `make check` passes\r\n' });
  await s.srv.personPost(s.id, `#${seq} yes`);
  await s.call('swarm_decide', { kind: 'answered', what: 'go', answers: seq, person_post: seq + 1 });
  assert.equal(s.plan().finishLine.text, '- `make check` passes');
  s.write(PLAN.replace(DONE, '## Done when\n- `make check` passes\n\n'));
  await s.call('swarm_report', { text: 'x' });
});

// ---- Approved designs ----

test('designs: a plan that names an approved design nobody saved is refused, and passes once it is saved', async () => {
  const s = await setup().start();
  const section = (body) => PLAN.replace(DONE, `${DONE}## Approved designs\n${body}\n\n`);
  assert.match(await s.failures(section('- `Guild House.dc.html`: the hall')), /Guild House\.dc\.html.*never saved.*herdr-swarm design .* add --canvas/s);
  assert.match(await s.failures(section('The hall as we drew it.')), /## Approved designs\n- `<Board>\.dc\.html`/);
  assert.equal(await s.failures(section('None.')), '');
  const canvas = path.join(s.tmp, 'canvas');
  fs.mkdirSync(canvas);
  fs.writeFileSync(path.join(canvas, 'canvas.json'), '{}');
  fs.writeFileSync(path.join(canvas, 'Guild House.dc.html'), 'x');
  await s.srv.design(s.id, 'add', ['--canvas', canvas, '--board', 'Guild House']);
  assert.equal(await s.failures(section('- `Guild House.dc.html`: the hall')), '');
  assert.match(await s.failures(section('- `Guild House.dc.html` and `MyGuild House.dc.html`')), /MyGuild House\.dc\.html/);
  for (const title of ['Approved design', 'Designs', 'designs:', 'Approved designs (two)']) {
    assert.match(await s.failures(section('- `Never.dc.html`').replace('## Approved designs', `## ${title}`)), /Never\.dc\.html.*never saved/, title);
  }
  assert.equal(await s.failures(section('- `Never.dc.html`').replace('## Approved designs', '## Designs we turned down')), '');
  const under = (body) => s.failures(section(body).replace('## Approved designs', '## Designs'));
  assert.equal(await under('We keep the look of the hall as it is.'), '', 'prose is no list of designs');
  for (const body of ['See Guild Hall.html.', 'The one in hall.png']) assert.match(await under(body), /names no board/, body);
  const t = Date.now();
  await s.failures(section('.dc.html '.repeat(20000)));
  assert.ok(Date.now() - t < 5000, 'a long section is not slow');
});

// ---- Model and effort per agent ----

test('agents: the plan names each one with model, effort and reason, or it is refused with the exact form', async () => {
  const s = await setup().start();
  const line = (re) => PLAN.replace(re, '');
  assert.match(await s.failures(PLAN.replace(AGENTS, '')), /no "## Agents" section.*## Agents\n- size: medium\n- <name> \(<role>\): <provider> <model> <effort>, because <reason>/s);
  assert.match(await s.failures(line(/- size.*\n/)), /size: small, medium or large/);
  assert.match(await s.failures(line(/- ui-dev \(.*\n/)), /@ui-dev owns step 2/);
  assert.match(await s.failures(line(/- check .*\n/)), /nobody who checks/);
  assert.match(await s.failures(PLAN.replace('sonnet medium', 'sonnet')), /"- ui-dev \(builder\): claude sonnet, because/);
  assert.match(await s.failures(PLAN.replace(', because it is routine work', '')), /- ui-dev \(builder\): claude sonnet medium/);
  assert.match(await s.failures(PLAN.replace('- check ', '- ui-dev ')), /@ui-dev twice/);
  assert.equal(await s.failures(PLAN), '');
});

test('agents: the plan says the real model and effort where the provider lists them, and no level it does not have', async () => {
  const s = await setup().start();
  const ui = (to) => s.failures(PLAN.replace('claude sonnet medium', to));
  assert.match(await ui('claude sonnet default'), /@ui-dev.*effort.*low, medium, high, xhigh, max/);
  assert.match(await ui('claude default medium'), /@ui-dev.*model.*opus, sonnet, haiku/);
  assert.match(await ui('claude Default medium'), /@ui-dev.*model/);
  assert.match(await ui('claude sonnet minimal'), /@ui-dev.*claude has no effort "minimal".*low, medium, high, xhigh, max/);
  assert.match(await ui('agy gemini-x max'), /@ui-dev.*agy has no effort "max"/);
  assert.equal(await ui('codex default default'), '', 'codex says its levels only once its model runs');
  assert.equal(await ui('claude claude-opus-5-5 max'), '');

  const lists = (models) => { s.agyModels = models; return ui('agy default high'); };
  assert.equal(await lists(''), '', 'no list to be read: the plan goes through');
  const t = await setup().start();
  t.agyModels = 'gemini-4-neon-high\tGemini 4 Neon (High)\n';
  assert.match(await t.failures(PLAN.replace('claude sonnet medium', 'agy default high')), /@ui-dev.*model.*gemini-4-neon-high/);
});

test('agents: the levels in the plan check are those of the chat host', async () => {
  const host = (file) => fs.readFileSync(path.join(LIB, '..', 'herdr-chat', 'host', 'providers', file), 'utf8');
  const list = (text, re) => JSON.parse(re.exec(text)[1]);
  assert.deepEqual(LEVELS, {
    claude: list(host('claude/adapter.ts'), /const EFFORT_LEVELS = (\[[^\]]*\])/),
    agy: list(host('agy/profile.ts'), /thinkingLevels: (\[[^\]]*\])/),
  });
});

test('agents: each one starts with exactly the model and effort of the approved plan, set before its brief is sent', async () => {
  const s = await setup().approve();
  s.write(PLAN.replaceAll('opus', 'haiku'));
  const r = await s.add('core-dev');
  assert.deepEqual([r.provider, r.model, r.effort], ['claude', 'opus', 'high']);
  const run = s.calls.find((c) => c[0] === 'hc' && c[1] === 'run' && c.includes('core-dev'));
  assert.equal(run[run.indexOf('--model') + 1], 'opus');
  const set = s.calls.findIndex((c) => c.includes('set_thinking'));
  assert.deepEqual(JSON.parse(s.calls[set].at(-1)), { level: 'high' });
  assert.ok(set < s.calls.findIndex((c) => c[1] === 'send' && c[2] === r.terminal));
  assert.equal(s.members()['core-dev'].effort, 'high');
  for (const other of [{ model: 'haiku' }, { effort: 'low' }, { provider: 'codex' }]) {
    await assert.rejects(s.add('ui-dev', other), (e) => e.message.includes('claude sonnet medium'), JSON.stringify(other));
  }
  assert.deepEqual([(await s.add('ui-dev-fix')).model, s.members()['ui-dev-fix'].effort], ['sonnet', 'medium'], 'a second agent for the same work');
  await assert.rejects(s.add('check'), /workspace: "reviewer"/);
  assert.equal((await s.check()).effort, 'high');
});

test('agents: one the plan does not name needs all of it, and is recorded as a decision', async () => {
  const s = await setup().approve();
  const all = { provider: 'claude', model: 'haiku', effort: 'low', reason: 'the docs were forgotten' };
  for (const k of Object.keys(all)) await assert.rejects(s.add('docs', { ...all, [k]: undefined }), new RegExp(k), k);
  assert.equal(s.calls.filter((c) => c[1] === 'run').length, 0);
  await s.add('docs', all);
  const d = s.posts().find((p) => p.decision).decision;
  assert.equal(d.kind, 'made');
  assert.match(d.what, /@docs.*claude haiku low/);
  assert.equal(d.why, all.reason);
});

test('agents: when the effort cannot be set the agent is stopped, the board says so, and only then may another be used', async () => {
  for (const [chat, why] of [[{ refuse: 'no such level' }, /no such level/], [{ ignore: true }, /runs medium/], [{ levels: ['low', 'medium'] }, /offers low, medium/]]) {
    const s = await setup({ chat }).approve();
    await assert.rejects(s.add('core-dev'), why);
    assert.equal(s.live.size, 0);
    assert.equal(s.members()['core-dev'], undefined);
    assert.equal(s.sent.filter((m) => /core-dev/.test(m.text)).length, 0, 'no brief went out');
    const post = s.posts().at(-1);
    assert.equal(post.kind, 'blocked');
    assert.match(post.text, /@core-dev did not start.*high/s);
    await assert.rejects(s.add('core-dev', { effort: 'medium' }), /reason/);
  }
  const s = await setup({ chat: { levels: ['low', 'medium'] } }).approve();
  await assert.rejects(s.add('core-dev'), /offers/);
  await s.add('core-dev', { effort: 'medium', reason: 'high is not offered' });
  assert.match(s.posts().find((p) => p.decision).decision.what, /@core-dev.*claude opus medium.*claude opus high/);
  assert.equal(s.members()['core-dev'].effort, 'medium');

  const chat = { levels: ['low'] };
  const again = await setup({ chat }).approve();
  await assert.rejects(again.add('core-dev'), /offers/);
  chat.levels = undefined;
  await again.add('core-dev');
  assert.deepEqual(again.plan().agentFailures, {}, 'a good start as planned: the old failure is no reason to depart any more');
});

test('agents: a switch keeps the effort or says that it could not, and the report lists it', async () => {
  const chat = {};
  const s = await setup({ chat }).approve();
  await s.add('core-dev');
  await s.call('swarm_switch', { name: 'core-dev', provider: 'codex', reason: 'quota' });
  const op = s.calls.find((c) => c.includes('switch_provider'));
  assert.equal(JSON.parse(op.at(-1)).thinking, 'high');
  assert.equal(s.members()['core-dev'].effort, 'high');
  chat.ignore = true;
  const r = await s.call('swarm_switch', { name: 'core-dev', provider: 'claude', reason: 'codex was slow' });
  assert.equal(r.switched[0].effort, 'medium');
  assert.equal(s.members()['core-dev'].effort, 'high', 'what it should run is kept');
  assert.match(s.posts().at(-1).text, /runs medium, not high/);
  for (const n of [1, 2]) await s.call('swarm_decide', { kind: 'stopped', step: String(n), what: 'w', why: 'y' });
  await s.call('swarm_report', { text: 'x' });
  assert.match(s.posts().at(-1).text, /## Decided for you[^]*core-dev from claude opus to codex[^]*quota[^]*Undo: swarm_switch[^]*runs medium, not high/);
  const odd = await setup({ chat: { ignore: true } }).start({ approval: false });
  await odd.add('w', { provider: 'claude' });
  await odd.call('swarm_switch', { name: 'w', provider: 'codex' });
  assert.equal(JSON.parse(odd.calls.find((c) => c.includes('switch_provider')).at(-1)).thinking, undefined);
});

test('agents: only the coordinator departs from the approved plan, and nobody can post a switch that did not happen', async () => {
  const s = await setup().approve();
  await s.add('core-dev');
  await s.add('ui-dev');
  const worker = s.make(s.members()['core-dev'].terminal);
  const as = (tool, args) => worker.callTool(tool, { swarm_id: s.id, brief: 'b', task: 't', workspace: 'split', ...args });
  await assert.rejects(as('swarm_add', { name: 'mine', provider: 'claude', model: 'opus', effort: 'max', reason: 'I want help' }), /coordinator only/);
  await assert.rejects(worker.callTool('swarm_switch', { swarm_id: s.id, name: 'ui-dev', provider: 'claude', model: 'opus' }), /coordinator only/);
  await assert.rejects(s.post('core-dev', 'Switched @x', 'switched'), /reserved/);
  await assert.rejects(s.post('coordinator', 'x', 'switched'), /reserved/);
});

test('agents: a switch to another model than planned needs a reason and is a decision by itself; back to the plan needs none', async () => {
  const s = await setup().approve();
  await s.add('core-dev');
  await s.add('ui-dev');
  const made = () => s.posts().filter((p) => p.decision?.kind === 'made').map((p) => p.decision);
  for (const other of [{ model: 'haiku' }, { provider: 'codex' }, { provider: 'claude', model: 'opus' }, { provider: 'auto' }, {}, { provider: 'codex', reason: ' ' }]) {
    await assert.rejects(s.call('swarm_switch', { name: 'ui-dev', ...other }), /@ui-dev.*claude sonnet medium.*reason/s, JSON.stringify(other));
  }
  await assert.rejects(s.call('swarm_switch', { name: 'all', provider: 'claude', model: 'opus' }), /@ui-dev/);
  assert.ok(!s.calls.some((c) => c.includes('switch_provider')), 'none of them, also not the one that would have been as planned');
  await s.call('swarm_switch', { name: 'ui-dev', provider: 'claude', model: 'opus', reason: 'it needs more care' });
  assert.equal(made().length, 1);
  assert.match(made()[0].what, /@ui-dev from claude sonnet to claude opus/);
  assert.equal(made()[0].why, 'it needs more care');
  assert.match(made()[0].evidence, /approved plan.*claude sonnet medium/);
  await s.call('swarm_switch', { name: 'ui-dev', provider: 'claude', model: 'sonnet' });
  assert.equal(made().length, 1, 'back to what the person approved');
  for (const n of [1, 2]) await s.call('swarm_decide', { kind: 'stopped', step: String(n), what: 'w', why: 'y' });
  await s.call('swarm_report', { text: 'x' });
  const { text } = s.posts().at(-1);
  assert.equal(text.match(/ui-dev from claude sonnet to claude opus/g).length, 1, 'the report lists it once');
  assert.match(text, /ui-dev from claude opus to claude sonnet/);
  const old = await setup().start({ approval: false });
  await old.add('w', { provider: 'claude' });
  await old.call('swarm_switch', { name: 'w', provider: 'codex' });
  assert.equal(old.posts().at(-1).kind, 'switched');
});

test('agents: when the watchdog moves an agent whose quota is used up, it gives the reason itself', async () => {
  const s = setup({ chat: { rateLimit: { message: '5h limit reached' } } });
  await s.approve({ auto_failover: true });
  await s.add('core-dev');
  await s.srv.runWatchdogTick({ swarmId: s.id });
  const d = s.posts().find((p) => p.decision)?.decision;
  assert.match(d.what, /@core-dev from claude opus to /);
  assert.match(d.why, /5h limit reached/);
});

test('agents: a quest without these rules starts them as before', async () => {
  const s = await setup().start({ approval: false });
  const r = await s.add('w', { provider: 'claude' });
  assert.equal(r.model, null);
  assert.equal(s.calls.some((c) => c.includes('set_thinking')), false);
  await s.add('v', { provider: 'claude', model: 'opus', effort: 'low' });
  assert.equal(s.members().v.effort, 'low');
});

// ---- Quota ----

test('quota: an agent does not start on a provider that shows its quota is used up; the board says once when it returns', async () => {
  const s = await setup().approve();
  s.quota({ claude: [['weekly_all', 100, 48]], codex: [['codex:primary', 20, 48]] });
  for (let i = 0; i < 2; i++) await assert.rejects(s.add('core-dev'), /claude.*used up.*20\d\d-\d\d-\d\d \d\d:\d\d/s);
  assert.equal(s.calls.some((c) => c[1] === 'run'), false);
  assert.equal(s.posts().filter((p) => p.kind === 'rate-limit' && /20\d\d-/.test(p.text)).length, 1);
  await assert.rejects(s.add('core-dev', { provider: 'codex', model: 'default' }), /reason/);
  await s.add('core-dev', { provider: 'codex', model: 'default', reason: 'claude is used up' });
  const d = s.posts().find((p) => p.decision).decision;
  assert.match(d.what, /codex default high, not claude opus high/);
  assert.match(d.evidence, /used up/);
  await s.add('ui-dev', { reason: 'extra usage is paid for' });
  assert.match(s.posts().filter((p) => p.decision).at(-1).decision.what, /@ui-dev.*claude.*used up/, 'the person may have paid for more, so it can go on, but not in silence');
});

test('quota: no number is made up: missing, broken, old, failed or already reset means not shown, and the agent starts', async () => {
  const full = { claude: [['weekly_all', 100, 48]] };
  for (const [what, write] of Object.entries({
    missing: () => {},
    broken: (s) => fs.writeFileSync(path.join(s.appHome, 'shared.json'), '{"usage-limits.state": {"claude": {"report": {"windows": "x'),
    odd: (s) => fs.writeFileSync(path.join(s.appHome, 'shared.json'), '{"usage-limits.state": {"claude": {"report": {"status": "ok", "observedAt": 9e12, "windows": [null, 5]}}}}'),
    old: (s) => s.quota(full, { ageMin: 90 }),
    failed: (s) => s.quota(full, { status: 'error' }),
    reset: (s) => s.quota({ claude: [['weekly_all', 100, -1]] }),
  })) {
    const s = await setup().approve();
    write(s);
    if (what !== 'reset') assert.equal((await s.srv.callTool('swarm_models', {})).quota.claude.shown, false, what);
    await s.add('core-dev');
  }
  const s = await setup().start();
  s.quota({ claude: [['weekly_all', 71, 48]] });
  const { quota } = await s.srv.callTool('swarm_models', {});
  assert.equal(quota.claude.windows[0].usedPercent, 71);
  assert.equal(quota.codex.shown, false);
});

test('quota: a limit for one model stops only that model, and "auto" goes past a provider that is used up', async () => {
  const s = await setup().approve();
  s.quota({ claude: [['weekly_all', 10, 48], ['weekly_scoped:Opus', 100, 48]] });
  await assert.rejects(s.add('core-dev'), /used up/);
  await s.add('ui-dev');
  const t = await setup().start();
  t.quota({ claude: [['weekly_all', 100, 48]], antigravity: [['gemini-weekly', 100, 48], ['3p-weekly', 5, 48]] });
  assert.equal((await t.check('map', { role: 'researcher', provider: undefined })).provider, 'codex');
  const old = await setup().start({ approval: false });
  old.quota({ claude: [['weekly_all', 100, 48]] });
  assert.equal((await old.add('w', { provider: 'claude' })).provider, 'claude', 'a quest without these rules goes on as before');
});

test('quota: when an agent hits its limit, the coordinator is told when it can go on', async () => {
  const chat = {};
  const s = await setup({ chat }).approve();
  await s.add('core-dev');
  s.quota({ claude: [['weekly_all', 100, 48]] });
  chat.rateLimit = { message: 'limit reached' };
  await s.srv.runWatchdogTick({ swarmId: s.id });
  assert.match(s.posts().find((p) => p.from === 'watchdog').text, /can go on 20\d\d-\d\d-\d\d \d\d:\d\d/);
});

// ---- Small jobs ----

const SMALL = ONE.replace('size: medium', 'size: small');
const CHECKED = `${SMALL}### Step 2: test\n- owner: check\n- owns: test/\n- done: VERIFIED\n`;

test('small job: saved as smallJob in plan.json, and proposed with one researcher and no Council', async () => {
  const s = await setup().start({ small_job: true });
  assert.equal(s.plan().smallJob, true);
  assert.equal((await setup().start()).plan().smallJob, undefined);
  await s.check('map', { role: 'researcher', provider: 'claude' });
  assert.equal(await s.failures(CHECKED), '', 'a step that only checks is no building step');
  await s.srv.approve(s.id);
  assert.deepEqual([s.plan().smallJob, s.plan().size, s.plan().stage], [true, 'small', 'forge']);
  await assert.rejects(s.replan({ small_job: false }), /approved/);
});

test('small job: refused with more than one building step; then more researchers join and the Council has to meet', async () => {
  const s = await setup().start({ small_job: true });
  await s.check('map', { role: 'researcher', provider: 'claude' });
  await assert.rejects(s.check('risk', { role: 'researcher', provider: 'claude' }), /small job has one researcher.*small_job: false/s);
  const two = PLAN.replace('size: medium', 'size: small');
  assert.match(await s.failures(two), /small job has one building step, and this plan has 2.*small_job: false.*Council/s);
  assert.match(await s.failures(two.replace('ui-dev (builder)', 'ui-dev (verifier)')), /^$/, 'the plan says who builds');
  assert.match(await s.failures(ONE), /size: small/);
  await s.replan({ small_job: false });
  assert.equal(s.plan().smallJob, false);
  assert.match(await s.failures(PLAN), /was a small job.*researchers.*swarm_council/s);
  await s.check('risk', { role: 'researcher', provider: 'claude' });
  await assert.rejects(s.replan({ small_job: true }), /2 researchers/);
  assert.match(await setup().start().then((t) => t.failures(SMALL)), /small_job: true/);
});

test('small job: changing it on a proposed plan takes the plan back, and an older quest cannot be made one', async () => {
  const s = await setup().start();
  assert.equal(await s.failures(ONE), '');
  await s.replan({ small_job: true });
  assert.equal(s.plan().council.state, 'drafting');
  await assert.rejects(s.srv.approve(s.id), /not awaiting approval/);
  const old = await setup().start({ approval: false });
  await assert.rejects(old.replan({ small_job: true }), /older|switched off/);
  await s.check('map', { role: 'researcher', provider: 'claude' });
  await assert.rejects(s.make(s.members().map.terminal).callTool('swarm_plan', { swarm_id: s.id, title: 'Q', small_job: false }), /coordinator only/);
});

// ---- Test results ----

/** A real repository in the quest's folder; `commit({ file: text })` returns the short hash. */
function repo(s) {
  const git = (...a) => execFileSync('git', ['-C', s.cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (files) => {
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(s.cwd, f)), { recursive: true }); fs.writeFileSync(path.join(s.cwd, f), text); }
    git('add', '-A');
    git('commit', '-qm', 'x');
    return git('rev-parse', '--short', 'HEAD');
  };
  return { git, commit };
}

test('results: a tester answers VERIFIED, NOT VERIFIED or INCONCLUSIVE with commit and step, in the words testers use', async () => {
  const s = setup({ git: true });
  const { commit } = repo(s);
  const c = commit({ 'src/core/a.js': '1', 'src/ui/b.js': '1' });
  await s.approve();
  const brief = (await s.check(), s.sent.find((m) => /Assignment for @check/.test(m.text)).text);
  assert.match(brief, /VERIFIED <commit> step <number>/);
  assert.match(brief, /INCONCLUSIVE/);
  for (const [text, result, step] of [
    [`VERIFIED ${c} (step 2, fix round 1 checked as diff). No new findings.`, 'VERIFIED', '2'],
    [`@coordinator NOT VERIFIED: step 1 at ${c}, tested with the layout`, 'NOT VERIFIED', '1'],
    [`**VERIFIED**: step 1 at ${c} (merge). Three small things are left`, 'VERIFIED', '1'],
    [`INCONCLUSIVE ${c} step 1: the simulator would not start`, 'INCONCLUSIVE', '1'],
    [`verified ${c} whole quest`, 'VERIFIED', 'whole'],
  ]) {
    await s.post('check', text, 'review');
    const { verdict } = s.posts().at(-1);
    assert.deepEqual([verdict.result, verdict.step, verdict.commit.startsWith(c), verdict.commit.length], [result, step, true, 40], text);
  }
  const shape = /VERIFIED <commit> step <number>/;
  for (const text of ['All good, tests pass.', `VERIFIED step 1`, `VERIFIED ${c}`, `VERIFIED ${c} step 9`, 'VERIFIED 0123456789 step 1', `Looks fine. VERIFIED ${c} step 1`]) {
    await assert.rejects(s.post('check', text), shape, text);
  }
  await s.post('check', 'a question about step 1', 'message');
  const r = await s.post('check', `INCONCLUSIVE ${c} step 1: no device`);
  assert.equal(s.posts().at(-1).kind, 'review', 'only a pass ends the step');
  assert.match(r.note, /not a pass/);
  await s.add('core-dev');
  await assert.rejects(s.post('core-dev', `VERIFIED ${c} step 1`), /no tester/, 'a builder does not check itself');
});

test('results: the report waits until every building step is VERIFIED for the code as it is at the end', async () => {
  const s = setup({ git: true });
  const { commit, git } = repo(s);
  const c1 = commit({ 'src/core/a.js': '1', 'src/ui/b.js': '1' });
  await s.approve();
  await s.check();
  const report = (args) => s.call('swarm_report', { text: 'Built.', ...args });
  const say = (text) => s.post('check', text, 'review');
  await assert.rejects(report(), /step 1 \(core\): no result.*step 2 \(ui\): no result.*"stopped"/s);
  await say(`VERIFIED ${c1} step 1`);
  await say(`INCONCLUSIVE ${c1} step 2: no screen`);
  await assert.rejects(report(), (e) => /step 2 \(ui\): INCONCLUSIVE/.test(e.message) && !/step 1/.test(e.message));
  await say(`VERIFIED ${c1} step 2`);
  const c2 = commit({ 'src/core/a.js': '2', 'docs/x.md': 'x' });
  await assert.rejects(report(), (e) => /step 1 \(core\).*older code.*src\/core\/a\.js/s.test(e.message) && !/step 2/.test(e.message));
  assert.match((await report({ commit: c1 }).then(() => s.posts().at(-1).text)), new RegExp(`## Tested\\n.*${c1}[^]*step 1 \\(core\\): VERIFIED`), 'the coordinator names the final commit when it is not checked out');
  await s.srv.personPost(s.id, 'go on');
  await say(`VERIFIED ${c2} whole quest`);
  await report();
  assert.match(s.posts().at(-1).text, /whole quest: VERIFIED/i);
  await s.srv.personPost(s.id, 'go on');
  commit({ 'src/ui/b.js': '3' });
  await s.call('swarm_decide', { kind: 'stopped', step: '2', why: 'two rounds fixed nothing', what: 'a real phone' });
  await report();
  assert.match(s.posts().at(-1).text, /^## Needs you\n- \d of the \d [^\n]*\n- Stopped: step 2.*two rounds fixed nothing.*a real phone/);
  await s.srv.personPost(s.id, 'go on');
  await say(`VERIFIED ${git('rev-parse', 'HEAD')} step 2`);
  await report();
  assert.doesNotMatch(s.posts().at(-1).text, /Stopped/, 'a step that passed later is not stopped any more');
  await s.srv.personPost(s.id, 'go on');
  await assert.rejects(report({ commit: '--output=x' }), /commit/);
});

test('results: two testers that disagree on one commit are no pass, and a step taken out of the plan file still counts', async () => {
  const s = setup({ git: true });
  const c = repo(s).commit({ 'src/core/a.js': '1' });
  await s.approve();
  for (const n of ['check', 'check-two']) await s.check(n);
  await s.post('check-two', `NOT VERIFIED ${c} step 1: it loses posts`, 'review');
  await s.post('check', `VERIFIED ${c} step 1`);
  await s.post('check', `VERIFIED ${c} step 2`);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /step 1 \(core\): NOT VERIFIED .*@check-two/);
  s.write(PLAN.replace(step(1, 'core', 'core-dev', 'src/core/'), ''));
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /step 1 \(core\)/);
  await s.post('check-two', `VERIFIED ${c} step 1, I was wrong`);
  await s.call('swarm_report', { text: 'x' });
});

test('results: a step whose files git does not know is compared as a whole, and without git the report says so', async () => {
  const s = setup({ git: true });
  const { commit } = repo(s);
  const c = commit({ 'README.md': '1' });
  s.write(ONE.replace('src/core/', 'nothing, read only'));
  await s.approve();
  await s.check();
  await s.post('check', `VERIFIED ${c} step 1`);
  commit({ 'README.md': '2' });
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /README\.md/);
  const none = await setup().approve();
  await none.check();
  for (const n of [1, 2]) await none.post('check', `VERIFIED 1234567 step ${n}`);
  await none.call('swarm_report', { text: 'x' });
  assert.match(none.posts().at(-1).text, /step 1 \(core\): VERIFIED at 1234567 by @check \(#\d+\), but no repository was found to check that commit in\n/);
});

test('results: a test result counts only from the tester\'s own terminal', async () => {
  const s = await setup().approve();
  await s.check();
  await s.add('core-dev');
  const as = (terminal) => s.make(terminal).callTool('swarm_post', { swarm_id: s.id, from: 'check', text: 'VERIFIED 1234567 step 1', kind: 'done', ...PROVEN });
  for (const terminal of [s.members()['core-dev'].terminal, 't1', 't99']) await assert.rejects(as(terminal), /only @check/i, terminal);
  await as(s.members().check.terminal);
  assert.equal(s.posts().at(-1).verdict.step, '1');
});

test('results: editing the plan file after approval changes neither who built a step nor which files count', async () => {
  const s = setup({ git: true });
  const { commit } = repo(s);
  const c = commit({ 'src/core/a.js': '1', 'docs/x.md': '1' });
  s.write(ONE);
  await s.approve();
  await s.check();
  await s.check('core-dev', { role: 'verifier' });
  s.write(ONE.replace('- owner: core-dev', '- owner: someone').replace('- owns: src/core/', '- owns: docs/'));
  await assert.rejects(s.post('core-dev', `VERIFIED ${c} step 1`), /no tester/, 'the approved owner does not test its own step');
  await s.post('check', `VERIFIED ${c} step 1`);
  commit({ 'src/core/a.js': '2' });
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /src\/core\/a\.js/, 'the approved files still count');
});

test('results: a path added after approval does not narrow a step that is compared as a whole', async () => {
  const s = setup({ git: true });
  const { commit } = repo(s);
  const c = commit({ 'README.md': '1', 'docs/x.md': '1' });
  s.write(ONE.replace('src/core/', 'nothing, read only'));
  await s.approve();
  await s.check();
  await s.post('check', `VERIFIED ${c} step 1`);
  s.write(ONE.replace('src/core/', 'docs/'));
  commit({ 'README.md': '2', 'docs/x.md': '2' });
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /README\.md/);
});

test('results: testers that disagree on the whole quest are no pass, and neither is a result git never saw', async () => {
  const s = setup({ git: true });
  s.write(ONE);
  await s.approve();
  for (const n of ['check', 'check-two']) await s.check(n);
  await s.post('check', 'VERIFIED 1234567 step 1');
  const c = repo(s).commit({ 'src/core/a.js': '1' });
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /git never checked/);
  await s.post('check-two', `NOT VERIFIED ${c} whole quest: it crashes`);
  await s.post('check', `VERIFIED ${c} whole quest`);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /whole quest: NOT VERIFIED .*@check-two/);
  await s.post('check', `VERIFIED ${c} step 1`);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /whole quest: NOT VERIFIED/);
  await s.post('check-two', `VERIFIED ${c} whole quest`);
  await s.call('swarm_report', { text: 'x' });
});

test('results: a researcher from before the approval was never told the form, so it can still sign off; its test result counts', async () => {
  const s = await setup().start();
  await s.check('check', { provider: 'claude' });
  assert.equal(await s.failures(), '');
  await s.srv.approve(s.id);
  await s.post('check', 'found nothing more');
  assert.deepEqual([s.posts().at(-1).kind, s.posts().at(-1).verdict], ['done', undefined]);
  await s.post('check', 'NOT VERIFIED 1234567 step 1');
  assert.deepEqual([s.posts().at(-1).kind, s.posts().at(-1).verdict.result], ['review', 'NOT VERIFIED']);
});

test('results: before approval, and on a quest without these rules, reviewers post and the coordinator reports as before', async () => {
  const s = await setup().start();
  await s.check('map', { role: 'reviewer', provider: 'claude' });
  await s.post('map', 'found three things');
  assert.equal(s.posts().at(-1).kind, 'done');
  const old = await setup().approve();
  old.edit((p) => { delete p.rules; });
  await old.check();
  await old.post('check', 'all good');
  await old.call('swarm_report', { text: 'Built.' });
  assert.equal(old.plan().stage, 'keep');
});

test('results: in a folder without git a tester needs no commit, and the report says there is none', async () => {
  const s = await setup().approve();
  await s.check();
  await s.post('check', 'VERIFIED step 1');
  await s.post('check', 'VERIFIED 1234567 step 2');
  assert.deepEqual(s.posts().filter((p) => p.verdict).map((p) => [p.verdict.commit, p.verdict.repo]), [[null, null], ['1234567', null]], 'kept as the tester wrote it');
  await s.call('swarm_report', { text: 'x' });
  assert.match(s.posts().at(-1).text, /step 1 \(core\): VERIFIED by @check \(#\d+\), no commit: no repository was found\n.*step 2 \(ui\): VERIFIED at 1234567 by @check \(#\d+\), but no repository was found to check that commit in/);
  assert.match(s.posts().at(-1).text, /^## Needs you\n[^#]*- Step 2, tested at 1234567 by @check: no repository was found for these files, so this result was not checked/);
  const git = setup({ git: true });
  repo(git).commit({ 'src/core/a.js': '1' });
  await git.approve();
  await git.check();
  await assert.rejects(git.post('check', 'VERIFIED step 1'), /does not name the commit/);
});

test('results: a commit without any digit is one where a commit stands, and a word is none elsewhere', async () => {
  const s = await setup().approve();
  await s.check();
  for (const [text, commit] of [['VERIFIED abcdefa step 1', 'abcdefa'], ['NOT VERIFIED: `fedcbaf` step 1', 'fedcbaf'], ['VERIFIED step 1 at commit abcdefa', 'abcdefa'], ['VERIFIED step 1, the defaced page is back', null], ['VERIFIED abcdefa step 1, was broken at 1234567', 'abcdefa']]) {
    await s.post('check', text, 'review');
    assert.equal(s.posts().at(-1).verdict.commit, commit, text);
  }
});

test('results: a second commit that is not read is named in the answer, with how to write it', async () => {
  const s = await setup().approve();
  await s.check();
  const [a, b, c] = ['1234567', 'abcdef8', '9abcdef'];
  for (const [text, commits, left] of [
    [`VERIFIED ${a} ${b} step 1`, [a], [b]], [`VERIFIED ${a}; ${b} step 1`, [a], [b]], [`VERIFIED ${a}/${b} step 1`, [a], [b]],
    [`VERIFIED ${a} (app), ${b} (other) step 1`, [a], [b]], [`VERIFIED whole quest: ${a}, ${b}`, [a], [b]], [`VERIFIED ${a}, ${b} step 1, not ${c}`, [a, b], [c]],
    [`NOT VERIFIED ${a} ${b} step 1: it hangs`, [a], [b]], [`INCONCLUSIVE ${a} ${b} ${c} step 1`, [a], [b, c]],
  ]) {
    const { note } = await s.post('check', text, 'review');
    const { verdict } = s.posts().at(-1);
    assert.deepEqual([verdict.commit, ...(verdict.also ?? []).map((x) => x.commit)], commits, text);
    assert.match(note ?? '', new RegExp(`Not counted as tested: ${left.join(' and ')}\\.`), text);
    assert.match(note, new RegExp(`"${verdict.result} <commit>, <commit> ${verdict.step === 'whole' ? 'whole quest' : 'step 1'}"`), text);
  }
  for (const text of [`VERIFIED ${a}, ${b} step 1`, `VERIFIED ${a} step 1`, `VERIFIED ${a} step 1, the same as ${a}abc`, `VERIFIED step 1 at ${a}, the defaced page is back`]) {
    assert.doesNotMatch((await s.post('check', text)).note ?? '', /Not counted/, text);
  }
});

test('results: a tester whose question is taken for a result hears how to send it', async () => {
  const s = await setup().approve();
  await s.check();
  for (const text of ['Question: is the NOT VERIFIED still open?', 'INCONCLUSIVE or not?']) {
    await assert.rejects(s.post('check', text, 'message'), /Not a result\? Write it without those words in capitals\./, text);
    await s.post('check', text.replace('NOT VERIFIED', 'not verified').replace('INCONCLUSIVE', 'Inconclusive'), 'message');
    assert.equal(s.posts().at(-1).verdict, undefined);
  }
  await assert.rejects(s.post('check', 'All good.'), (e) => /a tester ends with a test result/.test(e.message) && !/capitals/.test(e.message));
});

test('results: the role in the plan counts, not the one given at the start, and what is not saved as a result is refused', async () => {
  const s = await setup().approve();
  await s.check('check', { role: 'security' });
  assert.equal(s.members().check.role, 'verifier');
  assert.match(s.sent.find((m) => /Assignment for @check/.test(m.text)).text, /INCONCLUSIVE/);
  await s.post('check', 'VERIFIED step 1');
  assert.equal(s.posts().at(-1).verdict.step, '1');
  await s.check('core-dev-2', { role: 'verifier' });
  assert.equal(s.members()['core-dev-2'].role, 'builder', 'a second builder is no tester');
  const before = s.posts().length;
  for (const [text, kind] of [['VERIFIED step 1', 'done'], ['NOT VERIFIED step 1: it hangs', 'message'], ['VERIFIED, all good', 'review']]) {
    await assert.rejects(s.post('core-dev-2', text, kind), /@core-dev-2 is here as builder.*no tester.*other words/s, text);
  }
  await assert.rejects(s.post('check', 'VERIFIED, step to be named', 'message').then(() => s.post('check', 'VERIFIED step 9', 'message')), /step 9 is not in the plan/, 'a tester neither, whatever the kind');
  assert.equal(s.posts().slice(before).filter((p) => p.verdict).length, 0);
  assert.match((await s.srv.callTool('swarm_post', { swarm_id: s.id, from: 'coordinator', to: [], text: 'VERIFIED step 2' })).note, /not saved as a test result/);
});

test('results: a helper that is no tester and has no step signs off with a plain done, which is no pass', async () => {
  const s = await setup().approve();
  const helper = { provider: 'claude', model: 'haiku', effort: 'low', reason: 'find one file' };
  await s.check('look', helper);
  assert.doesNotMatch(s.sent.find((m) => /Assignment for @look/.test(m.text)).text, /INCONCLUSIVE/);
  await s.post('look', 'It is in src/core/a.js.');
  assert.deepEqual([s.posts().at(-1).kind, s.posts().at(-1).verdict], ['done', undefined]);
  await assert.rejects(s.post('look', 'VERIFIED step 1'), /no tester/);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /step 1 \(core\): no result by a tester/);
  await s.check('extra', { ...helper, role: 'tester' });
  await assert.rejects(s.post('extra', 'fine'), /a tester ends with a test result/);
  await s.check('of-step', { ...helper, step: '1' });
  await assert.rejects(s.post('of-step', 'fine'), /a tester ends with a test result/, 'one that checks a step is a tester');
});

test('results: a post that names two steps is refused, never saved for one of them', async () => {
  const s = await setup().approve();
  await s.check();
  for (const what of ['steps 1 and 2', 'step 1 & 2', 'steps 1, 2', 'steps 1-2', 'step 1 and step 2', 'Step 1: ok, Step 2: ok', 'whole quest (steps 1 to 2)', 'step 2 and the whole quest']) {
    await assert.rejects(s.post('check', `VERIFIED ${what}`), /one post for each/, what);
  }
  assert.equal(s.posts().some((p) => p.verdict), false);
  for (const what of ['step 1, 3 small things are left', 'step 1 (fix round 2)', 'step 1 - 2 notes', 'steps 1']) {
    await s.post('check', `VERIFIED ${what}`);
    assert.equal(s.posts().at(-1).verdict.step, '1', what);
  }
});

test('results: INCONCLUSIVE is cleared by any tester on that commit; NOT VERIFIED only by its tester, a newer commit, or another tester once it has left', async () => {
  const s = setup({ git: true });
  const { commit } = repo(s);
  const c1 = commit({ 'src/core/a.js': '1' });
  const c2 = commit({ 'docs/x.md': '1' });
  s.write(ONE);
  await s.approve();
  for (const n of ['check', 'check-two']) await s.check(n);
  const report = async () => { await s.call('swarm_report', { text: 'x' }); const { text } = s.posts().at(-1); await s.srv.personPost(s.id, 'go on'); return text; };
  await s.post('check', `INCONCLUSIVE ${c1} step 1: no device`);
  await s.post('check-two', `VERIFIED ${c1} step 1`);
  await s.post('check-two', `VERIFIED ${c2} whole quest`);
  assert.match(await report(), /step 1 \(core\): VERIFIED .*@check-two/);
  await s.post('check', `INCONCLUSIVE ${c1} step 1: still no device`);
  assert.match(await report(), /step 1 \(core\): VERIFIED .*@check-two/, 'also when it comes later');
  await s.post('check-two', `INCONCLUSIVE ${c1} step 1: I looked at the wrong page`);
  await assert.rejects(report(), /step 1 \(core\): INCONCLUSIVE/, 'a tester that takes its own result back clears nothing');

  await s.post('check', `NOT VERIFIED ${c2} step 1: it hangs`);
  await s.post('check-two', `VERIFIED ${c2} step 1`);
  await assert.rejects(report(), /step 1 \(core\): NOT VERIFIED .*@check /);
  await s.post('check', `INCONCLUSIVE ${c2} step 1: my device is gone`);
  await s.post('check-two', `VERIFIED ${c2} step 1`);
  await assert.rejects(report(), /step 1 \(core\): NOT VERIFIED .*@check /, 'not knowing any more takes no "no" back');
  await s.post('check-two', `VERIFIED ${c1} step 1`);
  await assert.rejects(report(), /step 1 \(core\): NOT VERIFIED .*@check /, 'an older commit is no answer to it');
  await s.call('swarm_kill', { name: 'check', force: true });
  assert.match(await report(), new RegExp(`step 1 \\(core\\): VERIFIED at ${c1}.*@check-two.*@check said NOT VERIFIED at ${c2}.*left the quest`), 'the report shows both');
  await s.check('check');
  await s.post('check', `NOT VERIFIED ${c2} step 1: still`);
  await assert.rejects(report(), /NOT VERIFIED/);
  const c3 = commit({ 'src/core/a.js': '3' });
  await s.post('check-two', `VERIFIED ${c3} step 1`);
  await s.post('check-two', `VERIFIED ${c3} whole quest`);
  assert.match(await report(), new RegExp(`step 1 \\(core\\): VERIFIED at ${c3}`), 'a newer commit is');
});

test('results: a VERIFIED of the whole quest never stands in for a step nobody tested or that failed last, also in a quest of one step', async () => {
  const s = setup({ git: true });
  const { commit } = repo(s);
  const c = commit({ 'src/core/a.js': '1', 'src/ui/b.js': '1' });
  await s.approve();
  await s.check();
  await s.post('check', `VERIFIED ${c} step 1`);
  await s.post('check', `VERIFIED ${c} whole quest`);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), (e) => /step 2 \(ui\): no result by a tester/.test(e.message) && !/step 1/.test(e.message));
  await s.post('check', `NOT VERIFIED ${c} step 2: it is blank`);
  await s.post('check', `VERIFIED ${c} whole quest`);
  await assert.rejects(s.call('swarm_report', { text: 'x' }), /step 2 \(ui\): NOT VERIFIED/);
  const one = setup();
  one.write(ONE);
  await one.approve();
  await one.check();
  await one.post('check', 'VERIFIED whole quest');
  await assert.rejects(one.call('swarm_report', { text: 'x' }), /step 1 \(core\): no result by a tester/);
});

test('results: when only the whole was tested again, the report says at which commit the step itself was', async () => {
  const s = setup({ git: true });
  const { commit } = repo(s);
  const c1 = commit({ 'src/core/a.js': '1' });
  s.write(ONE);
  await s.approve();
  await s.check();
  await s.post('check', `VERIFIED ${c1} step 1`);
  const c2 = commit({ 'src/core/a.js': '2' });
  await s.post('check', `VERIFIED ${c2} whole quest`);
  await s.call('swarm_report', { text: 'x' });
  const line = s.posts().at(-1).text.split('\n').find((l) => l.includes('step 1 (core)'));
  assert.match(line, new RegExp(`VERIFIED at ${c1} .*src/core/a\\.js changed since\\. The whole quest was tested later, at ${c2} by @check`));
  assert.doesNotMatch(line, new RegExp(`VERIFIED at ${c2}`));
});

test('results: git that does not answer is no folder without git, and no proof that nothing changed', async () => {
  const { s, c, commit, report } = await verified();
  const down = async (what, ask, says) => {
    s.gitDown = what;
    await assert.rejects(ask(), says);
    s.gitDown = null;
  };
  await down(() => true, () => s.post('check', 'VERIFIED step 1'), /does not name the commit/);
  await down(() => true, () => report(), /[Gg]it did not answer.*again/);
  const is = (...words) => (args) => words.every((w) => args.includes(w));
  await down(is('status'), () => report(), /git did not say.*uncommitted/);
  await down(is('for-each-ref'), () => report(), /git did not say.*newer/);
  commit({ 'README.md': '2' });
  await down((args) => args[0] === 'diff' && args.at(-1) === '--', () => report(), /README|git cannot|git did not/);
  await assert.rejects(report(), /README/, 'git answers again, so the next silence is a first one');
  await down((args) => args.includes('--verify'), () => report(), /[Gg]it did not answer.*again/);
  assert.ok(!s.posts().some((p) => p.kind === 'report'));
  // A result given meanwhile is kept as it was written, and looked up when the quest is reported.
  for (const what of [() => true, (args) => args.includes('--verify')]) {
    s.gitDown = what;
    assert.match((await s.post('check', `VERIFIED ${c} step 1`)).note, /Git did not answer.*looked up/);
    assert.deepEqual([s.posts().at(-1).verdict.commit, s.posts().at(-1).verdict.repo], [c, null]);
    await s.post('check', 'VERIFIED abcdef1234 whole quest');
    s.gitDown = null;
  }
  await assert.rejects(report(), (e) => /README/.test(e.message) && !/step 1/.test(e.message), 'the result is good, and README.md changed after it');
  await s.post('check', `VERIFIED abcdef1234 step 1`).catch((e) => assert.match(e.message, /git does not know/));
  s.gitDown = () => true;
  await s.post('check', 'VERIFIED abcdef1234 step 1');
  s.gitDown = null;
  await assert.rejects(report(), /step 1 \(core\): VERIFIED at abcdef1.*git never checked that commit/);
  const none = await setup().approve();
  await none.check();
  none.gitDown = () => true;
  await assert.rejects(none.post('check', 'VERIFIED step 1'), /commit/, 'also when no worktree or commit was ever seen');
});

test('results: a file no step owns belongs to its repository: a VERIFIED of the whole in another one says nothing about it', async () => {
  const s = setup({ git: true });
  const { commit } = repo(s);
  const c = commit({ 'src/core/a.js': '1' });
  const other = path.join(s.tmp, 'other');
  fs.mkdirSync(other);
  const inOther = (...args) => execFileSync('git', ['-C', other, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const commitThere = (text) => { fs.writeFileSync(path.join(other, 'README.md'), text); inOther('add', '-A'); inOther('commit', '-qm', text); return inOther('rev-parse', 'HEAD'); };
  inOther('init', '-qb', 'main');
  const there = commitThere('1');
  s.write(ONE.replace('src/core/', 'src/core/, ../other/docs/'));
  await s.approve();
  await s.check();
  const report = () => s.call('swarm_report', { text: 'x' });
  await s.post('check', `VERIFIED ${c}, ${there} step 1`);
  const c2 = commit({ 'README.md': '2' });
  await s.post('check', `VERIFIED ${there} whole quest`);
  await assert.rejects(report(), /README\.md.*no step owns/);
  await s.post('check', `VERIFIED ${c2} whole quest`);
  const there2 = commitThere('2');
  await s.post('check', `VERIFIED ${there2} whole quest`);
  await report();

  await s.srv.personPost(s.id, 'go on');
  await s.post('check', `NOT VERIFIED ${c2} whole quest: it hangs`);
  await s.post('check', `VERIFIED ${there2} whole quest`);
  await assert.rejects(report(), new RegExp(`whole quest: NOT VERIFIED at ${c2}`), 'a pass there takes no "no" back here');
  await s.post('check', `VERIFIED ${c2} whole quest`);
  commit({ 'src/core/a.js': '2' });
  await s.post('check', `VERIFIED ${there2} whole quest`);
  await assert.rejects(report(), /step 1 \(core\).*older code.*src\/core\/a\.js/, 'nor about a step');
});

/** A quest of one step in a real repository, verified at its first commit. */
async function verified() {
  const s = setup({ git: true });
  const r = repo(s);
  const c = r.commit({ 'src/core/a.js': '1', 'README.md': '1' });
  s.write(ONE);
  await s.approve();
  await s.check();
  await s.post('check', `VERIFIED ${c} step 1`);
  const report = async (args) => { await s.call('swarm_report', { text: 'x', ...args }); const { text } = s.posts().at(-1); await s.srv.personPost(s.id, 'go on'); return text; };
  return { s, ...r, c, report };
}

test('results: a changed file that no step owns needs a VERIFIED of the whole after it', async () => {
  const { s, commit, report } = await verified();
  const c2 = commit({ 'README.md': '2' });
  await assert.rejects(report(), (e) => /README\.md.*no step owns.*whole quest/s.test(e.message) && !/step 1/.test(e.message));
  await s.post('check', `VERIFIED ${c2} whole quest`);
  await report();
  commit({ 'README.md': '3' });
  await assert.rejects(report(), /README\.md.*no step owns/);
  await s.call('swarm_decide', { kind: 'stopped', step: 'whole', why: 'no time', what: 'one more look' });
  assert.match(await report(), /^## Needs you\n- \d of the \d [^\n]*\n- Stopped: whole/);
});

test('results: an uncommitted change in an owned file stops the report and is named; it can be left out, which the person reads', async () => {
  const { s, git, report } = await verified();
  fs.writeFileSync(path.join(s.cwd, 'README.md'), 'nobody owns this one');
  await report();
  fs.writeFileSync(path.join(s.cwd, 'src/core/a.js'), 'dirty');
  fs.writeFileSync(path.join(s.cwd, 'src/core/new file.js'), 'new');
  await assert.rejects(report(), /not committed: src\/core\/a\.js, src\/core\/new file\.js.*Pass.*commit/s);
  assert.match(await report({ commit: git('rev-parse', 'HEAD') }), /^## Needs you\n[^#]*Not in the final commit: uncommitted changes in src\/core\/a\.js, src\/core\/new file\.js/);
});

test('results: a finish line nobody checked on the final code is the person\'s to know first', async () => {
  const { s, c, commit, report } = await verified();
  const needs = (text) => text.split('\n\n')[0];
  assert.match(needs(await report()), /^## Needs you\n- \d of the \d [^\n]*\n- The finish line was not checked on the final code: nobody tested the whole quest/);
  await s.post('check', `VERIFIED ${c} whole quest`, 'done', ALL_PROVEN);
  assert.equal(needs(await report()), '## Needs you\n- Nothing.');
  await s.post('check', `VERIFIED ${commit({ 'src/core/a.js': '2' })} step 1`);
  assert.match(needs(await report()), /finish line was not checked on the final code.*src\/core\/a\.js changed since/);
});

test('results: newer work on another branch is named, and the report asks which commit is the final one', async () => {
  const { s, c, git, commit, report } = await verified();
  git('checkout', '-qb', 'notes');
  commit({ 'notes.md': 'no step owns this' });
  git('checkout', '-q', 'main');
  await report();
  git('checkout', '-qb', 'feat');
  const newer = commit({ 'src/core/a.js': '2' });
  git('checkout', '-q', 'main');
  await assert.rejects(report(), (e) => /branch feat has newer changes.*Pass it as commit/s.test(e.message) && !/notes/.test(e.message));
  await assert.rejects(report({ commit: 'feat' }), /older code/);
  assert.match(await report({ commit: c }), /^## Needs you\n[^#]*Not in the final commit: newer changes in this quest's files on branch feat/);
  await s.post('check', `VERIFIED ${newer} step 1`);
  await report({ commit: 'feat' });
});

test('results: a branch whose work was squashed into the final commit is not newer work', async () => {
  const { s, git, commit, report } = await verified();
  git('checkout', '-qb', 'feat');
  await s.post('check', `VERIFIED ${commit({ 'src/core/a.js': '2', 'src/core/b.js': '1' })} step 1`);
  git('checkout', '-q', 'main');
  git('merge', '-q', '--squash', 'feat');
  git('commit', '-qm', 'squashed');
  assert.match(await report(), /step 1 \(core\): VERIFIED/, 'tested on the branch, and the same code is in');
  git('checkout', '-q', 'feat');
  commit({ 'src/core/b.js': '2' });
  git('checkout', '-q', 'main');
  await assert.rejects(report(), /branch feat has newer changes/, 'what came after it is');
});

/** Another repository in the quest's temporary home, with one commit. */
function beside(s, name, files = { 'lib/b.js': '1', 'README.md': '1' }) {
  const cwd = path.join(s.tmp, name);
  fs.mkdirSync(cwd, { recursive: true });
  const r = repo({ cwd });
  return { cwd, ...r, first: r.commit(files) };
}

/** A path no repository has makes the change unreadable, so Strict: its checks are left out too. */
const STRICT = { skipped: [...SKIPPED.skipped, ...['challenge', 'security', 'stress'].map((check) => ({ check, why: 'made-up quest' }))] };

/** A quest whose steps own `owns`, approved, with a tester. `make(s)` first makes the repositories. */
async function owning(owns, make) {
  const s = setup({ git: true });
  const made = make(s);
  s.write(ONE.replace('src/core/', owns));
  await s.approve();
  await s.check();
  const report = async (args) => { await s.call('swarm_report', { text: 'x', ...args }); const { text } = s.posts().at(-1); await s.srv.personPost(s.id, 'go on'); return text; };
  return { s, ...made, report, say: (text, args) => s.post('check', text, 'review', args) };
}

test('repositories: a step is tested where its files lie, and a commit of another repository is refused by name', async () => {
  const { s, a, b, report, say } = await owning('../other/lib/', (s) => ({ a: repo(s).commit({ 'src/x.js': '1' }), b: beside(s, 'other') }));
  await assert.rejects(say(`VERIFIED ${a} step 1`), (e) => e.message.includes(`the commit ${a} is in ${s.cwd}, and the files of step 1 lie in ${b.cwd}. Test it there`));
  await assert.rejects(say('VERIFIED abcdef1234 step 1'), /git does not know the commit abcdef1234/);
  await say(`VERIFIED ${b.first} step 1`);
  assert.equal(s.posts().at(-1).verdict.repo, b.cwd);
  assert.match(await report(), new RegExp(`- final commit: ${b.first} in ${b.cwd}\n- step 1 \\(core\\) in ${b.cwd}: VERIFIED at ${b.first} by @check`));

  fs.writeFileSync(path.join(b.cwd, 'lib/b.js'), 'dirty');
  await assert.rejects(report(), (e) => e.message.includes(`not committed in ${b.cwd}: lib/b.js`));
  assert.match(await report({ commit: b.first }), /^## Needs you\n[^#]*Not in the final commit in .*other: uncommitted changes in lib\/b\.js/);
  b.commit({});
  await assert.rejects(report(), /older code: lib\/b\.js changed since/);
  await say(`VERIFIED ${b.git('rev-parse', 'HEAD')} step 1`);
  b.git('checkout', '-qb', 'feat');
  const newer = b.commit({ 'lib/b.js': '3' });
  b.git('checkout', '-q', 'main');
  await assert.rejects(report(), (e) => e.message.includes(`branch feat has newer changes`) && e.message.includes(`checked out in ${b.cwd}`));
  await say(`VERIFIED ${newer} step 1`);
  await report({ commit: 'feat' });
  // What an older engine saved: a commit of the quest's own repository says nothing about these files.
  const old = await owning('../other/lib/', (s) => ({ a: repo(s).commit({ 'src/x.js': '1' }), b: beside(s, 'other') }));
  await old.say(`VERIFIED ${old.b.first} step 1`);
  const file = path.join(old.s.appHome, 'data/herdr-swarm', old.s.id, 'board.jsonl');
  const post = old.s.posts().at(-1);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll(post.verdict.commit, execFileSync('git', ['-C', old.s.cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).replace(`"repo":"${old.b.cwd}"`, `"repo":"${old.s.cwd}"`));
  assert.equal(old.s.posts().at(-1).verdict.repo, old.s.cwd);
  await assert.rejects(old.report(), /step 1 \(core\) in .*other: no result by a tester/);
});

test('repositories: a step with files in two needs a result in each, and the report says what was tested where', async () => {
  const { s, a, b, report, say } = await owning('src/core/, ../other/lib/', (s) => ({ a: { ...repo(s), cwd: s.cwd }, b: beside(s, 'other') }));
  const c = a.commit({ 'src/core/a.js': '1' });
  assert.match((await say(`VERIFIED ${c} step 1`)).note, new RegExp(`Saved for ${s.cwd}\\. The files of step 1 also lie in ${b.cwd}`));
  await assert.rejects(report(), (e) => e.message.includes(`step 1 (core) in ${b.cwd}: no result by a tester`) && !e.message.includes(`(core) in ${s.cwd}:`));
  await say(`NOT VERIFIED ${b.first} step 1: it hangs`);
  await say(`VERIFIED ${c} step 1`);
  await assert.rejects(report(), new RegExp(`in ${b.cwd}: NOT VERIFIED at ${b.first}`), 'a pass in one takes no "no" back in the other');
  await say(`VERIFIED ${b.first} step 1`);
  const text = await report();
  for (const [commit, dir] of [[c, s.cwd], [b.first, b.cwd]]) {
    assert.ok(text.includes(`- final commit: ${commit} in ${dir}\n`), text);
    assert.match(text, new RegExp(`- step 1 \\(core\\) in ${dir}: VERIFIED at ${commit} by @check`));
  }
  a.commit({ 'src/core/a.js': '2' });
  b.commit({ 'lib/b.js': '2' });
  await assert.rejects(report(), (e) => /src\/core\/a\.js changed since/.test(e.message) && /lib\/b\.js changed since/.test(e.message));
  assert.match(await report({ commit: `${c}, ${b.first}` }), new RegExp(`final commit: ${c} in ${s.cwd}\n- final commit: ${b.first} in ${b.cwd}`));
  await assert.rejects(report({ commit: `${c}, main` }), /names two commits of/);
  b.git('reset', '-q', '--hard', b.first);
  await say(`VERIFIED ${a.git('rev-parse', 'HEAD')} step 1`);
  await say(`VERIFIED ${a.git('rev-parse', 'HEAD')} whole quest`);
  assert.match(await report(), new RegExp(`^## Needs you\n- \\d of the \\d [^\n]*\n- The finish line was not checked on the final code: .*nobody tested it at a commit of ${b.cwd}`));
  b.commit({ 'README.md': '2' });
  await assert.rejects(report(), /README\.md changed after the steps were tested \(in .*other\).*no step owns it/);
  s.write(ONE.replace('src/core/', 'src/core/, ../other/lib/, ../nowhere/notes/'));
  await say(`VERIFIED ${b.git('rev-parse', 'HEAD')} whole quest`);
  assert.match(await report(STRICT), /step 1 \(core\): no repository was found for \.\.\/nowhere\/notes, so nothing shows which version of it was tested/);
});

test('repositories: a quest in a folder above them is held against their commits, and "no git" is not said', async () => {
  const { s, one, two, report, say } = await owning('repoA/lib/, repoB/lib/', (s) => ({ one: beside(s, 'repo/repoA', { 'lib/a.js': '1' }), two: beside(s, 'repo/repoB') }));
  await assert.rejects(say('VERIFIED step 1'), /does not name the commit/);
  await say(`VERIFIED ${one.first} step 1`);
  await say(`VERIFIED ${two.first} step 1`);
  assert.deepEqual(s.posts().slice(-2).map((p) => p.verdict.repo), [one.cwd, two.cwd]);
  assert.doesNotMatch(await report(), /no repository was found/);
  one.commit({ 'lib/a.js': '2' });
  await assert.rejects(report(), /step 1 \(core\) in .*repoA: VERIFIED at .*older code: lib\/a\.js changed since/);
  await say(`VERIFIED ${one.git('rev-parse', 'HEAD')} step 1`);
  fs.writeFileSync(path.join(two.cwd, 'lib/new.js'), 'x');
  await assert.rejects(report(), (e) => e.message.includes(`not committed in ${two.cwd}: lib/new.js`));
  fs.rmSync(path.join(two.cwd, 'lib/new.js'));
  // The proofs too: a final run on a commit before the last change is no final run.
  await say(`VERIFIED ${two.first} whole quest`, ALL_PROVEN);
  await say(`VERIFIED ${one.git('rev-parse', 'HEAD')} whole quest`, ALL_PROVEN);
  const skipped = SKIPPED.skipped.filter((x) => x.check !== 'final');
  await report({ skipped });
  await say(`VERIFIED ${one.commit({ 'lib/a.js': '3' })} step 1`);
  await say(`VERIFIED ${two.commit({ 'lib/b.js': '3' })} step 1`);
  await assert.rejects(report({ skipped }), /\(final\)[^\n]*changed since/);
});

test('repositories: links, ".." and worktrees lead to the repository they belong to', async () => {
  const linked = await owning('src/linked/, src/../../other/README.md', (s) => {
    const b = beside(s, 'other');
    const a = repo(s);
    fs.mkdirSync(path.join(s.cwd, 'src'));
    fs.symlinkSync(path.join(b.cwd, 'lib'), path.join(s.cwd, 'src/linked'));
    return { b, a: a.commit({ 'x.js': '1' }) };
  });
  await assert.rejects(linked.say(`VERIFIED ${linked.a} step 1`), /lie in .*other\. Test it there/);
  await linked.say(`VERIFIED ${linked.b.first} step 1`);
  await linked.report();
  fs.writeFileSync(path.join(linked.b.cwd, 'lib/b.js'), 'dirty');
  await assert.rejects(linked.report(), /not committed in .*other: lib\/b\.js/, 'through the link');

  // Work on a branch in a worktree of the other repository: one repository, whichever folder a path or a tester names.
  const tree = (s, b) => { b.git('worktree', 'add', '-q', '-b', 'work', path.join(s.tmp, 'tree')); return { ...repo({ cwd: path.join(s.tmp, 'tree') }), cwd: path.join(s.tmp, 'tree') }; };
  const beyond = await owning('../other/lib/', (s) => { repo(s).commit({ x: '1' }); const b = beside(s, 'other'); return { b, w: tree(s, b) }; });
  const c = beyond.w.commit({ 'lib/b.js': '2' });
  await beyond.say(`VERIFIED ${c} step 1`);
  assert.equal(beyond.s.posts().at(-1).verdict.repo, beyond.b.cwd);
  await assert.rejects(beyond.report(), /older code|branch work has newer changes/, 'it is not merged yet');
  await beyond.report({ commit: c });
  beyond.b.git('merge', '-q', '--ff-only', 'work');
  await beyond.report();

  const inside = await owning('../tree/lib/', (s) => { repo(s).commit({ x: '1' }); const b = beside(s, 'other'); return { b, w: tree(s, b) }; });
  await inside.say(`VERIFIED ${inside.w.commit({ 'lib/b.js': '2' })} step 1`);
  await inside.say(`VERIFIED ${inside.w.git('rev-parse', 'HEAD')} whole quest`);
  assert.doesNotMatch(await inside.report(), /nobody tested/);
  fs.writeFileSync(path.join(inside.w.cwd, 'lib/b.js'), 'dirty');
  await assert.rejects(inside.report(), /not committed in .*tree: lib\/b\.js/);

  const s = setup({ git: true });
  const b = beside(s, 'main-checkout', { 'src/core/a.js': '1' });
  fs.rmdirSync(s.cwd);
  b.git('worktree', 'add', '-q', '-b', 'quest', s.cwd);
  s.write(ONE);
  await s.approve();
  await s.check();
  await s.post('check', `VERIFIED ${repo(s).commit({ 'src/core/a.js': '2' })} step 1`);
  assert.equal(s.posts().at(-1).verdict.repo, s.cwd);
  await s.call('swarm_report', { text: 'x' });
});

test('repositories: one that was moved is found by its new path, and one that is gone is no pass and no folder without git', async () => {
  const { s, b, report, say } = await owning('../other/lib/', (s) => { repo(s).commit({ x: '1' }); return { b: beside(s, 'other') }; });
  await say(`VERIFIED ${b.first} step 1`);
  const moved = path.join(s.tmp, 'moved');
  fs.renameSync(b.cwd, moved);
  await assert.rejects(report(), /step 1 \(core\) in .*other: VERIFIED at .*moved or deleted.*new path/);
  s.write(ONE.replace('src/core/', '../moved/lib/'));
  assert.match(await report(STRICT), new RegExp(`step 1 \\(core\\) in ${moved}: VERIFIED at ${b.first}`));
  await say(`NOT VERIFIED ${b.first} step 1: it hangs`);
  fs.rmSync(moved, { recursive: true });
  await assert.rejects(report(), /NOT VERIFIED/);
  await s.call('swarm_decide', { kind: 'stopped', step: '1', why: 'the repository was deleted', what: 'where the code is now' });
  assert.match(await report(STRICT), /^## Needs you\n- \d of the \d [^\n]*\n- Stopped: step 1/);
});

test('results: whoever owns a step gives no result that counts for it, also when the plan file made them its owner after they tested it', async () => {
  const { s, c, report } = await verified();
  await report();
  s.write(ONE.replace('- owner: core-dev', '- owner: check'));
  await assert.rejects(report(), /step 1 \(core\): no result by a tester/);
  await s.check('check-two');
  await s.post('check-two', `VERIFIED ${c} step 1`);
  await report();
});

test('results: a "no" that does not open the post is refused with the form, never saved without one', async () => {
  const { s, c, commit } = await verified();
  const c2 = commit({ 'docs/x.md': '1' });
  for (const [text, kind] of [['Still NOT VERIFIED step 2', 'review'], [`Fix round 2: NOT VERIFIED ${c} step 1`, 'message'], ['Step 1 is INCONCLUSIVE, no device', 'review'], ['NOT VERIFIED, it hangs', 'message']]) {
    await assert.rejects(s.post('check', text, kind), /NOT VERIFIED <commit> step <number>/, text);
  }
  await s.post('check', `VERIFIED ${c2} step 1 (was NOT VERIFIED at ${c})`);
  assert.equal(s.posts().at(-1).verdict.result, 'VERIFIED');
  await s.post('check', 'I have not verified step 1 yet.\nIt was NOT VERIFIED before.', 'message');
  await s.add('core-dev');
  await s.post('core-dev', 'Fixed what was NOT VERIFIED in step 1', 'message');
});

test('results: a file no step owns that changed after the whole test needs a final run on the newest code, or a reason the person reads first', async () => {
  const { s, c, commit } = await verified();
  const without = SKIPPED.skipped.filter((x) => x.check !== 'final');
  const report = async (skipped) => { await s.call('swarm_report', { text: 'x', skipped }); const { text } = s.posts().at(-1); await s.srv.personPost(s.id, 'go on'); return text.split('\n\n')[0]; };
  await s.post('check', `VERIFIED ${c} whole quest`);
  await report(without);
  const c2 = commit({ 'README.md': '2' });
  await s.post('check', `VERIFIED ${c2} step 1`);
  await assert.rejects(report(without), /\(final\)[^\n]*README\.md changed since: run it again/);
  assert.match(await report([...without, { check: 'final', why: 'only a typo changed' }]), /^## Needs you\n- \d of the \d [^\n]*\n[^]*finish line was not checked on the final code[^]*everything again on the final commit\.[^\n]* Why: only a typo changed/);
  await s.post('check', `VERIFIED ${c2} whole quest`);
  assert.doesNotMatch(await report(without), /final/);
});

test('agents: a tester the plan does not name, started as something else, is told how to be one', async () => {
  const s = await setup().approve();
  await s.check('extra', { provider: 'claude', model: 'opus', effort: 'high', reason: 'one more pair of eyes', role: 'helper' });
  await assert.rejects(s.post('extra', 'VERIFIED step 1'), /no tester.*start it again with role "tester" and workspace "reviewer"/s);
});

test('agents: a model without effort levels stands in the plan with "none", and one that has them does not start that way', async () => {
  const chat = { levels: [] };
  const s = setup({ chat });
  s.write(PLAN.replace('claude sonnet medium', 'claude haiku none'));
  await s.approve();
  await s.add('ui-dev');
  assert.equal(s.members()['ui-dev'].model, 'haiku');
  await assert.rejects(s.add('core-dev'), /offers no levels.*effort "default".*reason/s);
  await s.add('core-dev', { effort: 'default', reason: 'it has no levels' });
  await s.call('swarm_switch', { name: 'ui-dev', provider: 'codex', reason: 'quota' });
  await s.call('swarm_switch', { name: 'ui-dev', provider: 'claude', reason: 'codex was slow' });
  assert.equal(s.members()['ui-dev'].provider, 'claude', 'without a level it can be moved too');
  await s.add('extra', { provider: 'claude', model: 'haiku', effort: 'none', reason: 'one more' });
  const t = setup();
  t.write(PLAN.replace('claude sonnet medium', 'claude sonnet none'));
  await t.approve();
  await assert.rejects(t.add('ui-dev'), /the plan says that this model has no effort levels, and it offers low, medium, high, xhigh, max/);
  await t.add('ui-dev', { effort: 'medium', reason: 'the plan forgot it' });
  assert.match(t.posts().findLast((p) => p.decision).decision.what, /@ui-dev with claude sonnet medium/);
});

test('report: a quest the older engine approved goes out, and says that no test result was asked for', async () => {
  const s = await setup().approve();
  // The older engine saves none of what is approved with the plan; the newer one made the quest.
  s.edit((p) => { for (const key of [...p.approvedFields, 'approvedFields']) delete p[key]; });
  fs.rmSync(path.join(s.appHome, 'data/herdr-swarm', s.id, 'approved.json'), { force: true });
  assert.equal(s.plan().building, undefined);
  await s.check('check', { provider: 'claude' });
  await s.post('check', 'VERIFIED step 1');
  await s.call('swarm_report', { text: 'Built.' });
  assert.match(s.posts().at(-1).text, /^## Needs you\n- This plan was approved under the old rules, so [^\n]*\n\nBuilt\.$/);
  const old = await setup().approve();
  old.edit((p) => { for (const key of [...p.approvedFields, 'approvedFields', 'rules']) delete p[key]; });
  fs.rmSync(path.join(old.appHome, 'data/herdr-swarm', old.id, 'approved.json'), { force: true });
  await old.call('swarm_report', { text: 'Built.' });
  assert.match(old.posts().at(-1).text, /approved under the old rules/);
});

test('repositories: a result without a commit is no pass for a repository that is gone, nor while git was silent an answer to a "no"', async () => {
  const { s, b, report, say } = await owning('../other/lib/', (s) => { repo(s).commit({ x: '1' }); return { b: beside(s, 'other') }; });
  await say(`VERIFIED ${b.first} step 1`);
  fs.renameSync(b.cwd, path.join(s.tmp, 'away'));
  await say('VERIFIED step 1');
  await assert.rejects(report(STRICT), /step 1 \(core\) in .*other: VERIFIED by @check .*git never checked that commit/);
  fs.renameSync(path.join(s.tmp, 'away'), b.cwd);
  await say(`NOT VERIFIED ${b.first} step 1: it hangs`);
  await s.check('check-two');
  s.gitDown = () => true;
  await s.post('check-two', 'VERIFIED abcdef1234 step 1');
  for (let i = 0; i < 2; i++) await assert.rejects(report(STRICT), i ? /NOT VERIFIED at .*@check / : /git did not answer/);
});

test('repositories: a judge\'s "no" that names no repository is never lost behind an earlier "yes"', async () => {
  const without = { skipped: SKIPPED.skipped.filter((x) => x.check !== 'eval') };
  const yes = { answers: [{ n: 1, answer: 'yes', seen: 'it works' }] };
  const no = { answers: [{ n: 1, answer: 'no', seen: 'it hangs' }] };
  const { s, a, report, say } = await owning('src/core/', (s) => { const a = repo(s); return { a, first: a.commit({ 'src/core/a.js': '1' }) }; });
  const c = a.git('rev-parse', 'HEAD');
  await say(`VERIFIED ${c} step 1`);
  await say(`Looked at ${c}`, { answers: [{ ...yes.answers[0], commit: c }] });
  await report(without);
  await say('Looked again', no);
  await assert.rejects(report(without), /point 1[^\n]*@check said "no"[^\n]*commit/);
  await say('And again', { answers: [{ ...yes.answers[0], commit: c }] });
  await report(without);
  // Saved while git was silent: looked up at the report, so it is told as what it is.
  s.gitDown = () => true;
  await say('Once more', { answers: [{ ...no.answers[0], commit: c }] });
  s.gitDown = null;
  assert.equal(s.posts().at(-1).evidence.answers[0].repo, undefined);
  assert.match((await report(without)).split('\n\n')[0], /The judge: point 1 \("It works\."\): no\. it hangs/);
  await say('Fixed', { answers: [{ ...yes.answers[0], commit: c }] });
  assert.doesNotMatch((await report(without)).split('\n\n')[0], /The judge/);
});

test('repositories: a "no" saved with a short hash while git was silent stands beside another judge\'s "yes" on that commit', async () => {
  const without = { skipped: SKIPPED.skipped.filter((x) => x.check !== 'eval') };
  const { s, a, report, say } = await owning('src/core/', (s) => { const a = repo(s); a.commit({ 'src/core/a.js': '1' }); return { a }; });
  const c = a.git('rev-parse', 'HEAD');
  await s.check('judge', { provider: 'claude', model: 'opus', effort: 'high', reason: 'a second judge' });
  await say(`VERIFIED ${c} step 1`);
  s.gitDown = () => true;
  await say('Looked', { answers: [{ n: 1, answer: 'no', seen: 'it hangs', commit: c.slice(0, 8) }] });
  s.gitDown = null;
  await s.post('judge', 'Looked', 'review', { answers: [{ n: 1, answer: 'yes', seen: 'it works', commit: c }] });
  assert.match((await report(without)).split('\n\n')[0], /The judge: point 1 \("It works\."\): no\. it hangs/);
});

test('repositories: one whose change git did not show is one the whole quest is in', async () => {
  const { s, a, b, report, say } = await owning('../other/lib/', (s) => { const a = repo(s); a.commit({ 'src/x.js': '1' }); return { a, b: beside(s, 'other') }; });
  a.commit({ 'src/x.js': '2' });
  const end = b.commit({ 'lib/b.js': '2' });
  await say(`VERIFIED ${end} step 1`);
  await say(`VERIFIED ${end} whole quest`, ALL_PROVEN);
  s.gitDown = (args, dir) => dir === s.cwd && args[0] === 'diff' && args.includes('--numstat');
  const without = { skipped: STRICT.skipped.filter((x) => x.check !== 'final') };
  await assert.rejects(report(without), (e) => /\(final\)/.test(e.message) && e.message.includes(`Nothing counts for ${s.cwd}`));
});

test('repositories: git that is silent in one excuses nothing in another', async () => {
  const { s, a, b, report, say } = await owning('src/core/, ../other/lib/', (s) => ({ a: repo(s), b: beside(s, 'other') }));
  const c = a.commit({ 'src/core/a.js': '1' });
  s.gitDown = () => true;
  await say('VERIFIED abcdef1234 step 1');
  s.gitDown = (args, dir) => dir === b.cwd;
  await assert.rejects(report(STRICT), /git did not answer/);
  await assert.rejects(report(STRICT), (e) => e.message.includes(`step 1 (core) in ${s.cwd}: no result by a tester`) && !e.message.includes(`(core) in ${b.cwd}:`));
  s.gitDown = null;
  await say(`VERIFIED ${c} step 1`);
  await say(`VERIFIED ${b.first} step 1`);
  s.gitDown = (args, dir) => dir === b.cwd && args[0] === 'status';
  await assert.rejects(report(STRICT), /git did not say whether there are uncommitted changes.*other/);
  s.gitDown = (args, dir) => dir === b.cwd;
  await assert.rejects(report(STRICT), /git did not answer/);
  assert.match(await report(STRICT), /^## Needs you\n- Git did not answer/);
});

test('repositories: git that is silent about two of them counts a result only for the one it is in', async () => {
  const { s, b, report, say } = await owning('../other/lib/, ../third/lib/', (s) => { repo(s).commit({ x: '1' }); beside(s, 'third'); return { b: beside(s, 'other') }; });
  await say(`VERIFIED ${b.first} step 1`);
  s.gitDown = () => true;
  await assert.rejects(report(STRICT), /git did not answer, so/);
  await assert.rejects(report(STRICT), /where git did not answer: no result by a tester/);
});

test('repositories: a path git says nothing about needs its own result, and a "no" given meanwhile stays', async () => {
  const { s, a, report, say } = await owning('src/core/, ../other/lib/', (s) => ({ a: repo(s), b: beside(s, 'other') }));
  const c = a.commit({ 'src/core/a.js': '1' });
  await say(`VERIFIED ${c} step 1`);
  s.gitDown = (args, dir) => dir.startsWith(path.join(s.tmp, 'other'));
  const refused = (why) => assert.rejects(report(STRICT), (e) => (/git did not answer, so/.test(e.message) ? false : why.test(e.message)));
  await assert.rejects(report(STRICT), /git did not answer/);
  await refused(/step 1 \(core\) where git did not answer: no result by a tester/);
  await say('NOT VERIFIED abcdef1234 step 1: it hangs');
  await refused(/step 1 \(core\) where git did not answer: NOT VERIFIED at abcdef1/);
  await say('VERIFIED abcdef1234 step 1');
  assert.match(await report(STRICT), /^## Needs you\n- Git did not answer[^]*step 1 \(core\) where git did not answer: VERIFIED at abcdef1 by @check \(#\d+\), and git did not answer/);
});

test('repositories: newer work is looked for with the paths of every checkout', async () => {
  const { s, w, report, say, b } = await owning('../other/lib/, ../tree/docs/', (s) => {
    repo(s).commit({ x: '1' });
    const b = beside(s, 'other', { 'lib/b.js': '1', 'docs/d.md': '1' });
    b.git('worktree', 'add', '-q', '-b', 'work', path.join(s.tmp, 'tree'));
    return { b, w: repo({ cwd: path.join(s.tmp, 'tree') }) };
  });
  await say(`VERIFIED ${b.first} step 1`);
  await report();
  w.commit({ 'docs/d.md': '2' });
  await assert.rejects(report(), /branch work has newer changes/);
});

test('panel: who said done before the newest 120 posts comes with the 20 latest posts of each member, not thousands', async () => {
  const s = await setup().start();
  await s.check('rd');
  const board = path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'board.jsonl');
  const post = (i, text) => `${JSON.stringify({ seq: i, ts: i, from: 'rd', to: [], text, channel: 'general', kind: 'message' })}\n`;
  fs.appendFileSync(board, Array.from({ length: 4000 }, (_, i) => post(i + 10, `part ${i} done`)).join('') + Array.from({ length: 130 }, (_, i) => post(i + 4010, 'x')).join(''));
  const { earlierDone } = (await s.srv.runStudioSnapshot({ swarm_id: s.id })).selected;
  assert.deepEqual(earlierDone.map((p) => p.text), Array.from({ length: 20 }, (_, i) => `part ${3980 + i} done`));
});

// ---- The skill ----

test('skill: its plan template passes the check it describes, and it names every rule', async () => {
  const skill = fs.readFileSync(path.join(LIB, 'skill', 'quest', 'SKILL.md'), 'utf8');
  const template = /```md\n([^]*?)\n```/.exec(skill)[1];
  const s = await setup().start();
  const filled = template.replace('- `<Board>.dc.html`: <what it shows> (or "None")', 'None').replace('- owns: path/c/', '- owns: path/c/').replaceAll('<worker name>', 'dev').replaceAll('<tester name>', 'check');
  assert.equal(await s.failures(filled), '');
  for (const rule of ['Done when', 'swarm_decide', 'INCONCLUSIVE', 'two fix rounds', 'last look', 'What needs|what needs', 'Approved designs', 'Picking up again', 'small_job', 'Ask early', 'quota', 'quest-lessons',
    'change "## Done when" in the plan file', 'counts only from a tester', 'covers a step', 'no step owns', 'uncommitted', 'reason.*recorded as your decision', 'older session']) assert.match(skill, new RegExp(rule), rule);
});

// ---- The lock: the check still holds at the write ----

const LIB = path.resolve(import.meta.dirname, '..');
const child = `
  import fs from 'node:fs';
  import path from 'node:path';
  const store = await import(${JSON.stringify(path.join(LIB, 'lib', 'store.mjs'))});
  const { createServer } = await import(${JSON.stringify(path.join(LIB, 'bin', 'herdr-swarm.mjs'))});
  const [appHome, id] = process.argv.slice(1);
  const exec = async (file, args) => ({ code: file === 'git' ? 128 : 0, stdout: args[0] === 'ls' ? '{"terminals":[]}' : '{}', stderr: '' });
  const env = { HOME: appHome, get HC_TERMINAL_ID() { return process.env.AS ?? 't1'; } };
  const srv = createServer({ appHome, exec, platform: 'linux', watchdogMs: 0, earlyPassMs: [], env });
  const call = (tool, args) => srv.callTool(tool, { swarm_id: id, ...(tool === 'swarm_report' ? ${JSON.stringify(SKIPPED)} : {}), ...(/^VERIFIED/.test(args.text) ? ${JSON.stringify(PROVEN)} : {}), ...args });
`;
const from = (name) => `process.env.AS = store.readMembers(appHome, id).members.${name}.terminal;`;
const run = (s, body) => {
  const kid = spawn(process.execPath, ['--input-type=module', '-e', `${child}\n${body}\nprocess.exit(0);`, s.appHome, s.id], { stdio: ['ignore', 'pipe', 'pipe'] });
  kid.err = '';
  kid.stderr.on('data', (d) => { kid.err += d; });
  kid.ended = new Promise((resolve) => kid.once('exit', resolve));
  return kid;
};

/**
 * Runs `first` in one process and holds it at its first write to `file`, so between its check and its write; then runs
 * `second` in another. The first goes on when the second has ended, or after 3 s: with the lock the second waits for it.
 */
async function between(s, file, first, second) {
  const done = path.join(s.tmp, 'second-ended');
  fs.rmSync(done, { force: true });
  const hold = `let armed = true;
    const nap = new Int32Array(new SharedArrayBuffer(4));
    for (const name of ['renameSync', 'appendFileSync']) {
      const real = fs[name];
      fs[name] = function (...a) {
        if (armed && a.some((x) => typeof x === 'string' && x.endsWith(${JSON.stringify(`/${file}`)}))) {
          armed = false;
          fs.writeSync(1, 'held\\n');
          for (let t = Date.now(); !fs.existsSync(${JSON.stringify(done)}) && Date.now() - t < 3000;) Atomics.wait(nap, 0, 0, 10);
        }
        return real.apply(this, a);
      };
    }`;
  const a = run(s, `${hold}\n${first}`);
  await new Promise((resolve) => { a.stdout.on('data', (d) => String(d).includes('held') && resolve()); a.once('exit', resolve); });
  const b = run(s, second);
  const endB = b.ended.then((code) => { fs.writeFileSync(done, ''); return code; });
  return { ends: await Promise.all([a.ended, endB]), err: a.err + b.err };
}

test('lock: two answers to one question at once give one answer', async () => {
  const s = await setup().start();
  const { seq } = await s.call('swarm_decide', ASK);
  await s.srv.personPost(s.id, 'yes');
  const answer = `await call('swarm_decide', { kind: 'answered', what: 'go', answers: ${seq}, person_post: ${seq + 1} });`;
  const { ends, err } = await between(s, 'board.jsonl', answer, answer);
  assert.deepEqual(ends.sort(), [0, 1], err);
  assert.equal(s.posts().filter((p) => p.decision?.kind === 'answered').length, 1);
});

test('lock: a plan file with another finish line cannot slip in while the plan is being approved', async () => {
  const s = await setup().start();
  await s.call('swarm_propose');
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, PLAN.replace(DONE, OTHER));
  const { ends, err } = await between(s, 'plan.json', `await srv.approve(id);`, `await call('swarm_plan', { title: 'Q', plan_file: ${JSON.stringify(other)} });`);
  assert.deepEqual(ends, [0, 1], err);
  assert.equal(s.plan().planFile, s.planFile);
  assert.match(s.plan().finishLine.text, /0 failures/);
});

test('lock: the finish line a report shows is the one the quest ends with', async () => {
  const s = await setup().approve();
  await s.prove();
  const { seq } = await s.call('swarm_decide', { ...ASK, finish_line: '- `true`' });
  await s.srv.personPost(s.id, `#${seq} yes`);
  const answer = `await call('swarm_decide', { kind: 'answered', what: 'go', answers: ${seq}, person_post: ${seq + 1} });`;
  const { ends, err } = await between(s, 'board.jsonl', `await call('swarm_report', { text: 'x' });`, answer);
  assert.deepEqual(ends, [0, 1], err);
  assert.ok(s.posts().find((p) => p.kind === 'report').text.includes(s.plan().finishLine.text));
});

test('lock: whoever reads the plan while a new finish line is being saved does not take it for the work of an older session', async () => {
  const s = await setup().approve();
  const change = `store.updatePlan(appHome, id, (p) => { p.finishLine = { text: 'new' }; });`;
  const { ends, err } = await between(s, 'plan.json', change, `if (store.readPlan(appHome, id).finishLine.text !== 'new') process.exit(3);`);
  assert.deepEqual(ends, [0, 0], err);
  assert.equal(s.plan().putBack, undefined);
});

test('lock: two agents refused for the same quota at once give one post', async () => {
  const s = await setup().approve();
  s.quota({ claude: [['weekly_all', 100, 48]] });
  const add = (name) => `await call('swarm_add', { name: '${name}', workspace: 'split', brief: 'b' }).catch((e) => { if (!/used up/.test(e.message)) throw e; });`;
  const { ends, err } = await between(s, 'board.jsonl', add('core-dev'), add('ui-dev'));
  assert.deepEqual(ends, [0, 0], err);
  assert.equal(s.posts().filter((p) => p.kind === 'rate-limit').length, 1);
});

test('lock: a quest cannot become a small job while its plan is being approved', async () => {
  const s = await setup().start();
  await s.call('swarm_propose');
  const { ends, err } = await between(s, 'plan.json', `await srv.approve(id);`, `await call('swarm_plan', { title: 'Q', small_job: true });`);
  assert.deepEqual(ends, [0, 1], err);
  assert.match(err, /The plan is approved/);
  assert.deepEqual([s.plan().smallJob, s.plan().stage], [undefined, 'forge']);
});

test('lock: a report cannot go out on a result that has just been taken back', async () => {
  const s = await setup().approve();
  await s.prove();
  const { ends, err } = await between(s, 'board.jsonl', `${from('check')} await call('swarm_post', { from: 'check', to: ['coordinator'], kind: 'review', text: 'NOT VERIFIED 1234567 step 1: it hangs' });`, `await call('swarm_report', { text: 'x' });`);
  assert.deepEqual(ends, [0, 1], err);
  assert.equal(s.plan().stage, 'forge');
});

test('lock: a test result given just as the plan is approved is saved as one', async () => {
  const s = await setup().start();
  await s.check('check', { provider: 'claude' });
  await s.call('swarm_propose');
  const { ends, err } = await between(s, 'plan.json', `await srv.approve(id);`, `${from('check')} await call('swarm_post', { from: 'check', to: ['coordinator'], kind: 'done', text: 'VERIFIED 1234567 step 1' });`);
  assert.deepEqual(ends, [0, 0], err);
  assert.equal(s.posts().at(-1).verdict?.step, '1');
});

test('lock: a report that began before the approval does not go out without the results', async () => {
  const s = await setup().start();
  await s.call('swarm_propose');
  const { ends, err } = await between(s, 'plan.json', `await srv.approve(id);`, `await call('swarm_report', { text: 'x' });`);
  assert.deepEqual(ends, [0, 1], err);
  assert.match(err, /approved while|no result/);
  assert.equal(s.plan().stage, 'forge');
});

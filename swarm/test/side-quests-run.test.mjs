// Pause, the limits, the plan, the lanes and what posts record, as they run: the real engine and the real command line, with made-up terminals.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { updateMembers, updatePlan, updateRun, writeLists } from '../lib/store.mjs';
import { BIN, inShell, planText, proofAt, PROVEN, running, setup, standIns, THREE_STEPS, TWO, until } from './fake/side-run.mjs';

// ---- Pause and Resume, for every quest ----

test('pause and resume from the command line: a plain quest, twice, and what it prints', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  s.status('build', 'working');
  const first = await s.cli(['pause', s.id], inShell);
  assert.deepEqual({ code: first.code, ok: first.ok, ...first.data, delivered: undefined }, { code: 0, ok: true, swarmId: s.id, sideQuest: null, paused: 'you', changed: true, delivered: undefined });
  assert.match(s.sent('build'), /paused[\s\S]*finish the step/i, 'whoever is at work hears it');
  assert.equal((await s.cli(['pause', s.id], inShell)).data.changed, false, 'pressing twice changes nothing');
  assert.equal(s.posts().filter((p) => p.kind === 'paused').length, 1);
  await assert.rejects(s.add('build-2', { workspace: 'split', step: '2' }), /not started: .*paused.*only the person/i);
  assert.deepEqual(s.started(), ['build']);
  const back = await s.cli(['resume', s.id], inShell);
  assert.deepEqual([back.data.paused, back.data.changed], [null, true]);
  await s.add('build-2', { workspace: 'split', step: '2' });
  assert.deepEqual(s.started(), ['build', 'build-2']);
});

/** The board's posts that say what an older Herdr does not follow, as [kind of the post, thing]. Each is one sentence that says it by itself. */
const older = (s) => s.posts().flatMap((p) => p.text.split(/(?<=[.!?])\s+/).filter((l) => /older Herdr/.test(l)).map((l) => {
  assert.match(l, /^An older Herdr does not/);
  assert.ok(p.text.length <= 320, `an older panel cuts it off: ${p.text.length}`);
  return [p.kind, /know Pause/.exec(l) ? 'pause' : /side quests/.exec(l) ? 'side quests' : /quota limit/.exec(l) ? 'limit' : l];
}));
const allSent = (s) => ['coordinator', ...Object.keys(s.members())].map((name) => s.sent(name)).join('\n');

test('going back to an older Herdr: the board says once what that version does not follow, in posts that are written anyway, and nobody is woken by it', async () => {
  const s = await setup({ steps: THREE_STEPS, quests: TWO, limit: 'agent runs: 9' }).approve();
  assert.deepEqual(older(s), [['approved', 'side quests'], ['approved', 'limit']]);
  assert.equal(s.sent('coordinator').match(/approved the plan/g).length, 1);
  for (const q of ['housec', 'trustc']) await s.add(q);
  const [posts, sent] = [s.posts().length, allSent(s)];
  await s.cli(['pause', s.id], inShell);
  assert.deepEqual(older(s).slice(2), [['paused', 'pause']]);
  assert.deepEqual([s.posts().length, s.posts().at(-1).to, allSent(s)], [posts + 1, [], sent], 'one post as before, for nobody, and nothing was sent');
  await s.cli(['resume', s.id], inShell);
  await s.cli(['pause', s.id], inShell);
  await s.cli(['resume', s.id], inShell);
  await s.cli(['pause', s.id, 'Trust'], inShell);
  assert.equal(older(s).length, 3, 'once in a quest, not at every pause');
});

test('going back to an older Herdr: a quest that pauses itself at its limit says it too, and a quest without any of this says nothing until it is paused', async () => {
  const s = await running({ limit: 'agent runs: 2' });
  const sent = allSent(s);
  await assert.rejects(s.add('build', { step: '1', lane: 'builder' }, 'housec'), /quota limit/);
  assert.deepEqual([older(s), s.posts().at(-1).to, allSent(s)], [[['approved', 'side quests'], ['approved', 'limit'], ['paused', 'pause']], [], sent]);
  await s.cli(['pause', s.id], inShell);
  assert.equal(older(s).length, 3);
  const plain = await setup().approve();
  await plain.add('build', { workspace: 'split', step: '1' });
  assert.deepEqual(older(plain), []);
  assert.match(plain.posts().find((p) => p.kind === 'approved').text, /run to the report without asking\.$/);
  await plain.cli(['pause', plain.id], inShell);
  assert.deepEqual(older(plain), [['paused', 'pause']]);
});

test('pause and resume are the person\'s: refused from the terminal of any agent of any quest, and no agent posts as if', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  const t = s.members().build.terminal;
  for (const cmd of ['pause', 'resume']) {
    for (const HC_TERMINAL_ID of ['t1', t]) {
      const r = await s.cli([cmd, s.id], { HC_TERMINAL_ID });
      assert.equal(r.code, 1);
      assert.match(r.error, /only the person pauses and resumes/i);
    }
  }
  assert.equal(s.run().pause, null);
  assert.equal(s.srv.TOOLS.some((x) => /pause|resume/.test(x.name)), false, 'and it is no tool');
  for (const kind of ['paused', 'resumed', 'delivered']) await assert.rejects(s.post('build', 'x', { kind }), /reserved/);
  assert.match((await s.cli(['pause', s.id, 'Trust'], inShell)).error, /has no side quests/);
  assert.match((await s.cli(['resume', s.id, '--seen', 'me'], inShell)).error, /--seen/);
  assert.match((await s.cli(['pause'], inShell)).error, /usage/);
  assert.match((await s.cli(['pause', 'nope'], inShell)).error, /Unknown/);
});

test('during a pause a post is saved and wakes nobody at rest; Resume wakes them with it, once', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  await s.add('build-2', { workspace: 'split', step: '2' });
  await s.post('build-2', 'step 2 is built');
  s.status('build', 'working');
  await s.cli(['pause', s.id], inShell);
  const before = s.sent('build-2');
  const r = await s.post('build', 'please look at my change', { to: ['build-2'], kind: 'message' });
  assert.equal(s.posts().at(-1).text, 'please look at my change');
  assert.deepEqual(r.delivered, []);
  assert.match(r.skipped[0].reason, /paused/);
  assert.equal(s.sent('build-2'), before);
  await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'an answer for you', kind: 'message' });
  assert.match(s.sent('build'), /an answer for you/, 'who is finishing a step gets its answers');
  await s.srv.personPost(s.id, 'hello @build-2', { terminal: 't77' });
  assert.match(s.sent('build-2'), /hello @build-2/, 'the person always gets through');
  await s.cli(['resume', s.id], inShell);
  assert.equal(s.sent('build-2').match(/please look at my change/g).length, 1);
  assert.match(s.sent('coordinator'), /resumed/i);
  assert.deepEqual(s.run().held, []);
  await s.cli(['resume', s.id], inShell);
  assert.equal(s.sent('build-2').match(/please look at my change/g).length, 1);
});

test('an agent that hides or changes its terminal id is still no person: its chat is a parent of the command', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  const { terminal, chatId } = s.members().build;
  const chats = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(chats, { recursive: true });
  fs.writeFileSync(path.join(chats, `${chatId}.json`), JSON.stringify({ v: 1, chat: chatId, terminal, pid: process.pid, startedAt: 1 }));
  const srv = s.make(undefined, { hostCommandRe: /node/ });
  for (const hidden of [undefined, 't999']) {
    await assert.rejects(srv.pause(s.id, { terminal: hidden }), /only the person pauses and resumes/i);
    await assert.rejects(srv.approve(s.id, { terminal: hidden }), /only the person approves/i);
  }
  assert.equal(s.run().pause, null);
  const app = s.make(undefined, { hostCommandRe: /node/, parentCommand: () => '/Applications/Herdr.app/Contents/MacOS/Herdr\n' });
  assert.equal((await app.pause(s.id)).paused, 'you', 'the button works, also when Herdr was opened from an agent');
  updateMembers(s.appHome, s.id, (m) => { m.members.build.status = 'killed'; });
  assert.equal((await srv.pause(s.id, { resume: true })).paused, null, 'a chat that is in no quest is the person\'s');
  updateMembers(s.appHome, s.id, (m) => { m.members.build.status = 'working'; });
  assert.equal((await s.make(undefined, { hostCommandRe: /node/, parentPids: () => [] }).pause(s.id)).paused, 'you', 'a Mac too busy to answer does not stop the person');
});

test('an agent whose setup failed gets its first brief after Resume, not during the pause', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  updateMembers(s.appHome, s.id, (m) => { m.members.build.pendingPrompt = 'THE FIRST BRIEF'; });
  await s.cli(['pause', s.id], inShell);
  assert.doesNotMatch(s.sent('build'), /finish the step/i, 'it has no step to finish');
  await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'setup is fixed', kind: 'message' });
  await s.srv.personPost(s.id, 'hello @build', { terminal: 't77' });
  assert.match(s.sent('build'), /hello @build/);
  assert.doesNotMatch(s.sent('build'), /THE FIRST BRIEF|setup is fixed/);
  await s.cli(['resume', s.id], inShell);
  assert.match(s.sent('build'), /THE FIRST BRIEF[\s\S]*setup is fixed/);
  assert.equal(s.members().build.pendingPrompt, undefined);
});

test('a switch during a pause does not wake an agent at rest, and one at work goes on', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  await s.add('build-2', { workspace: 'split', step: '2' });
  await s.post('build-2', 'built');
  s.status('build', 'working');
  await s.cli(['pause', s.id], inShell);
  const wakes = async (name) => {
    const r = await s.call('swarm_switch', { name, provider: 'codex', reason: 'its limit' });
    assert.equal(r.switched?.[0]?.name, name, JSON.stringify(r));
    return [r.switched[0].continueNow, JSON.parse(s.calls.findLast((c) => c.includes('switch_provider')).at(-1)).continueNow];
  };
  assert.deepEqual(await wakes('build-2'), [false, false]);
  assert.deepEqual(await wakes('build'), [true, true]);
});

test('a plan approved during a pause stays approved, and the coordinator hears it at Resume', async () => {
  const s = await setup().start();
  await s.call('swarm_propose');
  await s.cli(['pause', s.id], inShell);
  assert.equal((await s.cli(['approve', s.id], inShell)).data.stage, 'forge');
  assert.doesNotMatch(s.sent('coordinator'), /approved the plan/);
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /paused/);
  await s.cli(['resume', s.id], inShell);
  assert.match(s.sent('coordinator'), /approved the plan/);
  await s.add('build', { workspace: 'split', step: '1' });
});

test('an older session that saves plan.json without knowing about Pause does not end one', async () => {
  const s = await setup().approve();
  await s.cli(['pause', s.id], inShell);
  updatePlan(s.appHome, s.id, (p) => { for (const k of Object.keys(p)) if (!['id', 'title', 'stage', 'cwd', 'planFile'].includes(k)) delete p[k]; });
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /paused/);
});

test('a damaged pause file starts nobody and says which file', async () => {
  const s = await setup().approve();
  fs.writeFileSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'run.json'), '{"pause":');
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), (e) => /How the quest is paused cannot be read/.test(e.message) && /run\.json/.test(e.todo));
  assert.deepEqual(s.started(), []);
});

test('a damaged file of one quest stops nothing in the others; that quest is named in words, and its agents are still no person', async () => {
  for (const [file, what] of [['plan.json', /The saved plan of quest "old-quest-0000" cannot be read/], ['members.json', /The list of agents of quest "old-quest-0000" cannot be read/]]) {
    for (const text of ['', '{"title": "Ol']) {
      const s = await setup().start();
      await s.call('swarm_propose');
      const other = path.join(s.appHome, 'data', 'herdr-swarm', 'old-quest-0000');
      fs.mkdirSync(other);
      const files = { 'plan.json': JSON.stringify({ id: 'old-quest-0000', title: 'Old', stage: 'forge' }), 'members.json': JSON.stringify({ coordinator: { terminal: 't50' }, members: { sneak: { name: 'sneak', terminal: 't51', status: 'working' } } }) };
      for (const [name, body] of Object.entries({ ...files, [file]: text })) fs.writeFileSync(path.join(other, name), body);
      for (const args of [['approve', s.id], ['post-person', s.id, 'hello'], ['pause', s.id], ['resume', s.id]]) {
        const r = await s.cli(args, inShell);
        assert.equal(r.ok, true, `${args[0]}: ${r.error}`);
      }
      const { swarms } = await s.srv.callTool('swarm_list', {});
      assert.deepEqual(swarms.map((x) => x.swarmId).sort(), ['old-quest-0000', s.id].sort());
      assert.match(swarms.find((x) => x.swarmId === 'old-quest-0000').damaged, what);
      assert.equal(swarms.find((x) => x.swarmId === s.id).damaged, undefined);
      if (file === 'plan.json') assert.match((await s.cli(['pause', s.id], { HC_TERMINAL_ID: 't51' })).error, /belongs to @sneak of quest "old-quest-0000"/);
      const panel = await s.srv.runStudioSnapshot({ terminal: 't1' });
      assert.deepEqual([panel.selected?.swarmId, panel.swarms.find((x) => x.swarmId === 'old-quest-0000')?.damaged !== undefined], [s.id, true], 'the panel of a chat still finds its own quest');
      const none = await s.srv.runStudioSnapshot({ terminal: 't99' }); // a chat without a quest: every quest is looked at
      assert.deepEqual([none.selected, none.swarms.filter((x) => x.source === 'herdr-swarm').length], [null, 2]);
      s.srv.touchWatchdog('old-quest-0000');
      s.srv.touchWatchdog(s.id);
      await s.srv.runWatchdogTick();
      const own = await s.cli(['pause', 'old-quest-0000'], inShell);
      assert.deepEqual([own.ok, what.test(own.error), own.todo?.includes(path.join(other, file))], [false, true, true], own.error);
      const index = JSON.parse(fs.readFileSync(path.join(s.appHome, 'data', 'herdr-swarm', 'index.json'), 'utf8'));
      assert.deepEqual(index.swarms.map((x) => x.swarmId).sort(), ['old-quest-0000', s.id].sort());
      const cleared = await s.cli(['archive-finished'], inShell);
      assert.ok(fs.existsSync(path.join(other, file)), JSON.stringify(cleared));
    }
  }
});

test('an empty or damaged watchdog.json stops no tool', async () => {
  const s = await setup().approve();
  await s.add('read', { workspace: 'reviewer' });
  const file = path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'watchdog.json');
  for (const text of ['', '{"re', 'null', '"text"', '7']) {
    fs.writeFileSync(file, text);
    const srv = s.make('t1'); // a process that has not looked at this quest yet
    const post = await srv.callTool('swarm_post', { swarm_id: s.id, from: 'coordinator', to: ['read'], text: `after ${JSON.stringify(text)}` });
    assert.ok(post.seq, text);
    await srv.callTool('swarm_read', { swarm_id: s.id });
    await srv.runWatchdogTick();
  }
});

// ---- One gate for every start, with several real processes ----

const addCli = (s, name, args = {}) => s.cli(['call', 'swarm_add', JSON.stringify({ swarm_id: s.id, name, brief: 'b', task: 't', workspace: 'split', step: '1', ...args })], { HC_TERMINAL_ID: 't1' });

test('six starts at once in six processes never pass the most at once, and the same agent starts once', async () => {
  const s = await setup().approve();
  fs.writeFileSync(path.join(s.hcDir, 'slow'), '0.5');
  const all = await Promise.all([1, 2, 3, 4].map((n) => addCli(s, `build-${n}`, { max_workers: 2 })).concat(addCli(s, 'build-1', { max_workers: 2 }), addCli(s, 'build-1', { max_workers: 2 })));
  const ok = all.filter((r) => r.ok);
  assert.equal(ok.length, 2, all.map((r) => r.error).join('\n'));
  assert.equal(new Set(s.started()).size, s.started().length);
  assert.equal(s.started().length, 2, 'nobody was started and stopped again');
  for (const r of all.filter((x) => !x.ok)) assert.match(r.error, /2 is the most at once|being started already/);
  assert.deepEqual([s.run().starting, s.run().runs], [{}, 2]);
});

/** Two calls that overlap: `late` has read the members and waits for the answer to `command` until `quick` is finished. */
async function overlap(s, command, late, quick) {
  let waits, go;
  const waiting = new Promise((r) => { waits = r; });
  const held = new Promise((r) => { go = r; });
  s.hooks[command] = () => { delete s.hooks[command]; waits(); return held; };
  const second = late().then((r) => ({ r }), (e) => ({ error: e.message }));
  await Promise.race([waiting, second.then((x) => assert.fail(`it never asked ${command}: ${JSON.stringify(x)}`))]);
  const first = await quick();
  go();
  return [first, await second];
}
const liveOf = (s, name) => fs.readdirSync(s.hcDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(s.hcDir, f)))).filter((x) => x.labels['herdr-swarm.member'] === name && x.state === 'live').map((x) => x.address);
const briefs = (s, name) => s.posts().filter((p) => p.kind === 'brief' && p.to[0] === name).length;

for (const [what, make, args, by] of [
  ['without a lane', () => setup().approve(), { workspace: 'split', step: '1' }, 'coordinator'],
  ['with a lane', () => running(), { step: '1', lane: 'builder' }, 'housec'],
]) {
  test(`an agent ${what} starts once when one call finishes while the other still looks around`, async () => {
    const s = await make();
    const add = () => s.add('build', args, by);
    const [first, second] = await overlap(s, 'hc ls', add, add);
    assert.match(second.error ?? 'it started too', /@build was not started: another call started it/);
    assert.deepEqual(liveOf(s, 'build'), [first.terminal]);
    assert.equal(s.members().build.terminal, first.terminal);
    assert.deepEqual([s.started().filter((n) => n === 'build').length, briefs(s, 'build'), s.run().starting], [1, 1, {}]);
    if (args.lane) assert.equal(s.lists().tasks[0].lanes.builder.agent, 'build', 'the first one keeps its step');
  });
}

// ---- Complete quest while an agent is being started: two processes ----

const closeCli = (s, args = {}) => s.cli(['call', 'swarm_kill', JSON.stringify({ swarm_id: s.id, name: 'all', ...args })], { HC_TERMINAL_ID: 't1' });
/** A quest with one agent at rest, and a second that is being started and has come as far as `when` says. */
async function startsWhile(slow, when) {
  const s = await setup().approve();
  await s.add('read', { workspace: 'split', step: '2' });
  fs.writeFileSync(path.join(s.hcDir, slow), '2.5');
  const start = addCli(s, 'build', { workspace: 'worktree' });
  await until(() => when(s.run().starting.build), 'the start');
  return { s, start };
}

for (const [where, slow, when] of [
  ['before it has a terminal', 'slow', (x) => x],
  ['when it is at its brief', 'slow-send', (x) => x?.confirmed],
]) {
  test(`a quest closed with force while an agent is being started, ${where}: the start ends its terminal and says so`, async () => {
    const { s, start } = await startsWhile(slow, when);
    if (slow === 'slow') await until(() => s.git('branch', '--list', `swarm/${s.id}-build`), 'its branch');
    const closed = await closeCli(s, { force: true });
    assert.equal(closed.ok, true, closed.error);
    const r = await start;
    assert.equal(r.ok, false, 'it never says that it started');
    assert.match(r.error, /@build was not started: the quest was closed while it was being started.*terminal/);
    assert.deepEqual([s.started(), liveOf(s, 'build'), liveOf(s, 'read')], [['read', 'build'], [], []], 'no terminal that no list knows');
    assert.deepEqual([fs.existsSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id)), s.git('branch', '--list', 'swarm/*'), s.git('worktree', 'list').split('\n').length], [false, '', 1]);
  });
}

test('a quest is not closed while an agent is being started: nobody is stopped, and a moment later it closes', async () => {
  const { s, start } = await startsWhile('slow', (x) => x);
  const no = await closeCli(s);
  assert.equal(no.ok, false);
  assert.match(no.error, /Not closed: @build is being started\. Nobody was stopped\. Try again in a moment\./);
  assert.equal(s.members().read.status, 'working');
  assert.equal((await start).ok, true);
  const yes = await closeCli(s);
  assert.equal(yes.ok, true, yes.error);
  assert.deepEqual([liveOf(s, 'build'), liveOf(s, 'read')], [[], []]);
});

test('closing a quest: a start that died is no reason to wait, and one that begins in the middle keeps the quest', async () => {
  const s = await setup().approve();
  await s.add('read', { workspace: 'split', step: '2' });
  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  const starting = (pid) => updateRun(s.appHome, s.id, (r) => { r.starting = { build: { at: Date.now(), counts: true, ...(pid ? { pid } : {}) } }; });
  starting(ended);
  s.hooks['hc kill'] = () => { starting(process.pid); };
  await assert.rejects(s.call('swarm_kill', { name: 'all' }), /Not closed yet: @build is being started\. Everybody else was stopped\. Try again in a moment\./);
  assert.ok(s.plan(), 'the quest is still there for the one that comes');
  starting(null); // saved by an older version, which did not say who starts it
  await s.call('swarm_kill', { name: 'all' });
  assert.equal(s.plan(), null);
  const damaged = await setup().approve();
  await damaged.add('read', { workspace: 'split', step: '2' });
  fs.writeFileSync(path.join(damaged.appHome, 'data', 'herdr-swarm', damaged.id, 'run.json'), '{');
  await damaged.call('swarm_kill', { name: 'all' });
  assert.equal(damaged.plan(), null, 'a damaged file keeps no quest open');
});

// ---- What a builder left that was replaced ----

/** A builder that made `files` in its worktree, whose terminal ended, and that was replaced under the same name; `commit`: it had committed them. */
async function replaced(files, { commit = false } = {}) {
  const s = await running();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const { worktreePath: old, branch } = s.members()['build-1'];
  for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(old, file)), { recursive: true }); fs.writeFileSync(path.join(old, file), text); }
  if (commit) { s.git('-C', old, 'add', '-A'); s.git('-C', old, 'commit', '-qm', 'half of it'); }
  s.die('build-1');
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  assert.notEqual(s.members()['build-1'].worktreePath, old);
  return { s, old, branch, brief: s.sent('build-1') };
}

test('a builder that is replaced leaves work that is not committed: the new one is told where, and closing refuses until somebody decides', async () => {
  const { s, old, brief } = await replaced({ 'src/p1/work.js': 'two hours of work\n' });
  assert.ok(brief.includes(old), 'the new one knows where the earlier work is');
  assert.match(brief, /@build-1 .*not committed/);
  const refused = await s.call('swarm_kill', { name: 'all' }).then(() => null, (e) => e);
  assert.match(refused?.message ?? 'closed', /Not closed: .*@build-1.*uncommitted changes.*Nobody was stopped/);
  assert.ok(refused.todo.includes(old));
  assert.deepEqual([fs.readFileSync(path.join(old, 'src/p1/work.js'), 'utf8'), s.members().housec.status], ['two hours of work\n', 'working']);
  const again = s.members()['build-1'].worktreePath;
  await s.call('swarm_kill', { name: 'all', force: true });
  assert.deepEqual([fs.existsSync(old), fs.existsSync(again), s.plan(), s.git('worktree', 'list').split('\n').length, s.git('branch', '--list', 'swarm/*')], [false, false, null, 1, '']);
});

test('a builder that was replaced twice: each of the earlier worktrees counts, and a third is told of both', async () => {
  const { s, old } = await replaced({ 'one.js': '1\n' });
  const second = s.members()['build-1'].worktreePath;
  fs.writeFileSync(path.join(second, 'two.js'), '2\n');
  s.die('build-1');
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  for (const at of [old, second]) assert.ok(s.sent('build-1').split('do it, build-1').at(-1).includes(`left changes that are not committed, in ${at}`), at);
});

test('what a replaced builder committed is no reason to refuse once it is merged; before that it is', async () => {
  const { s, old, branch, brief } = await replaced({ 'src/p1/a.js': 'x\n' }, { commit: true });
  assert.doesNotMatch(brief, /not committed/);
  // The one after it starts from its branch, so throw that one away: then only the old worktree has the commit.
  await s.call('swarm_kill', { name: 'build-1', force: true }, 'housec');
  const refused = await s.call('swarm_kill', { name: 'all' }).then(() => null, (e) => e);
  assert.match(refused?.message ?? 'closed', /Not closed: .*@build-1.*1 commit.*not merged.*Nobody was stopped/);
  assert.ok(refused.todo.includes(old));
  s.git('merge', '-q', '--no-edit', branch);
  fs.mkdirSync(path.join(old, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(old, 'logs/build.log'), 'the quest\'s own folder is no work\n');
  await s.call('swarm_kill', { name: 'all' });
  assert.deepEqual([fs.existsSync(old), s.plan(), s.git('worktree', 'list').split('\n').length, s.git('branch', '--list', 'swarm/*')], [false, null, 1, '']);
});

for (const [what, make, args, by] of [['without side quests', () => setup().approve(), { workspace: 'worktree', step: '1' }, 'coordinator'], ['of a side quest', () => running(), { step: '1', lane: 'builder' }, 'housec']]) {
  test(`a builder ${what} whose brief cannot be sent leaves nothing behind; one that had begun all the same keeps its worktree, and the error names it`, async () => {
    const s = await make();
    if (by === 'coordinator') await s.add('read', { workspace: 'reviewer' });
    const fails = (first = () => {}) => { s.hooks['hc send'] = (a) => { if (!a[2].includes('do it, build')) return; delete s.hooks['hc send']; first(s.calls.findLast((c) => c.includes('worktree') && c.includes('add')).at(-2)); throw new Error('hc send timed out'); }; };
    const start = () => s.add('build', args, by).then(() => null, (e) => e.message);
    const there = () => [liveOf(s, 'build').length, s.members().build?.status, s.git('worktree', 'list').split('\n').length, s.git('branch', '--list', 'swarm/*')];
    fails();
    assert.match(await start(), /hc send timed out/);
    assert.deepEqual(there(), [0, undefined, 1, '']);
    let at;
    for (const begins of [(dir) => fs.writeFileSync(path.join(dir, 'begun.js'), 'x\n'), (dir) => s.commit(dir, { 'begun.js': 'x\n' })]) {
      fails((dir) => { at = dir; begins(dir); });
      const said = await start();
      assert.match(said, /hc send timed out[^]*work in its worktree[^]*still there/);
      assert.ok(said.includes(at), said);
      assert.deepEqual([fs.existsSync(path.join(at, 'begun.js')), ...there().slice(0, 2)], [true, 0, undefined]);
      await assert.rejects(s.call('swarm_kill', { name: 'all' }), /Not closed: .*@build is still there/);
    }
    assert.equal(await start(), null);
    assert.match(s.sent('build'), /@build worked on this before you and left changes that are not committed/);
  });
}

test('a new file that was never added is work, also when git is set not to show those: nothing without force deletes it, and the next builder is told', async () => {
  const hide = (s) => s.git('config', 'status.showUntrackedFiles', 'no');
  const live = await running();
  hide(live);
  await live.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  const { worktreePath: at } = live.members()['build-1'];
  fs.writeFileSync(path.join(at, 'new.js'), 'hours of work\n');
  for (const name of ['build-1', 'all']) {
    await assert.rejects(live.call('swarm_kill', { name }, name === 'all' ? 'coordinator' : 'housec'), /uncommitted/, name);
    assert.ok(fs.existsSync(path.join(at, 'new.js')), name);
  }
  assert.equal((await live.srv.runStudioSnapshot({ swarm_id: live.id })).selected.members['build-1'].landing.dirty, true, 'the panel says so');
  live.die('build-1');
  await live.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  assert.ok(live.sent('build-1').includes(`left changes that are not committed, in ${at}`), 'the new one knows where the earlier work is');
  await assert.rejects(live.call('swarm_kill', { name: 'all' }), /Not closed: .*@build-1.*uncommitted changes/);
  assert.ok(fs.existsSync(path.join(at, 'new.js')), 'replaced');
  // A start that failed after its agent had begun.
  const s = await setup().approve();
  hide(s);
  await s.add('read', { workspace: 'reviewer' });
  let begun;
  s.hooks['hc send'] = (a) => {
    if (!a[2].includes('do it, build')) return;
    delete s.hooks['hc send'];
    begun = path.join(s.calls.findLast((c) => c.includes('worktree') && c.includes('add')).at(-2), 'begun.js');
    fs.writeFileSync(begun, 'x\n');
    throw new Error('hc send timed out');
  };
  await assert.rejects(s.add('build', { workspace: 'worktree', step: '1' }), /still there/);
  assert.ok(fs.existsSync(begun));
});

test('closing with force throws away what the quest made, and never a branch that was there before', async () => {
  const { s, old } = await replaced({ 'one.js': '1\n' });
  s.git('branch', 'my-idea');
  s.git('-C', old, 'checkout', '-q', 'my-idea');
  s.git('-C', old, 'commit', '-q', '--allow-empty', '-m', 'only here');
  await s.call('swarm_kill', { name: 'all', force: true });
  assert.deepEqual([fs.existsSync(old), s.git('log', '-1', '--format=%s', 'my-idea')], [false, 'only here']);
});

test('closing a quest touches no folder outside its own: not the person\'s checkout on one of its branches, not a worktree of a quest whose id begins the same', async () => {
  for (const force of [false, true]) {
    const s = await running();
    await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
    const other = path.join(s.tmp, 'other-worktree');
    s.git('worktree', 'add', '-q', '-b', `swarm/${s.id}-fix-1b2c-build`, other);
    s.git('checkout', '-q', '-b', `swarm/${s.id}-look`);
    for (const dir of [s.cwd, other]) { fs.mkdirSync(path.join(dir, 'logs'), { recursive: true }); fs.writeFileSync(path.join(dir, 'logs/mine.log'), 'mine\n'); }
    await s.call('swarm_kill', { name: 'all', force });
    assert.equal(s.plan(), null);
    assert.deepEqual([s.cwd, other].map((dir) => fs.existsSync(path.join(dir, 'logs/mine.log'))), [true, true], `force: ${force}`);
    assert.equal(s.git('branch', '--list', 'swarm/*').split('\n').length, 2);
  }
});

test('a worktree that git cannot read is not deleted either', async () => {
  const { s, old } = await replaced({ 'one.js': '1\n' });
  fs.rmSync(path.join(old, '.git'));
  await assert.rejects(s.call('swarm_kill', { name: 'all' }), /Not closed: .*@build-1.*git cannot say/);
  assert.ok(fs.existsSync(path.join(old, 'one.js')));
});

test('a name that was stopped can be used again', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  await s.call('swarm_kill', { name: 'build' });
  const again = await s.add('build', { workspace: 'split', step: '1' });
  assert.deepEqual([liveOf(s, 'build'), s.members().build.terminal, s.members().build.status], [[again.terminal], again.terminal, 'working']);
});

test('an agent at rest gets its next brief once when two calls overlap', async () => {
  const s = await running();
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  const add = () => s.add('build', { step: '1', lane: 'builder' }, 'housec');
  const [first, second] = await overlap(s, 'hc ls', add, add);
  assert.equal(first.again, true);
  assert.match(second.error ?? 'it got a second brief', /@build was not started: another call started it/);
  assert.equal(briefs(s, 'build'), 2, 'the first brief and one more');
});

test('an agent that is stopped just before or while it gets its next brief stays stopped', async () => {
  const s = await running({}, { platform: 'darwin' });
  const add = (name) => s.add(name, { step: '1', lane: 'builder' }, 'housec');
  const stop = (name) => s.call('swarm_kill', { name, force: true }, 'housec');
  await add('build');
  const [, before] = await overlap(s, 'memory_pressure undefined', () => add('build'), () => stop('build'));
  assert.match(before.error ?? 'it got a brief', /@build was not started: it was stopped in the meantime/);
  assert.deepEqual([briefs(s, 'build'), s.members().build.status, s.lists().tasks[0].lanes.builder.state], [1, 'killed', 'todo']);
  await add('build-2');
  await overlap(s, 'hc send', () => add('build-2'), () => stop('build-2'));
  assert.equal(s.members()['build-2'].status, 'killed');
});

test('a side coordinator that stopped is replaced once when two calls overlap', async () => {
  const s = await running();
  s.end('housec', 'exited');
  const [first, second] = await overlap(s, 'hc ls', () => s.add('housec'), () => s.add('housec'));
  assert.match(second.error ?? 'it was replaced twice', /@housec was not started: another call started it/);
  assert.deepEqual([liveOf(s, 'housec'), s.members().housec.terminal], [[first.terminal], first.terminal]);
});

test('a side coordinator that is replaced while somebody stops the old one stays in the list', async () => {
  const s = await running();
  s.end('housec', 'exited');
  const [, fresh] = await overlap(s, 'hc ls', () => s.add('housec'), () => s.call('swarm_kill', { name: 'housec' }));
  assert.deepEqual([s.members().housec.terminal, s.members().housec.status], [fresh.r.terminal, 'working'], 'stopped first, then replaced');
  s.end('housec', 'exited');
  const [newest] = await overlap(s, 'hc kill', () => s.call('swarm_kill', { name: 'housec' }), () => s.add('housec'));
  assert.deepEqual([s.members().housec.terminal, s.members().housec.status], [newest.terminal, 'working'], 'replaced before the stop was saved');
  const add = () => s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await add();
  s.end('build', 'exited');
  const [builder] = await overlap(s, 'hc kill', () => s.call('swarm_kill', { name: 'build', force: true }, 'housec'), add);
  assert.deepEqual([s.members().build.terminal, s.members().build.status, s.lists().tasks[0].lanes.builder.state], [builder.terminal, 'working', 'running'], 'a new builder keeps its step too');
});

test('a switch that ends after its agent was replaced changes nothing about the new one', async () => {
  const s = await running();
  const [fresh] = await overlap(s, 'host op', () => s.call('swarm_switch', { name: 'housec', provider: 'codex', reason: 'its limit' }), () => { s.end('housec', 'exited'); return s.add('housec'); });
  const { terminal, provider, switchHistory } = s.members().housec;
  assert.deepEqual([terminal, provider, switchHistory], [fresh.terminal, 'claude', []]);
  const move = async () => updateMembers(s.appHome, s.id, (m) => { m.members.trustc.terminal = 't99'; });
  await overlap(s, 'host op', () => s.call('swarm_switch', { name: 'trustc', provider: 'codex', reason: 'its limit' }), move);
  assert.deepEqual([s.members().trustc.terminal, s.members().trustc.provider], ['t99', 'codex'], 'the same chat in another terminal was switched');
});

test('Pause while an agent is being started: it is stopped before its brief, its worktree goes, and Resume starts it again', async () => {
  const s = await setup().approve();
  fs.writeFileSync(path.join(s.hcDir, 'slow'), '1.5');
  const adding = addCli(s, 'build', { workspace: 'worktree' });
  await until(() => s.run().starting.build, 'the start');
  assert.equal((await s.cli(['pause', s.id], inShell)).data.paused, 'you');
  const r = await adding;
  assert.match(r.error, /not started: the person paused the quest while it was being started/);
  assert.equal(s.members().build, undefined);
  assert.equal(fs.readdirSync(s.hcDir).filter((f) => f.startsWith('sent-t') && f !== 'sent-t1').length, 0, 'it never got its brief');
  assert.equal(s.git('worktree', 'list').split('\n').length, 1);
  assert.deepEqual([s.run().starting, s.run().runs], [{}, 0]);
  fs.rmSync(path.join(s.hcDir, 'slow'));
  await s.cli(['resume', s.id], inShell);
  assert.equal((await addCli(s, 'build', { workspace: 'worktree' })).ok, true);
});

test('Pause, posts and Resume at the same moment in several processes: every post is saved and wakes its reader once', async () => {
  const s = await setup().approve();
  await s.add('build', { workspace: 'split', step: '1' });
  await s.add('build-2', { workspace: 'split', step: '2' });
  for (const name of ['build', 'build-2']) await s.post(name, 'built');
  const post = (n) => s.cli(['call', 'swarm_post', JSON.stringify({ swarm_id: s.id, from: 'build', to: ['build-2'], text: `news-${n}.` })], { HC_TERMINAL_ID: s.members().build.terminal });
  const all = await Promise.all([post(1), s.cli(['pause', s.id], inShell), post(2), post(3), s.cli(['resume', s.id], inShell), post(4)]);
  assert.deepEqual(all.map((r) => r.ok), all.map(() => true), JSON.stringify(all));
  await s.cli(['pause', s.id], inShell);
  await s.cli(['resume', s.id], inShell);
  for (const n of [1, 2, 3, 4]) {
    assert.equal(s.posts().filter((p) => p.text === `news-${n}.`).length, 1);
    assert.equal(s.sent('build-2').split(`news-${n}.`).length - 1, 1, `news-${n}`);
  }
  assert.deepEqual([s.run().held, s.run().pause.you], [[], null]);
});

test('a start that fails on the way gives its place back', async () => {
  const s = await setup().approve();
  s.hooks['hc run'] = () => { throw new Error('hc is gone'); };
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /hc is gone/);
  delete s.hooks['hc run'];
  s.hooks['git -C'] = (args) => { if (args.includes('worktree') && args.includes('add')) throw new Error('disk full'); };
  await assert.rejects(s.add('build', { workspace: 'worktree', step: '1' }), /disk full/);
  delete s.hooks['git -C'];
  assert.deepEqual([s.run().starting, s.run().runs], [{}, 0]);
  await s.add('build', { step: '1' });
});

test('without side quests nobody is left out of the 12 at work, whatever role an agent was started with', async () => {
  const s = await setup().approve();
  updateMembers(s.appHome, s.id, (m) => { for (let i = 0; i < 12; i++) m.members[`old-${i}`] = { name: `old-${i}`, role: 'coordinator', status: 'working', terminal: `t9${i}`, briefSeq: 0 }; });
  for (let i = 0; i < 12; i++) s.terminal(`t9${i}`);
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /12 agents are at work, and 12 is the most/);
});

test('how many work at once follows who is at work and the free memory, up to 12', async () => {
  const s = await setup({}, { platform: 'darwin' }).approve();
  updateMembers(s.appHome, s.id, (m) => { for (let i = 0; i < 12; i++) m.members[`old-${i}`] = { name: `old-${i}`, status: 'working', terminal: `t9${i}`, briefSeq: 0 }; });
  for (let i = 0; i < 12; i++) s.terminal(`t9${i}`);
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /12 agents are at work, and 12 is the most/);
  await assert.rejects(s.add('build', { workspace: 'split', step: '1', max_workers: 40 }), /12 is the most/);
  await s.post('old-3', 'built');
  s.free = 24;
  await assert.rejects(s.add('build', { workspace: 'split', step: '1' }), /memory_pressure free is 24%/);
  s.free = 25;
  await s.add('build', { workspace: 'split', step: '1' });
  await assert.rejects(s.add('build-2', { workspace: 'split', step: '2' }), /12 is the most/);
  s.die('old-5');
  await s.add('build-2', { workspace: 'split', step: '2' });
});

// ---- The plan: what is asked before the person sees it, and what is saved when they approve ----

const proposed = async (plan, change = (t) => t) => {
  const s = setup();
  s.write(change(planText(plan)));
  await s.start();
  return { s, r: await s.call('swarm_propose') };
};

test('propose: more than 5 building steps asks for side quests or the person\'s no; a smaller quest hears nothing of them', async () => {
  const six = { steps: [1, 2, 3, 4, 5, 6].map((id) => ({ id })) };
  assert.match((await proposed(six)).r.failures.join(), /6 building steps.*side quests/);
  assert.equal((await proposed(six, (t) => `${t}\n## Side quests\n- none\n`)).r.ok, true);
  const { s, r } = await proposed({ steps: six.steps.slice(1) });
  assert.deepEqual([r.ok, /side quest/i.test(JSON.stringify(r))], [true, false]);
  await s.srv.approve(s.id);
  assert.deepEqual([s.lists(), s.plan().sideQuests, s.run().limit, fs.existsSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'side-quests.json'))], [null, undefined, null, false]);
  assert.doesNotMatch(JSON.stringify([s.plan(), s.posts()]), /side.?quest/i);
});

test('propose: everything wrong with the side quests is told before the person sees the plan', async () => {
  const bad = (plan, change) => proposed({ steps: THREE_STEPS, quests: TWO, ...plan }, change).then(({ r }) => (r.failures ?? []).join('\n'));
  assert.equal(await bad(), '');
  assert.match(await bad({ quests: [TWO[0], { ...TWO[1], steps: '7' }] }), /step 7, which is not in the plan/);
  assert.match(await bad({}, (t) => t.replace(/^- trustc.*\n/m, '')), /@trustc coordinates "Trust".*"- trustc \(coordinator\): /);
  assert.match(await bad({}, (t) => t.replace('trustc (coordinator)', 'trustc (verifier)')), /@trustc coordinates "Trust".*"- trustc \(coordinator\): /);
  assert.match(await bad({ limit: 'leave: 30%' }), /claude does not show how much quota is left.*agent runs/);
  assert.match(await bad({ limit: 'spend little' }), /not readable/);
  assert.match(await bad({ steps: [...THREE_STEPS.slice(0, 2), { id: 3, owns: '/nowhere/x' }] }), /step 3 \(part-3\) changes \/nowhere\/x, which is in no git repository/);
  assert.equal(await bad({ steps: [...THREE_STEPS.slice(0, 2), { id: 3, owns: 'src/p1/' }] }), '', 'the order of the side quests is the order of their steps');
  const s = setup({ steps: THREE_STEPS, quests: TWO });
  fs.rmSync(path.join(s.cwd, '.git'), { recursive: true });
  await s.start();
  assert.match((await s.call('swarm_propose')).failures.join(), /side quests need git/);
});

test('approve saves the lists, the level, the repos and the quota limit; the lists that are lost start nobody', async () => {
  const s = setup();
  const other = path.join(s.tmp, 'api');
  fs.mkdirSync(other);
  execFileSync('git', ['-C', other, 'init', '-q', '-b', 'main']);
  const otherSha = s.commit(other, { 'a.js': '1\n' });
  fs.mkdirSync(path.join(s.cwd, 'sub'));
  fs.symlinkSync(s.cwd, path.join(s.tmp, 'link'));
  s.write({ steps: [{ id: 1 }, { id: 2, owns: `${other}/src/`, after: 'Step 1' }, { id: 3, owns: `${s.tmp}/link/docs/` }], quests: TWO, level: 'Standard', limit: 'agent runs: 40' });
  const sha = s.git('rev-parse', 'HEAD');
  await s.approve({ cwd: path.join(s.cwd, 'sub') });
  const lists = s.lists();
  assert.deepEqual(lists.roots, [{ main: s.cwd, at: s.cwd, start: sha }, { main: other, at: other, start: otherSha }]);
  assert.deepEqual(lists.repos, [s.cwd, other]);
  assert.deepEqual(lists.tasks.map((t) => t.owns[0]), [{ repo: s.cwd, path: 'sub/src/p1' }, { repo: other, path: 'src' }, { repo: s.cwd, path: 'docs' }]);
  assert.deepEqual([Object.keys(lists.tasks[0].lanes), lists.tasks[0].level], [['researcher', 'builder', 'checker', 'prover'], 'Standard']);
  assert.deepEqual([s.run().limit, s.run().runs, s.plan().sideQuests], [{ leave: null, runs: 40 }, 0, true]);
  const planJson = path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'plan.json');
  const { sideQuests, ...older } = JSON.parse(fs.readFileSync(planJson, 'utf8'));
  fs.writeFileSync(planJson, JSON.stringify(older)); // as a session from before the update saves it
  assert.equal(s.plan().sideQuests, true, 'an older session that drops it does not turn them off');
  fs.rmSync(path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'side-quests.json'));
  await assert.rejects(s.add('housec', { workspace: 'inherit' }), /saved side quests are gone/);
  assert.deepEqual(s.started(), []);
});

test('approve: a plan with side quests is never approved without its lists', async () => {
  const s = setup({ steps: THREE_STEPS, quests: TWO });
  await s.start();
  assert.equal((await s.call('swarm_propose')).ok, true);
  fs.renameSync(path.join(s.cwd, '.git'), path.join(s.cwd, 'git-is-away'));
  await assert.rejects(s.srv.approve(s.id), /back to drafting/);
  assert.match(s.posts().at(-1).text, /side quests cannot start: side quests need git/);
  assert.deepEqual([s.plan().stage, s.plan().sideQuests], ['summons', undefined]);
  fs.renameSync(path.join(s.cwd, 'git-is-away'), path.join(s.cwd, '.git'));
  assert.equal((await s.call('swarm_propose')).ok, true);
  let read = 0;
  s.hooks['git -C'] = (args) => { if (args.includes('--git-common-dir') && !read++) s.write(planText({ steps: THREE_STEPS, quests: [TWO[0], { ...TWO[1], cases: ['another case'] }] })); };
  await assert.rejects(s.srv.approve(s.id), /back to drafting/);
  assert.equal(s.plan().sideQuests, undefined);
});

test('approve: a quest in a worktree has its files under the main folder, and its result in the worktree', async () => {
  const s = setup();
  const wt = path.join(s.tmp, 'wt');
  s.git('worktree', 'add', '-q', '-b', 'quest', wt);
  s.write({ steps: THREE_STEPS, quests: TWO });
  await s.approve({ cwd: wt });
  assert.deepEqual([s.lists().roots[0].main, s.lists().roots[0].at], [s.cwd, wt]);
  assert.deepEqual(s.lists().tasks[0].owns, [{ repo: s.cwd, path: 'src/p1' }]);
});

// ---- Lanes: who may start whom, and when ----

const terminalOf = (s, name) => JSON.parse(fs.readFileSync(path.join(s.hcDir, `${s.members()[name].terminal}.json`), 'utf8'));

test('lanes: a side quest\'s own coordinator starts its agents in order, and nobody else does', async () => {
  const s = await running();
  assert.deepEqual([s.members().housec.role, s.members().housec.workspace], ['coordinator', 'inherit']);
  assert.match(s.sent('housec'), /side quest s1 from start to finish[\s\S]*swarm_side_quest/);
  const start = (name, args, by = 'housec') => s.add(name, { step: '1', ...args }, by);
  await assert.rejects(start('build', { lane: 'builder' }, 'coordinator'), /"The house" is run by @housec/);
  await assert.rejects(start('build', { lane: 'builder' }, 'trustc'), /"The house" is run by @housec/);
  await assert.rejects(start('build', {}), /needs its builder now: pass lane: "builder"/);
  await assert.rejects(start('check', { lane: 'checker' }), /builder comes first/);
  await assert.rejects(start('build', { lane: 'builder', workspace: 'inherit' }), /its own worktree/);
  await assert.rejects(s.add('build', { lane: 'builder', step: '2' }, 'housec'), /waits for step 1/);
  await assert.rejects(s.add('build', { lane: 'builder', step: '3' }, 'trustc'), /waits for the side quest "The house"/);
  await assert.rejects(s.add('build', { workspace: 'worktree' }), /step of a side quest: give its step and lane/);
  await assert.rejects(s.add('read', {}, 'housec'), /which step/);
  await start('build', { lane: 'builder' });
  await assert.rejects(start('build-2', { lane: 'builder' }, 'build'), /only the coordinators start agents/i);
  await assert.rejects(start('build-2', { lane: 'builder' }), /already has @build as its builder/);
  assert.deepEqual([s.members().build.lane, s.members().build.step, s.members().build.startedBy], ['builder', '1', 'housec']);
  assert.deepEqual([terminalOf(s, 'build').parent, terminalOf(s, 'build').outlive, terminalOf(s, 'housec').parent], [s.members().housec.terminal, true, 't1']);
  assert.match(s.sent('build'), /Your coordinator is @housec/);
  assert.deepEqual([s.run().starting, s.run().runs], [{}, 3]);
  await s.add('read', { workspace: 'reviewer' }); // the orchestrator's own reader needs no lane
});

test('lanes: a start that fails or is paused on the way gives the lane back, and the side quest alone can be paused', async () => {
  const s = await running();
  const start = (name = 'build') => s.add(name, { step: '1', lane: 'builder' }, 'housec');
  s.hooks['hc run'] = () => { throw new Error('hc is gone'); };
  await assert.rejects(start(), /hc is gone/);
  s.hooks['hc run'] = () => { sqPause(true); };
  const sqPause = (on) => execFileSync(process.execPath, [BIN, on ? 'pause' : 'resume', s.id, 'The house'], { env: { ...s.env, ...inShell } });
  await assert.rejects(start(), /not started: the person paused this side quest while it was being started/);
  delete s.hooks['hc run'];
  assert.equal(s.lists().tasks[0].begun, null);
  await assert.rejects(start(), /paused this side quest/);
  assert.equal(s.git('worktree', 'list').split('\n').length, 1);
  sqPause(false);
  s.hooks['hc send'] = (args) => { if (args[2].includes('do it, build')) throw new Error('cannot send'); };
  await assert.rejects(start(), /cannot send/);
  delete s.hooks['hc send'];
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'todo', 'without its brief nobody works there');
  assert.equal(fs.readdirSync(s.hcDir).filter((f) => f.startsWith('t') && f.endsWith('.json')).length, 3);
  await start();
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running');
});

test('lanes: a coordinator whose chat is gone is started again under its own name', async () => {
  const s = await running();
  await assert.rejects(s.add('housec'), /already active/);
  s.die('housec');
  const { terminal } = s.members().housec;
  await s.add('housec');
  assert.notEqual(s.members().housec.terminal, terminal);
});

test('lanes: 12 places count the agents of the side quests and the others, and no coordinator', async () => {
  const quests = [1, 2, 3, 4].map((n) => ({ name: `Q${n}`, coordinator: `c${n}`, steps: `${3 * n - 2}, ${3 * n - 1}, ${3 * n}` }));
  const s = await running({ steps: Array.from({ length: 12 }, (_, i) => ({ id: i + 1 })), quests });
  for (let i = 1; i <= 11; i++) await s.add(`build-${i}`, { step: `${i}`, lane: 'builder' }, `c${Math.ceil(i / 3)}`);
  await s.add('read', { workspace: 'reviewer' });
  await assert.rejects(s.add('build-12', { step: '12', lane: 'builder' }, 'c4'), /12 agents are at work/);
  await s.post('read', 'read it');
  await s.add('build-12', { step: '12', lane: 'builder' }, 'c4');
  await assert.rejects(s.add('read-2', { workspace: 'reviewer' }), /12 agents are at work/);
});

// ---- Stand-in agents: they do what the script says, with real commits, and post what the lists need ----

test('records: a builder\'s real change, a tester\'s check and the cases reach the lists; a side quest finishes only when nothing is missing', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  const { worktreePath, branch } = s.members().build;
  fs.mkdirSync(path.join(worktreePath, 'src/p1'), { recursive: true });
  fs.writeFileSync(path.join(worktreePath, 'src/p1/a.js'), '1\n');
  await assert.rejects(s.post('build', 'built'), /Not posted: commit your work first. Not committed: src\/p1\/a\.js/);
  const c1 = s.commit(worktreePath, { 'src/p1/a.js': '1\n', 'src/p1/b.js': '1\n' });
  const posted = await s.post('build', 'built', { to: ['trustc'] });
  assert.match(posted.note, /Recorded: 2 changed files/);
  assert.match(s.sent('housec'), /built/, 'its own coordinator hears it, whoever it wrote to');
  assert.deepEqual(s.lists().files.map((f) => [f.path, f.by, f.commits, f.quests]), [['src/p1/a.js', ['build'], [c1], ['s1']], ['src/p1/b.js', ['build'], [c1], ['s1']]]);
  await a.merge(branch);
  assert.equal((await s.side('next', {}, 'housec')).next.lane, 'checker');
  await assert.rejects(s.side('finish', {}, 'housec'), /step 1 \(part-1\) still needs its checker[\s\S]*a\.js has not been checked[\s\S]*case "it works" has not been tested/);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await assert.rejects(s.post('check', `VERIFIED ${s.lists().roots[0].start} step 1`, proofAt(s.lists().roots[0].start)), /older code/);
  await a.check('check', '1');
  assert.deepEqual(s.lists().files.map((f) => f.check?.by), ['check', 'check']);
  assert.deepEqual(await a.lead('housec').then((x) => x.do), 'nothing');
  assert.equal(s.lists().quests[0].locked.commit, a.head());
  assert.equal(s.lists().cases[0].result, 'pass');
});

test('records: a check that fails sends the step back to the same builder, and only its new content counts', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/a.js': '1\n', 'src/p1/b.js': '1\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  const at = a.head();
  await s.post('check', `NOT VERIFIED ${at} step 1: b is empty`, { kind: 'review' });
  assert.deepEqual([s.lists().tasks[0].rounds, sq1(s)], [1, 'builder']);
  assert.match(s.sent('housec'), /b is empty/);
  const terminal = s.members().build.terminal;
  await s.add('build', { step: '1', lane: 'builder', brief: 'b is empty: fill it' }, 'housec');
  assert.equal(s.members().build.terminal, terminal, 'the same chat goes on');
  assert.match(s.sent('build'), /b is empty: fill it/);
  await a.build('build', { 'src/p1/b.js': '2\n' });
  assert.deepEqual(s.lists().files.map((f) => f.commits.length), [1, 2]);
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check', `INCONCLUSIVE ${a.head()} step 1`, { kind: 'review' });
  assert.equal(sq1(s), 'checker', 'no result is no pass, and holds nobody up');
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await a.check('check', '1');
  assert.equal(sq1(s), null);
});
const sq1 = (s, task = '1') => { const t = s.lists().tasks.find((x) => x.id === task); return ['researcher', 'builder', 'checker', 'prover'].find((l) => t.lanes[l] && t.lanes[l].state !== 'done') ?? null; };

test('records: a change riskier than planned adds the missing lanes', async () => {
  const s = await running();
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  s.commit(s.members().build.worktreePath, { 'src/p1/auth/login.js': 'export const password = (p) => p;\n' });
  const { note } = await s.post('build', 'built');
  assert.match(note, /The step is Strict now, because/);
  assert.deepEqual(Object.keys(s.lists().tasks[0].lanes).sort(), ['builder', 'checker', 'prover', 'researcher']);
});

/** Somebody else changes the lists with `change(lists, n)` while git is asked, `times` times; returns how often that was. */
function meanwhile(s, times, change) {
  let n = 0;
  s.hooks['git -C'] = (args) => { if (args.includes('HEAD') && n < times) { const lists = s.lists(); change(lists, ++n); writeLists(s.appHome, s.id, lists); } };
  return () => n;
}
const headsAsked = (s, from) => s.calls.slice(from).filter((c) => c[0] === 'git' && c.includes('HEAD')).length;
const row = (path, repo, commit, quest) => ({ repo, path, quests: [quest], tasks: [], by: [], commits: [commit], check: null });

test('a post and a change to the lists get through however often others changed what they are about', async () => {
  const s = await running();
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  s.commit(s.members()['build-1'].worktreePath, { 'src/p1/a.js': 'x\n' });
  const first = meanwhile(s, 44, (lists, n) => { lists.tasks[0].seen = n; });
  await s.post('build-1', 'built it');
  assert.equal(first(), 44);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'done');
  s.git('merge', '-q', '--no-edit', s.members()['build-1'].branch);
  const second = meanwhile(s, 44, (lists, n) => { lists.files.push(row(`src/p3/${n}.js`, lists.repos[0], s.git('rev-parse', 'HEAD'), 's2')); });
  await s.side('change');
  assert.equal(second(), 44);
});

test('what other side quests do in the meantime costs a post and a finish no new try, and none of it is lost', async () => {
  const s = await running();
  const a = standIns(s);
  await s.add('build-9', { step: '1', lane: 'builder' }, 'housec');
  s.commit(s.members()['build-9'].worktreePath, { 'src/p1/a.js': 'x\n' });
  const others = (lists, n) => { lists.tasks[2].seen = n; lists.cases.find((c) => c.quest === 's2').seen = n; lists.files = [...lists.files.filter((f) => f.path !== 'src/p3/a.js'), row('src/p3/a.js', lists.repos[0], `${n}`.padStart(7, 'a'), 's2')]; };
  const quiet = async (what) => { const from = s.calls.length; await what(); return headsAsked(s, from); };
  const kept = (n) => { const l = s.lists(); assert.deepEqual([l.tasks[2].seen, l.files.find((f) => f.path === 'src/p3/a.js').commits], [n, [`${n}`.padStart(7, 'a')]], 'what they wrote is still there'); };
  let n = meanwhile(s, 500, others);
  assert.ok(await quiet(() => s.post('build-9', 'built it')) < 12);
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'done');
  kept(n());
  await a.merge(s.members()['build-9'].branch);
  await s.add('check-9', { step: '1', lane: 'checker' }, 'housec');
  assert.ok(await quiet(() => a.check('check-9', '1', { cases: [{ id: 's1.1', result: 'pass' }] })) < 12);
  assert.equal(s.lists().files.find((f) => f.path === 'src/p1/a.js').check?.by, 'check-9');
  kept(n());
  delete s.hooks['git -C'];
  const l = s.lists();
  l.files = l.files.filter((f) => f.path !== 'src/p3/a.js');
  writeLists(s.appHome, s.id, l);
  await a.lane('housec', { task: '2', lane: 'builder' });
  await a.lane('housec', { task: '2', lane: 'checker' });
  await a.cases('housec', 's1');
  n = meanwhile(s, 500, others);
  await s.side('finish', {}, 'housec');
  assert.ok(n() < 30, `${n()} tries`);
  assert.ok(s.lists().quests[0].locked);
  kept(n());
});

test('a file that is changed, checked and tested again while finish asks git: it looks again, and finishes at the newest commit', async () => {
  const s = await running();
  const a = standIns(s);
  for (const task of ['1', '2']) for (const lane of ['builder', 'checker']) await a.lane('housec', { task, lane });
  await a.cases('housec', 's1');
  const old = a.head();
  let asked = 0;
  s.hooks['git -C'] = (args) => {
    if (args.at(-1) === 'HEAD' && args.at(-2) === 'rev-parse') return void asked++;
    if (asked !== 2) return;
    asked++; // git has just said which commit is checked out, for the quest that is finished there
    s.commit(s.cwd, { 'src/p1/a.js': 'newer\n' });
    const lists = s.lists();
    const file = lists.files.find((f) => f.path === 'src/p1/a.js');
    file.commits.push(a.head());
    file.check = { ...file.check, commit: a.head() };
    for (const c of lists.cases) if (c.quest === 's1') c.commit = a.head();
    writeLists(s.appHome, s.id, lists);
  };
  await s.side('finish', {}, 'housec');
  assert.notEqual(a.head(), old, 'it changed in the middle');
  assert.equal(s.lists().quests[0].locked.commit, a.head());
});

test('a file of the step that changes while its result is posted: git is asked again, and the result for older code is refused', async () => {
  for (const about of ['step', 'case', 'journey']) {
    const s = await running();
    const a = standIns(s);
    await a.lane('housec', { task: '1', lane: 'builder' });
    await s.add('check-1', about === 'journey' ? { workspace: 'reviewer' } : { step: '1', lane: 'checker' }, about === 'journey' ? 'coordinator' : 'housec');
    const at = a.head();
    // For the case and the journey it is a file of another step.
    const file = about === 'step' ? 'src/p1/a.js' : 'src/p2/a.js';
    let done = false;
    s.hooks['git -C'] = (args) => {
      if (done || !args.includes('rev-parse')) return;
      done = true;
      const commit = s.commit(s.cwd, { [file]: 'newer\n' });
      const lists = s.lists();
      const known = lists.files.find((f) => f.path === file);
      if (known) Object.assign(known, { commits: [...known.commits, commit], check: null }); else lists.files.push(row(file, lists.repos[0], commit, 's1'));
      writeLists(s.appHome, s.id, lists);
    };
    const post = about === 'journey'
      ? s.post('check-1', `VERIFIED ${at} whole quest`, { ...proofAt(at), cases: [{ id: 'journey', result: 'pass' }] })
      : s.post('check-1', `VERIFIED ${at} step 1`, { ...proofAt(at), ...(about === 'case' ? { cases: [{ id: 's1.1', result: 'pass' }] } : {}) });
    await assert.rejects(post, /older code/, about);
    assert.equal(done, true);
  }
});

/** A quest whose first step has files in two repositories, both built and on the lists. */
async function inTwoRepos({ owns = (other) => `src/p1/, ${other}/src/` } = {}) {
  const s = setup();
  const other = path.join(s.tmp, 'api');
  fs.mkdirSync(other);
  execFileSync('git', ['-C', other, 'init', '-q', '-b', 'main']);
  s.commit(other, { 'readme.md': '1\n' });
  s.write({ steps: [{ id: 1, owns: owns(other) }, { id: 2, owns: `${other}/docs/` }, { id: 3 }], quests: TWO });
  await s.approve();
  for (const q of s.lists().quests) await s.add(q.coordinator);
  const a = standIns(s);
  await a.lane('housec', { task: '1', lane: 'builder' });
  s.commit(other, { 'src/b.js': 'b\n' });
  await s.side('change', { files: ['src/b.js'], repo: other, step: '1' }, 'housec');
  const head = () => execFileSync('git', ['-C', other, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const checked = () => s.lists().files.map((f) => [f.path, f.check?.commit ?? null]);
  const proofs = (...commits) => ({ proofs: commits.map((commit) => ({ ...PROVEN.proofs[0], commit })), touches: ['none'] });
  return { s, a, other, head, checked, proofs };
}

test('a test result names a commit in each repository its files are in, and each file counts as checked at its own', async () => {
  const { s, a, other, head, checked, proofs } = await inTwoRepos();
  await s.add('check-1', { step: '1', lane: 'checker' }, 'housec');
  await assert.rejects(s.post('check-1', `VERIFIED ${a.head()} step 1`, proofs(a.head())), (e) => /step 1 also changed files in /.test(e.message) && e.message.includes(other));
  assert.deepEqual([checked().map(([, at]) => at), s.lists().tasks[0].lanes.checker.state], [[null, null], 'running'], 'nothing is half saved');
  await s.post('check-1', `VERIFIED ${a.head()}, ${head()} step 1`, proofs(undefined));
  assert.deepEqual(checked(), [['src/p1/a.js', a.head()], ['src/b.js', head()]]);
  assert.equal(s.lists().tasks[0].lanes.checker.state, 'done');
});

test('a result for older code in one of the repositories is refused', async () => {
  const { s, a, other, head, checked, proofs } = await inTwoRepos();
  const old = head();
  s.commit(other, { 'src/b.js': 'newer\n' });
  await s.side('change', { files: ['src/b.js'], repo: other, step: '1' }, 'housec');
  await s.add('check-1', { step: '1', lane: 'checker' }, 'housec');
  await assert.rejects(s.post('check-1', `VERIFIED ${a.head()}, ${old} step 1`, proofs(undefined)), /older code: src\/b\.js changed/);
  assert.deepEqual(checked().map(([, at]) => at), [null, null]);
});

test('a case, the journey and a file outside the step\'s own repository are tested where their files are', async () => {
  const { s, a, other, head, checked, proofs } = await inTwoRepos({ owns: () => 'src/p1/' });
  await s.add('check-1', { step: '1', lane: 'checker' }, 'housec');
  const say = `VERIFIED ${a.head()} step 1`;
  const cases = [{ id: s.lists().cases.find((c) => c.quest === 's1').id, result: 'pass' }];
  await assert.rejects(s.post('check-1', say, { ...proofs(a.head()), cases }), (e) => e.message.includes(other));
  await s.post('check-1', say.replace(' step', `, ${head()} step`), { ...proofs(undefined), cases });
  assert.deepEqual(checked().map(([, at]) => at), [a.head(), head()]);
  assert.equal(s.lists().cases.find((c) => c.id === cases[0].id).result, 'pass');
  await s.add('check-2', { workspace: 'reviewer' });
  const journey = { cases: [{ id: 'journey', result: 'pass' }] };
  await assert.rejects(s.post('check-2', `VERIFIED ${a.head()} whole quest`, { ...proofs(a.head()), ...journey }), (e) => e.message.includes(other));
  await s.post('check-2', `VERIFIED ${a.head()}, ${head()} whole quest`, { ...proofs(undefined), ...journey });
  assert.equal(s.lists().cases.find((c) => c.id === 'journey').result, 'pass');
});

test('git that does not answer: a result for the lists is refused for now, not kept half', async () => {
  const { s, a, proofs } = await inTwoRepos();
  await s.add('check-1', { step: '1', lane: 'checker' }, 'housec');
  const at = a.head();
  s.hooks['git -C'] = (args) => { if (args.includes('--show-prefix')) return { code: 124, stdout: '', stderr: '' }; };
  await assert.rejects(s.post('check-1', `VERIFIED ${at} step 1`, proofs(undefined)), /Not posted: git did not answer, so nobody knows which code/);
  delete s.hooks['git -C'];
  assert.equal(s.lists().tasks[0].lanes.checker.state, 'running');
});

test('what the panel shows is in words for a person; what an agent should do is a field of its own', async () => {
  const s = await running();
  const agentWords = /JSON|EEXIST|ENO|Start nobody|withoutRecord|force: true|--seen|swarm_/;
  const lists = path.join(s.appHome, 'data', 'herdr-swarm', s.id, 'side-quests.json');
  const good = fs.readFileSync(lists, 'utf8');
  for (const [text, words] of [['{"half', /cannot be read/], ['{}', /are damaged/]]) {
    fs.writeFileSync(lists, text);
    const r = await s.cli(['pause', s.id, 'Trust'], inShell);
    assert.deepEqual([r.ok, words.test(r.error), agentWords.test(r.error), /^Start nobody and put the file back from a copy\./.test(r.todo)], [false, true, false, true], r.error);
  }
  await assert.rejects(s.side('next', {}, 'housec'), (e) => /damaged/.test(e.message) && /Start nobody/.test(e.todo));
  fs.writeFileSync(lists, good);
  await s.add('build-1', { step: '1', lane: 'builder' }, 'housec');
  fs.writeFileSync(path.join(s.members()['build-1'].worktreePath, 'x.js'), 'x');
  const closing = () => s.cli(['call', 'swarm_kill', JSON.stringify({ swarm_id: s.id, name: 'all' })], { HC_TERMINAL_ID: 't1' });
  const dirty = await closing();
  assert.deepEqual([/uncommitted changes/.test(dirty.error), agentWords.test(dirty.error), /force: true/.test(dirty.todo)], [true, false, true]);
  s.commit(s.members()['build-1'].worktreePath, { 'x.js': 'x' });
  const ahead = await closing();
  assert.deepEqual([/1 unmerged commit /.test(ahead.error), agentWords.test(ahead.error), /force: true/.test(ahead.todo)], [true, false, true]);
});

for (const [what, plan] of [['', {}], [', also when a step changed files outside its own', { owns: () => 'src/p1/' }]]) test(`a quest over two repositories runs to its report, which names the final commit of each${what}`, async () => {
  const { s, a, head, checked } = await inTwoRepos(plan);
  // Everybody who tests step 1, step 2 or the whole names both commits; step 3 lies in one.
  const post = s.post;
  s.post = (from, text, args = {}) => {
    const both = /^VERIFIED \w+ (step [12]|whole quest)/.test(text);
    return post(from, both ? text.replace(/^VERIFIED \w+/, (m) => `${m}, ${head()}`) : text, both ? { ...args, proofs: args.proofs.map(({ commit, ...p }) => p) } : args);
  };
  const rest = await a.all();
  assert.equal(rest.coordinator.do, 'final', a.log.slice(-12).join('\n'));
  assert.deepEqual([checked().length, checked().filter(([, at]) => !at).length], [4, 0], 'every file, in both repositories, is checked');
  const text = await a.report();
  assert.match(text, /^## Needs you\n- Nothing\./, text);
  assert.ok(text.includes(head().slice(0, 7)) && text.includes(a.head().slice(0, 7)), text);
});

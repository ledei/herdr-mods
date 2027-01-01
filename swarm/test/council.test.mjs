// The Council round: the researchers discuss their findings with each other before a plan can be proposed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../bin/herdr-swarm.mjs';
import * as gate from '../lib/gate.mjs';
import { readMembers, readPlan, readPosts, updatePlan } from '../lib/store.mjs';

const { checkPlanFile, namesFinding } = gate;

const STEPS = '# Plan\n\n### Step 1: core\n- owner: core-dev\n- owns: src/core/\n- done: tests pass\n\n## Done when\n- `npm test` ends with 0 failures\n\n## Agents\n- size: medium\n- core-dev (builder): claude opus high, because it is the riskiest part\n- check (verifier): claude opus high, because it has to find what others missed\n\n## Proof\n- Level: Quick\n- Touches: none\n\n## Eval\n1. It works.\n';
const GOOD = `${STEPS}\n## What the Council settled\n- Agreed: one queue is enough (@map, @risk)\n- Disputed: none\n`;

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-council-'));
  const appHome = path.join(tmp, 'app');
  const sent = [];
  const live = new Map([['t1', { address: 't1', state: 'live', status: 'idle', labels: {} }]]);
  let n = 10;
  const exec = async (file, args) => {
    if (file === 'which') return { code: 0, stdout: `/bin/${args[0]}\n`, stderr: '' };
    if (file === 'memory_pressure') return { code: 0, stdout: 'System-wide memory free percentage: 65%\n', stderr: '' };
    if (file === 'hc') {
      if (args[0] === 'run') {
        const a = `t${++n}`;
        live.set(a, { address: a, state: 'live', status: 'idle', labels: {} });
        return { code: 0, stdout: JSON.stringify({ address: a }), stderr: '' };
      }
      if (args[0] === 'send') sent.push({ to: args[1], text: args[2] });
      if (args[0] === 'get') { const t = live.get(args[1]); return t ? { code: 0, stdout: JSON.stringify(t), stderr: '' } : { code: 1, stdout: '', stderr: '' }; }
      if (args[0] === 'ls') return { code: 0, stdout: JSON.stringify({ terminals: [...live.values()] }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const make = (terminal) => createServer({ appHome, exec, platform: 'darwin', watchdogMs: 0, earlyPassMs: [], env: { ...process.env, HC_TERMINAL_ID: terminal } });
  const srv = make('t1');
  const planFile = path.join(tmp, 'my-plan.md');
  fs.writeFileSync(planFile, GOOD);
  let id;
  const call = (tool, args = {}) => srv.callTool(tool, { swarm_id: id, ...args });
  const start = async (names, plan = {}) => {
    ({ swarmId: id } = await srv.callTool('swarm_plan', { title: 'Q', cwd: tmp, coordinator_terminal: 't1', plan_file: planFile, ...plan }));
    for (const name of names) await add(name);
    return id;
  };
  const add = (name) => call('swarm_add', { name, provider: 'claude', workspace: 'reviewer', role: 'researcher', brief: 'read', task: 'read' });
  const post = (from, to, text, kind = 'message', extra = {}) => call('swarm_post', { from, to: [].concat(to), text, kind, ...extra });
  const say = (from, to, kind) => post(from, to, `${from} says the ${from} finding holds${kind === 'done' ? '\nDisputed: none' : ''}`, kind);
  const report = async (...names) => { for (const name of names) await say(name, 'coordinator', 'done'); };
  const posts = () => readPosts(appHome, id);
  /** `from` takes up what `to` found: names the post, quotes it, and adds its own point. */
  const argue = (from, to) => {
    const found = posts().findLast((p) => p.from === to && p.text.includes(`the ${to} finding holds`));
    return post(from, to, `#${found.seq} "the ${to} finding holds" only for new quests, because old ones have no stage field at all.`);
  };
  return { tmp, appHome, sent, live, srv, make, planFile, call, start, add, say, post, argue, report, posts, plan: () => readPlan(appHome, id), member: (n) => readMembers(appHome, id).members[n], edit: (f) => updatePlan(appHome, id, f) };
}

/** The coordinator sends `text` as v2 of the plan, and `names` answer from their own terminals. */
const change = async (s, text, ...names) => {
  const change_file = path.join(s.tmp, 'draft.md');
  fs.writeFileSync(change_file, text);
  const { swarmId, version } = await s.call('swarm_plan', { title: 'Q', change: 'as they agreed', change_file, on: 1 });
  for (const from of names) await s.make(s.member(from).terminal).callTool('swarm_post', { swarm_id: swarmId, from, text: `v${version} fine, I read it all` });
};
const discuss = async (s, a, b) => { await s.argue(a, b); await s.argue(b, a); await s.report(a, b); };

test('separate reports to the coordinator are not enough: propose asks for a Council round', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  const r = await s.call('swarm_propose');
  assert.equal(r.ok, false);
  assert.match(r.failures.join('\n'), /swarm_council/);
  assert.equal(s.plan().stage, 'archive');
});

test('swarm_council seats and wakes every researcher with the findings, before any plan is proposed', async () => {
  const s = setup();
  await s.start(['map', 'risk'], { plan_file: '' });
  await s.report('map', 'risk');
  const seqs = s.posts().filter((p) => p.kind === 'done').map((p) => p.seq);
  s.sent.length = 0;
  const r = await s.call('swarm_council', { topic: 'one queue or two' });
  assert.equal(r.stage, 'council');
  assert.deepEqual(r.members, ['map', 'risk']);
  assert.equal(s.plan().stage, 'council');
  assert.equal(s.plan().council.state, 'drafting', 'nothing to approve yet');
  assert.deepEqual(s.sent.map((x) => x.to).sort(), ['t11', 't12'], 'both researchers wake');
  for (const seq of seqs) assert.match(s.sent[0].text, new RegExp(`\\b${seq}\\b`));
  assert.match(s.sent[0].text, /one queue or two/);
  await assert.rejects(s.call('swarm_add', { name: 'w', provider: 'claude', workspace: 'worktree', brief: 'b' }), /not approved/);
});

test('propose waits until each one has spoken to a teammate and signed off', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await assert.rejects(s.report('map'), /teammate/, 'signing off without talking is refused while the agent is awake');
  const quiet = await s.call('swarm_propose');
  assert.match(quiet.failures.join('\n'), /@map.*@risk.*teammate/s);
  await s.argue('map', 'risk');
  await s.argue('risk', 'map');
  await s.report('map');
  const open = (await s.call('swarm_propose')).failures.join('\n');
  assert.match(open, /@risk/);
  assert.doesNotMatch(open, /@map/);
  assert.equal(s.plan().council.state, 'drafting');
  await s.report('risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
  assert.equal(s.plan().council.state, 'awaiting_approval');
});

test('the coordinator can file the plan while the Council meets; nobody is sent away', async () => {
  const s = setup();
  await s.start(['map', 'risk'], { plan_file: '' });
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await s.call('swarm_plan', { title: 'Q', plan_file: s.planFile });
  assert.equal(s.plan().stage, 'council');
  await discuss(s, 'map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('a small edit to a proposed plan needs no second round; a new researcher does', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.call('swarm_propose');
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, GOOD);
  await s.call('swarm_plan', { title: 'Q', plan_file: other });
  assert.equal(s.plan().council.state, 'drafting');
  assert.equal((await s.call('swarm_propose')).ok, true);
  await s.add('ux');
  assert.equal(s.plan().stage, 'archive');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /swarm_council/);
  await s.report('ux');
  assert.deepEqual((await s.call('swarm_council')).members, ['map', 'risk', 'ux']);
});

test('the Council waits for every report, and a dead researcher can be left out by name', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'dead']);
  await s.report('map', 'risk');
  await assert.rejects(s.call('swarm_council'), /@dead/);
  await assert.rejects(s.call('swarm_council', { without: ['nobody'] }), /nobody/);
  assert.deepEqual((await s.call('swarm_council', { without: ['dead'] })).members, ['map', 'risk']);
  await discuss(s, 'map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('calling again during a round reports who is missing and wakes nobody; without drops one mid round', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await s.argue('map', 'risk');
  await s.report('map');
  s.sent.length = 0;
  const count = s.posts().length;
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['risk']);
  assert.equal(s.sent.length, 0);
  assert.equal(s.posts().length, count);
  await s.call('swarm_council', { without: ['risk'] });
  assert.equal((await s.call('swarm_propose')).ok, true, 'one researcher left has nobody to talk to');
});

test('the round is bounded: ten posts to teammates each, then only the sign-off', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  for (let i = 0; i < 10; i++) await s.argue('map', 'risk');
  await assert.rejects(s.argue('map', 'risk'), /kind="done"/);
  await assert.rejects(s.say('map', 'all'), /kind="done"/);
  await s.report('map');
  await s.argue('risk', 'map');
});

test('only the coordinator opens the Council, and only before approval', async () => {
  const s = setup();
  const id = await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await assert.rejects(s.make('t11').callTool('swarm_council', { swarm_id: id }), /coordinator/);
  const off = setup();
  await off.start([], { approval: false });
  await assert.rejects(off.call('swarm_council'), /approv/);
});

test('one researcher: no round is asked for', async () => {
  const s = setup();
  await s.start(['map']);
  await s.report('map');
  assert.equal((await s.call('swarm_council')).needed, false);
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('a name used again after a kill has to join the discussion itself', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.call('swarm_kill', { name: 'risk' });
  await s.add('risk');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /swarm_council/);
});

test('dropping one mid round keeps what the others already said to it; a new topic opens another round', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'ux']);
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council');
  await s.argue('map', 'ux');
  await s.argue('risk', 'map');
  await s.report('map', 'risk');
  assert.deepEqual((await s.call('swarm_council', { without: ['ux'] })).waitingFor, []);
  assert.equal((await s.call('swarm_propose')).ok, true);
  const again = await s.call('swarm_council', { topic: 'the person wants it offline too' });
  assert.deepEqual(again.waitingFor, ['map', 'risk']);
  assert.equal(s.plan().council.state, 'drafting', 'the old proposal cannot be approved while they talk');
  assert.equal((await s.call('swarm_propose')).ok, false);
});

test('a researcher that joins after a finished round and dies can be left out; spawned again, it takes part', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.add('ux');
  await s.call('swarm_council', { without: ['ux'] });
  assert.equal((await s.call('swarm_propose')).ok, true);
  await s.call('swarm_kill', { name: 'ux' });
  await s.add('ux');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /swarm_council/);
});

test('a late post after the proposal undoes nothing, and a new topic still wakes everyone', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
  await s.say('map', 'risk');
  await change(s, `${GOOD}\nA small edit.\n`, 'map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true, 'the finished round stays finished');
  await s.say('risk', 'map');
  s.sent.length = 0;
  const r = await s.call('swarm_council', { topic: 'the person wants it offline too' });
  assert.deepEqual(r.waitingFor, ['map', 'risk']);
  assert.deepEqual(s.sent.map((x) => x.to), ['t11', 't12']);
  assert.match(s.sent[0].text, /offline too/);
  assert.equal(s.plan().council.state, 'drafting');
  await assert.rejects(s.srv.approve(r.swarmId), /not awaiting approval/);
});

test('a topic given while they still talk is not dropped in silence', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  const r = await s.call('swarm_council', { topic: 'offline too' });
  assert.match(r.next, /topic was not sent/i);
  assert.deepEqual(r.waitingFor, ['map', 'risk']);
});

test('a sign-off always reaches the coordinator, also when it is sent to a teammate only', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await s.argue('map', 'risk');
  s.sent.length = 0;
  await s.say('map', 'risk', 'done');
  assert.deepEqual(s.sent.map((x) => x.to).sort(), ['t1', 't12']);
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['risk']);
});

test('a researcher left out and then switched to a working provider sits down again; the others keep what they said', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'ux']);
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council', { without: ['ux'] });
  await discuss(s, 'map', 'risk');
  s.live.get('t13').labels['herdr-chat.chat'] = 'c-ux';
  assert.equal((await s.call('swarm_switch', { name: 'ux', provider: 'agy' })).switched.length, 1);
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /@ux.*swarm_council/);
  s.sent.length = 0;
  const r = await s.call('swarm_council');
  assert.deepEqual(r.members, ['map', 'risk', 'ux']);
  assert.deepEqual(r.waitingFor, ['ux'], 'map and risk do not start over');
  assert.deepEqual(s.sent.map((x) => x.to), ['t13'], 'only the one that is back wakes');
  await s.argue('ux', 'map');
  await s.report('ux');
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('one dropped in the middle of a round and switched is waited for again', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'ux']);
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.call('swarm_council', { without: ['ux'] });
  s.live.get('t13').labels['herdr-chat.chat'] = 'c-ux';
  await s.call('swarm_switch', { name: 'ux', provider: 'agy' });
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['ux']);
});

test('the ten-post cap holds for everyone before approval: before a round, for late joiners, and towards them', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  for (let i = 0; i < 10; i++) await s.say('risk', 'map');
  await assert.rejects(s.say('risk', 'map'), /10 .*posts/, 'before the round');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.add('ux');
  for (let i = 0; i < 10; i++) await s.say('ux', 'map');
  await assert.rejects(s.say('ux', 'map'), /10 .*posts/, 'a late joiner');
  for (let i = 0; i < 9; i++) await s.say('map', 'ux');
  await assert.rejects(s.say('map', 'ux'), /10 .*posts/, 'towards a late joiner');
  await s.report('ux');
  await s.say('coordinator', ['map', 'risk', 'ux']);
});

test('a post on the brief channel does not make anyone a newcomer', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  for (const from of ['map', 'coordinator']) await s.post(from, ['risk'], 'a short brief', 'brief', { channel: 'brief' });
  assert.equal((await s.call('swarm_propose')).ok, true);
  s.edit(() => {});
  const { briefSeq } = s.member('risk');
  assert.equal(s.posts().find((p) => p.seq === briefSeq).kind, 'brief');
});

test('namesFinding: number, quoted words and a point of its own; praise does not count', () => {
  const finding = { seq: 8, from: 'risk', to: ['coordinator'], text: 'HIGH: `kill` writes back a stale plan.json, so an approval is lost.' };
  const post = (text, to = ['risk']) => namesFinding({ seq: 12, from: 'map', to, text }, [finding, { ...finding, seq: 9, from: 'map' }, { ...finding, seq: 20 }], ['map', 'risk']);
  const own = 'also hits switch, at line 1804, so fix both in one place.';
  assert.equal(post(`#8 "writes back a stale plan.json" ${own}`), true);
  assert.equal(post(`#8 \u201cKill writes back\u201d: which of the two processes reads first here, and did you run it?`), true);
  for (const [why, text, to] of [
    ['praise', 'Looks good to me!'],
    ['praise with a number', 'I read #8 and it all looks good to me, I agree with every single word of it.'],
    ['praise with a quote', '@risk #8 "writes back a stale plan.json" looks good to me'],
    ['words that are not in the finding', `#8 "the plan is fine" ${own}`],
    ['a quote with no number', `"writes back a stale plan.json" ${own}`],
    ['its own finding', `#9 "writes back a stale plan.json" ${own}`],
    ['a number that does not exist', `#77 "writes back a stale plan.json" ${own}`],
    ['not sent to the one who found it', `#8 "writes back a stale plan.json" ${own}`, ['coordinator']],
  ]) assert.equal(post(text, to), false, why);
});

test('"looks good" does not count as discussing; the agent is told at once, also after its ten posts', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  assert.match(s.sent.at(-1).text, /#<number> "<words/, 'the opening says how');
  const r = await s.post('map', 'risk', 'Looks good to me, I agree.');
  assert.match(r.note, /does not count/);
  for (let i = 0; i < 9; i++) await s.post('map', 'risk', 'Still looks good.');
  await assert.rejects(s.report('map'), /quote/);
  await assert.rejects(s.post('map', 'risk', 'Looks good again.'), /quote/);
  assert.equal((await s.argue('map', 'risk')).note, undefined, 'the one that counts gets through');
  await s.report('map');
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['risk']);
});

test('after a Council the plan has to say what was settled, with both sides and a choice for every dispute', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  await s.argue('map', 'risk');
  await s.argue('risk', 'map');
  await s.report('map');
  await s.post('risk', 'coordinator', 'Agreed on the queue.\nDisputed: whether a lock is needed, with @map', 'done');
  await assert.rejects(s.post('risk', 'coordinator', 'Answered @map on the queue.', 'done'), /Disputed: none/); // says nothing about the dispute, so it stands
  const propose = async (section) => { fs.writeFileSync(s.planFile, `${STEPS}\n${section}`); return s.call('swarm_propose'); };
  assert.match((await propose('')).failures.join('\n'), /What the Council settled/);
  assert.match((await propose('## What the Council settled\n- Agreed: one queue\n')).failures.join('\n'), /Disputed/);
  assert.match((await propose('## What the Council settled\n- Disputed: none\n')).failures.join('\n'), /@risk/);
  assert.match((await propose('## What the Council settled\n- Disputed: a lock. @risk: yes. Settled as yes, because it lost posts.\n')).failures.join('\n'), /both sides/);
  assert.match((await propose('## What the Council settled\n- Disputed: a lock. @risk: yes. @map: no.\n')).failures.join('\n'), /Settled as/);
  const r = await propose('## What the Council settled\n- Agreed: one queue\n- **Disputed:** a lock.\n  - @risk: yes, 11 posts were lost\n  - @map: no, re-reading is enough\n  - Settled as yes, because the loss was reproduced\n');
  assert.deepEqual(r.failures, undefined);
  assert.equal(r.ok, true);
});

test('after a finished Council the section is asked for also when one researcher has been stopped or left out since', async () => {
  for (const drop of [(s) => s.call('swarm_kill', { name: 'risk' }), (s) => s.call('swarm_council', { without: ['risk'] })]) {
    const s = setup();
    await s.start(['map', 'risk']);
    await s.report('map', 'risk');
    await s.call('swarm_council');
    await discuss(s, 'map', 'risk');
    await drop(s);
    fs.writeFileSync(s.planFile, STEPS);
    assert.match((await s.call('swarm_propose')).failures?.join('\n') ?? 'accepted', /What the Council settled/);
    fs.writeFileSync(s.planFile, GOOD);
    assert.equal((await s.call('swarm_propose')).ok, true);
  }
});

test('checkPlanFile asks for the Council section only when told there was a Council', () => {
  assert.equal(checkPlanFile(STEPS).ok, true);
  assert.equal(checkPlanFile(STEPS, { council: {} }).ok, false);
  assert.equal(checkPlanFile(GOOD, { council: {} }).ok, true);
  const fenced = `${STEPS}\n\`\`\`md\n## What the Council settled\n- Disputed: none\n\`\`\`\n`;
  assert.equal(checkPlanFile(fenced, { council: {} }).ok, false, 'an example in a code block is no section');
});

test('a round opened before these rules is finished by the old ones', async () => {
  const s = setup();
  await s.start(['map', 'risk']);
  await s.report('map', 'risk');
  await s.call('swarm_council');
  s.edit((p) => { delete p.council.round.cites; });
  fs.writeFileSync(s.planFile, STEPS);
  await s.say('map', 'risk');
  await s.say('risk', 'map');
  await s.report('map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
  assert.equal((await s.srv.approve(s.plan().id)).stage, 'forge');
});

// ---- Fix round 1 ----

const switchTo = async (s, name, terminal) => {
  s.live.get(terminal).labels['herdr-chat.chat'] = `c-${name}`;
  assert.equal((await s.call('swarm_switch', { name, provider: 'agy' })).switched.length, 1);
};
const talked = async (names = ['map', 'risk']) => {
  const s = setup();
  await s.start(names);
  await s.report(...names);
  await s.call('swarm_council');
  await s.argue('map', 'risk');
  await s.argue('risk', 'map');
  return s;
};

test('disputesIn: only a line that starts with Disputed: counts, and only a bare "none" means none', () => {
  for (const text of ['all agreed', 'AGREED: x. Disputed: y', 'Still disputed: y', '## Disputed\n- y', 'Disputed:', 'Disputed: \n', '**Disputed:**', 'Disputed:\n\nAgreed: x']) assert.equal(gate.disputesIn(text), null, text);
  for (const none of ['none', 'None.', 'n/a', 'N/A', '(none)', '-', '\u2013', '`none`', '"none"', 'nothing', 'no']) {
    for (const line of [`Disputed: ${none}`, `ok\n- Disputed: ${none}`, `* **Disputed:** ${none}`, `**Disputed: ${none}**`, `1. Disputed: ${none}`, `> __Disputed__: ${none}`]) assert.deepEqual(gate.disputesIn(line), [], line);
  }
  for (const real of ['none, except @risk on the lock', 'none (but the lock is open)', 'nothing with @map, a lot with @risk', 'no lock', '?', 'n/a for me; @risk wants a lock']) assert.deepEqual(gate.disputesIn(`Agreed.\n- **Disputed:** ${real}`), [real], real);
  assert.deepEqual(gate.disputesIn('Disputed: none\nDisputed: a lock'), ['a lock'], 'any real one counts, whatever the order');
  assert.deepEqual(gate.disputesIn('Disputed: a lock\nDisputed: none'), ['a lock']);
  assert.deepEqual(gate.disputesIn('Disputed:\n- a lock, with @map'), ['a lock, with @map'], 'written under it as a list');
});

test('namesFinding stays fast on a post with very many references: it runs while the quest is locked', () => {
  const posts = Array.from({ length: 200 }, (_, i) => ({ seq: i + 1, from: i % 2 ? 'risk' : 'map', to: ['coordinator'], text: `finding ${i} ${'some words about the queue '.repeat(40)}` }));
  const counts = (text) => namesFinding({ seq: 500, from: 'map', to: ['risk'], text }, posts, ['map', 'risk']);
  for (const [name, one] of Object.entries({ 'one post': () => '#2 "not in there at all" ', 'every post': (i) => `#${(i % 200) + 1} "not in there at all" ` })) {
    const refs = (n) => Array.from({ length: n }, (_, i) => one(i)).join('');
    // Ten times the text may take about ten times the work, never a hundred. Processor time, and the best of up to five
    // runs, because the Mac may be busy.
    const cost = (text) => { const c0 = process.cpuUsage(); assert.equal(counts(text), false); const c = process.cpuUsage(c0); return (c.user + c.system) / 1000; };
    let [few, many] = [Infinity, Infinity];
    for (let run = 0; run < 5 && !(many < 40 * Math.max(few, 1)); run++) [few, many] = [Math.min(few, cost(refs(100))), Math.min(many, cost(refs(1000)))];
    assert.ok(many < 40 * Math.max(few, 1), `${name}: ${few.toFixed(1)} ms for 100 references, ${many.toFixed(1)} ms for 1,000`);
    assert.equal(counts(`${refs(1000)} #2 "words about the queue" but only when two processes write at once`), true);
  }
});

test('disputesIn stays fast on long odd text: it runs while the quest is locked', () => {
  const n = 30_000;
  for (const [name, text] of Object.entries({
    'empty lines': '\n'.repeat(n), stars: '*'.repeat(n), underscores: `${'_'.repeat(n)}x`, digits: '1'.repeat(n), 'spaces after it': `Disputed: a${' '.repeat(n)}b`,
    'stars after it': `Disputed: ${'*'.repeat(n)}b`, 'list signs': '- '.repeat(n), 'numbered lines': '1. *\n'.repeat(n), 'many Disputed lines': 'Disputed:\n'.repeat(n),
  })) {
    const t0 = performance.now();
    gate.disputesIn(text);
    assert.ok(performance.now() - t0 < 250, `${name}: ${Math.round(performance.now() - t0)} ms`);
  }
});

test('a sign-off without a Disputed line is refused with the exact form, and nothing is saved', async () => {
  const s = await talked();
  const count = s.posts().length;
  for (const text of ['Agreed on the queue.', 'AGREED: queue. Disputed: the lock', 'Still disputed: the lock', '## Disputed\n- the lock']) {
    await assert.rejects(s.post('map', 'coordinator', text, 'done'), /line of its own.*"Disputed: none".*"Disputed: </s, text);
  }
  assert.equal(s.posts().length, count);
  await s.post('map', 'coordinator', 'Agreed.\n- **Disputed:** (none)', 'done');
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['risk']);
});

test('"none, except ..." is a dispute, and its author is told at once how to say there is none', async () => {
  const s = await talked();
  const r = await s.post('map', 'coordinator', 'Disputed: none, except @risk on the lock', 'done');
  assert.match(r.note, /disputed.*"Disputed: none"/i);
  await s.report('risk');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /@map.*none, except @risk on the lock/s);
  assert.match((await s.post('map', 'coordinator', 'Disputed: none\nThe lock is still wrong though.', 'done')).note, /saved as: no disputes.*sign off again/i, 'it sees what was saved, whatever else it wrote');
  assert.equal((await s.call('swarm_propose')).ok, true, 'withdrawn by its author');
});

const SETTLED = `${STEPS}\n## What the Council settled\n- Disputed: a lock. @risk: yes. @map: no. Settled as yes, because posts were lost.\n`;

test('an open dispute survives a new topic round until its author withdraws it', async () => {
  const s = await talked();
  await s.report('map');
  await s.post('risk', 'coordinator', 'Disputed: a lock is needed, with @map', 'done');
  s.sent.length = 0;
  await s.call('swarm_council', { topic: 'offline too' });
  assert.match(s.sent[0].text, /@risk.*a lock is needed, with @map/s, 'the opening shows what is still open');
  await discuss(s, 'map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true, 'risk withdrew it');
  await s.post('risk', 'coordinator', 'Disputed: a lock is needed, with @map', 'done');
  await s.call('swarm_council', { topic: 'one more', without: ['risk'] });
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /@risk.*a lock is needed/s, 'leaving it out does not settle it');
  await change(s, SETTLED, 'map', 'risk');
  assert.equal((await s.call('swarm_propose')).ok, true, 'the plan settles it');
});

test('an open dispute survives without in a round of two, before and after a new round', async () => {
  const s = await talked();
  await s.post('risk', 'coordinator', 'Disputed: a lock is needed, with @map', 'done');
  await s.call('swarm_council', { without: ['risk'] });
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /@risk.*a lock is needed/s);
  await s.add('ux');
  await s.report('ux');
  await s.call('swarm_council');
  await discuss(s, 'map', 'ux');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /@risk.*a lock is needed/s, 'a round without risk does not hide it');
  fs.writeFileSync(s.planFile, SETTLED);
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('in the plan, "- Disputed: none" followed by other text is still none; "none, except ..." is not', () => {
  const plan = (text) => checkPlanFile(`${STEPS}\n## What the Council settled\n${text}`, { council: {} });
  assert.equal(plan('- Agreed: x\n- Disputed: none\n\nThe rest was easy.\n\n## Risks\n- y').ok, true);
  assert.equal(plan('- Disputed: n/a\n').ok, true);
  assert.match(plan('- Disputed: none, except the lock\n').failures.join('\n'), /both sides/);
});

test('one dropped in the middle of a round and switched is woken alone; the others keep what they said', async () => {
  const s = await talked(['map', 'risk', 'ux']);
  await s.report('map', 'risk');
  await s.call('swarm_council', { without: ['ux'] });
  await switchTo(s, 'ux', 't13');
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /@ux is back.*swarm_council/);
  s.sent.length = 0;
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['ux']);
  assert.deepEqual(s.sent.map((x) => x.to), ['t13']);
  s.sent.length = 0;
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['ux']);
  assert.deepEqual(s.sent, [], 'woken once, not every time');
  await s.argue('ux', 'map');
  await s.report('ux');
  assert.equal((await s.call('swarm_propose')).ok, true, 'map and risk did not sign again');
});

test('the same in a round of two: only the one that is back wakes, and the other keeps its sign-off', async () => {
  const s = await talked();
  await s.report('map');
  await s.call('swarm_council', { without: ['risk'] });
  await switchTo(s, 'risk', 't12');
  s.sent.length = 0;
  assert.deepEqual((await s.call('swarm_council')).waitingFor, ['risk']);
  assert.deepEqual(s.sent.map((x) => x.to), ['t12']);
  await s.report('risk');
  assert.equal((await s.call('swarm_propose')).ok, true);
});

test('one that had finished before it was dropped is not woken again; one that signed off alone is', async () => {
  const s = await talked();
  await s.report('map', 'risk');
  await s.call('swarm_council', { without: ['risk'] });
  await switchTo(s, 'risk', 't12');
  s.sent.length = 0;
  assert.deepEqual((await s.call('swarm_council')).waitingFor, []);
  assert.deepEqual(s.sent, []);
  assert.equal((await s.call('swarm_propose')).ok, true);

  const t = setup();
  await t.start(['map', 'risk']);
  await t.report('map', 'risk');
  await t.call('swarm_council');
  await t.call('swarm_council', { without: ['risk'] });
  await t.report('map'); // nobody to talk to, so it may
  await switchTo(t, 'risk', 't12');
  t.sent.length = 0;
  assert.deepEqual((await t.call('swarm_council')).waitingFor.sort(), ['map', 'risk']);
  assert.deepEqual(t.sent.map((x) => x.to).sort(), ['t11', 't12'], 'map believes it is finished, so it has to be told');
});

test('only the coordinator proposes or changes plan_file; a member cannot take its seat either', async () => {
  const s = await talked();
  const id = s.plan().id;
  await s.report('map', 'risk');
  const other = path.join(s.tmp, 'other.md');
  fs.writeFileSync(other, GOOD);
  const map = s.make('t11');
  await assert.rejects(map.callTool('swarm_propose', { swarm_id: id }), /coordinator only/);
  await assert.rejects(map.callTool('swarm_plan', { swarm_id: id, title: 'Q', plan_file: other }), /coordinator only/);
  await assert.rejects(map.callTool('swarm_plan', { swarm_id: id, title: 'Q', coordinator_terminal: 't11' }), /coordinator only/);
  assert.equal(s.plan().council.state, 'drafting');
  assert.equal(s.plan().planFile, s.planFile);
  await map.callTool('swarm_plan', { swarm_id: id, title: 'Q', tasks: { map: 'read' } });
  assert.equal(s.plan().tasks.map, 'read', 'the rest of the plan is still open to it');
  s.edit(() => {});
  const nobody = setup(); // a quest that never recorded a coordinator terminal
  await nobody.start(['map'], { coordinator_terminal: '' });
  await assert.rejects(nobody.make('t11').callTool('swarm_propose', { swarm_id: nobody.plan().id }), /coordinator only/);
});

test('a new session that replaced the coordinator is told how to take the seat, proposes, and is the one the approval wakes', async () => {
  const s = await talked();
  const id = s.plan().id;
  await s.report('map', 'risk');
  s.live.delete('t1');
  s.live.set('t50', { address: 't50', state: 'live', status: 'idle', labels: {} });
  const next = s.make('t50');
  for (const [tool, args] of [['swarm_propose', {}], ['swarm_council', {}], ['swarm_plan', { title: 'Q', plan_file: '/x.md' }]]) {
    await assert.rejects(next.callTool(tool, { swarm_id: id, ...args }), /swarm_plan.*coordinator_terminal: "t50"/s, tool);
  }
  await assert.rejects(next.callTool('swarm_plan', { swarm_id: id, title: 'Q', coordinator_terminal: 't77' }), /coordinator/, 'it can only seat itself');
  await next.callTool('swarm_plan', { swarm_id: id, title: 'Q', coordinator_terminal: 't50', plan_file: s.planFile });
  assert.equal((await next.callTool('swarm_propose', { swarm_id: id })).ok, true);
  s.sent.length = 0;
  await s.srv.approve(id);
  assert.deepEqual(s.sent.map((x) => x.to), ['t50']);
  await assert.rejects(s.srv.callTool('swarm_report', { swarm_id: id, text: 'r' }), /coordinator only/, 'the old one has left the seat');
});

test('after the proposal a topic opens a new round, also while one that came back still owes its sign-off', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'ux']);
  await s.report('map', 'risk', 'ux');
  await s.call('swarm_council');
  await discuss(s, 'map', 'risk');
  await s.call('swarm_council', { without: ['ux'] });
  assert.equal((await s.call('swarm_propose')).ok, true);
  s.live.get('t13').labels['herdr-chat.chat'] = 'c-ux';
  await s.call('swarm_switch', { name: 'ux', provider: 'agy' });
  assert.equal(s.plan().council.state, 'awaiting_approval', 'the switch does not take the proposal back');
  s.sent.length = 0;
  assert.deepEqual((await s.call('swarm_council', { topic: 'offline too' })).waitingFor, ['map', 'risk', 'ux']);
  assert.equal(s.sent.length, 3);
});

test('swarm_read says why a member\'s terminal ended: closed by itself or by somebody', async () => {
  const s = setup();
  await s.start(['map', 'risk', 'ux']);
  s.live.set('t11', { address: 't11', state: 'finished', reason: 'exited' });
  s.live.set('t12', { address: 't12', state: 'finished', reason: 'killed' });
  const { members } = await s.call('swarm_read');
  assert.deepEqual(['map', 'risk', 'ux'].map((n) => members[n].live?.reason), ['exited', 'killed', undefined]);
});

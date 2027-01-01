// Step 11: a start waits for the agent's chat, and the agent, model and effort of anyone in the plan can be switched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { BIN, GROWN, planText, running, setup, standIns, THREE_STEPS, TWO, until } from './fake/side-run.mjs';
import * as agents from '../lib/agents.mjs';
import * as decisions from '../lib/decisions.mjs';
import { changedLines } from '../lib/plan-versions.mjs';
import { postText, quoteText } from '../mod/chat-state.js';
import { appendPost, swarmPaths, updateMembers, updatePlan, updateRun } from '../lib/store.mjs';

// ---- A start waits until the agent's chat is there ----

const SOON = { chatReady: { forMs: 1500, everyMs: 5 } };
const said = (value) => ({ code: 0, stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '' });
/** The terminals without their chat's label, as they are before the chat has put it on. */
const bare = ({ labels: { 'herdr-chat.chat': _, ...labels }, ...t }) => ({ ...t, labels });

/**
 * A quest whose new chats are late. `looks`: how many times hc is asked for a terminal before its label is there. `hc wait`
 * always ends at once with exit 0, as it did in every start that failed. `answer(n)`: instead of hc's own answer to look n.
 */
async function late({ looks = 0, answer = () => null, more = SOON, plan = {} } = {}) {
  const s = await setup(plan).start();
  const terminals = () => fs.readdirSync(s.hcDir).filter((f) => /^t.*\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(s.hcDir, f), 'utf8')));
  s.looked = 0;
  s.waited = 0;
  s.hooks['hc wait'] = () => { s.waited++; return said(''); };
  s.hooks['hc get'] = ([, address]) => {
    const t = terminals().find((x) => x.address === address);
    if (!t || address === 't1') return null;
    s.looked++;
    return answer(s.looked, t) ?? said(s.looked > looks ? t : bare(t));
  };
  s.hooks['hc ls'] = () => said({ terminals: terminals().map((t) => (s.looked > looks ? t : bare(t))) });
  s.lead = s.make('t1', more);
  s.first = (args = {}) => s.lead.callTool('swarm_add', { swarm_id: s.id, name: 'read', role: 'researcher', workspace: 'reviewer', provider: 'claude', model: 'opus', brief: 'read it', task: 't', ...args });
  s.at = (what) => s.calls.findIndex((c) => c.join(' ').includes(what));
  return s;
}

test('start: the wait ends too early and the chat id comes late: it is asked for again until it is there', async () => {
  const s = await late({ looks: 6 });
  const r = await s.first({ effort: 'high' });
  assert.equal(r.chatId, `c-${r.terminal}`);
  assert.equal(s.members().read.chatId, `c-${r.terminal}`);
  assert.equal(s.members().read.effort, 'high');
  assert.match(s.sent('read'), /read it/);
});

test('start: an empty or unreadable answer about the terminal is no answer, so it is asked again', async () => {
  const s = await late({ answer: (n) => [{ code: 1, stdout: '', stderr: 'no answer' }, said(''), said('{"addr')][n - 1] });
  s.hooks['hc ls'] = () => said('');
  const r = await s.first();
  assert.equal(r.chatId, `c-${r.terminal}`);
});

test('start: a chat id that never comes: it says so, its terminal is ended and the name is free again', async () => {
  const s = await late({ looks: Infinity, more: { chatReady: { forMs: 60, everyMs: 5 } } });
  await assert.rejects(s.first(), (e) => {
    assert.match(e.message, /its chat did not answer within/);
    assert.doesNotMatch(e.message, /effort/);
    return true;
  });
  assert.deepEqual(fs.readdirSync(s.hcDir).filter((f) => f.endsWith('.json')), ['t1.json'], 'no terminal is left');
  assert.equal(s.calls.filter((c) => c[1] === 'send').length, 0, 'nobody got a brief');
  assert.equal(s.members().read, undefined);
  s.looked = -Infinity;
  s.hooks['hc get'] = undefined;
  assert.ok((await s.first()).chatId, 'the same name starts');
});

test('start: a chat whose label failed, but that its own registry knows, is used', async () => {
  const s = await late({ looks: Infinity, more: { hostCommandRe: /./, chatReady: { forMs: 60, everyMs: 5 } } });
  const dir = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  s.hooks['hc run'] = () => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'c-own.json'), JSON.stringify({ chatId: 'c-own', terminal: 't500', pid: process.pid, startedAt: 1 })); s.terminal('t500'); return said({ address: 't500' }); };
  assert.equal((await s.first()).chatId, 'c-own');
});

test('start: a terminal that ended is not waited for until the limit', async () => {
  const s = await late({ answer: (n, t) => said({ ...bare(t), state: 'finished', reason: 'exited' }), more: { chatReady: { forMs: 20_000, everyMs: 5 } } });
  const t0 = Date.now();
  await assert.rejects(s.first(), /its terminal ended/);
  assert.ok(Date.now() - t0 < 10_000);
});

test('start: without an effort the brief is not sent before the chat answers', async () => {
  const s = await late({ looks: 2 });
  let answered = false;
  s.hooks['host inspect'] = async (args) => {
    if (!args.includes('--wait')) return null;
    await new Promise((r) => setTimeout(r, 30));
    answered = true;
    return null;
  };
  let early = null;
  s.hooks['hc send'] = () => { early ??= !answered; return null; };
  await s.first();
  assert.equal(early, false);
  assert.ok(s.at('--wait phase=idle') < s.at('send'), 'the look comes first');
});

test('start: a chat that is there but not at rest in time still gets its brief', async () => {
  const s = await late();
  s.hooks['host inspect'] = () => ({ code: 1, stdout: '', stderr: 'timed out' });
  await s.first();
  assert.match(s.sent('read'), /read it/);
});

test('start: without the option all is as it was: one wait, two looks and no refusal', async () => {
  const s = await late({ looks: Infinity, more: {} });
  const r = await s.first();
  assert.equal(r.chatId, null);
  assert.equal(s.waited, 1);
  assert.equal(s.looked, 1);
  assert.equal(s.at('--wait phase=idle'), -1);
});

test('start: a chat that never answers says nothing about its model, and a refused effort does', async () => {
  const s = await setup().approve();
  const lead = s.make('t1', { chatReady: { forMs: 40, everyMs: 5 } });
  const add = (args = {}) => lead.callTool('swarm_add', { swarm_id: s.id, name: 'read', workspace: 'reviewer', brief: 'read it', task: 't', ...args });
  const other = { provider: 'claude', model: 'opus', effort: 'high', reason: 'it did not start' };
  const answers = [[(t) => said(bare(t)), /did not answer within/], [(t) => said({ ...bare(t), state: 'finished' }), /terminal ended/]];
  for (const [answer, why] of answers) {
    s.hooks['hc get'] = ([, a]) => (a === 't1' ? null : answer(JSON.parse(fs.readFileSync(path.join(s.hcDir, `${a}.json`), 'utf8'))));
    await assert.rejects(add(), why);
    assert.match(s.posts().at(-1).text, why, 'the board says it');
    s.hooks['hc get'] = undefined;
    await assert.rejects(add(other), /The approved plan starts @read with claude sonnet low/);
  }
  assert.equal(s.plan().agentFailures, undefined);
  s.hooks['host op'] = () => ({ code: 1, stdout: '', stderr: 'no such effort' });
  await assert.rejects(add(), /no such effort/);
  s.hooks['host op'] = undefined;
  assert.equal((await add(other)).model, 'opus');
});

test('start: in a quest with a recipe, too, a chat that never answers does not mark its model as one that cannot start', async () => {
  const s = await setup().start({ recipe: 'build' });
  const lead = s.make('t1', { chatReady: { forMs: 40, everyMs: 5 } });
  const add = () => lead.callTool('swarm_add', { swarm_id: s.id, ...FIRST });
  s.hooks['hc get'] = ([, a]) => (a === 't1' ? null : said(bare(JSON.parse(fs.readFileSync(path.join(s.hcDir, `${a}.json`), 'utf8')))));
  await assert.rejects(add(), /did not answer within/);
  assert.equal(s.plan().failedStarts, undefined);
  s.hooks['hc get'] = undefined;
  s.hooks['host op'] = () => ({ code: 1, stdout: '', stderr: 'no such effort' });
  await assert.rejects(add(), /no such effort/);
  assert.ok(s.plan().failedStarts['claude opus']);
});

/** For the real commands: an hc that ends every wait at once and shows a chat's label only from the 4th look at its terminal. */
function lateHc(s) {
  const dir = path.join(s.tmp, 'late');
  fs.mkdirSync(dir);
  const real = path.join(import.meta.dirname, 'fake', 'hc');
  fs.writeFileSync(path.join(dir, 'hc'), `#!/bin/sh
strip() { sed 's/"herdr-chat.chat":"[^"]*"/"none":""/g'; }
n=$(cat "$HC_DIR/looks" 2>/dev/null || echo 0)
case "$1" in
  wait) exit 0 ;;
  get) [ "$2" = t1 ] && exec '${real}' "$@"
    n=$((n + 1)); echo $n > "$HC_DIR/looks"
    if [ $n -ge 4 ]; then exec '${real}' "$@"; else '${real}' "$@" | strip; fi ;;
  ls) if [ $n -ge 4 ]; then exec '${real}' "$@"; else '${real}' "$@" | strip; fi ;;
  *) exec '${real}' "$@" ;;
esac
`, { mode: 0o755 });
  s.env.PATH = `${dir}:${s.env.PATH}`;
}
const FIRST = { name: 'read', role: 'researcher', workspace: 'reviewer', provider: 'claude', model: 'opus', effort: 'high', brief: 'read it', task: 't' };

test('start: the real command line waits for the chat', async () => {
  const s = await setup().start();
  lateHc(s);
  const r = await s.cli(['call', 'swarm_add', JSON.stringify({ swarm_id: s.id, ...FIRST })], { HC_TERMINAL_ID: 't1' });
  assert.equal(r.error, undefined);
  assert.equal(r.data.chatId, `c-${r.data.terminal}`);
});

test('start: the real tool process waits for the chat', async () => {
  const s = await setup().start();
  lateHc(s);
  const child = spawn(process.execPath, [BIN, 'mcp'], { env: { ...process.env, ...s.env, HC_TERMINAL_ID: 't1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'swarm_add', arguments: { swarm_id: s.id, ...FIRST } } })}\n`);
    await until(() => out.includes('\n'), 'an answer from the tool process');
    const { result } = JSON.parse(out.split('\n')[0]);
    assert.equal(result.isError, undefined, result.content[0].text);
    assert.match(JSON.parse(result.content[0].text).chatId, /^c-t/);
  } finally {
    child.stdin.end();
    child.kill();
  }
});

test('start: no way into the real program makes a server that does not wait', () => {
  const code = fs.readFileSync(BIN, 'utf8');
  const cli = code.slice(code.indexOf('async function runCli'));
  assert.ok(cli.includes('realServer()'));
  assert.doesNotMatch(cli, /createServer\(/);
});

// ---- The lines that count now: the approved plan, and beside it what the person switched ----

const change = (s, lines) => updateRun(s.appHome, s.id, (r) => { r.switches = { lines }; });
const TO_CODEX = { provider: 'codex', model: 'default', effort: 'default', post: 7 };

test('lines: a new agent, also a second one for the same line, starts with what the person switched it to', async () => {
  const s = await setup().approve();
  const approved = structuredClone(s.plan().agents);
  change(s, { read: { provider: 'claude', model: 'haiku', effort: 'medium', post: 7 } });
  for (const name of ['read', 'read-2']) {
    await s.add(name, { workspace: 'reviewer' });
    const { provider, model, effort, role } = s.members()[name];
    assert.deepEqual([provider, model, effort, role], ['claude', 'haiku', 'medium', 'researcher']);
  }
  assert.deepEqual(s.plan().agents, approved, 'what was approved stays as it was saved');
});

test('lines: another model than the switched one is refused, and the refusal names the post and not the plan', async () => {
  const s = await setup().approve();
  change(s, { read: { provider: 'claude', model: 'haiku', effort: 'medium', post: 7 } });
  await assert.rejects(s.add('read', { workspace: 'reviewer', provider: 'claude', model: 'sonnet', effort: 'low' }), (e) => {
    assert.match(e.message, /claude haiku medium/);
    assert.match(e.message, /#7/);
    assert.doesNotMatch(e.message, /approved plan starts/);
    return true;
  });
  await s.add('read', { workspace: 'reviewer' });
  await assert.rejects(s.call('swarm_switch', { name: 'read', model: 'sonnet' }), /#7[^]*claude haiku medium[^]*reason/);
});

test('lines: a model that was switched away from does not pause the quest any more, and the new one does', () => {
  const lines = { build: { role: 'builder', provider: 'claude', model: 'opus', effort: 'high', reason: 'x' }, read: { role: 'researcher', provider: 'claude', model: 'sonnet', effort: 'low', reason: 'y' } };
  const now = agents.linesNow(lines, agents.switchesOf({ switches: { lines: { build: TO_CODEX } } }));
  assert.deepEqual(now, { build: { role: 'builder', provider: 'codex', model: 'default', effort: 'default', reason: 'x', post: 7 }, read: lines.read });
  assert.deepEqual(agents.linesNow(lines, agents.switchesOf({})), lines, 'nothing was switched, also in a quest from before this');
});

test('lines: the quota of the switched model counts for the limit, and that of the old one does not', async () => {
  const s = setup({ steps: THREE_STEPS, quests: TWO, limit: 'leave: 20%' });
  const sec = Date.now() / 1000;
  const full = (percent) => ({ installed: true, report: { status: 'ok', observedAt: sec - 60, windows: [{ id: 'week', short: 'w', long: 'week', percent, resetsAt: sec + 3600 }] } });
  const usage = (all) => fs.writeFileSync(path.join(s.appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': Object.fromEntries(Object.entries(all).map(([k, v]) => [k, full(v)])) }));
  usage({ claude: 10, codex: 10 });
  await s.approve();
  change(s, Object.fromEntries(Object.keys(s.plan().agents).map((n) => [n, TO_CODEX])));
  usage({ claude: 95, codex: 10 });
  await s.add('housec');
  assert.equal(s.members().housec.provider, 'codex');
  assert.ok(!s.run().pause?.quota, 'nobody uses claude any more');
  usage({ claude: 10, codex: 95 });
  await assert.rejects(s.add('trustc'), /quota limit/);
});

// ---- The line that carries a switch: agreement A ----

const post = (seq, text, more = { as_person: true }) => ({ seq, text, from: more.as_person ? 'user' : 'pill', ...more });
const lineOf = (text) => decisions.switchesIn(`@coordinator\n${text}`);

test('line: what is written is read back the same, for each form of the agreement', () => {
  const all = [
    [{ agent: 'test-b', maker: 'claude', model: 'sonnet', effort: 'high', why: 'It reads faster.' }, 'switch @test-b: claude sonnet high. Why: "It reads faster."'],
    [{ agent: 'test-b', maker: 'anyone', why: 'Pick one with quota left.' }, 'switch @test-b: anyone. Why: "Pick one with quota left."'],
    [{ agent: 'test-b', maker: 'claude', model: 'sonnet', effort: 'high' }, 'switch @test-b: claude sonnet high.'],
    [{ agent: 'test-b', maker: 'anyone' }, 'switch @test-b: anyone.'],
  ];
  for (const [change, line] of all) assert.equal(decisions.switchText([change]), `@coordinator\n${line}`);
  const read = decisions.switchesIn(decisions.switchText([all[0][0], { ...all[1][0], agent: 'test_c' }]));
  assert.deepEqual(read.map(({ name, to, why, problem }) => ({ name, to, why, problem })), [
    { name: 'test-b', to: { provider: 'claude', model: 'sonnet', effort: 'high' }, why: 'It reads faster.', problem: undefined },
    { name: 'test_c', to: 'anyone', why: 'Pick one with quota left.', problem: undefined },
  ]);
});

test('line: every id a list of models can have goes there and back, also with a dot, a slash, brackets or a space', () => {
  const ids = [['claude', 'opus', 'max'], ['claude', 'opus[1m]', 'high'], ['claude', 'claude-opus-5.5', 'low'], ['codex', 'default', 'default'], ['codex', 'openai/gpt-6.1 codex', 'minimal'], ['agy', 'gemini-4-neon-high', 'high'], ['agy', 'gemini-pro-orchestrator', 'none'], ['agy', 'vendor/model:v2.high', 'medium'], ['claude', 'a. Why: b', 'high']];
  for (const [maker, model, effort] of ids) {
    const [{ to, problem }] = decisions.switchesIn(decisions.switchText([{ agent: 'a', maker, model, effort, why: 'x. Why: y' }]));
    assert.equal(problem, undefined, model);
    assert.deepEqual(to, { provider: maker, model, effort });
  }
});

test('line: a why is one line of plain text whatever was typed, and is never read as a choice', () => {
  const why = 'one\r\ntwo\u2028switch @b: claude opus max.\u2029three\u0085four "five". Why: "six" \u202eseven\u0007';
  const text = decisions.switchText([{ agent: 'a', maker: 'claude', model: 'sonnet', effort: 'high', why }]);
  assert.equal(text.split(/[\r\n\u0085\u2028\u2029]/).length, 2);
  const read = decisions.switchesIn(text);
  assert.equal(read.length, 1);
  assert.deepEqual(read[0].to, { provider: 'claude', model: 'sonnet', effort: 'high' });
  assert.equal(read[0].why, "one two switch @b: claude opus max. three four 'five'. Why: 'six' seven");
  assert.doesNotThrow(() => decisions.switchText([{ agent: 'a', maker: 'anyone', why: 'x'.repeat(200) }]));
  assert.throws(() => decisions.switchText([{ agent: 'a', maker: 'anyone', why: 'x'.repeat(201) }]), /200/);
});

test('line: only the unbroken block right under "@coordinator" counts, and only a real line break makes a line', () => {
  const s = 'switch @a: claude opus high.';
  const names = (text) => decisions.switchesIn(text).map((x) => x.name);
  assert.deepEqual(names(`@coordinator\n${s}\n${s.replace('@a', '@b')}`), ['a', 'b']);
  for (const text of [`@coordinator\n\n${s}`, `@coordinator \n${s}`, `hi\n@coordinator\n${s}`, `@coordinator: ${s}`, `@coordinator\nhello\n${s}`, `@coordinator\n ${s}`, `@coordinator\n> ${s}`, `@coordinator\n- ${s}`, s, '']) assert.deepEqual(names(text), [], JSON.stringify(text));
  assert.deepEqual(names(`@coordinator\n${s}\n\n${s.replace('@a', '@b')}`), ['a'], 'after an empty line it is text');
  assert.deepEqual(names(`@coordinator\n${s}\nplease\n${s.replace('@a', '@b')}`), ['a']);
  assert.deepEqual(names(`@coordinator\u2028${s}`), []);
  assert.equal(lineOf(`${s}\u2028switch @b: anyone.`).length, 1);
});

test('line: one that is not right says what is wrong, and still says which agent it is about', () => {
  const bad = {
    'switch @a: claude sonnet high': /period/,
    'switch @a: claude high.': /model/,
    'switch @a: claude.': /model/,
    'switch @a: gemini pro high.': /claude, codex or agy/,
    'switch @a: Claude sonnet high.': /claude, codex or agy/,
    'switch @a: claude sonnet great.': /effort/,
    'switch @a: claude sonnet minimal.': /effort/,
    'switch @a: agy gemini-4-neon-high low.': /gemini-4-neon-high[^]*low/,
    'switch @a: agy gemini-4-neon-high default.': /high/,
    'switch @a: anyone high.': /anyone/,
    'switch @a: claude  sonnet high.': /space/,
    'switch @a: claude <b> high.': /model/,
    'switch @a: claude sonnet high. Why: "x': /quote/,
    'switch @a: claude sonnet high. Why: "x" and more': /quote/,
    'switch @a: claude sonnet high. Why: "a "b" c"': /quote/,
    [`switch @a: claude sonnet high. Why: "${'x'.repeat(201)}"`]: /200/,
    'switch a: claude sonnet high.': /switch @/,
    'switch @a claude sonnet high.': /switch @/,
    'switch @A: claude sonnet high.': /switch @|name/,
  };
  for (const [line, why] of Object.entries(bad)) {
    const [read] = lineOf(line);
    assert.equal(read.name, 'a', line);
    assert.equal(read.to, null, line);
    assert.match(read.problem, why, line);
  }
  assert.match(lineOf('switch @coordinator: claude opus high.')[0].problem, /coordinator/);
  for (const agent of ['A', 'a b', '', 'coordinator', 'x'.repeat(25)]) assert.throws(() => decisions.switchText([{ agent, maker: 'anyone' }]), undefined, agent);
  assert.throws(() => decisions.switchText([{ agent: 'a', maker: 'claude', model: 'son\nnet', effort: 'high' }]));
  assert.throws(() => decisions.switchText([]), /change/);
});

const TEAM = { pill: { role: 'builder', provider: 'claude', model: 'opus', effort: 'high' }, 'test-b': { role: 'verifier', provider: 'codex', model: 'default', effort: 'default' } };
const ask = (posts, args, used = []) => decisions.personSwitch({ posts, used, agents: TEAM }, { person_post: 1, name: 'pill', provider: 'claude', model: 'sonnet', effort: 'high', ...args });
const HIGH = '@coordinator\nswitch @pill: claude sonnet high. Why: "faster"';

test('word: only a post by the person counts, and agent, maker, model and effort have to be the same', () => {
  assert.deepEqual(ask([post(1, HIGH)]), { line: 'pill', to: { provider: 'claude', model: 'sonnet', effort: 'high' }, anyone: false, why: 'faster', post: 1 });
  assert.throws(() => ask([post(1, HIGH, {})]), /#1 is not a post by the person/);
  assert.throws(() => ask([post(1, HIGH, { from: 'coordinator' })]), /not a post by the person/);
  assert.throws(() => ask([post(1, HIGH, { from: 'user' })]), /not a post by the person/, 'a name proves nothing');
  assert.throws(() => ask([]), /#1/);
  for (const other of [{ provider: 'codex' }, { model: 'opus' }, { effort: 'low' }, { model: undefined }, { effort: undefined }, { provider: undefined }, { provider: 'auto' }]) assert.throws(() => ask([post(1, HIGH)], other), /claude sonnet high/, JSON.stringify(other));
  assert.throws(() => ask([post(1, HIGH)], { name: 'test-b' }), /#1 says nothing about @test-b/);
  assert.throws(() => ask([post(1, 'please switch @pill to claude sonnet high')]), /says nothing about @pill/);
});

test('word: the newest message about an agent stands, also a broken one, and an older one never comes back', () => {
  const later = (text) => [post(1, HIGH), post(5, text)];
  assert.throws(() => ask(later('@coordinator\nswitch @pill: codex default default.')), /#5/);
  assert.throws(() => ask(later('@coordinator\nswitch @pill: claude nonsense')), /#5/);
  assert.throws(() => ask(later('@coordinator\nswitch @pill-2: anyone.')), /#5/, 'pill and pill-2 are one line');
  assert.throws(() => ask(later('@coordinator\nswitch @pill: claude nonsense'), { person_post: 5 }), /period/);
  assert.equal(ask(later('@coordinator\nswitch @test-b: anyone.')).post, 1, 'one about another agent changes nothing');
  assert.equal(ask([post(1, HIGH), post(5, '@coordinator\nswitch @pill: anyone.', {})]).post, 1, 'nor one by an agent');
});

test('word: a line counts once, and two about one agent in one message are both refused', () => {
  assert.throws(() => ask([post(1, HIGH)], {}, ['1/pill']), /#1 .*already/);
  assert.equal(ask([post(1, HIGH)], {}, ['1/test-b']).line, 'pill', 'the other line of that message was used, not this one');
  for (const second of ['switch @pill: codex default default.', 'switch @pill-2: claude sonnet high.']) {
    const both = [post(1, `${HIGH}\n${second}`)];
    assert.throws(() => ask(both), /two lines/);
    assert.throws(() => ask(both, { name: 'pill-2' }), /two lines/);
  }
});

test('word: with "anyone" the coordinator gives a whole pick of its own', () => {
  const any = [post(1, '@coordinator\nswitch @pill: anyone. Why: "with quota left"')];
  assert.deepEqual(ask(any, { provider: 'agy', model: 'gemini-4-neon-high', effort: 'high' }), { line: 'pill', to: { provider: 'agy', model: 'gemini-4-neon-high', effort: 'high' }, anyone: true, why: 'with quota left', post: 1 });
  for (const missing of [{ provider: undefined }, { provider: 'auto' }, { model: undefined }, { effort: undefined }]) assert.throws(() => ask(any, missing), /provider, model and effort/, JSON.stringify(missing));
  assert.throws(() => ask(any, { provider: 'agy', model: 'gemini-4-neon-high', effort: 'low' }), /gemini-4-neon-high/);
});

// ---- The switch itself ----

/** Chats that a test can look into: { provider, model, effort, busy } by chat id. `s.ops` are the switches they were asked for. */
function chats(s) {
  s.chat = {};
  s.ops = [];
  const of = (args) => (s.chat[args[args.indexOf('--chat') + 1]] ??= { provider: 'claude', model: 'opus', effort: 'medium' });
  s.hooks['host inspect'] = (args) => { const c = of(args); return said({ state: { phase: c.busy ? 'working' : 'idle', provider: c.provider, thinking: c.effort, model: c.model && { id: c.model }, ...(c.limit ? { rateLimit: { message: 'limit' } } : {}) } }); };
  s.hooks['host op'] = async (args) => {
    const c = of(args);
    const what = args.includes('switch_provider') ? 'switch_provider' : 'set_thinking';
    const asked = JSON.parse(args.at(-1));
    if (what === 'switch_provider') s.ops.push(asked);
    await s.slow?.(asked);
    if (c.busy) return { code: 1, stdout: '', stderr: 'herdr-chat-host: Cannot switch provider while Claude is working. Wait for the turn to finish or press Esc first.' };
    if (c.refuse) return { code: 1, stdout: '', stderr: c.refuse };
    if (what === 'set_thinking') { if (!c.keeps) c.effort = asked.level; } else Object.assign(c, asked.provider === c.provider ? { model: asked.model ?? c.model } : { provider: asked.provider, model: asked.model ?? null, effort: c.keeps ? 'medium' : asked.thinking ?? null });
    return c.mute ? { code: 1, stdout: '', stderr: 'timed out' } : said({ ok: true });
  };
  s.of = (name) => s.chat[s.members()[name].chatId];
  s.runs = (name) => { const { provider, model, effort } = s.members()[name]; return [provider, model ?? 'default', effort ?? 'default'].join(' '); };
  s.busy = (name, on = true) => { s.status(name, on ? 'working' : 'idle'); s.of(name).busy = on; };
  // As the panel sends it: from the person's own terminal, and only to the coordinator.
  s.say = async (...changes) => (await s.make('t77').personPost(s.id, typeof changes[0] === 'string' ? changes[0] : decisions.switchText(changes), { terminal: 't77', to: ['coordinator'] })).seq;
  s.choose = async (agent, maker, model, effort, why) => {
    const person_post = await s.say({ agent, maker, model, effort, why });
    return { name: agent, provider: maker, model, effort, person_post };
  };
  s.switch = async (...change) => s.call('swarm_switch', await s.choose(...change));
  s.tick = (as = 'coordinator') => s.as(as).tick();
  s.switched = () => s.posts().filter((p) => p.kind === 'switched');
  return s;
}
const quest = async (plan, opts) => chats(await setup(plan, opts).approve());

test('switch: one that has not started is started as the person chose, and what they approved stays', async () => {
  const s = await quest();
  const approved = structuredClone(s.plan().agents);
  const r = await s.switch('read', 'claude', 'haiku', 'medium', 'It is only reading');
  assert.deepEqual([r.switched, r.waits, r.skipped], [[], [], []]);
  assert.match(r.note, /@read is not at work now[^]*claude haiku medium/);
  assert.equal(s.ops.length, 0);
  for (const name of ['read', 'read-2']) {
    await s.add(name, { workspace: 'reviewer' });
    assert.equal(s.runs(name), 'claude haiku medium');
  }
  assert.deepEqual(s.plan().agents, approved);
  assert.equal(s.posts().filter((p) => p.kind === 'decision').length, 0, 'their own choice is not the coordinator\'s decision');
});

test('switch: the message to the coordinator wakes nobody it names', async () => {
  const s = await quest();
  await s.add('read', { workspace: 'reviewer' });
  const before = s.sent('read');
  await s.say({ agent: 'read', maker: 'claude', model: 'haiku', effort: 'medium' });
  assert.equal(s.sent('read'), before);
  assert.match(s.sent('coordinator'), /switch @read: claude haiku medium\./);
});

test('switch: typed in the panel\'s own box, which names no receiver, it wakes only who the rest of the message names', async () => {
  const s = await quest();
  for (const name of ['read', 'check']) await s.add(name, { workspace: 'reviewer' });
  const woken = async (text) => {
    const before = ['read', 'check'].map((n) => s.sent(n));
    await s.make('t77').personPost(s.id, text, { terminal: 't77' });
    return ['read', 'check'].filter((n, i) => s.sent(n) !== before[i]);
  };
  assert.deepEqual(await woken('@coordinator\nswitch @read: claude haiku medium.'), []);
  assert.deepEqual(await woken('switch @read: claude haiku medium.'), []);
  assert.deepEqual(await woken('@coordinator\nswitch @read: claude haiku medium.\n@check look at the tests again'), ['check']);
  assert.deepEqual(await woken('@read please switch to the other file'), ['read']);
  assert.deepEqual(await woken('how is it going?'), ['read', 'check'], 'as before');
});

// ---- The same on one line, which is all the panel's box can send ----

const ONE = '@coordinator switch @read: claude haiku medium.';
/** What the box sends for the typed line, and the person posting it from their own terminal, with no receiver named. */
const typed = async (s, text, chip = null, names = ['read', 'check']) => (await s.make('t77').personPost(s.id, postText(text, chip, names), { terminal: 't77' })).seq;
const HAIKU = (person_post, name = 'read') => ({ name, provider: 'claude', model: 'haiku', effort: 'medium', person_post });

test('one line: typed in the panel\'s box, with no chip, @all or its own agent chosen, it switches that agent and wakes only the coordinator', async () => {
  for (const chip of [null, 'all', 'read']) {
    const s = await quest();
    for (const name of ['read', 'check']) await s.add(name, { workspace: 'reviewer' });
    const before = ['read', 'check'].map((n) => s.sent(n));
    const person_post = await typed(s, ` ${ONE} `, chip);
    assert.equal(s.posts().find((p) => p.seq === person_post).text, ONE, String(chip));
    assert.deepEqual(['read', 'check'].map((n) => s.sent(n)), before, `woken with chip ${chip}`);
    assert.ok(s.sent('coordinator').includes('switch @read: claude haiku medium.'), String(chip));
    const r = await s.call('swarm_switch', HAIKU(person_post));
    assert.deepEqual([r.switched.map((x) => x.name ?? x), r.skipped], [['read'], []], String(chip));
    assert.equal(s.runs('read'), 'claude haiku medium', String(chip));
  }
});

test('one line: with another agent chosen in the box it still goes as typed, also for one the box does not know', async () => {
  for (const chip of [null, 'all', 'read', 'check']) for (const names of [['read', 'check'], ['check']]) assert.equal(postText(ONE, chip, names), ONE, `${chip} ${names}`);
  assert.equal(postText('@coordinator just you', 'check', ['check']), '@check @coordinator just you', 'other text still gets the chip');
  const s = await quest();
  await s.add('check', { workspace: 'reviewer' });
  const before = s.sent('check');
  const person_post = await typed(s, ONE, 'check', ['check']);
  assert.equal(s.sent('check'), before);
  assert.equal((await s.call('swarm_switch', HAIKU(person_post))).skipped.length, 0);
});

test('one line: one that has not started, also with a reason, starts as the person chose', async () => {
  const s = await quest();
  const person_post = await typed(s, `${ONE} Why: "only reading, see #3 yes"`, null, []);
  const r = await s.call('swarm_switch', HAIKU(person_post));
  assert.deepEqual([r.switched, r.skipped], [[], []]);
  await s.add('read', { workspace: 'reviewer' });
  assert.equal(s.runs('read'), 'claude haiku medium');
});

test('one line: it is read as the two lines are, also a broken one, and never as a yes or a no', () => {
  assert.deepEqual(decisions.switchesIn(ONE), lineOf('switch @read: claude haiku medium.'));
  assert.deepEqual(decisions.switchesIn(`${ONE} Why: "faster"`), lineOf('switch @read: claude haiku medium. Why: "faster"'));
  assert.equal(decisions.switchesIn('@coordinator switch @read: anyone.')[0].to, 'anyone');
  assert.match(decisions.switchesIn('@coordinator switch @read: claude haiku medium')[0].problem, /period/);
  assert.throws(() => ask([post(1, HIGH), post(5, '@coordinator switch @pill: claude sonnet high')]), /#5/, 'a typo in the newest one does not bring the older one back');
  assert.equal(decisions.besideSwitches(`${ONE} Why: "#3 yes"`), '');
});

test('one line: a no typed into a broken one still counts, and a yes in it approves nothing', () => {
  const ask3 = { seq: 3, kind: 'decision', from: 'coordinator', decision: { kind: 'ask', adds: true, what: 'w', why: 'y', default: 'd' } };
  for (const text of ['@coordinator switch @read: anyone, and #3 no', '@coordinator switch @read: claude haiku medium #3 no']) {
    const posts = [ask3, post(4, '#3 yes'), post(5, text)];
    assert.throws(() => decisions.answeredQuestion({ answers: 3, person_post: 4 }, posts), /latest answer to #3 is #5/, text);
    assert.equal(decisions.answeredQuestion({ answers: 3, person_post: 5 }, posts).approved, false, text);
  }
  assert.ok(!decisions.unclearAnswer(post(5, `${ONE} Why: "see #3 no"`), [ask3]), 'the reason of a whole one is no answer');
  assert.ok(decisions.unclearAnswer(post(5, '@coordinator switch @read: anyone, #3 yes'), [ask3]));
});

// ---- A "no" is never lost beside a switch, and a "yes" is never made up there (the person's own way) ----

/** The four questions that only the person's own "#N yes" or "#N no" answers, each asked anew by `ask()`. */
const OWN_YES = {
  'another finish line': async () => {
    const s = await quest();
    return [s, async () => (await s.call('swarm_decide', { kind: 'ask', what: 'Allow 3 failures?', why: 'your finish line', default: 'keep it', finish_line: '- `npm test` ends with at most 3 failures' })).seq];
  },
  'something new': async () => {
    const s = await quest();
    return [s, async () => appendPost(s.appHome, s.id, { from: 'coordinator', kind: 'decision', text: 'q', decision: { kind: 'ask', adds: true, what: 'w', why: 'y', default: 'd' } }).seq];
  },
  'new fix rounds': async () => {
    const s = await quest();
    return [s, async () => appendPost(s.appHome, s.id, { from: 'coordinator', kind: 'decision', text: 'q', decision: { kind: 'ask', reopens: { quest: 'q1' }, what: 'w', why: 'y', default: 'd' } }).seq];
  },
  'a design': async () => {
    const s = chats(await setup().start());
    const canvas = path.join(s.tmp, 'canvas');
    fs.mkdirSync(canvas, { recursive: true });
    fs.writeFileSync(path.join(canvas, 'canvas.json'), '{}');
    let n = 0;
    return [s, async () => {
      fs.writeFileSync(path.join(canvas, `B${++n}.dc.html`), 'a board');
      return (await s.srv.design(s.id, 'ask', ['--canvas', canvas, '--board', `B${n}`])).question;
    }];
  },
};

/** What the box sends for the typed text, through the command that the panel runs. */
const command = async (s, text, chip) => {
  const r = await s.cli(['post-person', s.id, postText(text, chip, ['read', 'check'])], { HC_TERMINAL_ID: 't77' });
  assert.ok(r.ok, r.error);
  return r.data.seq;
};
const decide = (s, answers, person_post) => s.call('swarm_decide', { kind: 'answered', answers, person_post, what: 'as they said' });

/** Texts with a "#N" that only look like a switch, or stand beside one: none of them may hide what they say. */
const LOOKS = (word) => [
  `switch @read: no wait, #N ${word}`,
  `switch @read: claude haiku medium. #N ${word}`,
  `@coordinator switch @read: anyone, and #N ${word}`,
  `@coordinator switch @read: claude haiku medium. #N ${word}`,
  `@coordinator switch @read: claude haiku medium. Why: "x" #N ${word}`,
  `@coordinator\nswitch @read: claude haiku medium #N ${word}`,
  `@coordinator\nswitch @read: claude haiku medium. Why: "x". #N ${word}`,
  `@coordinator\nswitch @read: claude haiku medium.\nswitch @check: #N ${word}`,
  `@coordinator\nswitch @read: claude haiku medium.\n\nswitch @check: anyone. Why: "#N ${word}"`,
  `@coordinator \nswitch @read: anyone. Why: "#N ${word}"`,
  `@coordinator\r\nswitch @read: anyone. Why: "#N ${word}"`,
  `hello\nswitch @read: claude haiku medium. Why: "#N ${word}"`,
  `@coordinator switch @read: anyone. Why: "${'x'.repeat(200)} #N ${word}"`,
];

for (const [kind, make] of Object.entries(OWN_YES)) {
  test(`own yes, ${kind}: a no beside a switch takes the earlier yes back, whatever is chosen in the box`, async () => {
    const [s, ask] = await make();
    const chips = [null, 'all', 'read', 'check'];
    for (const [i, text] of LOOKS('no').entries()) {
      // Every text with one choice in the box, and the first one with all of them.
      for (const chip of i ? [chips[i % 4]] : chips) {
        const q = await ask();
        const yes = await command(s, `#${q} yes`, chip);
        const no = await command(s, text.replaceAll('#N', `#${q}`), chip);
        const what = `${chip}: ${text}`;
        await assert.rejects(decide(s, q, yes), new RegExp(`latest answer to #${q} is #${no}`), what);
        assert.equal(decisions.answeredQuestion({ answers: q, person_post: no }, s.posts()).approved, false, what);
      }
    }
  });
}

test('own yes: a yes in a line that only looks like a switch approves nothing, and the board says so', async () => {
  const [s, ask] = await OWN_YES['another finish line']();
  for (const [i, text] of LOOKS('yes').entries()) {
    const q = await ask();
    const before = s.posts().length;
    const yes = await command(s, text.replaceAll('#N', `#${q}`), [null, 'all', 'read', 'check'][i % 4]);
    await assert.rejects(decide(s, q, yes), /does not answer it/, text);
    assert.ok(s.posts().slice(before).some((p) => /is not clear, so nothing is approved/.test(p.text)), text);
  }
});

test('own yes: in the reason of a switch that is whole, in both forms, "#N no" and "#N yes" are no answer', async () => {
  const [s, ask] = await OWN_YES['another finish line']();
  const q = await ask();
  const yes = await command(s, `#${q} yes`, null);
  for (const text of [`@coordinator switch @read: anyone. Why: "see #${q} no"`, `@coordinator\nswitch @read: claude haiku medium. Why: "#${q} no"\nswitch @check: anyone. Why: "#${q} yes"`]) await command(s, text, null);
  await decide(s, q, yes);
  assert.equal(s.posts().findLast((p) => p.decision?.kind === 'answered').decision.approved, true);
});

test('one line: with anything before or after it, or quoted from the plan, it is ordinary text and switches nobody', async () => {
  const notOne = {
    'a line before': `hello\n${ONE}`,
    'an empty line before': `\n${ONE}`,
    'a line after': `${ONE}\nthanks`,
    'words before': `please ${ONE}`,
    'words after': `${ONE} thanks`,
    'words after the reason': `${ONE} Why: "faster" thanks`,
    'two on one line': `${ONE} switch @check: anyone.`,
    'another receiver first': `@check ${ONE}`,
    'in quote marks': `"${ONE}"`,
    'in code': `\`${ONE}\``,
    'a marked part of the plan': quoteText([{ head: 'Step 1', text: ONE }], ''),
    'plain words': '@coordinator switch read to haiku',
  };
  for (const [what, text] of Object.entries(notOne)) {
    assert.ok(decisions.switchesIn(text).every((x) => !x.to), what);
    assert.throws(() => ask([post(1, text)], { name: 'pill' }), /says nothing about|cannot be used/, what);
  }
  const s = await quest();
  const good = await typed(s, ONE);
  for (const [what, text] of Object.entries(notOne)) {
    if (what === 'an empty line before') continue; // the box trims it away
    const seq = await typed(s, text);
    await assert.rejects(s.call('swarm_switch', HAIKU(seq)), /says nothing about|cannot be used/, text);
  }
  assert.equal((await s.call('swarm_switch', HAIKU(good))).skipped.length, 0);
});

test('one line: it wakes nobody it names, and whom the two forms do not count for still hears ordinary text', async () => {
  const s = await quest();
  for (const name of ['read', 'check']) await s.add(name, { workspace: 'reviewer' });
  const woken = async (text, more = {}) => {
    const before = ['read', 'check'].map((n) => s.sent(n));
    await s.make('t77').personPost(s.id, text, { terminal: 't77', ...more });
    return ['read', 'check'].filter((n, i) => s.sent(n) !== before[i]);
  };
  assert.deepEqual(await woken(ONE), []);
  assert.deepEqual(await woken(ONE, { to: ['coordinator'] }), []);
  assert.deepEqual(await woken(`${ONE}\nand @check look again`), ['read', 'check']);
});

test('switch: one at rest is switched at once, keeps its files and is not sent on, and each answer says what it really runs', async () => {
  const s = await quest();
  await s.add('build');
  const { worktreePath, terminal } = s.members().build;
  const r = await s.switch('build', 'codex', 'default', 'default', 'other eyes');
  assert.equal(r.switched.length, 1);
  assert.equal(r.switched[0].effort, null);
  assert.deepEqual(s.ops, [{ provider: 'codex', continueNow: false }], 'default is the name of no model and no effort');
  assert.equal(s.runs('build'), 'codex default default');
  assert.deepEqual([s.members().build.worktreePath, s.members().build.terminal], [worktreePath, terminal]);
  assert.match(s.switched()[0].text, new RegExp(`from claude opus high to codex default default[^]*the person chose it in #${r.person_post}, "other eyes"`));
  s.of('build').keeps = true;
  const odd = await s.switch('build', 'claude', 'opus', 'max');
  assert.equal(odd.switched[0].effort, 'medium');
  assert.match(odd.switched[0].note, /runs medium, not max/);
  assert.equal(s.runs('build'), 'claude opus medium', 'the list says what it really runs');
  assert.match(s.switched()[1].text, /runs medium, not max/);
});

test('switch: only the effort, in the same chat and without a new start', async () => {
  const s = await quest();
  await s.add('build');
  const r = await s.switch('build', 'claude', 'opus', 'max');
  assert.equal(r.switched[0].effort, 'max');
  assert.equal(s.runs('build'), 'claude opus max');
  assert.equal(s.of('build').effort, 'max');
});

test('switch: one at work gets nothing before its turn ends, then it is switched once, by another process than its own', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  const r = await s.switch('build', 'codex', 'default', 'default');
  assert.deepEqual([r.switched, r.skipped], [[], []]);
  assert.match(r.waits[0].reason, /when its turn ends/);
  await s.tick();
  assert.equal(s.ops.length, 0);
  assert.equal(s.runs('build'), 'claude opus high');
  s.busy('build', false);
  await s.tick('build');
  assert.equal(s.ops.length, 0, 'its own tool process would end itself');
  await s.make('t1').tick(); // a tool process that started later: what waits is on disk
  assert.equal(s.ops.length, 1);
  assert.equal(s.runs('build'), 'codex default default');
  await s.tick();
  assert.equal(s.ops.length, 1);
  assert.equal(s.switched().length, 1);
});

test('switch: hc says at rest and the chat says at work: it waits on, without a new post each time', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  s.status('build', 'idle');
  const r = await s.switch('build', 'codex', 'default', 'default');
  assert.equal(r.waits.length, 1);
  const posts = s.posts().length;
  await s.tick();
  await s.tick();
  assert.equal(s.posts().length, posts);
  assert.equal(s.ops.length, 1, 'and the chat is not asked again at each look');
  s.busy('build');
  await s.tick();
  s.busy('build', false);
  await s.tick();
  assert.equal(s.runs('build'), 'codex default default', 'its next rest counts at once');
});

test('switch: two processes at once switch once', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  s.busy('build', false);
  s.slow = () => new Promise((r) => setTimeout(r, 60));
  await Promise.all([s.make('t1').tick(), s.make('t1').tick(), s.make('t1').tick()]);
  assert.equal(s.ops.length, 1);
  assert.equal(s.switched().length, 1);
});

test('switch: a process that died on the way: another one takes over, and what the chat has already is only written down', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  s.busy('build', false);
  updateRun(s.appHome, s.id, (r) => { r.switches.waiting[0].claim = { at: Date.now(), pid: process.pid }; });
  await s.tick();
  assert.equal(s.ops.length, 0, 'whoever claimed it is still there');
  updateRun(s.appHome, s.id, (r) => { r.switches.waiting[0].claim.pid = 2 ** 22 + 7; });
  Object.assign(s.of('build'), { provider: 'codex', model: null, effort: null, limit: true });
  await s.tick();
  assert.equal(s.runs('build'), 'codex default default');
  assert.equal(s.switched().length, 1);
  assert.equal(s.run().switches.waiting.length, 0);
  assert.match(s.sent('build'), /^Continue\.$/m, 'one that stands at its limit is sent on, whoever switched it');
});

test('switch: a newer choice takes the place of one that waits, also while that is being carried out', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  await s.switch('build', 'claude', 'sonnet', 'low');
  s.busy('build', false);
  await s.tick();
  assert.deepEqual(s.ops.map((o) => o.model), ['sonnet']);
  assert.equal(s.runs('build'), 'claude sonnet low');
  let newer = null;
  s.slow = async ({ provider }) => { if (provider === 'codex' && !newer) { newer = true; await s.switch('build', 'claude', 'opus', 'max'); } };
  await s.switch('build', 'codex', 'default', 'default');
  await s.tick();
  assert.equal(s.runs('build'), 'claude opus max', 'the last word');
  assert.equal(s.run().switches.waiting.length, 0);
});

test('switch: it comes before the posts that wait for that agent, and a chat that never takes it does not keep them for ever', async () => {
  let at = Date.now();
  const s = await quest({}, { now: () => at });
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  const { seq } = await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'look at this next' });
  updateRun(s.appHome, s.id, (r) => { r.waiting = [{ seq, to: 'build' }]; });
  const sent = () => s.sent('build').split('look at this next').length - 1;
  const first = sent();
  s.busy('build', false);
  s.of('build').busy = true; // hc is ahead of the chat
  await s.tick();
  assert.equal(sent(), first, 'the switch goes first');
  at += 3 * 60_000;
  await s.tick();
  assert.equal(sent(), first + 1);
  s.of('build').busy = false;
  at += 60_000;
  await s.tick();
  assert.equal(s.runs('build'), 'codex default default', 'and it still waits for its moment');
});

test('switch: one that waits holds up no post for an agent at work: one marked for its turn still arrives in it', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  const waits = async (text, more) => { const { seq } = await s.call('swarm_post', { from: 'coordinator', to: ['read'], text }); updateRun(s.appHome, s.id, (r) => { r.waiting.push({ seq, to: 'build', ...more }); }); };
  await waits('kept during a pause', { atOnce: true });
  await s.tick();
  assert.match(s.sent('build'), /kept during a pause/);
  assert.equal(s.ops.length, 0, 'and the switch waits for the end of the turn');
});

test('switch: a pause that does not hold a post for an agent lets it through, although its switch waits for Resume', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  await s.make('t77').pause(s.id, { terminal: 't77' });
  s.busy('build', false);
  await s.make('t77').personPost(s.id, '@build is it the blue one?', { terminal: 't77', to: ['build'] });
  await s.tick();
  assert.match(s.sent('build'), /is it the blue one/);
  assert.equal(s.ops.length, 0);
});

test('switch: a model without quota while it waits: that is told once, posts are not kept for it, and it switches when the quota is back', async () => {
  let at = Date.now();
  const s = await quest({}, { now: () => at });
  const usage = (percent) => fs.writeFileSync(path.join(s.appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': { codex: { installed: true, report: { status: 'ok', observedAt: at / 1000, windows: [{ id: 'week', short: 'w', long: 'week', percent, resetsAt: at / 1000 + 86400 }] } } } }));
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  const { seq } = await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'look at this next' });
  updateRun(s.appHome, s.id, (r) => { r.waiting = [{ seq, to: 'build' }]; });
  const sent = () => s.sent('build').split('look at this next').length - 1;
  const first = sent();
  usage(100);
  s.busy('build', false);
  await s.tick();
  assert.equal(sent(), first + 1, 'at once: it is known that nothing will be switched now');
  at += 3 * 60_000;
  usage(100);
  await s.tick();
  assert.equal(sent(), first + 1);
  assert.equal(s.posts().filter((p) => /was not switched[^]*quota of codex/.test(p.text)).length, 1);
  assert.equal(s.ops.length, 0);
  usage(10);
  await s.tick();
  assert.equal(s.runs('build'), 'codex default default');
});

test('switch: the chat switched, but its answer never came: it is asked what it runs, and the board does not say that it refused', async () => {
  const s = await quest();
  await s.add('build');
  await s.call('swarm_read', {});
  s.chat[s.members().build.chatId].mute = true;
  const r = await s.switch('build', 'codex', 'default', 'default');
  assert.deepEqual([r.switched.length, r.skipped], [1, []]);
  assert.equal(s.runs('build'), 'codex default default');
  assert.equal(s.posts().filter((p) => /was not switched/.test(p.text)).length, 0);
});

test('switch: a chat that is open in its own terminal screen is waited for', async () => {
  const s = await quest();
  await s.add('build');
  await s.call('swarm_read', {});
  s.chat[s.members().build.chatId].refuse = 'herdr-chat-host: Cannot switch provider while Claude is open in its terminal UI.';
  const r = await s.switch('build', 'codex', 'default', 'default');
  assert.deepEqual([r.waits.length, r.skipped], [1, []]);
});

test('switch: a new agent of the same name has nothing to do with a switch that waited for the one before it', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  await s.call('swarm_kill', { name: 'build' });
  await s.add('build');
  assert.equal(s.runs('build'), 'codex default default', 'it starts so');
  await s.tick();
  assert.equal(s.switched().length, 0);
  assert.equal(s.run().switches.waiting.length, 0);
});

test('switch: a builder whose step is sent back gets what the person chose meanwhile, before its new brief', async () => {
  const s = chats(await running());
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/a.js': 'a\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check', `NOT VERIFIED ${a.head()} step 1: it breaks`, { kind: 'review' });
  updateRun(s.appHome, s.id, (r) => { r.switches = { ...agents.switchesOf(r), lines: { build: { ...TO_CODEX } } }; });
  let ran = null;
  s.slow = async () => { ran = s.sent('build').includes('mend it'); };
  const again = await s.call('swarm_add', { name: 'build', brief: 'mend it', task: 't', step: '1', lane: 'builder' }, 'housec');
  assert.equal(again.again, true);
  assert.equal(s.runs('build'), 'codex default default');
  assert.equal(ran, false, 'the switch came first');
  assert.match(s.sent('build'), /mend it/);
});

test('switch: not during a pause, and at Resume before anybody is woken', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  await s.make('t77').pause(s.id, { terminal: 't77' });
  s.busy('build', false);
  await s.tick();
  assert.equal(s.ops.length, 0);
  await s.make('t77').pause(s.id, { terminal: 't77', resume: true });
  assert.equal(s.runs('build'), 'codex default default');
});

test('switch: one that is finished is refused with the reason, its post stays unused, and a new brief makes it possible', async () => {
  const s = await quest();
  await s.add('read', { workspace: 'reviewer' });
  await s.post('read', 'I read it all');
  const word = await s.choose('read', 'claude', 'haiku', 'medium');
  await assert.rejects(s.call('swarm_switch', word), /@read was not switched: it said in #\d+ that it is finished/);
  assert.equal(s.run().switches, undefined);
  await s.add('read-2', { workspace: 'reviewer' });
  assert.equal(s.runs('read-2'), 'claude sonnet low');
  const r = await s.call('swarm_switch', word);
  assert.deepEqual([r.switched.map((x) => x.name), r.skipped.map((x) => x.name)], [['read-2'], ['read']]);
});

test('switch: one that finished while its switch waited is left alone, and the board says so', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  await s.post('build', 'built it');
  s.busy('build', false);
  await s.tick();
  assert.equal(s.ops.length, 0);
  assert.match(s.posts().at(-1).text, /@build was not switched to codex default default[^]*finished/);
  assert.equal(s.run().switches.waiting.length, 0);
});

test('switch: only the person\'s post, only the coordinator, only once, and never the coordinator itself', async () => {
  const s = await quest();
  await s.add('build');
  const want = { name: 'build', provider: 'codex', model: 'default', effort: 'default' };
  const line = '@coordinator\nswitch @build: codex default default.';
  const { seq: agents } = await s.call('swarm_post', { from: 'build', to: ['coordinator'], text: line }, 'build');
  await assert.rejects(s.call('swarm_switch', { ...want, person_post: agents }), /not a post by the person/);
  const { seq: own } = await s.call('swarm_post', { from: 'coordinator', to: [], text: line });
  await assert.rejects(s.call('swarm_switch', { ...want, person_post: own }), /not a post by the person/);
  const person_post = await s.say(line);
  await assert.rejects(s.call('swarm_switch', { ...want, person_post }, 'build'), /coordinator only/);
  await assert.rejects(s.call('swarm_switch', { ...want, person_post, model: 'gpt' }), /codex default default/);
  await assert.rejects(s.call('swarm_switch', { ...want, name: 'coordinator', person_post }), /coordinator cannot be switched/);
  await assert.rejects(s.call('swarm_switch', { ...want, name: 'all', person_post }), /all/);
  assert.equal(s.ops.length, 0);
  await s.call('swarm_switch', { ...want, person_post });
  await assert.rejects(s.call('swarm_switch', { ...want, person_post }), /already/);
  assert.equal(s.ops.length, 1);
  await assert.rejects(s.call('swarm_switch', { name: 'build', provider: 'claude', effort: 'low', reason: 'x' }), /person_post/);
});

test('switch: with "anyone" the coordinator picks, and that stands as its decision', async () => {
  const s = await quest();
  await s.add('build');
  const { person_post } = await s.choose('build', 'anyone', '', '', 'Pick one with quota left');
  await s.call('swarm_switch', { name: 'build', provider: 'claude', model: 'sonnet', effort: 'max', person_post, reason: 'most quota left' });
  assert.equal(s.runs('build'), 'claude sonnet max');
  const { decision } = s.posts().find((p) => p.kind === 'decision');
  assert.equal(decision.kind, 'made');
  assert.match(decision.what, /@build runs with claude sonnet max/);
  assert.match(decision.why, /most quota left/);
});

test('switch: a chat that refuses: the reason is told, the line and the post stay used, and the agent goes on as it was', async () => {
  const s = await quest();
  await s.add('build');
  await s.call('swarm_read', {});
  s.chat[s.members().build.chatId].refuse = 'herdr-chat-host: codex is not installed';
  const r = await s.switch('build', 'codex', 'default', 'default');
  assert.match(r.skipped[0].reason, /codex is not installed/);
  assert.equal(s.runs('build'), 'claude opus high');
  assert.match(s.posts().at(-1).text, /codex is not installed/);
  await assert.rejects(s.call('swarm_switch', { name: 'build', provider: 'codex', model: 'default', effort: 'default', person_post: r.person_post }), /already/);
  await s.add('build-2');
  assert.equal(s.runs('build-2'), 'codex default default');
});

test('switch: three in one message, one of them impossible: two are carried out and one says why', async () => {
  const s = await quest();
  await s.add('build');
  await s.add('read', { workspace: 'reviewer' });
  await s.post('read', 'read it');
  const post = await s.say({ agent: 'build', maker: 'codex', model: 'default', effort: 'default' }, { agent: 'read', maker: 'claude', model: 'opus', effort: 'high' }, { agent: 'check', maker: 'claude', model: 'sonnet', effort: 'max' });
  const one = (name, provider, model, effort) => s.call('swarm_switch', { name, provider, model, effort, person_post: post });
  assert.equal((await one('build', 'codex', 'default', 'default')).switched.length, 1);
  await assert.rejects(one('read', 'claude', 'opus', 'high'), /finished/);
  assert.match((await one('check', 'claude', 'sonnet', 'max')).note, /starts with claude sonnet max/);
});

test('switch: one that stopped at its limit goes on by itself, also in the same program', async () => {
  const s = await quest();
  await s.add('build');
  await s.call('swarm_read', {});
  for (const [maker, model, effort] of [['codex', 'default', 'default'], ['codex', 'gpt-6', 'low']]) {
    s.chat[s.members().build.chatId].limit = true;
    const r = await s.switch('build', maker, model, effort);
    assert.equal(r.switched[0].continueNow, true);
  }
  assert.equal(s.ops[0].continueNow, true);
  assert.equal(s.sent('build').split('\n').filter((l) => l === 'Continue.').length, 1);
});

test('switch: a switch that comes while the agent is being started reaches it too', async () => {
  const s = await quest();
  let r = null;
  s.hooks['hc run'] = async () => { if (!r) { r = true; r = await s.switch('build', 'codex', 'default', 'default'); } return null; };
  await s.add('build');
  assert.match(r.note, /not at work/);
  await s.tick();
  assert.equal(s.runs('build'), 'codex default default');
});

test('switch: somebody who was added later, and is not in the plan, is switched too, and a second one gets the same', async () => {
  const s = await quest();
  await s.add('help', { provider: 'claude', model: 'opus', effort: 'high', reason: 'more hands' });
  await s.switch('help', 'codex', 'default', 'default');
  assert.equal(s.runs('help'), 'codex default default');
  await s.add('help-2');
  assert.equal(s.runs('help-2'), 'codex default default');
  await assert.rejects(s.switch('nobody', 'claude', 'opus', 'high'), /nobody in this quest has that name/);
});

test('switch: the coordinator\'s own switch gives way to a choice of the person that waits', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  const { person_post } = await s.switch('build', 'claude', 'sonnet', 'low');
  const r = await s.call('swarm_switch', { name: 'build', provider: 'codex', reason: 'quota' });
  assert.match(r.skipped[0].reason, new RegExp(`the person chose claude sonnet low for it in #${person_post}`));
  assert.equal(s.ops.length, 0);
});

// ---- Who tests what: one fixed line in the plan ----

const TESTED = (line, more = {}) => planText({ steps: THREE_STEPS, quests: TWO, ...more }).replace('## Agents\n', `## Agents\n${line}\n\n`).replace('- read (researcher)', '- check-b (tester): claude sonnet high, because it reads faster\n- read (researcher)');

test('plan: the line for who tests what, as the skill writes it, passes swarm_propose and is read', async () => {
  const page = fs.readFileSync(new URL('../skill/quest/evidence.md', import.meta.url), 'utf8');
  const line = /`((?:- )?tests: [^`]*)`/.exec(page)[1].replace('@test-a 2, 5', '@check 2, 3').replace('@test-b 1, 3', '@check-b 1');
  const s = await proposed({}, async (s) => fs.writeFileSync(s.planFile, TESTED(line)));
  assert.deepEqual(agents.testersIn(s.file()), { tests: { check: ['2', '3'], 'check-b': ['1'] }, odd: [] });
});

test('plan: the line that says who tests what is read, also with other marks, and a plan without it still works', () => {
  assert.deepEqual(agents.testersIn(TESTED('tests: @check 1, 3; @check-b 2')), { tests: { check: ['1', '3'], 'check-b': ['2'] }, odd: [] });
  assert.deepEqual(agents.testersIn(TESTED('Tests: `@check` step 1 and 3; @Check-b 2.')).tests, { check: ['1', '3'], 'check-b': ['2'] });
  assert.equal(agents.testersIn(planText()), null);
  assert.equal(agents.testersIn(TESTED('Tests: we run all of them')), null, 'words that only begin like it');
  assert.equal(agents.testersIn('no plan at all'), null);
  assert.deepEqual(agents.agentFailures(planText()), [], 'an older plan');
  assert.deepEqual(agents.agentFailures(TESTED('tests: @check 1, 3; @check-b 2')), []);
  assert.deepEqual(agents.parseAgents(TESTED('tests: @check 1, 3; @check-b 2')).odd, []);
});

test('plan: a line about testers that cannot be right is refused before the person sees the plan', () => {
  const wrong = (line) => agents.agentFailures(TESTED(line)).join('\n');
  assert.match(wrong('tests: @nobody 1'), /@nobody[^]*no line in "## Agents"/);
  assert.match(wrong('tests: @build 1'), /@build[^]*builder[^]*does not check/);
  assert.match(wrong('tests: @check 9'), /step 9[^]*not in the plan/);
  assert.match(wrong('tests: @check the first one'), /not readable at "@check the first one"/);
  assert.match(wrong('tests: @check 1; @check 2'), /@check twice/);
});

// ---- The same model for who builds and who checks ----

const WARNED = /same model/;
test('warn: a checker that gets the model of the builder it checks: it is switched, and the answer and the board say so', async () => {
  const s = await quest(TESTED('tests: @check 1, 3; @check-b 2'));
  const same = await s.switch('check', 'claude', 'opus', 'max');
  assert.match(same.warning, /@check[^]*@build[^]*same model/);
  assert.match(s.posts().at(-1).text, WARNED);
  const other = await s.switch('check', 'claude', 'sonnet', 'high');
  assert.equal(other.warning, undefined);
  assert.doesNotMatch(s.posts().at(-1).text, WARNED);
  await s.add('check', { step: '3', lane: 'checker' }).catch(() => {});
});

test('warn: a builder that gets the model of who checks it, and only of who tests its steps', async () => {
  const two = TESTED('tests: @check 1; @check-b 2, 3').replace('### Step 1: part-1\n- owner: build\n', '### Step 1: part-1\n- owner: make\n').replace('- read (researcher)', '- make (builder): claude haiku high, because it is small\n- read (researcher)');
  const s = await quest(two);
  assert.equal((await s.switch('make', 'claude', 'sonnet', 'high')).warning, undefined, 'the one on sonnet tests other steps');
  assert.match((await s.switch('make', 'claude', 'opus', 'high')).warning, /@check /);
  assert.match((await s.switch('build', 'claude', 'sonnet', 'high')).warning, /@check-b/);
});

test('warn: also for a reviewer, a prover and a judge, and in a plan that does not say who tests what', async () => {
  const more = ['look (reviewer)', 'prove (prover)', 'weigh (judge)'].map((a) => `- ${a}: claude haiku high, because it sees more`).join('\n');
  const s = await quest(planText().replace('- read (researcher)', `${more}\n- read (researcher)`));
  for (const name of ['look', 'prove', 'weigh']) assert.match((await s.switch(name, 'claude', 'opus', 'high')).warning, new RegExp(`@${name} [^]*@build`));
  assert.equal((await s.switch('read', 'claude', 'opus', 'high')).warning, undefined, 'one who only reads checks nobody');
});

test('warn: the coordinator\'s own switch says it too', async () => {
  const s = await quest(planText().replace('- read (researcher)', '- check-b (tester): claude sonnet high, because it reads faster\n- read (researcher)'));
  await s.add('build');
  const r = await s.call('swarm_switch', { name: 'build', model: 'sonnet', reason: 'opus is slow today' });
  assert.match(r.switched[0].warning, /@check-b[^]*@build[^]*same model/);
});

// ---- Quota: of one model, or of all of a maker's ----

/** What the usage panel saved. `windows`: { claude: { week: 10, 'weekly_scoped:opus': 100 } }, in percent. */
const usageOf = (s, windows) => {
  const sec = Date.now() / 1000;
  const bucket = (all) => ({ installed: true, report: { status: 'ok', observedAt: sec - 60, windows: Object.entries(all).map(([id, percent]) => ({ id, short: id, long: id, percent, resetsAt: sec + 3600 })) } });
  fs.writeFileSync(path.join(s.appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': Object.fromEntries(Object.entries(windows).map(([p, all]) => [p, bucket(all)])) }));
};

test('switch: a model without quota is refused by its name, its post can be used later, and the maker\'s other models work', async () => {
  const s = await quest();
  await s.add('build');
  await s.add('read', { workspace: 'reviewer' });
  usageOf(s, { claude: { week: 10, 'weekly_scoped:opus': 100 } });
  const word = await s.choose('read', 'claude', 'opus', 'high');
  await assert.rejects(s.call('swarm_switch', word), /@read was not switched: the quota of claude \(weekly_scoped:opus\) is used up[^]*can still be used/);
  assert.equal((await s.switch('build', 'claude', 'sonnet', 'high')).switched.length, 1);
  usageOf(s, { claude: { week: 10 } });
  assert.equal((await s.call('swarm_switch', word)).switched.length, 1);
});

test('switch: the coordinator\'s own switch to a named model or maker without quota is skipped with the reason, and another model of that maker works', async () => {
  const s = await quest();
  await s.add('read', { workspace: 'reviewer' });
  usageOf(s, { claude: { week: 10, 'weekly_scoped:opus': 100 }, codex: { week: 100 } });
  const own = (args) => s.call('swarm_switch', { name: 'read', reason: 'its quota is used up', ...args });
  assert.match((await own({ model: 'opus' })).skipped[0].reason, /quota of claude/);
  assert.match((await own({ provider: 'codex' })).skipped[0].reason, /quota of codex/);
  assert.equal(s.ops.length, 0);
  assert.equal((await own({ model: 'haiku' })).switched.length, 1);
});

// ---- Before the approval: the choice goes into the plan itself ----

/** A quest whose plan is proposed and waits for the person, with one who reads. `more` is what happens before that. */
const proposed = async (plan = {}, more = async () => {}) => {
  const s = chats(await setup(plan).start());
  await s.add('read', { workspace: 'reviewer', provider: 'claude', model: 'sonnet', effort: 'low', role: 'researcher' });
  await more(s);
  const r = await s.call('swarm_propose');
  assert.deepEqual(r.failures ?? [], []);
  s.file = () => fs.readFileSync(s.planFile, 'utf8');
  s.versions = async () => (await s.call('swarm_read', {})).versions;
  return s;
};
const shaOf = (text) => createHash('sha256').update(text).digest('hex');

test('plan: only the line of that agent changes, with the reason, and what went on below it goes too', () => {
  const text = TESTED('tests: @check 1, 3; @check-b 2').replace('because it finds what others miss', 'because it finds what others miss,\n  and it is slow');
  const now = agents.withLine(text, 'check', { provider: 'codex', model: 'default', effort: 'default' }, 'the person chose it in #9');
  assert.deepEqual(changedLines(text, now).map((l) => l.sign + l.text), ['-- check (verifier): claude opus high, because it finds what others miss,', '-  and it is slow', '+- check (verifier): codex default default, because the person chose it in #9']);
  assert.equal(agents.withLine(text, 'nobody', TO_CODEX, 'x'), null);
  assert.equal(agents.withLine('no plan', 'check', TO_CODEX, 'x'), null);
  const marked = text.replace('- check (verifier): claude', '- **@check** (verifier): `claude').replace('opus high, because it finds', 'opus` high, because it finds');
  assert.equal(agents.parseAgents(agents.withLine(marked, 'check', TO_CODEX, 'x')).agents.check.provider, 'codex');
});

test('switch: before the approval it is a new version of the plan that nobody has to answer, and the person can approve that one', async () => {
  const s = await proposed();
  const before = s.file();
  const seen = shaOf(before);
  const r = await s.switch('build', 'codex', 'default', 'default', 'other eyes');
  assert.match(s.file(), /^- build \(builder\): codex default default, because the person chose it in #\d+: other eyes$/m);
  assert.equal(changedLines(before, s.file()).length, 2);
  assert.equal(r.plan.version, 2);
  assert.deepEqual((await s.versions()).not_answered, []);
  assert.equal(s.plan().council.state, 'awaiting_approval');
  const told = s.posts().filter((p) => p.seq > r.person_post).map((p) => p.text).join('\n');
  assert.match(told, /v2[^]*nobody has to answer[^]*\+ - build \(builder\): codex/, 'the team sees it');
  assert.match(told, /asked again because a switch changed the plan file/, 'and the person is asked again');
  await assert.rejects(s.srv.approve(s.id, { sha: seen }), /changed after you opened it/, 'nobody approves what they have not seen');
  await s.srv.approve(s.id, { sha: shaOf(s.file()) });
  assert.equal(s.plan().agents.build.provider, 'codex');
  await s.add('build');
  assert.equal(s.runs('build'), 'codex default default');
});

test('switch: before the approval a line that somebody writes at that very moment is never taken as proposed', async (t) => {
  const s = await proposed();
  const link = fs.linkSync;
  t.mock.method(fs, 'linkSync', (from, to) => { link(from, to); if (to === s.planFile) fs.appendFileSync(to, 'Slipped in\n'); });
  await s.switch('build', 'codex', 'default', 'default');
  t.mock.restoreAll();
  assert.match(s.file(), /Slipped in/);
  await assert.rejects(s.srv.approve(s.id), /not awaiting approval/);
  assert.match((await s.call('swarm_propose')).failures.join('\n'), /Slipped in/);
});

test('switch: before the approval one that is there is switched too, also when it has said that it is done', async () => {
  const s = await proposed({}, async (s) => { await s.post('read', 'I read all of it'); });
  const r = await s.switch('read', 'claude', 'haiku', 'medium');
  assert.equal(r.switched.length, 1);
  assert.equal(s.runs('read'), 'claude haiku medium');
  assert.match(s.file(), /^- read \(researcher\): claude haiku medium/m);
  await assert.rejects(s.call('swarm_switch', { name: 'read', provider: 'claude', model: 'haiku', effort: 'medium', person_post: r.person_post }), /used for @read already/);
});

test('switch: before the approval lines nobody has sent stay unsent, and open changes stay open', async () => {
  const s = await proposed();
  await s.call('swarm_post', { from: 'read', to: ['coordinator'], text: 'v1 change, step 2 has no owner' }, 'read');
  fs.writeFileSync(s.planFile, s.file().replace('# Plan\n', '# Plan\nA line by somebody\n'));
  await s.switch('build', 'codex', 'default', 'default');
  assert.match(s.file(), /A line by somebody/);
  const { failures } = await s.call('swarm_propose');
  assert.match(failures.join('\n'), /A line by somebody/);
  assert.doesNotMatch(failures.join('\n').split('What differs:')[1].split('To keep')[0], /codex/, 'the switch itself was sent');
  assert.match(failures.join('\n'), /step 2 has no owner/);
});

test('switch: before the approval without a version yet only the plan file changes, and one that is not in the plan is kept beside it', async () => {
  const s = chats(await setup().start());
  await s.add('look', { workspace: 'reviewer', provider: 'claude', model: 'sonnet', effort: 'low', role: 'researcher' });
  s.file = () => fs.readFileSync(s.planFile, 'utf8');
  const r = await s.switch('build', 'codex', 'default', 'default');
  assert.equal(r.plan.version, undefined);
  assert.match(s.file(), /^- build \(builder\): codex/m);
  assert.match(s.posts().at(-1).text, /@build starts with codex default default/);
  const file = s.file();
  await s.switch('look', 'claude', 'haiku', 'medium');
  assert.deepEqual([s.runs('look'), s.file()], ['claude haiku medium', file]);
  await assert.rejects(s.switch('nobody', 'claude', 'haiku', 'medium'), /nobody in this quest has that name/);
});

test('switch: before the approval a plan file that is gone stops it, and nothing is used up', async () => {
  const s = await proposed();
  const text = s.file();
  fs.rmSync(s.planFile);
  const word = await s.choose('build', 'codex', 'default', 'default');
  await assert.rejects(s.call('swarm_switch', word), /plan file[^]*can still be used/);
  fs.writeFileSync(s.planFile, text);
  assert.equal((await s.call('swarm_switch', word)).plan.version, 2);
});

test('switch: rivals and their judge are refused as today, before the approval and after it', async () => {
  const plan = planText({ steps: [{ id: 1, owner: 'red' }] }).replace('## Agents\n', '## Recipe\n- kind: build\n- others depend on: none\n- rivals: how posts are stored. Agents: red, blue. Judge: umpire. Why: every quest reads the format. Cost: about three times one builder\n\n## Agents\n- red (builder): claude opus high, because it is hard\n- blue (builder): claude sonnet high, because it differs\n- umpire (judge): claude haiku high, because it made none\n');
  const s = chats(await setup(plan).start({ recipe: 'build' }));
  const word = await s.choose('umpire', 'claude', 'opus', 'high');
  await assert.rejects(s.call('swarm_switch', word), /judge has to be on another model/);
  await s.call('swarm_propose');
  await s.srv.approve(s.id);
  await assert.rejects(s.call('swarm_switch', word), /judge has to be on another model/);
  assert.match((await s.switch('umpire', 'claude', 'fable', 'high')).note, /claude fable high/);
});

test('switch: after the approval it does not touch the plan file, so a yes to something new still counts', async () => {
  const s = chats(await running());
  s.write(GROWN);
  await s.side('add');
  const { seq } = s.posts().findLast((p) => p.decision?.kind === 'ask');
  await s.switch('build', 'codex', 'default', 'default');
  const yes = await s.make('t77').personPost(s.id, `#${seq} yes`, { terminal: 't77', to: ['coordinator'] });
  assert.ok((await s.side('add', { person_post: yes.seq })).added);
});

// ---- A question the person answered in the coordinator's chat ----

test('chat: a question works before the approval, and one answered in the coordinator\'s chat is closed as that, not as the person\'s post', async () => {
  const s = await proposed();
  const { seq } = await s.call('swarm_decide', { kind: 'ask', what: 'Which colours first?', why: 'it is a matter of taste', default: 'the page' });
  const r = await s.call('swarm_decide', { kind: 'answered', answers: seq, in_chat: 'the charts, please', what: 'the charts come first' });
  assert.deepEqual(r.open, []);
  const post = s.posts().at(-1);
  assert.ok(!post.as_person);
  assert.match(post.text, /#\d+ was answered in the coordinator's chat[^]*not a post by the person[^]*"the charts, please"/);
  assert.match(decisions.decisionBlocks(s.posts()).answered[0], /in the coordinator's chat[^]*the charts, please/);
  await assert.rejects(s.call('swarm_decide', { kind: 'answered', answers: seq, in_chat: 'again', what: 'x' }), /no open question/);
  await assert.rejects(s.call('swarm_decide', { kind: 'answered', answers: seq, in_chat: 'x', person_post: 1, what: 'x' }), /one of the two/);
});

test('chat: an answer in the chat is never the yes that a tool asks for', async () => {
  const s = chats(await running());
  s.write(GROWN);
  await s.side('add');
  const { seq } = s.posts().findLast((p) => p.decision?.kind === 'ask');
  await assert.rejects(s.call('swarm_decide', { kind: 'answered', answers: seq, in_chat: 'yes', what: 'add it' }), /own answer[^]*Quest panel/);
  assert.equal(decisions.decisionsOf(s.posts()).open.length, 1);
});

// ---- What the Quest panel gets ----

const planNow = async (s) => (await s.srv.runStudioSnapshot({ swarm_id: s.id })).selected.planNow;

test('panel: before the approval it says who has read which version, and what each agent of the plan runs', async () => {
  const s = await proposed(TESTED('tests: @check 1, 3; @check-b 2'));
  const first = await planNow(s);
  assert.deepEqual(first.version, { n: 1, asks: 1, asked: [], read: [] }, 'the first plan asks nobody');
  assert.deepEqual(first.steps, [
    { id: '1', after: [], builders: ['build'], testers: ['check'] },
    { id: '2', after: ['1'], builders: ['build'], testers: ['check-b'] },
    { id: '3', after: [], builders: ['build'], testers: ['check'] },
  ]);
  assert.deepEqual(first.lines.check, { role: 'verifier', provider: 'claude', model: 'opus', effort: 'high', by: 'plan' });
  assert.deepEqual([first.waiting, first.designReady], [[], null]);
  const mine = path.join(s.tmp, 'mine.md');
  fs.writeFileSync(mine, s.file().replace('# Plan\n', '# Plan\nMore words\n'));
  await s.call('swarm_plan', { title: 'Q', change: 'more words', change_file: mine, on: 1 });
  assert.deepEqual((await planNow(s)).version, { n: 2, asks: 2, asked: ['read'], read: [] });
  await s.call('swarm_post', { from: 'read', to: ['coordinator'], text: 'v2 fine, I read step 1' }, 'read');
  await s.switch('check', 'codex', 'default', 'default');
  const now = await planNow(s);
  assert.deepEqual(now.version, { n: 3, asks: 2, asked: ['read'], read: ['read'] }, 'a switch asks nobody again');
  assert.equal(now.lines.check.provider, 'codex');
});

test('panel: while it runs it says who chose what, and which switch waits for what', async () => {
  const s = await quest();
  await s.add('build');
  s.busy('build');
  const r = await s.switch('build', 'codex', 'default', 'default', 'other eyes');
  const picked = await s.say({ agent: 'read', maker: 'anyone' });
  await s.call('swarm_switch', { name: 'read', provider: 'claude', model: 'haiku', effort: 'medium', person_post: picked });
  const { lines, waiting, version, steps } = await planNow(s);
  assert.equal(version, null, 'nobody answers a plan that is approved');
  assert.deepEqual(lines.build, { role: 'builder', provider: 'codex', model: 'default', effort: 'default', by: 'person', post: r.person_post, why: 'other eyes' });
  assert.deepEqual([lines.read.by, lines.check.by], ['coordinator', 'plan']);
  assert.equal(waiting.length, 1);
  const { at, ...rest } = waiting[0];
  assert.ok(at > 0);
  assert.deepEqual(rest, { name: 'build', line: 'build', to: { provider: 'codex', model: 'default', effort: 'default' }, post: r.person_post, why: 'other eyes', reason: 'turn' });
  await s.make('t77').pause(s.id, { terminal: 't77' });
  assert.equal((await planNow(s)).waiting[0].reason, 'paused');
  assert.deepEqual(steps[0].testers, [], 'a plan that does not say who tests what');
});

test('panel: in a plan without the line about testers, whoever took a check is its tester; and a plan that is gone stops nothing', async () => {
  const s = chats(await running());
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/a.js': 'a\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  assert.deepEqual((await planNow(s)).steps[0].testers, ['check']);
  const t = await proposed();
  fs.rmSync(t.planFile);
  assert.match((await planNow(t)).error, /plan file/);
});

test('wake: what the person chose after an agent had finished comes before the brief that wakes it, and there is one brief', async () => {
  const s = chats(await running());
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/a.js': '1\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  assert.equal((await s.switch('build', 'claude', 'haiku', 'medium', 'It is small')).skipped.length, 1, 'it has finished its lane');
  await s.post('check', `NOT VERIFIED ${a.head()} step 1: it breaks`, { kind: 'review' });
  s.slow = () => { assert.doesNotMatch(s.sent('build'), /came back to you/, 'its chat gets no brief before the switch'); };
  await s.tick();
  assert.equal(s.runs('build'), 'claude haiku medium');
  assert.equal(s.lists().tasks[0].lanes.builder.state, 'running');
  assert.equal(s.sent('build').split('came back to you').length, 2);
  assert.equal(s.switched().length, 1);
});

test('word: the report lists a switch as decided for the person only when they did not choose it', () => {
  const post = (seq, more) => ({ seq, ts: seq, from: 'coordinator', kind: 'switched', text: `switch ${seq}`, ...more });
  const { decided } = decisions.decisionBlocks([post(1, { decision: { person_post: 9 } }), post(2, {}), post(3, { decision: { provider: 'codex' } })], { switches: true });
  assert.deepEqual(decided.map((l) => l.match(/^- #(\d+)/)[1]), ['2', '3']);
});

test('switch: a pause of one side quest holds the switch of its own agent, and no other', async () => {
  const s = chats(await running({ quests: TWO.map(({ after, ...q }) => q) }));
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await s.add('build-2', { step: '3', lane: 'builder' }, 'trustc');
  for (const name of ['build', 'build-2']) s.busy(name);
  assert.equal((await s.switch('build', 'claude', 'haiku', 'medium')).waits.length, 2, 'both start from the line of build');
  await s.make('t77').pause(s.id, { terminal: 't77', sideQuest: 'The house' });
  for (const name of ['build', 'build-2']) s.busy(name, false);
  await s.tick();
  assert.deepEqual([s.runs('build'), s.runs('build-2')], ['claude opus high', 'claude haiku medium']);
});

test('switch: an answer that never came, from the same maker: the chat is asked for its model', async () => {
  const s = await quest();
  await s.add('build');
  await s.call('swarm_read', {});
  s.chat[s.members().build.chatId].mute = true;
  const r = await s.switch('build', 'claude', 'haiku', 'high');
  assert.deepEqual([r.switched.length, r.skipped], [1, []]);
  assert.match(s.runs('build'), /^claude haiku/);
});

test('switch: the board says that somebody starts with the new line only when nobody is at work for it', async () => {
  const s = await quest();
  await s.add('build');
  await s.switch('build', 'claude', 'haiku', 'medium');
  assert.equal(s.posts().filter((p) => /starts with/.test(p.text)).length, 0);
});

// ---- A job the agent started: a switch to another maker would end it ----

const JOB = { id: 'b1', label: 'the "long"\n\u202etest run', kind: 'shell', status: 'running', startedAt: 1 };
/** Stand-in chats that also say which jobs run: s.jobs(name, [task]), and s.jobs(name, null) for a chat that does not answer. */
function withJobs(s) {
  const plain = s.hooks['host inspect'];
  const of = {};
  s.jobs = (name, tasks) => { of[s.members()[name].chatId] = tasks; };
  s.hooks['host inspect'] = (args) => {
    const tasks = of[args[args.indexOf('--chat') + 1]];
    if (tasks === null) return { code: 1, stdout: '', stderr: 'timed out' };
    const { state } = JSON.parse(plain(args).stdout);
    return said({ state: { ...state, tasks: state.provider === 'claude' ? tasks ?? [] : [] } });
  };
  s.soon = () => updateRun(s.appHome, s.id, (r) => { for (const w of r.switches.waiting) delete w.askAt; }); // the time until it is asked again has passed
  s.lines = () => s.posts().filter((p) => /a job it started still runs/.test(p.text));
  return s;
}
/** A quest with such chats, and one builder in it. */
async function working(plan, opts) {
  const s = withJobs(await quest(plan, opts));
  await s.add('build');
  return s;
}

test('job: one at rest whose own job still runs is not switched to another maker before the job has ended, however long that takes', async () => {
  let at = Date.now();
  const s = await working({}, { now: () => at });
  s.jobs('build', [{ ...JOB, id: 'b0', status: 'done' }, JOB]);
  const r = await s.switch('build', 'codex', 'default', 'default');
  assert.deepEqual([r.switched, r.skipped, s.ops], [[], [], []]);
  assert.match(r.waits[0].reason, /a job it started still runs/);
  assert.equal((await planNow(s)).waiting[0].reason, 'job');
  for (let i = 0; i < 4; i++) { at += 60 * 60_000; await s.tick(); }
  assert.equal(s.ops.length, 0);
  assert.equal(s.lines().length, 1, 'told once');
  assert.match(s.lines()[0].text, new RegExp(`^@build [^\\n]*codex default default[^\\n]*#${r.person_post}[^\\n]*"the 'long' test run"[^\\n]*$`));
  s.jobs('build', [{ ...JOB, status: 'failed' }]);
  at += 60_000;
  await s.tick();
  assert.equal(s.runs('build'), 'codex default default');
  assert.equal(s.run().switches.waiting.length, 0);
});

test('job: one that was at work when the person chose waits for its job too, and that is told once, also when it works again in between', async () => {
  const s = await working();
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  s.jobs('build', [JOB]);
  assert.equal(s.lines().length, 0);
  s.busy('build', false);
  await s.tick();
  assert.deepEqual([s.ops.length, s.lines().length, (await planNow(s)).waiting[0].reason], [0, 1, 'job']);
  s.busy('build');
  await s.tick();
  assert.equal((await planNow(s)).waiting[0].reason, 'turn');
  s.busy('build', false);
  await s.make('t1').tick();
  assert.deepEqual([s.ops.length, s.lines().length], [0, 1]);
  s.jobs('build', []);
  s.soon();
  await s.tick();
  assert.equal(s.runs('build'), 'codex default default');
});

test('job: the board names three of the jobs, and says how many more there are', async () => {
  for (const [n, said] of [[3, /\("job 1", "job 2", "job 3"\)/], [5, /\("job 1", "job 2", "job 3" and 2 more\)/]]) {
    const s = await working();
    s.jobs('build', Array.from({ length: n }, (_, i) => ({ ...JOB, id: `b${i}`, label: `job ${i + 1}` })));
    await s.switch('build', 'codex', 'default', 'default');
    assert.match(s.lines()[0].text, said);
    const { skipped } = await s.call('swarm_switch', { name: 'build', provider: 'agy', reason: 'quota' });
    assert.match(skipped[0].reason, /it gets that when the job it started has ended/);
  }
});

test('job: within the same maker it is switched at once, as the job goes on', async () => {
  const s = await working();
  s.jobs('build', [JOB]);
  const r = await s.switch('build', 'claude', 'sonnet', 'low');
  assert.equal(r.switched.length, 1);
  assert.equal(s.lines().length, 0);
});

test('job: posts to the agent are not held up by the wait', async () => {
  const s = await working();
  s.jobs('build', [JOB]);
  await s.switch('build', 'codex', 'default', 'default');
  await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'look at this next' });
  assert.match(s.sent('build'), /look at this next/);
  assert.equal(s.ops.length, 0);
});

test('job: a chat that does not answer is switched when two minutes are over, and one that just said that a job runs is asked again first', async () => {
  let at = Date.now();
  const s = await working({}, { now: () => at });
  s.jobs('build', null);
  const op = s.hooks['host op'];
  s.hooks['host op'] = (args) => { s.jobs('build', []); return op(args); };
  assert.equal((await s.switch('build', 'codex', 'default', 'default')).switched.length, 0);
  at += 60_000;
  await s.tick();
  assert.equal(s.ops.length, 0);
  at += 60_000;
  await s.tick();
  assert.equal(s.ops.length, 1);

  const t = await working({}, { now: () => at });
  t.jobs('build', [JOB]);
  await t.switch('build', 'codex', 'default', 'default');
  t.jobs('build', null);
  at += 60_000;
  await t.tick();
  assert.equal(t.ops.length, 0, 'one look without an answer does not say that the job is over');
  for (let i = 0; i < 2; i++) { at += 60_000; await t.tick(); }
  assert.equal(t.ops.length, 1, 'a chat that hangs can still be switched');
});

test('job: a computer that sleeps while a chat is being asked does not end its job, and two real minutes of silence still do', async () => {
  let at = Date.now();
  const s = await working({}, { now: () => at });
  s.jobs('build', null);
  assert.equal((await s.switch('build', 'codex', 'default', 'default')).switched.length, 0); // one look without an answer
  const inspect = s.hooks['host inspect'];
  let asleep = true;
  s.hooks['host inspect'] = (args) => { if (asleep) { asleep = false; at += 130_000; } return inspect(args); };
  at += 30_000;
  await s.tick();
  assert.deepEqual([asleep, s.ops.length], [false, 0], 'what was slept through is not silence');
  at += 60_000;
  await s.tick();
  assert.equal(s.ops.length, 0);
  at += 60_000;
  await s.tick();
  await s.tick();
  assert.equal(s.ops.length, 1, 'switched once');
});

test('job: the coordinator\'s own switch goes on as before', async () => {
  const s = await working();
  s.jobs('build', [JOB]);
  const r = await s.call('swarm_switch', { name: 'build', provider: 'codex', reason: 'quota' });
  assert.equal(r.switched.length, 1);
});

// ---- A change that is refused at once ----

test('refused: a change that cannot be done is on the board with its reason, once, also when the coordinator tries it again', async () => {
  const s = await quest();
  await s.add('read', { workspace: 'reviewer' });
  await s.post('read', 'I read it all');
  const word = await s.choose('read', 'claude', 'haiku', 'medium');
  const lines = () => s.posts().filter((p) => /^@read was not switched/.test(p.text));
  for (let i = 0; i < 2; i++) await assert.rejects(s.call('swarm_switch', word), /finished/);
  assert.equal(lines().length, 1);
  assert.match(lines()[0].text, new RegExp(`^@read was not switched to claude haiku medium, which the person chose in #${word.person_post}: it said in #\\d+ that it is finished\\. Nothing was changed`));
  assert.deepEqual([lines()[0].from, lines()[0].to, lines()[0].kind], ['coordinator', [], 'system']);
  // A second one of the name is at work: that one is switched, and the board still says why the first is not.
  await s.add('read-2', { workspace: 'reviewer' });
  const r = await s.call('swarm_switch', word);
  assert.deepEqual([r.switched.map((x) => x.name), r.skipped.map((x) => x.name)], [['read-2'], ['read']]);
  assert.match(lines().at(-1).text, /finished\. Whoever starts for @read from now on gets it\.$/);
  await assert.rejects(s.switch('nobody', 'claude', 'opus', 'high'), /nobody in this quest/);
  assert.match(s.posts().at(-1).text, /^@nobody was not switched to claude opus high[^]*nobody in this quest has that name/);
});

test('refused: a model without quota is on the board, and not when the coordinator picked it itself', async () => {
  const at = Date.now();
  const s = await quest({}, { now: () => at });
  await s.add('build');
  fs.writeFileSync(path.join(s.appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': { codex: { installed: true, report: { status: 'ok', observedAt: at / 1000, windows: [{ id: 'week', short: 'w', long: 'week', percent: 100, resetsAt: at / 1000 + 86400 }] } } } }));
  const last = () => s.posts().at(-1).text;
  await assert.rejects(s.switch('build', 'codex', 'default', 'default'), /used up/);
  assert.match(last(), /^@build was not switched to codex default default[^]*used up/);
  const person_post = await s.say({ agent: 'build', maker: 'anyone' });
  await assert.rejects(s.call('swarm_switch', { name: 'build', provider: 'codex', model: 'default', effort: 'default', person_post }), /used up/);
  assert.match(last(), /switch @build: anyone/, 'it can pick another one');
});

test('refused: a call of the coordinator that is wrong is not on the board', async () => {
  const s = await quest();
  await s.add('build');
  const old = await s.choose('build', 'claude', 'haiku', 'medium');
  const word = await s.choose('build', 'codex', 'default', 'default');
  const posts = s.posts().length;
  await assert.rejects(s.call('swarm_switch', old), /newest message/);
  await assert.rejects(s.call('swarm_switch', { ...word, model: 'gpt' }), /exactly what the person chose/);
  await assert.rejects(s.call('swarm_switch', { ...word, person_post: 1 }), /not a post by the person/);
  assert.equal(s.posts().length, posts);
});

test('refused: a plan file that is gone is on the board, and not for a call that is wrong', async () => {
  const s = chats(await setup({}).start());
  fs.rmSync(s.planFile);
  const word = await s.choose('build', 'codex', 'gpt', 'high');
  const posts = s.posts().length;
  await assert.rejects(s.call('swarm_switch', { ...word, effort: 'low' }), /exactly what the person chose/);
  assert.equal(s.posts().length, posts);
  await assert.rejects(s.call('swarm_switch', word), /plan file[^]*can still be used/i);
  assert.match(s.posts().at(-1).text, /^@build was not switched to codex gpt high[^]*plan file/i);
});

// ---- What nothing noticed when it was taken out ----

/** One look of this agent's own tool process, which can show whose it is: the chat's host is this test's process. */
const ownLook = (s, name) => {
  const dir = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  const { terminal, chatId } = s.members()[name];
  fs.writeFileSync(path.join(dir, `${chatId}.json`), JSON.stringify({ chat: chatId, terminal, pid: process.pid, startedAt: 1 }));
  return s.make(terminal, { hostCommandRe: /node/ }).tick();
};

test('switch: an agent\'s own tool process carries out the switch of another agent, and never its own', async () => {
  const s = await quest();
  for (const name of ['build', 'build-2']) { await s.add(name); s.busy(name); }
  assert.equal((await s.switch('build', 'codex', 'default', 'default')).waits.length, 2);
  for (const name of ['build', 'build-2']) s.busy(name, false);
  await ownLook(s, 'build');
  assert.deepEqual([s.runs('build'), s.runs('build-2')], ['claude opus high', 'codex default default']);
  await s.tick();
  assert.equal(s.runs('build'), 'codex default default');
});

/** A quest in which @build is being switched, and that takes `ms`: s.during(fn) runs meanwhile, with the clock that far on. */
async function slowly(ms, during) {
  let at = Date.now();
  const s = await quest({}, { now: () => at });
  await s.add('build');
  await s.add('read', { workspace: 'reviewer' });
  s.typed = (what) => s.sent('build').split(what).length - 1;
  let ran = 0;
  s.slow = async () => { if (!ran++) { at += ms; await during(s); } };
  assert.equal((await s.switch('build', 'codex', 'default', 'default')).switched.length, 1);
  assert.equal(ran, 1);
  return s;
}

test('switch: a post to a chat that is being switched for more than two minutes is typed after that, once', async () => {
  const s = await slowly(2.5 * 60_000, async (s) => {
    await s.call('swarm_post', { from: 'read', to: ['build'], text: 'the file is b.js' }, 'read');
    await s.make('t1').tick();
    assert.equal(s.typed('the file is b.js'), 0, 'its chat takes nothing now');
  });
  await s.tick();
  await s.tick();
  assert.equal(s.typed('the file is b.js'), 1);
});

test('switch: what the person writes to a chat that is being switched is typed after that, once', async () => {
  let said = null;
  const s = await slowly(5000, async (s) => {
    said = await s.make('t77').personPost(s.id, 'make it blue', { terminal: 't77', to: ['build'] });
    assert.equal(s.typed('make it blue'), 0, 'its chat takes nothing now');
  });
  assert.match(said.delivered.find((d) => d.target === 'build').waits, /@build is being switched to another model/);
  s.status('build', 'working');
  fs.writeFileSync(path.join(swarmPaths(s.appHome, s.id).dir, 'alive-build.json'), JSON.stringify({ pid: process.pid, at: Date.now() + 5000 })); // its tool process is there, and would hand over what may wait
  await s.tick();
  await s.tick();
  assert.equal(s.typed('make it blue'), 1, 'also into a turn that runs, as always for the person');
});

test('switch: a quest from before the queue types a post at once, also during a switch, as nothing there would hand it over', async () => {
  const s = await slowly(5000, async (s) => {
    for (const file of ['plan.json', 'approved.json']) {
      const at = path.join(swarmPaths(s.appHome, s.id).dir, file);
      fs.writeFileSync(at, JSON.stringify({ ...JSON.parse(fs.readFileSync(at, 'utf8')), rules: 1 }));
    }
    await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'the file is b.js' });
  });
  assert.equal(s.typed('the file is b.js'), 1);
});

test('switch: a new brief for one that is being switched is typed after that, once', async () => {
  const s = chats(await running());
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/a.js': 'a\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check', `NOT VERIFIED ${a.head()} step 1: it breaks`, { kind: 'review' });
  const typed = () => s.sent('build').split('mend it').length - 1;
  let ran = 0;
  s.slow = async () => {
    if (ran++) return;
    await s.call('swarm_add', { name: 'build', brief: 'mend it', task: 't', step: '1', lane: 'builder' }, 'housec');
    assert.equal(typed(), 0, 'its chat takes nothing now');
  };
  assert.equal((await s.switch('build', 'codex', 'default', 'default')).switched.length, 1);
  assert.equal(ran, 1);
  await s.tick();
  await s.tick();
  assert.equal(typed(), 1);
  assert.match(s.sent('build'), /Work where you did before/);
});

/** A builder whose merged step failed its check: s.again() is the next round for it, by the coordinator of its side quest. */
async function sentBack() {
  const s = withJobs(chats(await running()));
  const a = standIns(s);
  await s.add('build', { step: '1', lane: 'builder' }, 'housec');
  await a.build('build', { 'src/p1/a.js': 'a\n' });
  await a.merge(s.members().build.branch);
  await s.add('check', { step: '1', lane: 'checker' }, 'housec');
  await s.post('check', `NOT VERIFIED ${a.head()} step 1: it breaks`, { kind: 'review' });
  s.again = () => s.call('swarm_add', { name: 'build', brief: 'mend it', task: 't', step: '1', lane: 'builder' }, 'housec');
  s.wait = () => s.run().switches.waiting[0];
  return s;
}

test('job: a new round for an agent whose switch waits for its job ends no job, also when its chat gives no answer just then', async () => {
  for (const answers of [true, false]) {
    const s = await sentBack();
    s.jobs('build', [JOB]);
    const change = await s.choose('build', 'codex', 'default', 'default');
    assert.equal((await s.call('swarm_switch', { ...change, continue_now: true })).waits.length, 1);
    if (!answers) s.jobs('build', null);
    await s.again();
    assert.deepEqual([s.ops, s.lines().length], [[], 1], 'the job goes on, and the board said so once');
    assert.match(s.sent('build'), /mend it/, 'its brief waits for nothing');
    s.jobs('build', []);
    s.soon();
    await s.tick();
    assert.deepEqual(s.ops, [{ provider: 'codex', continueNow: true }], 'and what the coordinator said about it still counts');
  }
});

test('switch: a new round for an agent whose switch waits for quota does not tell that a second time', async () => {
  const s = await sentBack();
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  updateRun(s.appHome, s.id, (r) => { r.switches.waiting[0].told = true; });
  s.of('build').busy = true;
  s.status('build', 'working');
  await s.again();
  assert.equal(s.wait().told, true);
});

test('switch: a new round with a newer choice takes nothing over from the one that waited', async () => {
  const s = await sentBack();
  s.busy('build');
  const change = await s.choose('build', 'codex', 'default', 'default');
  await s.call('swarm_switch', { ...change, continue_now: true });
  updateRun(s.appHome, s.id, ({ switches: w }) => {
    Object.assign(w.waiting[0], { told: true, job: Date.now(), jobTold: true });
    Object.assign(w.lines.build, { model: 'default', post: change.person_post + 1000 });
  });
  await s.again();
  const { post, goOn, told, job, jobTold } = s.wait();
  assert.deepEqual([post, goOn, told, job, jobTold], [change.person_post + 1000, undefined, undefined, undefined, undefined]);
});

test('switch: a chat that has the terminal number of the agent now is told nothing and gets no label, and the agent is switched all the same', async () => {
  for (const [maker, model, effort] of [['claude', 'sonnet', 'low'], ['codex', 'default', 'default']]) {
    for (const taken of [false, true]) {
      const s = await quest();
      await s.add('build');
      const { terminal } = s.members().build;
      s.slow = async () => { if (taken) s.terminal(terminal, { labels: { 'herdr-chat.chat': 'c-somebody-else' } }); }; // while it is being switched
      const from = s.calls.length;
      const r = await s.call('swarm_switch', { ...await s.choose('build', maker, model, effort), continue_now: true });
      assert.equal(r.switched.length, 1);
      assert.equal(s.runs('build'), `${maker} ${model} ${effort}`);
      const did = s.calls.slice(from).filter(([, what, to, text]) => to === terminal && (what === 'label' || (what === 'send' && text === 'Continue.')));
      assert.equal(did.length, taken ? 0 : 1, `${maker}, ${taken ? 'taken' : 'its own'}`);
    }
  }
});

test('job: a post that waits in the queue for an agent is typed at the next look, although its switch waits for a job', async () => {
  const s = await working();
  s.jobs('build', [JOB]);
  await s.switch('build', 'codex', 'default', 'default');
  const { seq } = await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'look at this next' });
  const typed = () => s.sent('build').split('look at this next').length - 1;
  const before = typed();
  updateRun(s.appHome, s.id, (r) => { r.waiting = [{ seq, to: 'build' }]; });
  await s.tick();
  assert.deepEqual([typed(), s.ops.length], [before + 1, 0]);
});

test('job: a chat that gives no answer at the first look after its turn is not switched to another maker then, whether or not it had reported a job', async () => {
  for (const reported of [true, false]) {
    let at = Date.now();
    const s = await working({}, { now: () => at });
    if (reported) s.jobs('build', [JOB]);
    else s.busy('build');
    await s.switch('build', 'codex', 'default', 'default');
    s.busy('build');
    await s.tick();
    s.jobs('build', null);
    s.busy('build', false);
    at += 10 * 60_000;
    for (let i = 0; i < 2; i++) { await s.tick(); at += 60_000; }
    assert.deepEqual([s.ops.length, s.lines().length], [0, reported ? 1 : 0], 'nothing is said about a job that nobody saw');
    s.busy('build');
    await s.tick();
    s.busy('build', false);
    await s.tick();
    assert.equal(s.ops.length, 0, 'a turn in between, and the time begins anew');
    at += 60_000;
    s.jobs('build', [JOB]);
    await s.tick();
    at += 60 * 60_000;
    s.jobs('build', null);
    await s.tick();
    assert.equal(s.ops.length, 0, 'an answer in between, and the time begins anew');
    for (let i = 0; i < 2; i++) { at += 60_000; await s.tick(); }
    assert.equal(s.ops.length, 1, 'a chat that hangs can still be switched');
  }
});

test('switch: a chat that gives no answer is switched at once within the same maker, as that ends no job', async () => {
  const s = await working();
  s.jobs('build', null);
  assert.equal((await s.switch('build', 'claude', 'sonnet', 'low')).switched.length, 1);
});

// ---- A silent chat's two minutes count only while somebody asks it ----

/** One builder that waits with a switch to another maker, at rest, its chat silent once: the two minutes have begun. */
async function silentOnce() {
  const c = { at: Date.now() };
  const s = await working({}, { now: () => c.at });
  s.c = c;
  s.look = async (seconds = 0) => { c.at += seconds * 1000; await s.tick(); };
  s.pause = (resume) => s.make('t77').pause(s.id, { terminal: 't77', ...(resume ? { resume: true } : {}) });
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  s.jobs('build', null);
  s.busy('build', false);
  await s.look();
  assert.equal(s.ops.length, 0);
  return s;
}
/** A long silence after the gap: still not before two whole minutes of asking, and then once. */
async function twoMinutesAgain(s) {
  for (let i = 0; i < 5; i++) await s.look(20);
  assert.equal(s.ops.length, 0, 'switched before the chat was asked for two minutes');
  await s.look(20);
  await s.look(20);
  assert.deepEqual([s.ops.length, s.switched().length, s.run().switches.waiting.length], [1, 1, 0]);
}

test('silent: the two minutes begin anew after a Pause, so a job that was started in it goes on', async () => {
  const s = await silentOnce();
  await s.pause();
  s.busy('build'); // a turn that no look sees: during a pause nobody asks
  s.jobs('build', null);
  s.busy('build', false);
  await s.look(10 * 60);
  await s.pause(true);
  assert.equal(s.ops.length, 0, 'switched at Resume, at the first silent look since the Pause');
  await twoMinutesAgain(s);
});

test('silent: a short Pause, shorter than a minute, begins them anew too', async () => {
  const s = await silentOnce();
  for (let i = 0; i < 5; i++) await s.look(20); // 100 s of silence
  await s.pause();
  await s.look(10);
  await s.look(10);
  await s.pause(true);
  await s.look(5);
  assert.equal(s.ops.length, 0);
});

test('silent: one silent look, a long Pause, one more silent look: it is not switched', async () => {
  const s = await silentOnce();
  await s.pause();
  s.c.at += 10 * 60_000;
  await s.pause(true);
  assert.equal(s.ops.length, 0);
});

test('silent: the two minutes begin anew after a wait for quota', async () => {
  const s = await silentOnce();
  const usage = (percent) => fs.writeFileSync(path.join(s.appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': { codex: { installed: true, report: { status: 'ok', observedAt: s.c.at / 1000, windows: [{ id: 'week', short: 'w', long: 'week', percent, resetsAt: s.c.at / 1000 + 86400 }] } } } }));
  usage(100);
  await s.look(20);
  s.c.at += 3 * 60_000;
  usage(100);
  await s.look();
  usage(10);
  await s.look(20);
  assert.equal(s.ops.length, 0, 'switched at the first silent look after the quota wait');
  await twoMinutesAgain(s);
});

test('silent: a wait for quota shorter than a minute begins them anew too', async () => {
  const s = await silentOnce();
  const usage = (percent) => fs.writeFileSync(path.join(s.appHome, 'shared.json'), JSON.stringify({ 'usage-limits.state': { codex: { installed: true, report: { status: 'ok', observedAt: s.c.at / 1000, windows: [{ id: 'week', short: 'w', long: 'week', percent, resetsAt: s.c.at / 1000 + 86400 }] } } } }));
  for (let i = 0; i < 5; i++) await s.look(20); // 100 s of silence
  usage(100);
  await s.look(20);
  usage(10);
  await s.look(15);
  assert.equal(s.ops.length, 0);
});

test('silent: a computer that slept, or no tool process for a while, begins them anew', async () => {
  const s = await silentOnce();
  s.c.at += 10 * 60_000;
  await s.make('t1', { now: () => s.c.at }).tick();
  assert.equal(s.ops.length, 0, 'switched at the first look of a new process');
  await twoMinutesAgain(s);
});

test('silent: a chat that stays silent is switched after two minutes, over several looks and two processes', async () => {
  const s = await silentOnce();
  const other = s.make('t1', { now: () => s.c.at });
  const look = (srv) => { srv.touchWatchdog(s.id); return srv.runWatchdogTick(); };
  for (let i = 0; i < 5; i++) {
    s.c.at += 20_000;
    await Promise.all([look(s.srv), look(other)]);
  }
  assert.equal(s.ops.length, 0);
  s.c.at += 20_000;
  await look(other);
  s.c.at += 20_000;
  await look(s.srv);
  assert.deepEqual([s.ops.length, s.switched().length], [1, 1]);
});

test('diagram: after the tool\'s own switch at a quota limit the box no longer says that the person asked for it', async () => {
  const s = await quest();
  updatePlan(s.appHome, s.id, (p) => { p.autoFailover = true; });
  await s.add('build');
  await s.switch('build', 'codex', 'default', 'default', 'Codex reads faster.');
  const box = async () => {
    const { canvas } = await s.srv.diagram(s.id);
    return JSON.parse(/^ *const D = (.*);$/m.exec(fs.readFileSync(path.join(canvas, 'Who.dc.html'), 'utf8'))[1]).nodes.find((n) => n.key === 'build');
  };
  assert.deepEqual([(await box()).maker, (await box()).by], ['codex', 'person']);
  s.of('build').limit = true;
  s.srv.touchWatchdog(s.id);
  await s.srv.runWatchdogTick();
  const after = await box();
  assert.notEqual(after.maker, 'codex', 'the tool moved it');
  assert.deepEqual([after.by, after.post, after.why], [undefined, undefined, undefined]);
});

test('silent: a look that slept through its own claim leaves the claim of the process that took over alone', async () => {
  const c = { at: Date.now() };
  const s = await working({}, { now: () => c.at });
  s.busy('build');
  await s.switch('build', 'codex', 'default', 'default');
  s.jobs('build', null);
  s.busy('build', false);
  const held = [], inspect = s.hooks['host inspect'];
  s.hooks['host inspect'] = async (args) => { await new Promise((r) => held.push(r)); return inspect(args); };
  const slept = s.make('t1').tick();
  await until(() => held.length === 2, 'the first look asks the chat');
  c.at += 200_000; // longer than a claim holds
  const awake = s.make('t1').tick();
  await until(() => held.length === 4, 'another process took over');
  const { claim } = s.run().switches.waiting[0];
  for (const go of held.splice(0, 2)) go();
  await slept;
  assert.deepEqual(s.run().switches.waiting[0].claim, claim, 'a third process would give the order a second time');
  for (const go of held.splice(0)) go();
  await awake;
  assert.equal(s.run().switches.waiting[0].claim, undefined);
});

// ---- A saved terminal number that is another chat's now ----

/** A chat in a terminal: its entry in herdr-chat's list of chats, and the label that only `hc get` shows. */
function hosted(s, chat, terminal, { sessionFile, startedAt = 2, status = 'idle', pid } = {}) {
  const dir = path.join(s.appHome, 'data', 'herdr-chat', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  s.terminal(terminal, { status, cwd: s.cwd, labels: { 'herdr-chat.chat': chat } });
  fs.writeFileSync(path.join(dir, `${chat}.json`), JSON.stringify({ chat, terminal, cwd: s.cwd, startedAt, ...(sessionFile ? { sessionFile } : {}), ...(pid ? { pid } : {}) }));
}
const unlisted = (s, chat) => fs.rmSync(path.join(s.appHome, 'data', 'herdr-chat', 'chats', `${chat}.json`));
/** `hc ls` answers as the real one does, with no labels, and each of these agents is in herdr-chat's list, as a real one is. */
function asReal(s, ...names) {
  s.hooks['hc ls'] = () => said({ terminals: fs.readdirSync(s.hcDir).filter((n) => n.endsWith('.json')).map((n) => {
    const { address, agent, cwd, state, status, turn, where } = JSON.parse(fs.readFileSync(path.join(s.hcDir, n), 'utf8'));
    return { address, agent, cwd, state, status, turn, where };
  }) });
  for (const name of names) hosted(s, s.members()[name].chatId, s.members()[name].terminal);
}
/** Which of these terminals had `words` typed into it. */
const typedIn = (s, words, ...terminals) => terminals.map((t) => { try { return fs.readFileSync(path.join(s.hcDir, `sent-${t}`), 'utf8').includes(words); } catch { return false; } });
/** The number of `name`'s terminal is another chat's now. Its own chat is nowhere: its entry still names that number. */
const takenAway = (s, name, status = 'idle') => hosted(s, 'c-somebody-else', s.members()[name].terminal, { status, startedAt: 3 });
const lost = (s) => s.posts().filter((p) => /was not delivered to/.test(p.text));
/** @build and @check, who have got each other's numbers, as after a restart of Herdr. */
async function swapped() {
  const s = await quest();
  await s.add('build');
  await s.add('check', { workspace: 'reviewer' });
  const { build, check } = s.members();
  asReal(s);
  hosted(s, build.chatId, check.terminal);
  hosted(s, check.chatId, build.terminal);
  return { s, build, check };
}

test('number: after two agents got each other\'s numbers, a post to one is typed to it alone, and one look moves both', async () => {
  const { s, build, check } = await swapped();
  s.srv.touchWatchdog(s.id);
  await s.srv.runWatchdogTick(); // one look
  assert.deepEqual([s.members().build.terminal, s.members().check.terminal], [check.terminal, build.terminal]);
  const r = await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'for build alone' });
  await s.tick();
  assert.deepEqual(typedIn(s, 'for build alone', check.terminal, build.terminal), [true, false]);
  assert.deepEqual([r.delivered.map((d) => [d.target, d.terminal]), lost(s)], [[['build', check.terminal]], []]);
});

test('number: a post finds its receiver\'s chat also before any look has moved the records', async () => {
  const { s, build, check } = await swapped();
  await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'for build alone' });
  await s.tick();
  assert.deepEqual(typedIn(s, 'for build alone', check.terminal, build.terminal), [true, false]);
});

test('number: after the agents\' own tool processes have looked, a post still finds its own chat', async () => {
  const { s, build, check } = await swapped();
  for (const t of [check.terminal, build.terminal]) { const own = s.make(t); await own.tick(); await own.callTool('swarm_read', { swarm_id: s.id }); }
  await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'for build alone' });
  await s.tick();
  assert.deepEqual(typedIn(s, 'for build alone', check.terminal, build.terminal), [true, false]);
});

test('number: a post of an agent that cannot reach its receiver\'s chat says so in its answer, and nothing is typed', async () => {
  const s = await quest();
  await s.add('build');
  asReal(s, 'build'); // its own entry names the number it had, which is another chat's now
  const { terminal } = s.members().build;
  takenAway(s, 'build');
  const r = await s.call('swarm_post', { from: 'coordinator', to: ['build'], text: 'for build alone' });
  await s.tick();
  await s.tick();
  assert.deepEqual([r.delivered, r.skipped.map((x) => x.target)], [[], ['build']]);
  assert.match(r.skipped[0].reason, /not delivered: terminal t\S+ is another chat's now, and its own chat was not found/);
  assert.deepEqual([typedIn(s, 'for build alone', terminal), lost(s).length, s.sent('coordinator').includes('was not delivered')], [[false], 1, false], 'on the board once, and not typed to the one who has the answer');
  assert.ok(s.posts().some((p) => p.text === 'for build alone'));
});

test('number: the person hears on the board that their own post did not reach an agent', async () => {
  const s = await quest();
  await s.add('build');
  asReal(s, 'build');
  takenAway(s, 'build');
  const r = await s.make('t77').personPost(s.id, 'how is it going, build?', { terminal: 't77', to: ['build'] });
  assert.deepEqual([r.delivered.map((d) => d.target), lost(s).length], [['coordinator'], 1]);
  assert.match(lost(s)[0].text, new RegExp(`^#${r.seq} was not delivered to @build: `));
});

test('number: a post that waits in the queue is told to whoever wrote it, once, and arrives when the chat is back', async () => {
  const s = await quest();
  await s.add('build');
  await s.add('check', { workspace: 'reviewer' });
  asReal(s, 'build', 'check');
  const { chatId, terminal } = s.members().build;
  const pause = (resume) => s.make('t77').pause(s.id, { terminal: 't77', ...(resume ? { resume: true } : {}) });
  await s.post('build', 'built it'); // no longer at work, so the pause holds what is meant for it
  await pause();
  const r = await s.call('swarm_post', { from: 'check', to: ['build'], text: 'look at this next', kind: 'message' }, 'check');
  assert.deepEqual([r.delivered.some((d) => d.target === 'build'), lost(s)], [false, []]); // held by the pause, so nothing to tell yet
  takenAway(s, 'build');
  await pause(true); // what the pause held waits in the queue now
  for (let i = 0; i < 3; i++) await s.tick();
  assert.deepEqual(lost(s).map((p) => [p.to, p.text.startsWith(`#${r.seq} was not delivered to @build: `)]), [[['check'], true]]);
  assert.deepEqual([s.sent('check').includes(`#${r.seq} was not delivered to @build`), typedIn(s, 'look at this next', terminal)], [true, [false]]);
  hosted(s, chatId, 't900');
  await s.tick();
  assert.deepEqual(typedIn(s, 'look at this next', 't900', terminal), [true, false]);
});

test('number: a post to @coordinator still arrives after its chat was handed over between terminals', async () => {
  const s = await quest();
  await s.add('build');
  const sessionFile = path.join(s.appHome, 'coordinator-session.jsonl');
  asReal(s, 'build');
  hosted(s, 'c-coord', 't1', { sessionFile });
  updateMembers(s.appHome, s.id, (m) => { Object.assign(m.coordinator, { chatId: 'c-coord', sessionFile }); });
  // To the terminal and back: the chat's host stays where it was, and the terminal UI runs beside it.
  s.terminal('t9', { cwd: s.cwd, labels: { 'herdr-chat.tui': 'c-coord' } });
  await s.post('build', 'first word');
  s.die('coordinator');
  // Continued as a chat again: a new chat id in a new terminal, on the same session, and t1 is another chat's now.
  hosted(s, 'c-back', 't20', { sessionFile, startedAt: 3 });
  hosted(s, 'c-somebody-else', 't1', { startedAt: 4 });
  await s.post('build', 'second word');
  await s.tick();
  assert.deepEqual([typedIn(s, 'first word', 't1'), typedIn(s, 'second word', 't20', 't1')], [[true], [true, false]]);
  assert.deepEqual([s.run().waiting, lost(s)], [[], []]);
});

test('number: a post to @coordinator whose chat is not found is typed to nobody, and whoever posted hears it', async () => {
  const s = await quest();
  await s.add('build');
  asReal(s, 'build');
  updateMembers(s.appHome, s.id, (m) => { m.coordinator.chatId = 'c-coord'; });
  hosted(s, 'c-coord', 't1');
  hosted(s, 'c-somebody-else', 't1', { startedAt: 3 });
  const r = await s.call('swarm_post', { from: 'build', to: ['coordinator'], text: 'which of the two?', kind: 'question' }, 'build');
  await s.tick();
  assert.deepEqual([r.delivered, r.skipped.map((x) => x.target)], [[], ['coordinator']]);
  assert.match(r.skipped[0].reason, /not delivered: terminal t1 is another chat's now/);
  assert.deepEqual([typedIn(s, 'which of the two', 't1'), lost(s).length], [[false], 1]);
  const p = await s.make('t77').personPost(s.id, 'and from me', { terminal: 't77', to: ['coordinator'] });
  assert.deepEqual([p.delivered, typedIn(s, 'and from me', 't1'), lost(s).length], [[], [false], 2]);
});

test('number: a chat that started anew, or that the list of chats says nothing sure about, is typed to as before', async () => {
  const s = await quest();
  await s.add('build');
  asReal(s, 'build');
  const { chatId, terminal } = s.members().build;
  const session = (name) => path.join(s.appHome, `${name}.jsonl`);
  const words = [];
  const tell = async (text) => { words.push(text); await s.post('coordinator', text, { to: ['build'], kind: 'message' }); };
  // A new conversation: the same host, so the same chat, and another session.
  hosted(s, chatId, terminal, { sessionFile: session('anew') });
  await tell('word one');
  hosted(s, 'c-older', terminal, { startedAt: 1 }); // an older chat that had this number is still listed
  await tell('word two');
  unlisted(s, 'c-older');
  unlisted(s, chatId); // nothing lists the terminal
  await tell('word three');
  hosted(s, 'c-gone', terminal, { pid: 999_999 }); // only a chat whose host is gone names it
  await tell('word four');
  // The same session in another chat: the agent, continued as a chat again.
  updateMembers(s.appHome, s.id, (m) => { m.members.build.sessionFile = session('mine'); });
  hosted(s, 'c-again', terminal, { sessionFile: session('mine'), startedAt: 5 });
  await tell('word five');
  unlisted(s, 'c-again');
  takenAway(s, 'build');
  s.end('build', 'exited'); // its terminal is over, and the other entry still names the number: nobody sits there
  await s.post('coordinator', 'over', { to: ['build'], kind: 'message' });
  updateMembers(s.appHome, s.id, (m) => { delete m.members.build.chatId; }); // a record that names no chat
  takenAway(s, 'build');
  await tell('word six');
  await s.tick();
  assert.deepEqual([words.filter((w) => !typedIn(s, w, terminal)[0]), lost(s)], [[], []]);
});

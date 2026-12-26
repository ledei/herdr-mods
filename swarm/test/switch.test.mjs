// Step 11: a start waits for the agent's chat, and the agent, model and effort of anyone in the plan can be switched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { BIN, setup, THREE_STEPS, TWO, until } from './fake/side-run.mjs';
import * as agents from '../lib/agents.mjs';
import * as decisions from '../lib/decisions.mjs';
import { updateRun } from '../lib/store.mjs';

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

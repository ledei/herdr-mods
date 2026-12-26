// Step 11: a start waits for the agent's chat, and the agent, model and effort of anyone in the plan can be switched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { BIN, setup, until } from './fake/side-run.mjs';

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

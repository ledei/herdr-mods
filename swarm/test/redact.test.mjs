// Q1: the verifier's leaks (adv/qlog-run) as regression tests on the shared redactor and on the real quest log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecrets, SECRET_PATTERNS } from '../lib/redact.mjs';
import { createQuestLog, parseQuestLine } from '../lib/questlog.mjs';

const LEAKS = {
  stripe: ['sk\x5flive_51HABCDEFGHIJKLMNOPQRSTUV', '51HABCDEFGHIJKLMNOPQRSTUV'],
  stripeTest: ['sk\x5ftest_51HABCDEFGHIJKLMNOPQRSTUV', '51HABCDEFGHIJKLMNOPQRSTUV'],
  restricted: ['rk\x5flive_ABCDEFGHIJKLMNOP1234', 'ABCDEFGHIJKLMNOP1234'],
  npm: ['npm\x5fABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'],
  glpat: ['glpat\x2dabcdefghij0123456789', 'abcdefghij0123456789'],
  xapp: ['xapp\x2d1-A0123456789-abcdefghijklmn', 'abcdefghijklmn'],
  xoxb: ['xoxb\x2d123456789012-abcdefghijklmnop', 'abcdefghijklmnop'],
  xoxp: ['xoxp\x2d123456789012-abcdefghijklmnop', 'abcdefghijklmnop'],
  hook: ['https://hooks.slack\x2ecom/services/T000/B000/XXXXSECRETXXXXXXXX', 'XXXXSECRETXXXXXXXX'],
  envKey: ['OPENAI_KEY=zzzSECRETzzz1234567890', 'zzzSECRETzzz1234567890'],
  envToken: ['DEPLOY_TOKEN=abc123def456', 'abc123def456'],
  envSecret: ['APP_SECRET=hunter2hunter2', 'hunter2hunter2'],
  envPass: ['DB_PASSWORD=s3cr3tpass', 's3cr3tpass'],
  cookie: ['Cookie: session=abcdefSECRETcookie1234567', 'abcdefSECRETcookie1234567'],
  setCookie: ['Set-Cookie: sid=abcdefSECRETcookie1234567; HttpOnly', 'abcdefSECRETcookie1234567'],
  authBare: ['Authorization: abcdefSECRETvalue12345', 'abcdefSECRETvalue12345'],
  authScheme: ['Authorization: Negotiate abcdefSECRETvalue12345', 'abcdefSECRETvalue12345'],
  pwFlag: ['--password hunter2hunter2', 'hunter2hunter2'],
  pwFlagEq: ['--password=hunter2hunter2', 'hunter2hunter2'],
  tokenFlag: ['--with-token ghx0123456789abc', 'ghx0123456789abc'],
  tokenFlag2: ['curl --token abcdef123456', 'abcdef123456'],
};

for (const [name, [text, core]] of Object.entries(LEAKS)) {
  test(`redacts ${name}`, () => assert.ok(!redactSecrets(`run: ${text} end`).includes(core), redactSecrets(text)));
}

test('keeps ordinary text and the older patterns', () => {
  assert.equal(redactSecrets('max_tokens=4096 monkey=banana pass: all green'), 'max_tokens=4096 monkey=banana pass: all green');
  assert.ok(!redactSecrets('sk-ant-api03-AAAAAAAAAAAAAAAAAAAA').includes('AAAAAAAA'));
  assert.ok(!redactSecrets('postgres://admin:hunter2pass@db/x').includes('hunter2pass'));
});

test('the quest log redacts argv arrays and cuts after redacting', async () => {
  const appHome = fs.mkdtempSync(path.join(os.tmpdir(), 'redact-'));
  const ql = createQuestLog({ appHome, env: { HERDR_QUEST_LOG: '1' } });
  ql.log('exec', { cmd: 'gh', args: ['auth', 'login', '--password', 'hunter2hunter2', '--with-token', 'tok0123456789'] });
  ql.log('post', { text: 'x'.repeat(1490) + ' sk\x5flive_51HABCDEFGHIJKLMNOPQRSTUV' });
  const log = fs.readFileSync(ql.file, 'utf8');
  for (const core of ['hunter2hunter2', 'tok0123456789', '51HABCDEFGHIJKLMNOPQRSTUV']) assert.ok(!log.includes(core), core);
  assert.equal(fs.statSync(ql.file).mode & 0o777, 0o600);
});

// N1 (r2): the quest log's ReDoS through object keys and the quadratic patterns (adv/redos-key, redos, sec2/redos2).
const fast = (label, f, ms = 100) => {
  const t0 = performance.now();
  f();
  const took = performance.now() - t0;
  assert.ok(took < ms, `${label}: ${took.toFixed(0)} ms`);
};

test('N1: every 64k-char input redacts in under 100 ms', () => {
  const n = 64000;
  const inputs = {
    'a- run': 'a-'.repeat(n / 2),
    'word chars': 'a'.repeat(n),
    'repeated eyJ': ('eyJ' + 'a'.repeat(12) + '.').repeat(n / 16),
    'eyJ- run': 'eyJ-'.repeat(n / 4),
    'many BEGIN': '-----BEGIN A PRIVATE KEY-----'.repeat(Math.ceil(n / 29)),
    'scheme://user:': 'a://' + 'b'.repeat(n) + ':',
    'url user: repeat': ('a://' + 'b'.repeat(20) + ':').repeat(n / 25),
    'secret_ repeat': 'secret_'.repeat(n / 7),
    'spaces': ' '.repeat(n) + 'x',
    'private key, no END': '-----BEGIN PRIVATE KEY-----' + 'x'.repeat(n),
  };
  for (const [label, s] of Object.entries(inputs)) {
    assert.ok(s.length >= n - 16, label);
    fast(label, () => redactSecrets(s));
    // redactSecrets cuts at 20k chars, so time each pattern on the whole 64k too: each must be linear on its own.
    SECRET_PATTERNS.forEach(([re, rep], i) => fast(`${label}, pattern ${i}`, () => s.replace(re, rep)));
  }
});

test('N1: a 64k object key in a tool call logs in under 100 ms, cut and redacted', async () => {
  const appHome = fs.mkdtempSync(path.join(os.tmpdir(), 'redact-key-'));
  const ql = createQuestLog({ appHome, env: { HERDR_QUEST_LOG: '1' } });
  const t0 = performance.now();
  await ql.tool('swarm_plan', { swarm_id: 'q1', tasks: { ['a-'.repeat(32000)]: 'x', 'DB_PASSWORD=hunter2hunter2': 'y' } }, async () => ({}));
  const took = performance.now() - t0;
  assert.ok(took < 100, `${took.toFixed(0)} ms`);
  const log = fs.readFileSync(ql.file, 'utf8');
  assert.ok(log.length < 10000, `line is cut: ${log.length}`);
  assert.ok(!log.includes('hunter2hunter2'), 'a secret in a key is redacted');
});

test('N1: a long line of many posts logs in under 100 ms', async () => {
  const appHome = fs.mkdtempSync(path.join(os.tmpdir(), 'redact-line-'));
  const ql = createQuestLog({ appHome, env: { HERDR_QUEST_LOG: '1' } });
  const posts = Array.from({ length: 100 }, (_, i) => ({ seq: i, from: 'fe', text: 'a-'.repeat(750) }));
  const t0 = performance.now();
  await ql.tool('swarm_read', { swarm_id: 'q1' }, async () => ({ posts }));
  const took = performance.now() - t0;
  assert.ok(took < 100, `${took.toFixed(0)} ms`);
  const result = fs.readFileSync(ql.file, 'utf8').split('\n').filter(Boolean).map(parseQuestLine).at(-1);
  assert.equal(result.event, 'tool.result', 'a cut line keeps its event');
  assert.ok(result.raw.includes('…[cut '));
});

test('short passwords are redacted when the name is a password word', () => {
  for (const [text, core] of [['{"password":"hunter2"}', 'hunter2'], ['PGPASSWORD=hunter2', 'hunter2'], ["db_password: 'abc'", 'abc'], ['"passwd" = "pw1"', 'pw1']]) {
    assert.ok(!redactSecrets(text).includes(core), redactSecrets(text));
  }
  assert.equal(redactSecrets('passwordless: yes'), 'passwordless: yes');
});

test('a JWT still redacts after Bearer, in JSON and after =', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop';
  for (const t of [`Bearer ${jwt}`, `{"token":"${jwt}"}`, `x=${jwt}`, `see ${jwt}`, `(${jwt})`]) assert.ok(!redactSecrets(t).includes('abcdefghijklmnop'), t);
});

// Q1: the verifier's leaks (adv/qlog-run) as regression tests on the shared redactor and on the real quest log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecrets } from '../lib/redact.mjs';
import { createQuestLog } from '../lib/questlog.mjs';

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

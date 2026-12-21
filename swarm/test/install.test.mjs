// install.sh swarm in a temp HOME: every module the CLI imports ships, so the installed CLI starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO = path.resolve(import.meta.dirname, '..', '..');

test('install.sh swarm: the installed herdr-swarm runs --help and call --list (no missing lib module)', () => {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-install-')));
  const app = path.join(h, 'app');
  const env = { ...process.env, HOME: h, HERDR_APP_HOME: app, HERDR_SKIP_SKILLS: '1' };
  const r = spawnSync('sh', [path.join(REPO, 'install.sh'), '--no-connect', 'swarm', '--home', app], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  for (const f of fs.readdirSync(path.join(REPO, 'swarm', 'lib')).filter((f) => f.endsWith('.mjs'))) {
    assert.ok(fs.existsSync(path.join(app, 'bin', 'swarm', 'lib', f)), `lib/${f} installed`);
  }
  const help = spawnSync(path.join(app, 'bin', 'herdr-swarm'), ['--help'], { env, encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /herdr-swarm approve/);
  const list = spawnSync(path.join(app, 'bin', 'herdr-swarm'), ['call', '--list'], { env, encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /swarm_propose/);
});

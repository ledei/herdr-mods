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

test('install.sh swarm: every file of the quest skill is installed, and one we no longer ship is removed; the person\'s own stay', () => {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-skill-')));
  const app = path.join(h, '.config', 'herdr-app');
  const skill = path.join(h, '.agents', 'skills', 'quest');
  fs.mkdirSync(path.join(h, '.claude', 'skills'), { recursive: true });
  const env = { ...process.env, HOME: h, HERDR_APP_HOME: app, HERDR_SKIP_SKILLS: '' };
  const install = () => {
    const r = spawnSync('sh', [path.join(REPO, 'install.sh'), '--no-connect', 'swarm', '--home', app], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
  };
  const src = path.join(REPO, 'swarm', 'skill', 'quest');
  const shipped = fs.readdirSync(src, { recursive: true }).filter((f) => !path.basename(f).startsWith('.') && fs.statSync(path.join(src, f)).isFile()).sort();
  assert.ok(shipped.includes('evidence.md'));
  install();
  for (const f of shipped) assert.equal(fs.readFileSync(path.join(skill, f), 'utf8'), fs.readFileSync(path.join(src, f), 'utf8'), f);
  assert.equal(fs.realpathSync(path.join(h, '.claude', 'skills', 'quest')), skill);

  const outside = path.join(h, 'outside.md');
  for (const f of [path.join(skill, 'old page.md'), path.join(skill, 'mine.md'), outside]) fs.writeFileSync(f, 'x');
  const list = path.join(skill, '.shipped');
  assert.deepEqual(fs.readFileSync(list, 'utf8').trim().split('\n').sort(), shipped);
  fs.appendFileSync(list, `old page.md\ngone already.md\n../../../outside.md\n${outside}\n\n`);
  fs.rmSync(path.join(skill, 'evidence.md'));
  install();
  assert.deepEqual(fs.readdirSync(skill, { recursive: true }).filter((f) => fs.statSync(path.join(skill, f)).isFile()).sort(), ['.shipped', ...shipped, 'mine.md'].sort());
  assert.ok(fs.existsSync(outside), 'nothing outside the skill is touched');
});

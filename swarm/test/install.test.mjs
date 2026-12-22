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

test('install.sh swarm: a skill file the person changed is named when it is replaced, and nothing is written or removed through a link', () => {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm skill-')));
  const app = path.join(h, '.config', 'herdr-app');
  const skill = path.join(h, '.agents', 'skills', 'quest');
  const at = (...p) => path.join(skill, ...p);
  const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  const install = () => {
    const r = spawnSync('sh', [path.join(REPO, 'install.sh'), '--no-connect', 'swarm', '--home', app], { env: { ...process.env, HOME: h, HERDR_APP_HOME: app, HERDR_SKIP_SKILLS: '' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return r.stdout;
  };
  const ours = (f) => fs.readFileSync(path.join(REPO, 'swarm', 'skill', 'quest', f), 'utf8');
  assert.doesNotMatch(install(), /Replaced|Left/, 'a first install replaces nothing');
  assert.doesNotMatch(install(), /Replaced|Left/, 'nor does the same version again');

  fs.appendFileSync(at('evidence.md'), 'MY NOTE');
  fs.chmodSync(at('evidence.md'), 0o444);
  assert.match(install(), new RegExp(`Replaced ${at('evidence.md')} \\(it differed`));
  assert.equal(fs.readFileSync(at('evidence.md'), 'utf8'), ours('evidence.md'));

  const mine = put(path.join(h, 'my notes.md'), 'MINE');
  fs.rmSync(at('evidence.md'));
  fs.symlinkSync(mine, at('evidence.md'));
  const kept = put(path.join(h, 'elsewhere', 'k.md'), 'KEEP');
  fs.symlinkSync(path.dirname(kept), at('sub'));
  put(at('a folder', 'x.md'), 'x');
  fs.symlinkSync(mine, at('old.md'));
  fs.appendFileSync(at('.shipped'), 'sub/k.md\na folder\nold.md\n');
  const said = install();
  for (const f of ['evidence.md', 'sub/k.md', 'old.md']) assert.match(said, new RegExp(`Left ${at(f)} [^\\n]*link`), f);
  assert.equal(fs.readFileSync(mine, 'utf8'), 'MINE');
  assert.ok(fs.lstatSync(at('evidence.md')).isSymbolicLink() && fs.existsSync(kept) && fs.existsSync(at('a folder', 'x.md')));
  assert.equal(fs.readFileSync(at('SKILL.md'), 'utf8'), ours('SKILL.md'), 'the rest is installed');

  const list = put(path.join(h, 'list'), 'LIST');
  fs.rmSync(at('.shipped'));
  fs.symlinkSync(list, at('.shipped'));
  install();
  assert.equal(fs.readFileSync(list, 'utf8'), 'LIST');

  fs.rmSync(skill, { recursive: true });
  const repo = path.join(h, 'my skills', 'quest');
  put(path.join(repo, 'SKILL.md'), 'MY SKILL');
  fs.symlinkSync(repo, skill);
  assert.match(install(), new RegExp(`Left ${skill} [^\\n]*link`));
  assert.deepEqual(fs.readdirSync(repo), ['SKILL.md']);
  assert.equal(fs.readFileSync(path.join(repo, 'SKILL.md'), 'utf8'), 'MY SKILL');
});

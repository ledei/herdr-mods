// install.sh swarm in a temp HOME: every module the CLI imports ships, so the installed CLI starts.
// And install.sh's stop of an old Atelier server signals nothing on a token that does not prove the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { setup } from './fake/side-run.mjs';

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

test('install.sh swarm: lib/diagram is installed whole, a file no longer shipped goes, and the installed tool draws', async () => {
  const s = setup();
  await s.start();
  const app = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-install-'))), 'app');
  const env = { ...process.env, HOME: path.dirname(app), HERDR_APP_HOME: app, HERDR_SKIP_SKILLS: '1' };
  const install = () => {
    const r = spawnSync('sh', [path.join(REPO, 'install.sh'), '--no-connect', 'swarm', '--home', app], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
  };
  const lib = path.join(app, 'bin', 'swarm', 'lib', 'diagram');
  install();
  fs.writeFileSync(path.join(lib, 'old.js'), 'no longer shipped');
  install();
  const shipped = fs.readdirSync(path.join(REPO, 'swarm', 'lib', 'diagram')).sort();
  assert.ok(shipped.includes('LICENSE'), 'the licence ships');
  assert.deepEqual(fs.readdirSync(lib).sort(), shipped);
  const r = spawnSync(path.join(app, 'bin', 'herdr-swarm'), ['diagram', s.id], { env: { ...s.env, HERDR_APP_HOME: s.appHome }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(JSON.parse(r.stdout).data.canvas, 'Who.dc.html')));
});

// ---- install-helpers.sh stops an old server. Each server here is one the test started in a made-up home.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const STOP = /<<'JS' \|\| true\n([\s\S]*?)\nJS\n$/.exec(fs.readFileSync(path.join(REPO, 'atelier', 'install-helpers.sh'), 'utf8'))[1];
/** The installer's last part, the script that stops, run for the home `app`: its lines about the server. */
function stop(app) {
  return new Promise((ok, no) => {
    const child = execFile(process.execPath, ['-', app], { timeout: 60000 }, (e, out) => (e ? no(e) : ok(out.split('\n').filter(Boolean))));
    child.stdin.end(STOP);
  });
}
/** A home with this repo's server running from it: { app, ui, token, pid }. The server is stopped when the test ends. */
async function running(t) {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-stop-')));
  for (const p of ['server', 'shell', 'bin/tools']) fs.cpSync(path.join(REPO, 'atelier', p), path.join(app, 'atelier', p), { recursive: true });
  const child = spawn(process.execPath, [path.join(app, 'atelier', 'server', 'atelierd.mjs')], { stdio: 'ignore', env: { ...process.env, ATELIER_HOME: path.join(app, 'data', 'atelier'), ATELIER_IDLE_MS: '600000' } });
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    fs.rmSync(app, { recursive: true, force: true });
  });
  const file = path.join(app, 'data', 'atelier', 'run', 'atelierd.json');
  for (let i = 0; i < 200; i++) {
    try {
      const pf = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (pf.pid === child.pid && (await fetch(`${pf.ui}/__atelier/ping`)).ok) return { app, file, ...pf };
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the server did not come up');
}
/** A port file that names this home's own server, but cannot show that it may stop it. */
async function leftAlone(t, home, pf) {
  fs.writeFileSync(home.file, JSON.stringify(pf));
  const said = await stop(home.app);
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0], /Nothing was stopped\./);
  assert.ok(alive(home.pid), 'this home\'s server');
}

test('install.sh: its own server is not stopped on a port file with a wrong token', async (t) => {
  const home = await running(t);
  await leftAlone(t, home, { ui: home.ui, token: 'b'.repeat(64), pid: home.pid });
});

test('install.sh: a token that is not asked for proves nothing, though the process is its own server', async (t) => {
  const home = await running(t);
  const open = http.createServer((req, res) => res.end(JSON.stringify({ app: 'atelierd' })));
  await new Promise((r) => open.listen(0, '127.0.0.1', r));
  t.after(() => { open.closeAllConnections(); open.close(); });
  await leftAlone(t, home, { ui: `http://127.0.0.1:${open.address().port}`, token: home.token, pid: home.pid });
});

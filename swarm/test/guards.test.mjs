// What an agent cannot do to the person's checkout, to the messages others get, or to everybody's work.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setup } from './fake/side-run.mjs';

// ---- "Merge its work" ----

/** @build has a commit that merges cleanly; `other` is a branch that conflicts with main in readme.md. */
async function withBranches() {
  const s = await setup({ steps: [{ id: 1 }] }).approve();
  await s.add('build', { step: '1' });
  s.commit(s.members().build.worktreePath, { 'src/p1/a.js': 'x\n' });
  s.git('checkout', '-qb', 'other');
  s.commit(s.cwd, { 'readme.md': 'other\n' });
  s.git('checkout', '-q', 'main');
  s.commit(s.cwd, { 'readme.md': 'mine\n' });
  s.press = () => s.srv.mergeWorker(s.id, 'build');
  s.under = () => ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'].filter((f) => fs.existsSync(path.join(s.cwd, '.git', f)));
  return s;
}

test('merge button: a merge, rebase, cherry-pick or revert of the person is left exactly as it is', async () => {
  for (const [what, start] of [['merge', ['merge', 'other']], ['rebase', ['rebase', 'other']], ['rebase', ['rebase', '--apply', 'other']], ['cherry-pick', ['cherry-pick', 'other']], ['revert', ['revert', '--no-edit', 'HEAD~1']]]) {
    const s = await withBranches();
    if (what === 'revert') s.commit(s.cwd, { 'readme.md': 'third\n' });
    assert.throws(() => s.git(...start), undefined, what);
    fs.writeFileSync(path.join(s.cwd, 'readme.md'), 'resolved by hand\n');
    s.git('add', 'readme.md');
    const before = [s.under(), s.git('status', '--porcelain'), s.git('rev-parse', 'HEAD')];
    assert.notDeepEqual(before[0], []);
    await assert.rejects(s.press(), new RegExp(`Not merged: a ${what} is already under way in .*Finish or undo`), what);
    assert.deepEqual([s.under(), s.git('status', '--porcelain'), s.git('rev-parse', 'HEAD')], before, what);
    assert.equal(fs.readFileSync(path.join(s.cwd, 'readme.md'), 'utf8'), 'resolved by hand\n');
  }
});

test('merge button: its own merge that fails is undone, one that never started says so, and a clean one goes in', async () => {
  const s = await withBranches();
  s.commit(s.members().build.worktreePath, { 'readme.md': 'of the builder\n' });
  await assert.rejects(s.press(), /failed and was undone/);
  assert.deepEqual([s.under(), s.git('status', '--porcelain'), fs.readFileSync(path.join(s.cwd, 'readme.md'), 'utf8')], [[], '', 'mine\n']);
  fs.writeFileSync(path.join(s.cwd, 'readme.md'), 'not saved yet\n');
  await assert.rejects(s.press(), (e) => /failed/.test(e.message) && !/was undone/.test(e.message));
  assert.equal(fs.readFileSync(path.join(s.cwd, 'readme.md'), 'utf8'), 'not saved yet\n');
  const t = await withBranches();
  assert.ok((await t.press()).merged);
  assert.ok(fs.existsSync(path.join(t.cwd, 'src/p1/a.js')));
  const u = await withBranches();
  u.hooks['git -C'] = (args) => (args.includes('--git-path') ? { code: 1, stdout: '', stderr: 'timed out' } : null);
  await assert.rejects(u.press(), /Not merged: git did not say/);
});

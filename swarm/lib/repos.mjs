// Which git repositories a quest's work lies in, as git sees them now: the ones its steps' paths lead to, wherever the quest itself runs.
import fs from 'node:fs';
import path from 'node:path';
import { normPath } from './gate.mjs';

const real = (dir) => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };
export const within = (dir, top) => dir === top || dir.startsWith(top.endsWith(path.sep) ? top : top + path.sep);

/** Where a path an agent wrote is on this disk, links followed: { dir, rest }, the nearest folder that exists and the names after it. */
export function standsAt(cwd, place) {
  let at = path.resolve(cwd, normPath(place, { platform: 'linux' }));
  const rest = [];
  const up = () => { rest.unshift(path.basename(at)); at = path.dirname(at); };
  for (;;) {
    try { at = fs.realpathSync(at); break; } catch { if (at === path.dirname(at)) break; }
    up();
  }
  if (!fs.statSync(at, { throwIfNoEntry: false })?.isDirectory() && at !== path.dirname(at)) up();
  return { dir: at, rest };
}

/** The repositories directly inside a folder that is in none itself, as places beside `place`. Only a look one level down, for the plan check: finding none proves nothing. */
export function reposInside(cwd, place) {
  const { dir, rest } = standsAt(cwd, place);
  const isRepo = (at) => fs.existsSync(path.join(at, '.git'));
  for (let at = dir, up; at !== up; up = at, at = path.dirname(at)) if (rest.length || isRepo(at)) return [];
  try { return fs.readdirSync(dir).filter((name) => isRepo(path.join(dir, name))).map((name) => `${path.join(place, name)}/`); } catch { return []; }
}

/**
 * The repositories of a quest: the one it runs in, and those its steps' paths lie in. No other is looked for.
 * `git(dir)(args)` runs git there and resolves { code, stdout }; `noGit()` says whether this computer has none. `steps`
 * are the building steps { id, owns, addedOwns }, `roots` the folders its workers work in, or the repositories their
 * worktrees are of (they add none), and `known` those the quest has seen: in them "not a repository" is no answer.
 * A repository goes by the first checkout named here, so a worktree is its repository. Resolves:
 * - cwd: the repository of the quest's own folder, or null
 * - owned: the repositories the steps' paths lie in; building(id): whether that is one of the steps
 * - of(id): { repos, silent, bare } for a building step, or for the whole quest with any other id: the repositories a
 *   result for it may name a commit of, the folders of its paths for which git gave no answer, and its paths that lie in none
 * - strangers: the repositories the workers work in that are none of the quest's
 * - paths(repo, places): those places as paths inside that repository, "" for all of it
 * - checkouts(repo): the folders of it that the steps' paths lie in, each { top, paths }
 * - has(repo, ref): the full commit, null when it is not there, undefined when git did not answer
 * - named(top): { repo } for one saved earlier, { gone } or { silent }
 */
export async function readRepos({ git, noGit, cwd, steps, roots = [], known = [] }) {
  const home = real(cwd);
  const asked = new Map();
  const look = async (dir) => {
    const { code, stdout } = await git(dir)(['rev-parse', '--show-toplevel', '--git-common-dir', '--show-prefix']);
    if (code === 0) {
      const [top, common = '', prefix = ''] = stdout.split('\n');
      return { top, common: real(path.resolve(dir, common)), prefix };
    }
    if (known.some((top) => fs.existsSync(top) && within(dir, top))) return { silent: true };
    return { silent: code !== 128 && !(await noGit()) }; // 128 is git's own "not a repository"
  };
  const ask = (dir) => asked.get(dir) ?? asked.set(dir, look(dir)).get(dir);
  const first = new Map(); // the shared folder of a repository -> the checkout it goes by
  const repoOf = ({ top, common }) => {
    if (!top) return null;
    if (!first.has(common)) first.set(common, top);
    return first.get(common);
  };

  const wanted = steps.flatMap(({ id, owns, addedOwns = [] }) => [...(owns.length || addedOwns.length ? owns : ['']), ...addedOwns].map((place) => ({ id, place, ...standsAt(home, place) })));
  // All at once, so a git that hangs is waited for once.
  const [own, ...heads] = await Promise.all([home, ...roots].map(ask));
  const found = await Promise.all(wanted.map((w) => ask(w.dir)));
  const here = repoOf(own);
  const rootRepos = heads.map(repoOf).filter(Boolean);
  const places = wanted.map((w, i) => ({ ...w, ...found[i], repo: repoOf(found[i]), path: [found[i].prefix?.replace(/\/$/, ''), ...w.rest].filter(Boolean).join('/') }));

  const of = (id) => {
    const whole = !steps.some((s) => s.id === id);
    const mine = places.filter((p) => whole || p.id === id);
    const repos = new Set([...mine.map((p) => p.repo), whole && here].filter(Boolean));
    const silent = [...mine, ...(whole ? [{ ...own, dir: home }] : [])].filter((p) => p.silent).map((p) => p.dir);
    return { repos: [...first.values()].filter((r) => repos.has(r)), silent, bare: mine.filter((p) => !p.repo && !p.silent).map((p) => p.place) };
  };
  const looked = new Map();
  const mute = new Set(); // did not answer once: not asked again in this reading, each time would cost the full time limit
  const has = async (repo, ref) => {
    const key = `${ref} ${repo}`;
    if (looked.has(key)) return looked.get(key);
    if (mute.has(repo)) return undefined;
    const { code, stdout } = await git(repo)(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
    if (code !== 0 && code !== 1 && code !== 128) { mute.add(repo); return undefined; }
    looked.set(key, code === 0 ? stdout.trim() : null);
    return looked.get(key);
  };
  return {
    cwd: here,
    strangers: [...new Set(rootRepos)].filter((repo) => !of(null).repos.includes(repo)),
    owned: [...first.values()].filter((repo) => places.some((p) => p.repo === repo)),
    building: (id) => steps.some((s) => s.id === id),
    of,
    has,
    paths: (repo, owns) => places.filter((p) => p.repo === repo && owns.includes(p.place)).map((p) => p.path),
    checkouts: (repo) => {
      const tops = new Map();
      for (const p of places) if (p.repo === repo) tops.set(p.top, [...(tops.get(p.top) ?? []), p.path]);
      return [...tops].map(([top, paths]) => ({ top, paths }));
    },
    async named(top) {
      const answer = await ask(top);
      return answer.top ? { repo: repoOf(answer) } : answer.silent ? { silent: true } : { gone: true };
    },
  };
}

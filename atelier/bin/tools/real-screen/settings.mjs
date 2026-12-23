// What the person asked for (arguments and settings file), checked before anything is built, and the app's git state.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const HELP = `Takes a picture of one story of a React app, with the app's own parts, and measures it.

  node real-screen.mjs --config <settings file> --story <file#name> --lang <code> [--width 390] [--height 844]

  --story   the story file, from the app's folder or as a full path, then # and the story's name
  --lang    the language the wrapper gets

The picture and a .json with positions, colours and text sizes go in "pictures" beside the settings file.
"opacity" in the .json is an element's own times its parents', and is there when it is under 1. The colours don't
count it in, so in the picture such an element looks fainter than its colour says.
It shows the story as it is, not the app's whole page. Without a picture it says what was missing.

The settings file is code that this command runs, so only use one you trust:

  export default {
    app: '/tmp/example-app',                                   // only read, never written to
    defaultLang: 'en',                                         // --lang is compared with this one
    alias: { components: 'src/components' },                   // optional, from the app's folder
    publicDir: 'public',                                       // optional: files the app serves as they are
    wrapper: './wrapper.jsx',                                  // optional: default export ({ lang, children })
    wrappers: { 'src/a.stories.jsx#A': './frame.jsx' },        // optional: another one for one story
    standIns: ({ method, url }) => null,                       // optional: or { type, body, status } as the answer
  };

The app needs Vite and React 18 or later. No PostCSS, .env file or Vite settings of the app are used.
It has no server: the app's own address is http://screen.localhost, and nothing it asks for leaves the browser.
Decorators, play, loaders and Storybook imports are refused; types from Storybook are fine.`;

const KEYS = ['app', 'defaultLang', 'alias', 'publicDir', 'wrapper', 'wrappers', 'standIns'];
const isFile = (f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile() ?? false;
export const inside = (dir, f) => f === dir || f.startsWith(dir + path.sep);

function size(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 16 || n > 4000) throw new Error(`--${name} is a whole number from 16 to 4000, not "${value}"`);
  return n;
}
function language(code, name) {
  try { return Intl.getCanonicalLocales(code)[0] && code; } catch { throw new Error(`${name} is a language code such as en, not "${code}"`); }
}

export function readArgs(argv) {
  const { values: v } = parseArgs({ args: argv, options: { ...Object.fromEntries(['config', 'story', 'width', 'height', 'lang'].map((k) => [k, { type: 'string' }])), help: { type: 'boolean' } } });
  if (v.help) return { help: true };
  if (!v.config) throw new Error('--config <settings file> is missing');
  const [, file, name] = /^(.+)#([^#]+)$/.exec(v.story ?? '') ?? [];
  if (!file) throw new Error('--story <file#name> is missing or has no #name');
  if (!v.lang) throw new Error('--lang <code> is missing');
  return { config: path.resolve(v.config), file, name, width: size(v.width ?? 390, 'width'), height: size(v.height ?? 844, 'height'), lang: language(v.lang, '--lang') };
}

/** The settings, with full paths, and the story and wrapper this run uses. */
export async function readSettings({ config, file, name }) {
  if (!isFile(config)) throw new Error(`there is no settings file ${config}`);
  const s = (await import(pathToFileURL(config))).default ?? {}, dir = fs.realpathSync(path.dirname(config));
  const odd = Object.keys(s).filter((k) => !KEYS.includes(k));
  if (odd.length) throw new Error(`the settings have ${odd.map((k) => `"${k}"`).join(', ')}, which this command doesn't know. It knows: ${KEYS.join(', ')}`);
  if (typeof s.app !== 'string' || !path.isAbsolute(s.app) || !isFile(path.join(s.app, 'package.json'))) throw new Error('"app" in the settings is not the full path of a folder with a package.json');
  if (typeof s.defaultLang !== 'string') throw new Error('"defaultLang" in the settings is missing: the language to compare with');
  if (s.standIns && typeof s.standIns !== 'function') throw new Error('"standIns" in the settings is not a function');
  const app = fs.realpathSync(s.app);
  if (inside(app, dir)) throw new Error("the settings file has to be outside the app's folder, because the pictures go beside it");
  const at = (f) => path.resolve(app, f), story = at(file);
  if (!isFile(story)) throw new Error(`there is no story file ${story}`);
  const own = Object.entries(s.wrappers ?? {}).find(([k]) => k.endsWith(`#${name}`) && at(k.slice(0, -name.length - 1)) === story)?.[1] ?? s.wrapper;
  const wrapper = own && path.resolve(dir, own);
  if (wrapper && !isFile(wrapper)) throw new Error(`there is no wrapper ${wrapper}`);
  return {
    app, name, wrapper, story: fs.realpathSync(story), defaultLang: language(s.defaultLang, '"defaultLang"'), standIns: s.standIns ?? (() => null), publicDir: at(s.publicDir ?? 'public'),
    alias: Object.fromEntries(Object.entries(s.alias ?? {}).map(([k, f]) => [k, at(f)])),
  };
}

/** Commit, day, and the changed and untracked files. Only reads: git's own index is left alone too. */
export function checkout(app) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...a) => execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', app, ...a], { env, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const [commit, day] = git('log', '-1', '--format=%H %cs').trim().split(' '), status = git('status', '--porcelain', '--untracked-files=all');
    const lines = status.split('\n').filter(Boolean), untracked = lines.filter((l) => l.startsWith('??')).length;
    return { commit, day, changed: lines.length - untracked, untracked, status };
  } catch (e) { throw new Error(`git can't tell which commit the app's folder has, and every picture names it: ${String(e.stderr || e.message).trim()}`); }
}

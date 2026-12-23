#!/usr/bin/env node
// One story of a real app as a picture with measurements: --help says how. Built by the app's own Vite in a temporary
// folder (load.mjs), shown in a Chrome that can reach nothing (capture.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { capture, openBrowser } from './real-screen/capture.mjs';
import { load } from './real-screen/load.mjs';
import { HELP, checkout, readArgs, readSettings } from './real-screen/settings.mjs';

const texts = (elements) => elements.flatMap((e) => e.text ?? []);
let tmp = null, browser = null, stopped = 0, failed = null; // stopped: the exit code of the signal that ended it
const clean = async () => { await browser?.close(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); };
// They stay on: without them a second Ctrl-C would end Node in the middle of the clean-up.
for (const [signal, n] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => { if (!stopped) { stopped = n; clean().finally(() => process.exit(n)); } });

async function run(args) {
  const name = `${args.file}-${args.name}`.replace(/[^\p{L}\p{N}_.]+/gu, '-').replace(/^-/, '');
  const { lang } = args, to = path.join(path.dirname(args.config), 'pictures', `${name}-${args.width}x${args.height}-${lang}`);
  for (const end of ['.png', '.json']) fs.rmSync(to + end, { force: true }); // first of all: an older picture must not pass for this run's
  const settings = await readSettings(args);
  const before = checkout(settings.app);

  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'real-screen-')));
  const built = await load(settings, tmp);
  browser = openBrowser(path.join(tmp, 'profile'));
  const shoot = (l) => capture(browser, { dirs: [built, settings.publicDir], standIns: settings.standIns, width: args.width, height: args.height, lang: l });
  const [shot, other] = await Promise.all([shoot(lang), lang === settings.defaultLang ? null : shoot(settings.defaultLang)]);
  const problems = [...new Set([...(shot.problems ?? []), ...(other?.problems ?? []).map((p) => (shot.problems?.includes(p) ? p : `in ${settings.defaultLang}, to compare: ${p}`))])];
  const after = checkout(settings.app);
  if (after.commit !== before.commit || after.status !== before.status) problems.push("the app's folder changed while the picture was made, so its commit doesn't say what it shows. Run it again");
  if (problems.length) throw Object.assign(new Error(problems.join('\n')), { problems });

  const { commit, day, changed, untracked } = before, story = `${args.file}#${args.name}`;
  const seen = texts(shot.elements), was = other && new Set(texts(other.elements)), differ = was && seen.filter((t) => !was.has(t)).length;
  const language = !was ? `${lang} is the settings' default, so there is nothing to compare.` : differ ? `${differ} of ${seen.length} texts ${differ === 1 ? 'differs' : 'differ'} from ${settings.defaultLang}.` : `no text differs from ${settings.defaultLang}: ${lang} made no difference here.`;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(`${to}.json`, JSON.stringify({ story, width: args.width, height: args.height, lang, language, app: settings.app, commit, day, changed, untracked, notes: shot.notes, elements: shot.elements }, null, 1));
  fs.writeFileSync(`${to}.png`, shot.png);
  return [`Story: ${story}, ${args.width} × ${args.height}, ${lang}. This is the story, not the app's whole page.`, `App: commit ${commit.slice(0, 10)} (${day}), ${changed} changed and ${untracked} untracked files`, `Language: ${language}`,
    ...shot.notes.map((n) => `Note: ${n}`), `Picture: ${to}.png`, `Measurements: ${to}.json (${shot.elements.length} elements)`].join('\n');
}

try {
  const args = readArgs(process.argv.slice(2));
  console.log(args.help ? HELP : await run(args));
} catch (e) { failed = e; }
await clean();
// Ctrl-C also ends the bundler's helper process, and that failure can be seen here before the signal is.
if (failed) await new Promise((r) => setTimeout(r, 50));
if (failed && !stopped) console.error(`No picture.\n${(failed.problems ?? [failed.message]).map((p) => `- ${p}`).join('\n')}`);
process.exit(stopped || (failed ? 1 : 0)); // the app's bundler may keep a helper process open

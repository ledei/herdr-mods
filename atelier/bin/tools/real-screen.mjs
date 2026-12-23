#!/usr/bin/env node
// One story of a real app as a picture with measurements: --help says how. Built by the app's own Vite in a temporary
// folder (load.mjs), shown in a Chrome that can reach nothing (capture.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { capture, openBrowser } from './real-screen/capture.mjs';
import { load } from './real-screen/load.mjs';
import { HELP, checkout, readArgs, readSettings } from './real-screen/settings.mjs';

const texts = (elements) => elements.flatMap((e) => e.text ?? []);
let tmp = null, browser = null, to = null, stopped = 0, failed = null; // to: the picture's path; stopped: the first signal's exit code; failed: the first error
let end; const ended = new Promise((r) => { end = r; }); // by a signal, or by an error that nobody caught: run() may wait for an answer that never comes
const fail = (e) => { failed ??= e?.message ? e : new Error(inspect(e)); };
// They only take note, and stay on: a second Ctrl-C or a late error must not end Node in the middle of the clean-up.
for (const [signal, n] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => { stopped ||= n; end(); });
process.on('uncaughtException', (e) => { fail(e); end(); }); // a rejection too
process.once('beforeExit', () => { fail(new Error("the app's bundler or the browser stopped without an answer")); end(); }); // Node would leave here, with nothing cleaned up
const goOn = () => { if (stopped || failed) throw failed ?? new Error('stopped'); }; // run() may still be going then: it starts nothing new
const remove = (...files) => { for (const f of files) if (f) fs.rmSync(f, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); };

async function run(args) {
  const name = `${args.file}-${args.name}`.replace(/[^\p{L}\p{N}_.]+/gu, '-').replace(/^-/, '');
  const { lang } = args; to = path.join(path.dirname(args.config), 'pictures', `${name}-${args.width}x${args.height}-${lang}`);
  remove(`${to}.png`, `${to}.json`); // first of all: an older picture must not pass for this run's
  const settings = await readSettings(args);
  const before = checkout(settings.app);

  goOn();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'real-screen-')));
  const built = await load(settings, tmp);
  goOn();
  browser = openBrowser(path.join(tmp, 'profile'));
  const shoot = (l) => capture(browser, { dirs: [built, settings.publicDir], standIns: settings.standIns, width: args.width, height: args.height, lang: l });
  const [shot, other] = await Promise.all([shoot(lang), lang === settings.defaultLang ? null : shoot(settings.defaultLang)]);
  const problems = [...new Set([...(shot.problems ?? []), ...(other?.problems ?? []).map((p) => (shot.problems?.includes(p) ? p : `in ${settings.defaultLang}, to compare: ${p}`))])];
  const after = checkout(settings.app);
  if (after.commit !== before.commit || after.status !== before.status) problems.push("the app's folder changed while the picture was made, so its commit doesn't say what it shows. Run it again");
  if (problems.length) throw Object.assign(new Error(problems.join('\n')), { problems });

  goOn();
  const { commit, day, changed, untracked } = before, story = `${args.file}#${args.name}`;
  const seen = texts(shot.elements), was = other && new Set(texts(other.elements)), differ = was && seen.filter((t) => !was.has(t)).length;
  const language = !was ? `${lang} is the settings' default, so there is nothing to compare.` : differ ? `${differ} of ${seen.length} texts ${differ === 1 ? 'differs' : 'differ'} from ${settings.defaultLang}.` : `no text differs from ${settings.defaultLang}: ${lang} made no difference here.`;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(`${to}.json`, JSON.stringify({ story, width: args.width, height: args.height, lang, language, app: settings.app, commit, day, changed, untracked, notes: shot.notes, elements: shot.elements }, null, 1));
  fs.writeFileSync(`${to}.png`, shot.png);
  return [`Story: ${story}, ${args.width} × ${args.height}, ${lang}. This is the story, not the app's whole page.`, `App: commit ${commit.slice(0, 10)} (${day}), ${changed} changed and ${untracked} untracked files`, `Language: ${language}`,
    ...shot.notes.map((n) => `Note: ${n}`), `Picture: ${to}.png`, `Measurements: ${to}.json (${shot.elements.length} elements)`].join('\n');
}

let said, known;
try {
  const args = readArgs(process.argv.slice(2));
  said = args.help ? HELP : await Promise.race([run(args), ended]);
} catch (e) { fail(e); }
known = failed;
try { await browser?.close(); remove(tmp); } catch (e) { fail(e); } // once, and close() gives up after a few seconds
// Ctrl-C also ends the bundler's helper, and that failure can be seen here first. The signal is sure to be known only after
// one more round of Node's loop (setImmediate): a timer that is due runs before a signal that has already arrived.
const wait = () => new Promise((r) => setTimeout(() => setImmediate(r), 50));
await wait();
if (failed !== known) await wait(); // an error in the clean-up may come before its signal too
try { remove(tmp, ...(stopped || failed ? [to && `${to}.png`, to && `${to}.json`] : [])); } catch (e) { fail(e); } // the bundler may have written on
if (failed && !stopped) console.error(`No picture.\n${(failed.problems ?? [failed.message]).map((p) => `- ${p}`).join('\n')}`);
else if (!stopped) console.log(said);
process.exit(stopped || (failed ? 1 : 0)); // the app's bundler may keep a helper process open

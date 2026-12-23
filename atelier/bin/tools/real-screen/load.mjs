// Builds one story with the app's own Vite. Vite writes nothing: what it built is put in `tmp` here.
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inside } from './settings.mjs';

const COMPOSE = fileURLToPath(new URL('./story.mjs', import.meta.url));

// By its own name or, for a link, by that of the file it leads to. A Mac disk takes .ENV for .env too.
function refuseEnv(file) {
  const asked = file instanceof URL ? fileURLToPath(file) : String(file).split('?')[0];
  let real = asked; try { real = fs.realpathSync.native(asked); } catch { /* no such file */ }
  if ([asked, real].some((f) => path.basename(f).toLowerCase().startsWith('.env'))) throw new Error(`${asked} is an .env file, and those are never opened`);
}
// Set before the bundler is loaded. Turning its .env setting off is not enough: `new URL('../.env', import.meta.url)`,
// an import with ?raw or a url() in CSS would each put the file in the page.
function neverOpenEnv() {
  for (const [api, names] of [[fs, ['readFile', 'readFileSync', 'open', 'openSync', 'createReadStream', 'copyFile', 'copyFileSync']], [fs.promises, ['readFile', 'open', 'copyFile']]]) {
    for (const n of names) {
      const real = api[n];
      api[n] = (file, ...rest) => {
        refuseEnv(file);
        return real.call(api, file, ...rest);
      };
    }
  }
  syncBuiltinESMExports();
}

const entry = ({ story, name, wrapper }) => `import * as file from ${JSON.stringify(story)};
import { createRoot } from 'react-dom/client';
import { createElement, useEffect } from 'react';
import { compose } from ${JSON.stringify(COMPOSE)};
${wrapper ? `import Wrapper from ${JSON.stringify(wrapper)};` : 'const Wrapper = ({ children }) => children;'}
const page = window.__realScreen, failed = (e) => page.errors.push('a part of the page broke: ' + e);
let Story;
try { Story = compose(file, ${JSON.stringify(name)}, createElement); } catch (e) { page.errors.push(e.message); }
const Ready = () => { useEffect(() => { page.ready = true; }); return null; };
if (Story) createRoot(document.getElementById('root'), { onCaughtError: failed, onUncaughtError: failed })
  .render(createElement(Wrapper, { lang: page.lang }, createElement('div', { 'data-story': '', style: { display: 'contents' } }, createElement(Story)), createElement(Ready)));
`;

// Types from Storybook are gone before this runs, so what is left is a helper the story really calls.
const guard = (app) => ({
  name: 'real-screen',
  enforce: 'pre',
  async resolveId(id, from) {
    if (/^(@storybook\/|storybook(\/|$))/.test(id)) this.error(`${from} uses "${id}", which only works in Storybook`);
    // A wrapper or story outside the app has no node_modules of its own: it gets the app's.
    if (from && !/^[./\0]/.test(id) && !inside(app, from) && !from.includes('/node_modules/')) return this.resolve(id, path.join(app, 'package.json'), { skipSelf: true });
    return null;
  },
  load(id) { refuseEnv(id); return null; }, // for a bundler that reads files without Node
});

/** The folder with the built page. */
export async function load(settings, tmp) {
  const { app, alias, publicDir } = settings, dir = (n) => path.join(tmp, n);
  for (const n of ['page', 'env']) fs.mkdirSync(dir(n));
  fs.writeFileSync(path.join(dir('page'), 'entry.js'), entry(settings));
  fs.writeFileSync(path.join(dir('page'), 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><div id="root"></div><script type="module" src="./entry.js"></script></body></html>');
  for (const k of Object.keys(process.env)) if (k.startsWith('VITE_')) delete process.env[k]; // Vite would put them in the page
  let where; try { where = createRequire(path.join(app, 'package.json')).resolve('vite'); } catch { throw new Error(`the app has no Vite installed (${app}), and this command installs nothing`); }
  neverOpenEnv();
  const vite = await import(pathToFileURL(where)), out = dir('built');
  const built = await (vite.build ?? vite.default.build)({
    root: dir('page'), configFile: false, envFile: false, envDir: dir('env'), cacheDir: dir('cache'), publicDir, logLevel: 'silent',
    css: { postcss: {} }, esbuild: { jsx: 'automatic' }, resolve: { alias }, plugins: [guard(app)],
    // Vite makes its folders without waiting, and one of them could come back after `tmp` was removed.
    build: { write: false, outDir: out, copyPublicDir: false, minify: false, target: 'esnext', modulePreload: false, reportCompressedSize: false },
  }).catch((e) => { throw new Error(`the story can't be built: ${e.message.replace(/^(\[[^\]]+\] )+/, '')}`); });
  for (const f of [built].flat()[0].output) {
    const to = path.join(out, f.fileName);
    if (!inside(out, to)) throw new Error(`the app's bundler made a file whose name, ${f.fileName}, leads out of its folder`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, f.code ?? f.source);
  }
  return out;
}

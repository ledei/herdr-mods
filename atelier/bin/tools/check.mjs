#!/usr/bin/env node
// Goes through every board of a canvas, lists the real faults and makes one overview picture. It only reads the
// canvas, and it has its own static server, headless Chrome and temporary folder, so no atelierd is involved and two
// runs don't meet. Exit 0 also with faults; 1 when the check could not run; 130 on Ctrl-C.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serveBoards } from '../../server/boards.mjs';
import { send } from '../../server/http.mjs';
import { decodePng } from '../../server/record.mjs';
import { createThumbs } from '../../server/thumbs.mjs';
import { sha256 } from '../../server/canvas.mjs';
import { install, ready } from './check/page.mjs';
import { contrast, same } from './check/pixels.mjs';
import { errorText, group, hex, plain } from './check/report.mjs';
import { sheet } from './check/overview.mjs';

const HELP = `node check.mjs <canvas folder> [--widths 320,375,390] [--out <folder>]

Lists script errors, missing pictures, sideways scroll, text that doesn't fit, small buttons and low text contrast
on every board, and makes one overview picture. Each board is checked only as it looks when it opens: nothing is
clicked or typed. It only lists, and changes nothing in the canvas.

  --widths  also try phone boards (up to 500 px wide) at these widths; contrast is not measured again there
  --out     where report.json and overview.png go (default: a new temporary folder that is kept)

Buttons need 44 px on boards up to 1100 px wide and 24 px on wider ones. Text needs a contrast of 4.5, or 3 when it
is large.

Needs Chrome (CHROME), the board runtime (ATELIER_RUNTIME, else the installed copy) and the network: the runtime
loads React from cdn.jsdelivr.net.`;

const WORKERS = 2;
const REACT = /cdn\.jsdelivr\.net\/npm\/react(-dom)?@/;
// What the person who reads the result has to know: [on the screen, in report.json].
const NOT_SEEN = [
  ['changes after about a second', 'a change that comes about a second or more after the board opens'],
  ['rows cut through the middle', 'a row cut through the middle'],
  ['text cut in a tall box', 'text cut off in a box over half the board high (a real app may scroll it)'],
  ['values longer than their field', 'a value longer than its field'],
  ['text fit inside an SVG', 'text that does not fit inside an SVG drawing'],
  ['text from CSS content', 'text written as CSS content (::before, ::after)'],
  ['text dimmed behind a sheet', 'text under a see-through layer that takes presses, such as the page behind a sheet'],
  ['words over words', 'words lying over other words'],
];
class Stop extends Error {}
// A canvas's own names, labels and error texts are printed: none of them may steer the terminal.
const safe = (line) => line.replace(/[\p{Cc}\u2028\u2029\p{Bidi_Control}]+/gu, ' ');

function options(argv) {
  const o = { widths: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { help: true };
    else if (a === '--widths' || a === '--out') {
      const v = argv[++i];
      if (v === undefined) throw new Stop(`${a} needs a value`);
      if (a === '--out') o.out = v;
      else o.widths = v.split(',').map(Number);
      if (o.widths.some((w) => !Number.isInteger(w) || w < 16 || w > 4000)) throw new Stop('--widths takes whole numbers, such as 320,375,390');
    } else if (a.startsWith('-') || o.folder) throw new Stop(`unknown argument ${a} (see --help)`);
    else o.folder = a;
  }
  if (!o.folder) throw new Stop('which canvas folder? (see --help)');
  return o;
}

const appHome = () => process.env.HERDR_APP_HOME || path.join(os.homedir(), '.config', 'herdr-app');

function runtime() {
  const named = process.env.ATELIER_RUNTIME;
  if (named) {
    if (!fs.existsSync(named)) throw new Stop(`ATELIER_RUNTIME names a file that isn't there: ${named}`);
    return path.resolve(named);
  }
  const found = [path.join(appHome(), 'atelier', 'vendor', 'runtime', 'support.js'), path.join(import.meta.dirname, '..', '..', 'vendor', 'runtime', 'support.js')].find((f) => fs.existsSync(f));
  if (!found) throw new Stop('No board runtime. Install Atelier with ATELIER_RUNTIME=/path/to/dc-runtime.js, or set ATELIER_RUNTIME for this run.');
  return found;
}

// The path with the links followed, also for a folder that isn't made yet.
function real(p) {
  let head = path.resolve(p), tail = '';
  while (!fs.existsSync(head)) { tail = path.join(path.basename(head), tail); head = path.dirname(head); }
  return path.join(fs.realpathSync(head), tail);
}

function canvas(folder) {
  let dir, obj;
  try {
    dir = fs.realpathSync(folder);
    obj = JSON.parse(fs.readFileSync(path.join(dir, 'canvas.json'), 'utf8'));
    if (typeof obj !== 'object' || obj === null) throw new Error('it holds no canvas');
  } catch (e) { throw new Stop(`not a canvas folder (no readable canvas.json): ${folder}: ${e.code ?? e.message}`); }
  const boards = Object.fromEntries(Object.entries(obj.boards ?? {}).map(([file, entry]) => [file, entry ?? {}]));
  const order = [...new Set([...(Array.isArray(obj.order) ? obj.order : []), ...Object.keys(boards)])].filter((f) => Object.hasOwn(boards, f));
  return { dir, boards, order };
}

const size = (v, d) => Math.min(Math.max(Math.round(Number.isFinite(+v) ? +v : d), 16), 4000);
const served = (id, dir, boards) => ({ id, dir, file: (f) => path.join(dir, f), read: () => ({ obj: { boards } }) });

// One board at one width: → {faults, unmeasured, shot?}
async function board(thumbs, c, file, entry, width, shotTo) {
  const w = width ?? size(entry.w, 390), h = size(entry.h, 844);
  return thumbs.session(served(c.id, c.dir, { [file]: { w, h } }), file, async ({ evaluate, capture }) => {
    const full = { x: 0, y: 0, width: w, height: h };
    const status = await evaluate(`(${ready})()`);
    const errors = [...new Set([...status.consoleErrors, ...status.renderErrors])];
    const many = status.consoleErrors.length >= 20 || status.failedLoads.length >= 20;
    const faults = errors.map((e) => ({ kind: 'error', message: errorText(e) }));
    if (many) faults.push({ kind: 'error', message: '20 or more errors or failed files: the list stops there' });
    const lost = [...status.failedLoads];
    const react = !status.mounted && lost.some((u) => REACT.test(u));
    const unmeasured = [], broken = new Map();
    let shot, onlyPicture = false;
    if (!status.mounted) faults.push({ kind: 'start' });
    else {
      if (shotTo) { fs.writeFileSync(shotTo, await capture(full)); shot = shotTo; }
      await evaluate(`(${install})()`);
      const seen = await evaluate(`window.__check.look(${JSON.stringify({ min: w <= 1100 ? 44 : 24, width })})`);
      lost.push(...seen.missing);
      onlyPicture = seen.onlyPicture;
      for (const f of seen.faults) {
        if (f.kind !== 'broken') faults.push(f);
        else { broken.set(plain(f.src), f); lost.push(f.src); }
      }
      if (!width) {
        unmeasured.push(...await evaluate('window.__check.textsForContrast()'));
        await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
        for (let round = 0; ; round++) {
          const batch = await evaluate('window.__check.next()');
          unmeasured.push(...batch.unmeasured);
          if (!batch.texts.length && !batch.unmeasured.length) break;
          if (batch.texts.length) {
            // The boxes are where the board is scrolled to, so the screenshot is taken there.
            const view = { ...full, ...batch.at };
            const image = decodePng(await capture(view));
            const shoot = async (what) => {
              await evaluate(`window.__check.bare(${JSON.stringify(what)})`);
              return decodePng(await capture(view));
            };
            // A picture behind the letters: the background changes without it.
            const without = batch.texts.some((t) => t.picture) ? await shoot('pictures') : null;
            // A layer over them: with the text shown, it looks different without the layer.
            let under = null, clear = null;
            if (batch.texts.some((t) => t.veiled)) {
              await evaluate('window.__check.ink(true)');
              under = await shoot('');
              clear = await shoot('veils');
              await evaluate('window.__check.ink(false)');
            }
            await evaluate('window.__check.bare()');
            for (const t of batch.texts) {
              const reason = t.veiled && !same(under, clear, t.boxes) ? 'under a see-through layer' : t.picture && !same(image, without, t.boxes) ? 'over a picture' : null;
              if (reason) { unmeasured.push({ el: t.el, label: t.label, reason }); continue; }
              const worst = contrast(image, t.colour, t.boxes);
              if (worst && worst.ratio < (t.large ? 3 : 4.5)) faults.push({ kind: 'contrast', el: t.el, tag: t.tag, label: t.label, large: t.large, ratio: worst.ratio, value: worst.ratio, fg: hex(worst.fg), bg: hex(worst.bg) });
            }
          }
          if (round === 200) { unmeasured.push({ tag: 'board', label: '', reason: 'too many places to scroll' }); break; }
        }
      }
      const ids = await evaluate('window.__check.ids()');
      for (const f of [...faults, ...unmeasured, ...broken.values()]) if (f.el !== undefined) Object.assign(f, ids[f.el]);
    }
    for (const p of new Set(lost.map(plain))) {
      // "[object SVGAnimatedString]" is what the bridge hears from an SVG picture; its address is found on its own.
      if (p.endsWith('favicon.ico') || p.startsWith('[object ')) continue;
      const { id, imported } = broken.get(p) ?? {};
      faults.push({ kind: 'missing', path: p, id, imported });
    }
    return { faults, unmeasured, shot, react, onlyPicture };
  });
}

async function main() {
  const o = options(process.argv.slice(2));
  if (o.help) return console.log(HELP);
  const started = Date.now();
  const cv = canvas(o.folder);
  if (o.out && (real(o.out) + path.sep).startsWith(cv.dir + path.sep)) throw new Stop(`--out is inside the canvas: ${o.out}`);
  if (o.out && fs.existsSync(o.out) && !fs.statSync(o.out).isDirectory()) throw new Stop(`--out is not a folder: ${o.out}`);
  // Both are found before the temporary home exists: it has no runtime and no design systems.
  const cfg = { runtime: runtime(), dsDirs: (process.env.ATELIER_DS || path.join(appHome(), 'data', 'atelier', 'ds')).split(path.delimiter).filter(Boolean), bridge: path.join(import.meta.dirname, '..', '..', 'server', 'bridge.js'), ui: '' };

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-check-run-')));
  const hosts = new Map();
  let port, thumbs, cleaning = null, stopped = null;
  const server = http.createServer((req, res) => {
    if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, 'Forbidden host');
    serveBoards(req, res, { registry: { get: (id) => hosts.get(id) }, cfg });
  });
  // The browser, its helpers (they can outlive it for a moment) and the temporary folder, however the run ends.
  const clean = () => (cleaning ??= (async () => {
    await thumbs?.close().catch(() => {});
    server.closeAllConnections();
    server.close();
    const ours = tmp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (let i = 0; i < 100 && spawnSync('pkill', ['-9', '-f', '--', ours]).status === 0; i++) await new Promise((r) => setTimeout(r, 20));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  })());
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.on(signal, () => { if (stopped) return; stopped = code; clean().finally(() => process.exit(code)); });
  }

  try {
    await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok));
    port = server.address().port;
    thumbs = createThumbs({ home: path.join(tmp, 'data', 'atelier'), boards: () => `http://127.0.0.1:${port}`, emit: () => {} });
    const c = { id: 'c0ffee000001', dir: cv.dir };
    hosts.set(c.id, served(c.id, cv.dir, cv.boards));

    const jobs = [], notChecked = [], results = [];
    // A board that is edited or removed under the check is not checked: its faults and its checksum are of one version.
    const sums = new Map(), moved = new Map();
    const sum = (file) => { try { return sha256(fs.readFileSync(path.join(cv.dir, file))); } catch { return null; } };
    const still = (file) => {
      const now = sum(file);
      if (now === null) moved.set(file, 'removed during the run');
      else if (now !== sums.get(file) && !moved.has(file)) moved.set(file, 'changed during the run');
      return !moved.has(file);
    };
    for (const file of cv.order) {
      if (!file.endsWith('.dc.html') || !fs.existsSync(path.join(cv.dir, file))) { notChecked.push({ file, why: file.endsWith('.dc.html') ? 'the file is missing' : 'not a board file' }); continue; }
      jobs.push({ file, width: null });
    }
    for (const width of o.widths) {
      for (const { file } of jobs.filter((j) => !j.width)) {
        const w = size(cv.boards[file].w, 390);
        if (w <= 500 && w !== width) jobs.push({ file, width });
      }
    }
    if (!jobs.length) throw new Stop('the canvas has no board to check');

    const one = async (n) => {
      const { file, width } = jobs[n];
      if (!sums.has(file)) sums.set(file, sum(file));
      if (!still(file)) return;
      try {
        const r = await board(thumbs, c, file, cv.boards[file], width, width ? null : path.join(tmp, `shot-${n}.png`));
        if (still(file)) results[n] = { file, width, ...r };
      } catch (e) {
        if (/no Chrome/.test(e.message)) throw new Stop(e.message);
        if (still(file)) notChecked.push({ file, why: `${width ? `at width ${width}: ` : ''}${plain(e.message)}` });
      }
    };
    await one(0);
    if (results[0]?.react) throw new Stop("the board runtime couldn't load React from cdn.jsdelivr.net: the check needs the network");
    let next = 1;
    await Promise.all(Array.from({ length: WORKERS }, async () => { while (next < jobs.length && !stopped) await one(next++); }));
    if (stopped) return;

    // Once more for those changed after their turn.
    for (const file of sums.keys()) still(file);
    for (const [file, why] of moved) notChecked.push({ file, why });
    const kept = results.filter((r) => r && !moved.has(r.file));
    const found = [], unmeasured = [];
    for (const r of kept) {
      found.push(...r.faults.map((f) => ({ ...f, file: r.file, width: r.width })));
      unmeasured.push(...r.unmeasured.map((u) => ({ file: r.file, id: u.id ?? undefined, label: u.label, reason: u.reason })));
    }
    const faults = group(found, cv.order);
    const checked = kept.filter((r) => !r.width);
    const onlyPictures = checked.filter((r) => r.onlyPicture).map((r) => r.file);

    // The overview: a page of screenshots, served like a second canvas from the temporary folder.
    let overview = null, noOverview = null;
    try {
      const shots = jobs.map((j, n) => ({ ...j, n })).filter((j) => !j.width).map(({ file, n }) => ({
        file, src: results[n]?.shot && !moved.has(file) ? path.basename(results[n].shot) : null, w: size(cv.boards[file].w, 390), h: size(cv.boards[file].h, 844),
        faults: faults.filter((f) => f.where.some((w) => w.file === file)).length,
      }));
      const page = sheet(shots);
      const o2 = served('c0ffee000002', tmp, { 'Overview.dc.html': page });
      fs.writeFileSync(o2.file('Overview.dc.html'), page.html);
      hosts.set(o2.id, o2);
      overview = await thumbs.session(o2, 'Overview.dc.html', async ({ evaluate, capture }) => {
        await evaluate('Promise.all([...document.images].map((i) => i.decode().catch(() => {})))');
        return capture({ x: 0, y: 0, width: page.w, height: page.h });
      });
    } catch (e) { noOverview = plain(e.message); }
    if (stopped) return;

    const out = o.out ? path.resolve(o.out) : fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-check-'));
    fs.mkdirSync(out, { recursive: true });
    const report = path.join(out, 'report.json'), picture = path.join(out, 'overview.png');
    fs.writeFileSync(report, JSON.stringify({
      canvas: path.basename(cv.dir), widths: o.widths, faults, notMeasured: unmeasured, notChecked, onlyPictures, notSeen: NOT_SEEN.map(([, long]) => long),
      boards: checked.map((r) => ({ file: r.file, sha256: sums.get(r.file) })),
    }, null, 1));
    if (overview) fs.writeFileSync(picture, overview);

    const reasons = Object.entries(unmeasured.reduce((all, u) => ({ ...all, [u.reason]: (all[u.reason] ?? 0) + 1 }), {}));
    console.log([
      `Checked ${checked.length} of ${cv.order.length} boards in ${Math.round((Date.now() - started) / 1000)} s${o.widths.length ? `, phone boards also at ${o.widths.join(', ')} (contrast only at their own size)` : ''}.`,
      'Each board was checked only as it looks when it opens. Buttons need 44 px on boards up to 1100 px wide, 24 px on wider ones.',
      '',
      ...(faults.length ? faults.map((f) => f.line) : ['No faults found.']),
      ...(reasons.length ? [`not measured  contrast of ${unmeasured.length} text${unmeasured.length > 1 ? 's' : ''} (${reasons.map(([why, n]) => `${n} ${why}`).join(', ')}) — listed in report.json`] : []),
      ...notChecked.map((n) => `not checked  ${n.file}: ${n.why}`),
      ...(onlyPictures.length ? [onlyPictures.length === 1 ? '1 board is only a picture: nothing inside it can be checked.' : `${onlyPictures.length} boards are only a picture: nothing inside them can be checked.`] : []),
      `Not seen: ${NOT_SEEN.map(([short]) => short).join(', ')} (more in report.json).`,
      '',
      report,
      overview ? picture : `no overview picture: ${noOverview}`,
    ].map(safe).join('\n'));
  } finally {
    await clean();
  }
}

// Ended outright: a Chrome that failed to start can leave its output open.
main().then(() => process.stdout.write('', () => process.exit(0)), (e) => {
  process.stderr.write(`check: ${e instanceof Stop ? safe(e.message) : e.stack.split('\n').map(safe).join('\n')}\n`, () => process.exit(1));
});

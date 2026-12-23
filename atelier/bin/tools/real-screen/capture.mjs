// A Chrome of its own that shows a folder of files, answers or refuses every request itself, and measures the page.
// Nothing leaves it: no server, no port, no name or address it can connect to, and a new empty profile.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { inside } from './settings.mjs';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HOME = 'http://screen.localhost'; // a secure address, so the app's code runs as it does on https
const LOAD_MS = 30000, STILL_MS = 6000;
const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(what)), ms); })]).finally(() => clearTimeout(t)); };

/** Started over a pipe, so there is no debugging port, and Chrome ends with this process whatever ends it. */
export function openBrowser(profile) {
  // --host-resolver-rules is the only thing that stops a connection from being opened: the request rules don't see a web socket in time.
  const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--host-resolver-rules=MAP * ~NOTFOUND', '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-breakpad',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--hide-scrollbars', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: true });
  const waiting = new Map(), listeners = new Map(); // listeners: a page's session, or its browser context → its events
  let id = 0, rest = '', dead = null;
  const end = (why) => { dead ??= new Error(why); for (const w of waiting.values()) w.no(dead); waiting.clear(); };
  proc.once('error', (e) => end(`Chrome doesn't start: ${e.message}`)).once('exit', () => end('Chrome went away'));
  const [input, output] = [proc.stdio[3], proc.stdio[4]];
  input?.on('error', () => {});
  output?.setEncoding('utf8').on('data', (d) => {
    const parts = (rest + d).split('\0'); rest = parts.pop();
    for (const p of parts) {
      const m = JSON.parse(p), w = waiting.get(m.id);
      if (w) { waiting.delete(m.id); m.error ? w.no(new Error(m.error.message)) : w.ok(m.result); } else listeners.get(m.sessionId ?? m.params?.targetInfo?.browserContextId)?.(m.method, m.params);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { if (dead) return no(dead); waiting.set(++id, { ok, no }); input.write(JSON.stringify({ id, method, params, sessionId }) + '\0'); });
  // Its helpers too, which can outlive it for a moment and write in the profile: the group is all of them (`detached`).
  // Killed hard, because the profile is thrown away. False when none is left.
  const kill = (signal = 'SIGKILL') => { try { return proc.pid ? process.kill(-proc.pid, signal) : false; } catch { return false; } };
  const atExit = () => kill();
  process.once('exit', atExit);
  send('Target.setDiscoverTargets', { discover: true }).catch(() => {}); // tells about new windows
  return { send, listen: (from, fn) => listeners.set(from, fn), close: async () => { kill(); for (const from = Date.now(); kill(0) && Date.now() - from < 4000;) await sleep(20); process.off('exit', atExit); } };
}

/** The file an address of our own names: only in these folders, and never a hidden one. */
function fileFor(dirs, url) {
  let p; try { p = decodeURIComponent(new URL(url).pathname); } catch { return null; }
  if (p.split('/').some((s) => s.startsWith('.'))) return null;
  for (const dir of dirs) {
    let f; try { f = fs.realpathSync(path.join(dir, p === '/' ? 'index.html' : p)); } catch { continue; }
    if (inside(fs.realpathSync(dir), f) && fs.statSync(f).isFile()) return f;
  }
  return null;
}

const WINDOW = 'the page opens a window';
// In every page and frame before its own code: what the page tells us, and two ways out that ask for nothing we would see.
const FIRST = (lang) => `(() => {
  const page = window.__realScreen = { lang: ${JSON.stringify(lang)}, ready: false, errors: [] };
  const say = window.__realScreenSays; // reaches the command from a frame too
  window.open = (u) => { say('${WINDOW}: ' + new URL(u ?? '', document.baseURI)); return null; };
  window.RTCPeerConnection = window.webkitRTCPeerConnection = function () { const m = 'the page starts a WebRTC connection'; say(m); throw new Error(m); };
  addEventListener('DOMContentLoaded', () => { document.documentElement.lang = page.lang; });
})()`;

const MEASURE = `(() => {
  const own = (e) => [...e.childNodes].map((n) => (n.nodeType === 3 ? n.data : n.nodeType === 1 ? ' ' : '')).join('').replace(/\\s+/g, ' ').trim();
  const clear = (c) => /^rgba\\(.*, 0\\)$/.test(c), px = (n) => Math.round(n * 10) / 10, elements = [];
  let story = false;
  for (const e of document.body.querySelectorAll('*')) {
    if (e.matches('script, style, svg *') || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const r = e.getBoundingClientRect(), c = getComputedStyle(e);
    if (r.width <= 1 || r.height <= 1) continue;
    const field = e.matches('input:not([type=hidden]), textarea, select'), text = field ? e.value || e.placeholder || '' : own(e);
    const paint = {
      ...(clear(c.backgroundColor) ? {} : { background: c.backgroundColor }), ...(c.backgroundImage === 'none' ? {} : { backgroundImage: c.backgroundImage.slice(0, 300) }),
      ...(['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(c['border' + s + 'Width']) && !clear(c['border' + s + 'Color'])) ? { borderColor: c.borderColor } : {}),
    };
    if (!text && !field && !Object.keys(paint).length && !e.matches('img, svg, canvas, video')) continue;
    if ((e.closest('[data-story]') || !e.closest('#root')) && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth) story = true;
    let opacity = 1; for (let a = e; a; a = a.parentElement) opacity *= getComputedStyle(a).opacity;
    elements.push({ tag: e.tagName.toLowerCase(), ...(text ? { text } : {}), x: px(r.x), y: px(r.y), width: px(r.width), height: px(r.height), ...(text ? { color: field && !e.value ? getComputedStyle(e, '::placeholder').color : c.color, fontSize: c.fontSize, fontWeight: c.fontWeight, lineHeight: c.lineHeight, fontFamily: c.fontFamily } : {}), ...paint, ...(opacity < 1 ? { opacity: Math.round(opacity * 1000) / 1000 } : {}) });
  }
  const images = [...document.images].filter((i) => i.src || i.srcset); // currentSrc is empty until the first byte is in
  return { elements, story, waiting: document.fonts.status === 'loading' || images.some((i) => !i.complete && i.loading !== 'lazy'), broken: [...images.filter((i) => i.complete && !i.naturalWidth).map((i) => 'the picture ' + (i.currentSrc || i.src).slice(0, 200) + ' can\\'t be shown'), ...[...document.fonts].filter((f) => f.status === 'error').map((f) => 'the font ' + f.family + ' ' + f.weight + ' can\\'t be used')] };
})()`;
const ONE_COLOUR = (png) => `(async () => {
  const i = await createImageBitmap(new Blob([Uint8Array.from(atob(${JSON.stringify(png)}), (c) => c.charCodeAt(0))])), c = new OffscreenCanvas(i.width, i.height).getContext('2d');
  c.drawImage(i, 0, 0);
  return new Uint32Array(c.getImageData(0, 0, i.width, i.height).data.buffer).every((p, _, all) => p === all[0]);
})()`;

/** Shows the page in `lang`. Resolves { png, elements, notes }, or { problems } when anything at all is missing or wrong. */
export async function capture(browser, { dirs, standIns, width, height, lang }) {
  const problems = new Set(), notes = new Set();
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => browser.send(method, params, sessionId);
  let last = Date.now(); // of the page's latest request

  async function answer({ requestId, request: { method, url } }) {
    last = Date.now();
    const reply = (status, type, body = '') => send('Fetch.fulfillRequest', { requestId, responseCode: status, body: Buffer.from(body).toString('base64'), responseHeaders: Object.entries({
      'content-type': type, 'access-control-allow-origin': HOME, 'access-control-allow-credentials': 'true',
      // Workers and frames would ask on their own, where we don't see it.
      'content-security-policy': "worker-src 'none'; frame-src 'none'; object-src 'none'",
    }).map(([name, value]) => ({ name, value })) });
    const ours = new URL(url).origin === HOME, file = ours && method === 'GET' ? fileFor(dirs, url) : null;
    if (file) return reply(200, TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream', fs.readFileSync(file));
    const own = await standIns({ method, url });
    if (own) return reply(own.status ?? 200, own.type ?? 'text/plain', own.body);
    if (ours && new URL(url).pathname === '/favicon.ico') { notes.add('The app has no favicon.ico. The page asked for it and got an empty answer.'); return reply(204, 'image/x-icon'); }
    problems.add(`${method} ${url} has no file and no stand-in`);
    return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
  }
  browser.listen(sessionId, (method, p) => {
    if (method === 'Fetch.requestPaused') answer(p).catch((e) => { problems.add(`${p.request.method} ${p.request.url} got no answer: ${e.message}`); send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Failed' }).catch(() => {}); });
    else if (method === 'Network.webSocketCreated' || method === 'Network.webTransportCreated') problems.add(`${p.url} is a live connection, and those are not allowed`);
    else if (method === 'Runtime.exceptionThrown') problems.add(`the page stopped with an error: ${(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text).split('\n    at ')[0]}`);
    else if (method === 'Runtime.consoleAPICalled' && p.type === 'error') notes.add(`The page logged an error: ${p.args.map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 300)}`);
    else if (method === 'Log.entryAdded' && p.entry.level === 'error' && ['security', 'javascript'].includes(p.entry.source)) problems.add(p.entry.text.trim());
    else if (method === 'Runtime.bindingCalled') problems.add(p.payload);
    else if (method === 'Page.windowOpen') problems.add(`${WINDOW}: ${p.url}`); // from a link or a form
    else if (method === 'Preload.preloadingAttemptSourcesUpdated') for (const { key } of p.preloadingAttemptSources) problems.add(`the page prepares another page: ${key.url}`); // prerender and prefetch
    else if (method === 'Page.javascriptDialogOpening') { problems.add(`the page opens a dialog: ${p.message}`); send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); }
    else if (method === 'Inspector.targetCrashed') problems.add('the page crashed');
  });
  browser.listen(browserContextId, (method, { targetInfo: { type, targetId: id, url } }) => {
    if (method === 'Target.targetCreated' && type === 'page' && id !== targetId && ![...problems].some((p) => p.startsWith(WINDOW))) problems.add(`${WINDOW}: ${url || 'its address is not known'}`);
  });
  const read = async (expression) => {
    const r = await within(send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }), LOAD_MS, `the page didn't answer for ${LOAD_MS / 1000} seconds`);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };

  try {
    await Promise.all(['Page', 'Network', 'Runtime', 'Log', 'Inspector', 'Preload'].map((d) => send(`${d}.enable`)));
    await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    const phone = width < 600;
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: phone });
    await send('Emulation.setTouchEmulationEnabled', { enabled: phone });
    await send('Emulation.setLocaleOverride', { locale: lang });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
    await send('Runtime.addBinding', { name: '__realScreenSays' });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: FIRST(lang) });
    await within(send('Page.navigate', { url: `${HOME}/` }), LOAD_MS, "the page didn't open");

    const start = Date.now();
    for (let ready = false; !ready; await sleep(50)) {
      const page = await read('({ ready: __realScreen.ready, errors: __realScreen.errors })');
      ready = page.ready || page.errors.length > 0 || problems.size > 0;
      if (!ready && Date.now() - start > LOAD_MS) throw new Error(`the story didn't show within ${LOAD_MS / 1000} seconds`);
    }
    // Still: nothing asked for lately, every picture in, and two looks that measure the same.
    let now, before, same = false;
    for (const from = Date.now(); !same && Date.now() - from < STILL_MS; before = JSON.stringify(now)) {
      await sleep(250);
      now = await read(MEASURE);
      same = !now.waiting && Date.now() - last > 250 && before === JSON.stringify(now);
    }
    if (now.waiting) problems.add(`a picture or font on the page was still loading after ${STILL_MS / 1000} seconds`);
    else if (!same) notes.add(`The page still moved after ${STILL_MS / 1000} seconds, so the picture is one moment of it.`);
    const { data } = await within(send('Page.captureScreenshot', { format: 'png' }), LOAD_MS, 'Chrome took no picture');
    for (const p of await read('__realScreen.errors')) problems.add(p);
    if (!problems.size) for (const p of now.broken) problems.add(p); // else most likely the same thing again
    if (!problems.size && !now.story) problems.add('the page is empty: the story draws nothing that can be seen');
    else if (!problems.size && await read(ONE_COLOUR(data))) problems.add('the page is empty: the picture is one single colour');
    if (!problems.size) return { png: Buffer.from(data, 'base64'), elements: now.elements, notes: [...notes] };
  } catch (e) { problems.add(e.message); } finally { await browser.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {}); }
  return { problems: [...problems] };
}

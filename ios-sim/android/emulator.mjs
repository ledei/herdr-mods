// Drive an Android emulator from Node: discovery, boot/shutdown, gRPC screen and input, adb for the rest.
// gRPC is plain h2c with a hand-written protobuf subset of emulator/lib/emulator_controller.proto (no npm packages).
import http2 from 'node:http2';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';

// ---- SDK, AVDs, running emulators ----

export const sdkRoot = (env = process.env) =>
  env.ANDROID_HOME || env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'Library/Android/sdk');
export const RUNNING_DIR = path.join(os.homedir(), 'Library/Caches/TemporaryItems/avd/running');

function run(file, args, { encoding = 'utf8', timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding, timeout, maxBuffer: 64 << 20 }, (err, stdout, stderr) => {
      if (err) {
        Object.assign(err, { stdout, stderr });
        if (err.code === 'ENOENT') err.message = `${file} not found: install the Android SDK (emulator + platform-tools) or set ANDROID_HOME`;
        else err.message = `${path.basename(file)} ${args.join(' ')}: ${String(stderr || stdout || err.message).trim().split('\n').at(-1)}`;
        return reject(err);
      }
      resolve(stdout);
    });
  });
}
const adbBin = () => path.join(sdkRoot(), 'platform-tools/adb');
export const adb = (serial, args, opts) => run(adbBin(), ['-s', serial, ...args], opts);
const emulatorBin = () => path.join(sdkRoot(), 'emulator/emulator');

export const listAvds = async () =>
  (await run(emulatorBin(), ['-list-avds'])).split('\n').map((l) => l.trim()).filter((l) => /^[\w.-]+$/.test(l));

export const parseIni = (text) => Object.fromEntries(text.split('\n').filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));

export const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

// Emulators that adb sees but that wrote no pid_*.ini (started by Android Studio or without -grpc-use-token).
async function adbOnly() {
  let out;
  try { out = await run(adbBin(), ['devices']); } catch { return []; }
  const serials = out.split('\n').map((l) => l.split('\t')).filter(([s, st]) => s.startsWith('emulator-') && st?.trim() === 'device').map(([s]) => s);
  return Promise.all(serials.map(async (serial) => ({
    serial, avd: (await adb(serial, ['emu', 'avd', 'name']).catch(() => '')).split('\n')[0].trim() || null,
  })));
}

// Running emulators: {serial, avd, pid, avdDir, grpc: {port, token} | null}. A pid_*.ini whose pid is dead is stale and skipped.
export async function running({ dir = RUNNING_DIR, others = adbOnly } = {}) {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(dir); } catch {}
  for (const f of files) {
    const pid = +(/^pid_(\d+)\.ini$/.exec(f)?.[1] ?? 0);
    if (!pid || !alive(pid)) continue;
    const ini = parseIni(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!ini['port.serial']) continue;
    out.push({ serial: `emulator-${ini['port.serial']}`, avd: ini['avd.id'] || ini['avd.name'] || null, pid, avdDir: ini['avd.dir'] || null,
      grpc: ini['grpc.port'] ? { port: +ini['grpc.port'], token: ini['grpc.token'] } : null });
  }
  for (const d of await others()) if (!out.some((o) => o.serial === d.serial)) out.push({ ...d, pid: null, avdDir: null, grpc: null });
  return out;
}

// The AVD's config.ini says whether gRPC sendKey works: with hw.keyboard = no (the emulator's default) it is a silent no-op.
export function hwKeyboard(avdDir) {
  try { return parseIni(fs.readFileSync(path.join(avdDir, 'config.ini'), 'utf8'))['hw.keyboard'] === 'yes'; } catch { return false; }
}

// The picker's line for an AVD: its display name, API level, and whether its image has 16 KB pages (ps16k), which
// this Mac's emulator can't run (see bootFailure).
export function avdInfo(avd, home = process.env.ANDROID_AVD_HOME || path.join(os.homedir(), '.android/avd')) {
  let c = {};
  try { c = parseIni(fs.readFileSync(path.join(parseIni(fs.readFileSync(path.join(home, `${avd}.ini`), 'utf8')).path, 'config.ini'), 'utf8')); } catch {}
  const sys = `${c['image.sysdir.1'] ?? ''} ${c['tag.id'] ?? ''}`;
  return { name: c['avd.ini.displayname'] || avd.replace(/_/g, ' '), api: +(/android-(\d+)/.exec(sys)?.[1] ?? 0) || null, pages16k: /ps16k/.test(sys) };
}

// ---- boot / shutdown ----

// 16 KB-page system images (ps16k) can fail on a Mac: hvf is off and qemu loops on mprotect.
export const bootFailure = (log) =>
  /hvf is not enabled/.test(log) && (log.match(/mprotect failed/g) ?? []).length >= 3
    ? "This Mac can't run this system image (16 KB pages). Use an AVD with a 4 KB-page image (not ps16k)." : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function boot(avd, { timeoutMs = 300000, dir = RUNNING_DIR } = {}) {
  const avds = await listAvds();
  if (!avds.includes(avd)) throw new Error(`no AVD named '${avd}'. AVDs: ${avds.join(', ') || 'none'}`);
  const up = (await running({ dir })).find((d) => d.avd === avd);
  if (up) return up;
  const logDir = path.join(os.tmpdir(), 'herdr-android');
  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, `${avd}.log`);
  const fd = fs.openSync(log, 'w');
  const child = spawn(emulatorBin(), ['-avd', avd, '-qt-hide-window', '-grpc-use-token', '-no-boot-anim'],
    { detached: true, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  child.unref();
  let exited = false;
  child.on('exit', () => { exited = true; });
  child.on('error', () => { exited = true; });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(500);
    const text = fs.readFileSync(log, 'utf8');
    const why = bootFailure(text);
    if (why) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} throw new Error(`${why} (log: ${log})`); }
    const d = (await running({ dir, others: async () => [] })).find((x) => x.pid === child.pid);
    if (!d) {
      if (exited) throw new Error(`emulator exited while booting ${avd}: ${text.trim().split('\n').slice(-3).join(' | ')} (log: ${log})`);
      continue;
    }
    if ((await adb(d.serial, ['shell', 'getprop', 'sys.boot_completed'], { timeout: 5000 }).catch(() => '')).trim() !== '1') continue;
    if (await grpc(d, (c) => c.call('getStatus', Buffer.alloc(0))).then(() => true, () => false)) return { ...d, log };
  }
  throw new Error(`${avd} did not finish booting in ${timeoutMs / 1000} s; it may still be starting (log: ${log})`);
}

export async function shutdown(d, { timeoutMs = 30000 } = {}) {
  await adb(d.serial, ['emu', 'kill']);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (d.pid ? !alive(d.pid) : !(await adbOnly()).some((x) => x.serial === d.serial)) return;
    await sleep(300);
  }
  throw new Error(`${d.serial} is still running ${timeoutMs / 1000} s after emu kill`);
}

// ---- protobuf (the few messages used) ----

const varint = (n) => {
  const b = []; n = BigInt(n); if (n < 0n) n += 1n << 64n;
  do { let x = Number(n & 0x7fn); n >>= 7n; if (n) x |= 0x80; b.push(x); } while (n);
  return Buffer.from(b);
};
const fVar = (no, v) => (v ? Buffer.concat([varint(no << 3), varint(v)]) : Buffer.alloc(0));
const fLen = (no, buf) => Buffer.concat([varint((no << 3) | 2), varint(buf.length), buf]);
const fStr = (no, s) => (s ? fLen(no, Buffer.from(s)) : Buffer.alloc(0));

export function decode(buf) { // -> {fieldNo: [value...]}: varint as Number, length-delimited as Buffer
  const out = {}; let i = 0;
  const rv = () => { let r = 0n, s = 0n, b; do { b = buf[i++]; r |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return r; };
  while (i < buf.length) {
    const tag = Number(rv()), no = tag >> 3, wt = tag & 7; let v;
    if (wt === 0) v = Number(rv());
    else if (wt === 2) { const l = Number(rv()); v = buf.subarray(i, i + l); i += l; }
    else if (wt === 1) { v = buf.readBigUInt64LE(i); i += 8; }
    else if (wt === 5) { v = buf.readUInt32LE(i); i += 4; }
    else throw new Error('protobuf wire type ' + wt);
    (out[no] ||= []).push(v);
  }
  return out;
}
// ImageFormat{format=1 (PNG=0, RGBA8888=1), width=3, height=4, transport=6 ImageTransport{channel=1 (MMAP=1), handle=2}}
export const imageFormat = ({ format = 1, width = 0, height = 0, mmap } = {}) => Buffer.concat([
  fVar(1, format), fVar(3, width), fVar(4, height),
  mmap ? fLen(6, Buffer.concat([fVar(1, 1), fStr(2, 'file://' + mmap)])) : Buffer.alloc(0)]);
// Image{format=1 ImageFormat{rotation=2 Rotation{rotation=1}}, image=4, seq=5}. rotation: how far the emulator turned
// the picture, in quarter turns counterclockwise (the device's own turn: setPhysicalModel ROTATION).
export const parseImage = (buf) => {
  const m = decode(buf); const f = decode(m[1]?.[0] ?? Buffer.alloc(0));
  return { width: f[3]?.[0] ?? 0, height: f[4]?.[0] ?? 0, data: m[4]?.[0] ?? Buffer.alloc(0), seq: m[5]?.[0] ?? 0,
    rotation: f[2] ? decode(f[2][0])[1]?.[0] ?? 0 : 0 };
};
// PhysicalModelValue{target=1 (ROTATION=1), value=3 ParameterValue{data=1 packed floats}}: the device's turn in degrees,
// [x, y, z]; z = 90 is a quarter turn counterclockwise (the picture's rotation 1, LANDSCAPE).
export const rotationModel = (xyz) => {
  const data = Buffer.alloc(12);
  xyz.forEach((v, i) => data.writeFloatLE(v, i * 4));
  return Buffer.concat([fVar(1, 1), fLen(3, fLen(1, data))]);
};
export const parseRotationModel = (buf) => {
  const data = decode(decode(buf)[3]?.[0] ?? Buffer.alloc(0))[1]?.[0] ?? Buffer.alloc(0);
  return [0, 1, 2].map((i) => (data.length >= i * 4 + 4 ? data.readFloatLE(i * 4) : 0));
};
// TouchEvent{touches=1 Touch{x=1, y=2, identifier=3, pressure=4, touch_major=5, touch_minor=6}}
// Android reads a touch-down that carries no contact size as a stylus (Gboard then opens its handwriting sheet), and the
// kernel drops an unchanged size, so a down sets the size the emulator's own mouse clicks use and a lift resets it to 1.
export const touchEvent = (x, y, down) => fLen(1, Buffer.concat([fVar(1, x), fVar(2, y),
  fVar(4, down ? 1024 : 0), fVar(5, down ? 1280 : 1), fVar(6, down ? 1280 : 1)]));
// KeyboardEvent{eventType=2 (keypress=2), key=4, text=5}
export const keyEvent = ({ key, text }) => Buffer.concat([fVar(2, 2), fStr(4, key), fStr(5, text)]);

// ---- gRPC over h2c ----

const SVC = '/android.emulation.control.EmulatorController/';
const WIN = 32 << 20; // the default 64 KB HTTP/2 window costs a round trip per 64 KB of pixels (450 ms -> 6 ms per frame)

export function connect({ port, token }) {
  const session = http2.connect(`http://127.0.0.1:${port}`, { settings: { initialWindowSize: WIN } });
  session.on('connect', () => session.setLocalWindowSize(WIN));
  session.on('error', () => {}); // surfaces on the request
  function request(method, msg, onMsg) {
    let req, stopped = false;
    const done = new Promise((resolve, reject) => {
      req = session.request({ ':method': 'POST', ':path': SVC + method, 'content-type': 'application/grpc',
        te: 'trailers', authorization: 'Bearer ' + token });
      let chunks = [], have = 0, need = -1, status, message, failed;
      const msgs = [];
      const take = (n) => { // chunks stay in a list until a whole message is there
        const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, have);
        const out = all.subarray(0, n), rest = all.subarray(n);
        chunks = rest.length ? [rest] : []; have = rest.length; return out;
      };
      const grpcStatus = (h) => { if (h['grpc-status'] !== undefined) { status = String(h['grpc-status']); message = h['grpc-message']; } };
      req.on('response', grpcStatus);
      req.on('trailers', grpcStatus);
      req.on('data', (chunk) => {
        chunks.push(chunk); have += chunk.length;
        for (;;) {
          if (need < 0) { if (have < 5) break; need = take(5).readUInt32BE(1); }
          if (have < need) break;
          const m = take(need); need = -1;
          onMsg ? onMsg(m) : msgs.push(m);
        }
      });
      req.on('error', (e) => { failed = e; });
      req.on('close', () => {
        if (status === '0' || stopped) resolve(msgs); // a stop we asked for is not an error
        else if (status) reject(new Error(`${method}: grpc-status ${status} ${decodeURIComponent(message ?? '')}`.trim()));
        else reject(new Error(`${method}: ${failed?.message ?? 'stream closed without a status'}`));
      });
      const head = Buffer.alloc(5); head.writeUInt32BE(msg.length, 1);
      req.end(Buffer.concat([head, msg]));
    });
    return { done, cancel: () => { stopped = true; req.close(http2.constants.NGHTTP2_CANCEL); } };
  }
  return {
    call: (method, msg) => request(method, msg).done,
    stream: (method, msg, onMsg) => request(method, msg, onMsg),
    close: () => session.close(),
  };
}

async function grpc(d, fn) {
  const c = connect(d.grpc);
  try { return await fn(c); } finally { c.close(); }
}

// ---- screen and input (coordinates in device pixels) ----
// Emulators without gRPC (no pid_*.ini: Android Studio or a plain emulator command) use adb instead, which is slower.
// Each returns the path it used: 'grpc' or 'adb'.

// RGBA8888 rows come top-down (emulator 36.5; the proto's "bottom up" comment is wrong).
export function png(width, height, rgba) {
  const stride = width * 4, raw = Buffer.alloc((stride + 1) * height); // each row: filter byte 0, then the pixels
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type, data) => {
    const td = Buffer.concat([Buffer.from(type), data]), b = Buffer.alloc(td.length + 8);
    b.writeUInt32BE(data.length, 0); td.copy(b, 4); b.writeUInt32BE(zlib.crc32(td), 4 + td.length); return b;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

// RGBA + PNG encoding here beats the emulator's own PNG: 50 vs 73 ms at 1080x2400.
export async function screenshot(d) {
  if (!d.grpc) {
    const p = await adb(d.serial, ['exec-out', 'screencap', '-p'], { encoding: 'buffer' });
    if (p.toString('latin1', 1, 4) !== 'PNG') throw new Error(`screencap on ${d.serial} returned no PNG`);
    return { png: p, width: p.readUInt32BE(16), height: p.readUInt32BE(20), via: 'adb' };
  }
  return grpc(d, async (c) => {
    const img = parseImage((await c.call('getScreenshot', imageFormat({})))[0]);
    return { png: png(img.width, img.height, img.data), width: img.width, height: img.height, via: 'grpc' };
  });
}

/** A hash of the screen's pixels, to tell whether an action changed anything, without the top 6%: the status bar's clock
 *  and icons change by themselves. */
export async function mark(d) {
  let img;
  if (d.grpc) img = await grpc(d, async (c) => parseImage((await c.call('getScreenshot', imageFormat({})))[0]));
  else { // screencap's raw form: width, height, format (and a color space on newer ones), then RGBA
    const b = await adb(d.serial, ['exec-out', 'screencap'], { encoding: 'buffer', timeout: 2000 });
    const [width, height] = [b.readUInt32LE(0), b.readUInt32LE(4)], head = b.length - width * height * 4;
    if (head !== 12 && head !== 16) throw new Error(`screencap on ${d.serial} returned no raw picture`);
    img = { width, height, data: b.subarray(head) };
  }
  return crypto.createHash('sha256').update(img.data.subarray(Math.round(img.height * 0.06) * img.width * 4)).digest('hex');
}

export async function tap(d, x, y) {
  if (!d.grpc) { await adb(d.serial, ['shell', 'input', 'tap', String(x), String(y)]); return 'adb'; }
  await grpc(d, async (c) => {
    await c.call('sendTouch', touchEvent(x, y, true));
    await c.call('sendTouch', touchEvent(x, y, false));
  });
  return 'grpc';
}

export async function swipe(d, x1, y1, x2, y2, ms = 300) {
  if (!d.grpc) { await adb(d.serial, ['shell', 'input', 'swipe', ...[x1, y1, x2, y2, ms].map(String)]); return 'adb'; }
  await grpc(d, async (c) => {
    const steps = Math.max(1, Math.round(ms / 16));
    for (let i = 0; i <= steps; i++) {
      await c.call('sendTouch', touchEvent(Math.round(x1 + (x2 - x1) * i / steps), Math.round(y1 + (y2 - y1) * i / steps), true));
      if (i < steps) await sleep(ms / steps);
    }
    await c.call('sendTouch', touchEvent(x2, y2, false));
  });
  return 'grpc';
}

export const KEYS = { back: ['GoBack', 4], home: ['GoHome', 3], recents: ['AppSwitch', 187], power: ['Power', 26],
  // the overlay's editing keys: W3C key names for gRPC, Android keycodes for adb
  enter: ['Enter', 66], backspace: ['Backspace', 67], tab: ['Tab', 61], delete: ['Delete', 112],
  up: ['ArrowUp', 19], down: ['ArrowDown', 20], left: ['ArrowLeft', 21], right: ['ArrowRight', 22] };
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`; // quote for the device's shell (adb shell joins its args)

// Keys and text go over gRPC only when the AVD has hw.keyboard = yes; otherwise adb input. Returns the path used.
export async function key(d, name) {
  const k = KEYS[name];
  if (!k) throw new Error(`unknown key '${name}': use ${Object.keys(KEYS).join('|')}`);
  if (d.grpc && hwKeyboard(d.avdDir)) { await grpc(d, (c) => c.call('sendKey', keyEvent({ key: k[0] }))); return 'grpc'; }
  await adb(d.serial, ['shell', 'input', 'keyevent', String(k[1])]);
  return 'adb';
}

export async function type(d, text) {
  if (d.grpc && hwKeyboard(d.avdDir)) { await grpc(d, (c) => c.call('sendKey', keyEvent({ text }))); return 'grpc'; }
  // shortcut: `input text` reads %s as a space and drops non-ASCII; use the clipboard API if agents need more.
  await adb(d.serial, ['shell', `input text ${sh(text.replace(/ /g, '%s'))}`]);
  return 'adb';
}

// ---- adb-only actions ----

const unescape = (s) => s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" })[e]);

// uiautomator XML -> the nodes an agent can act on: [{text, desc, id, type (the class's short name), bounds: [x1, y1, x2, y2], clickable}]
export function parseUi(xml) {
  const out = [];
  for (const [, attrs] of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
    const a = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, unescape(v)]));
    const clickable = a.clickable === 'true';
    if (!a.text && !a['content-desc'] && !clickable) continue;
    const e = {};
    if (a.text) e.text = a.text;
    if (a['content-desc']) e.desc = a['content-desc'];
    if (a['resource-id']) e.id = a['resource-id'];
    if (a.class) e.type = a.class.split('.').pop();
    e.bounds = (a.bounds?.match(/-?\d+/g) ?? []).map(Number);
    if (clickable) e.clickable = true;
    out.push(e);
  }
  return out;
}

export const describe = async (d) =>
  parseUi(await adb(d.serial, ['exec-out', 'uiautomator', 'dump', '/dev/tty'], { timeout: 30000 }));

export const openUrl = (d, url) =>
  adb(d.serial, ['shell', `am start -a android.intent.action.VIEW -d ${sh(url)}`]);

export async function launch(d, pkg) {
  if (!/^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/.test(pkg)) throw new Error(`'${pkg}' is not a package name (like com.android.settings)`);
  // --pct-syskeys 0: monkey aborts on AVDs without hardware keys otherwise
  await adb(d.serial, ['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '--pct-syskeys', '0', '1']).catch((e) => {
    throw /No activities found/.test(`${e.stdout}${e.stderr}`) ? new Error(`${pkg} has no launcher activity (is it installed?)`) : e;
  });
}

// ---- rotation and annotate (the overlay's bridge) ----

// The display's rotation (quarter turns counterclockwise, Android's ROTATION_n) from `dumpsys input`; null if not there.
export const displayRotation = (text) => { const m = /orientation=([0-3])/.exec(text); return m ? +m[1] : null; };

// A point on the screen as shown upright (the display turned r quarters counterclockwise) -> the screen's own px, which
// sendTouch takes whatever the rotation. w, h: the screen's own (unturned) size.
export function unrotate(x, y, r, w, h) {
  switch (r) {
    case 1: return [w - y, x];
    case 2: return [w - x, h - y];
    case 3: return [y, h - x];
    default: return [x, y];
  }
}

// The smallest of parseUi's nodes that holds (x, y), in the display's px; null over nothing.
export function elementAt(nodes, x, y) {
  let best = null, area = Infinity;
  for (const n of nodes) {
    const [x1, y1, x2, y2] = n.bounds, a = (x2 - x1) * (y2 - y1);
    if (x >= x1 && x < x2 && y >= y1 && y < y2 && a < area) { best = n; area = a; }
  }
  return best;
}

// `screencap` without -p: width, height, format (and from Android 9 a colour space) as uint32 LE, then RGBA rows, as the
// display shows them (turned with it, unlike gRPC frames). Returns the PNG of rect [x1, y1, x2, y2], clipped to the screen.
export function cropRaw(raw, [x1, y1, x2, y2]) {
  const w = raw.readUInt32LE(0), h = raw.readUInt32LE(4), head = raw.length - w * h * 4;
  const l = Math.max(0, Math.round(x1)), t = Math.max(0, Math.round(y1)), r = Math.min(w, Math.round(x2)), b = Math.min(h, Math.round(y2));
  if (r <= l || b <= t) throw new Error('element is off screen');
  const out = Buffer.alloc((r - l) * (b - t) * 4);
  for (let y = t; y < b; y++) raw.copy(out, (y - t) * (r - l) * 4, head + (y * w + l) * 4, head + (y * w + r) * 4);
  return png(r - l, b - t, out);
}

// ---- frames for an overlay ----

// Streams RGBA8888 frames: onFrame({width, height, data, seq}). data is empty with mmap (the pixels are in that file,
// which must exist and hold width*height*4 bytes). Frames come only when the screen changes.
// Returns {stop(), done}. width and height must both be set: 0 (or leaving one out) crashes the emulator.
export function stream(d, { width, height, mmap } = {}, onFrame) {
  if (!(width > 0 && height > 0)) throw new Error('stream needs width and height > 0 (0 crashes the emulator)');
  if (!d.grpc) throw new Error(`${d.serial} was started without gRPC (Android Studio or a plain emulator command): shut it down and run herdr-android boot ${d.avd ?? '<avd>'}`);
  const c = connect(d.grpc);
  const s = c.stream('streamScreenshot', imageFormat({ width, height, mmap }), (m) => onFrame(parseImage(m)));
  return { stop: () => { s.cancel(); c.close(); }, done: s.done.finally(() => c.close()) };
}

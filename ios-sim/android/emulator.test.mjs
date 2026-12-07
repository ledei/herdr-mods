import { test } from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import zlib from 'node:zlib';
import { PassThrough } from 'node:stream';
import * as emu from './emulator.mjs';
import { bridge } from './bridge.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-android-test-'));

// A fake emulator gRPC server (h2c). Replies are split into small DATA writes to exercise chunk assembly.
async function fakeServer(handlers) {
  const seen = [];
  const server = http2.createServer();
  server.on('stream', (s, h) => {
    const method = h[':path'].split('/').pop();
    const body = [];
    s.on('data', (c) => body.push(c));
    s.on('end', async () => {
      const raw = Buffer.concat(body);
      seen.push({ method, auth: h.authorization, msg: raw.subarray(5, 5 + raw.readUInt32BE(1)) });
      s.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
      s.on('wantTrailers', () => s.sendTrailers({ 'grpc-status': h.authorization === 'Bearer tok' ? '0' : '16' }));
      if (h.authorization === 'Bearer tok') {
        for (const m of (await handlers[method]?.(s)) ?? [Buffer.alloc(0)]) {
          const head = Buffer.alloc(5); head.writeUInt32BE(m.length, 1);
          const all = Buffer.concat([head, m]);
          for (let i = 0; i < all.length; i += 7) s.write(all.subarray(i, i + 7));
        }
      }
      s.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, seen, close: () => new Promise((r) => server.close(r)) };
}

// Encodes an Image the way the emulator does: Image{format=1 ImageFormat{width=3, height=4}, image=4, seq=5}
const varint = (n) => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return Buffer.from(b); };
const len = (no, buf) => Buffer.concat([varint((no << 3) | 2), varint(buf.length), buf]);
const image = (w, h, data, seq = 0) => Buffer.concat([
  len(1, Buffer.concat([varint(3 << 3), varint(w), varint(4 << 3), varint(h)])), len(4, data),
  ...(seq ? [varint(5 << 3), varint(seq)] : [])]);

test('protobuf: touch and key messages encode to the bytes protoc would write', () => {
  // TouchEvent{touches{x:300 y:5 pressure:1024 touch_major:1280 touch_minor:1280}}: a finger-sized down
  assert.deepEqual(emu.touchEvent(300, 5, true), Buffer.from([0x0a, 0x0e, 0x08, 0xac, 0x02, 0x10, 0x05,
    0x20, 0x80, 0x08, 0x28, 0x80, 0x0a, 0x30, 0x80, 0x0a]));
  // lift: pressure 0 is omitted (proto3 default) and the size drops to 1 so the next down re-sends it
  assert.deepEqual(emu.touchEvent(1, 2, false), Buffer.from([0x0a, 0x08, 0x08, 0x01, 0x10, 0x02, 0x28, 0x01, 0x30, 0x01]));
  // KeyboardEvent{eventType:keypress key:"GoHome"}
  assert.deepEqual(emu.keyEvent({ key: 'GoHome' }), Buffer.from([0x10, 0x02, 0x22, 0x06, ...Buffer.from('GoHome')]));
  assert.deepEqual(emu.keyEvent({ text: 'hi' }), Buffer.from([0x10, 0x02, 0x2a, 0x02, 0x68, 0x69]));
  // ImageFormat{format:RGBA8888 width:540 height:1200 transport{channel:MMAP handle:"file:///x"}}
  assert.deepEqual(emu.imageFormat({ width: 540, height: 1200, mmap: '/x' }), Buffer.from([
    0x08, 0x01, 0x18, 0x9c, 0x04, 0x20, 0xb0, 0x09, 0x32, 0x0d, 0x08, 0x01, 0x12, 0x09, ...Buffer.from('file:///x')]));
});

test('protobuf: decode reads an Image back', () => {
  const img = emu.parseImage(image(3, 2, Buffer.from('abcdefghijklmnopqrstuvwx'), 7));
  assert.equal(img.width, 3); assert.equal(img.height, 2); assert.equal(img.seq, 7);
  assert.equal(img.data.toString(), 'abcdefghijklmnopqrstuvwx');
});

// Reads a PNG back: chunk CRCs, IHDR, and the RGBA rows (filter byte stripped).
function readPng(buf) {
  assert.deepEqual(buf.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const chunks = {}; let i = 8;
  while (i < buf.length) {
    const n = buf.readUInt32BE(i), type = buf.toString('latin1', i + 4, i + 8), data = buf.subarray(i + 8, i + 8 + n);
    assert.equal(buf.readUInt32BE(i + 8 + n), zlib.crc32(buf.subarray(i + 4, i + 8 + n)), `${type} crc`);
    chunks[type] = data; i += 12 + n;
  }
  const w = chunks.IHDR.readUInt32BE(0), h = chunks.IHDR.readUInt32BE(4), raw = zlib.inflateSync(chunks.IDAT);
  assert.deepEqual([chunks.IHDR[8], chunks.IHDR[9]], [8, 6]);
  const rows = [];
  for (let y = 0; y < h; y++) { assert.equal(raw[y * (w * 4 + 1)], 0); rows.push([...raw.subarray(y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1))]); }
  assert.ok('IEND' in chunks);
  return { w, h, rows };
}

test('gRPC: sends the bearer token and assembles a reply split across many chunks', async () => {
  const pixels = Buffer.alloc(4 * 64 * 48, 0xab);
  pixels.fill(0x11, 0, 4 * 64); // first row differs: the top of the screen must stay on top
  const srv = await fakeServer({ getScreenshot: () => [image(64, 48, pixels)] });
  try {
    const shot = await emu.screenshot({ serial: 'emulator-5554', grpc: { port: srv.port, token: 'tok' } });
    assert.equal(shot.width, 64); assert.equal(shot.height, 48);
    const p = readPng(shot.png);
    assert.deepEqual([p.w, p.h], [64, 48]);
    assert.deepEqual(p.rows[0], Array(256).fill(0x11));
    assert.deepEqual(p.rows[47], Array(256).fill(0xab));
    assert.equal(srv.seen[0].auth, 'Bearer tok');
    assert.deepEqual(srv.seen[0].msg, Buffer.from([0x08, 0x01])); // RGBA8888, no size: the whole screen
  } finally { await srv.close(); }
});

test('gRPC: a bad token is an error, not an empty reply', async () => {
  const srv = await fakeServer({});
  try {
    await assert.rejects(emu.tap({ serial: 'emulator-5554', grpc: { port: srv.port, token: 'wrong' } }, 1, 2), /grpc-status 16/);
  } finally { await srv.close(); }
});

test('gRPC: tap is a touch down then a lift at the same point', async () => {
  const srv = await fakeServer({});
  try {
    await emu.tap({ serial: 'e', grpc: { port: srv.port, token: 'tok' } }, 300, 5);
    assert.deepEqual(srv.seen.map((s) => s.method), ['sendTouch', 'sendTouch']);
    assert.deepEqual(srv.seen.map((s) => s.msg), [emu.touchEvent(300, 5, true), emu.touchEvent(300, 5, false)]);
  } finally { await srv.close(); }
});

// A fake SDK whose adb logs its arguments and answers screencap with a PNG.
function fakeSdk(pngBytes) {
  const root = tmp(), log = path.join(root, 'adb.log'), shot = path.join(root, 'shot.png');
  fs.mkdirSync(path.join(root, 'platform-tools'));
  fs.writeFileSync(shot, pngBytes);
  fs.writeFileSync(path.join(root, 'platform-tools/adb'),
    `#!/bin/sh\necho "$*" >> '${log}'\ncase "$*" in *screencap*) cat '${shot}';; esac\n`, { mode: 0o755 });
  const old = process.env.ANDROID_HOME;
  process.env.ANDROID_HOME = root;
  return { calls: () => fs.readFileSync(log, 'utf8').trim().split('\n'), restore: () => { process.env.ANDROID_HOME = old; } };
}

test('no gRPC (no ini): screenshot, tap and swipe fall back to adb and say so', async () => {
  const sdk = fakeSdk(emu.png(3, 2, Buffer.alloc(24, 0x80)));
  try {
    const d = { serial: 'emulator-5570', avd: 'phone', grpc: null };
    const shot = await emu.screenshot(d);
    assert.deepEqual([shot.width, shot.height, shot.via], [3, 2, 'adb']);
    assert.deepEqual(readPng(shot.png).rows[0], Array(12).fill(0x80));
    assert.equal(await emu.tap(d, 10, 20), 'adb');
    assert.equal(await emu.swipe(d, 1, 2, 3, 4, 500), 'adb');
    assert.equal(await emu.key(d, 'home'), 'adb');
    assert.deepEqual(sdk.calls(), ['-s emulator-5570 exec-out screencap -p', '-s emulator-5570 shell input tap 10 20',
      '-s emulator-5570 shell input swipe 1 2 3 4 500', '-s emulator-5570 shell input keyevent 3']);
  } finally { sdk.restore(); }
});

test('with gRPC: tap and swipe never touch adb', async () => {
  const sdk = fakeSdk(Buffer.alloc(0));
  const srv = await fakeServer({});
  try {
    const d = { serial: 'e', grpc: { port: srv.port, token: 'tok' } };
    assert.equal(await emu.tap(d, 1, 2), 'grpc');
    assert.equal(await emu.swipe(d, 1, 2, 3, 4, 16), 'grpc');
    assert.ok(srv.seen.every((s) => s.method === 'sendTouch'));
    assert.throws(() => sdk.calls(), /ENOENT/); // adb never ran
  } finally { sdk.restore(); await srv.close(); }
});

test('screenshot over adb: output that is not a PNG is an error', async () => {
  const sdk = fakeSdk(Buffer.from('error: closed\n'));
  try {
    await assert.rejects(emu.screenshot({ serial: 'emulator-5570', grpc: null }), /returned no PNG/);
  } finally { sdk.restore(); }
});

test('stream: refuses a missing or zero width/height (0 crashes the emulator)', () => {
  const d = { serial: 'e', grpc: { port: 1, token: 'tok' } };
  for (const size of [{}, { width: 540 }, { height: 1200 }, { width: 0, height: 1200 }])
    assert.throws(() => emu.stream(d, size, () => {}), /width and height > 0/);
});

test('stream: delivers each frame and asks for the given size', async () => {
  let release;
  const srv = await fakeServer({ streamScreenshot: () => new Promise((r) => { release = r; }) });
  try {
    const frames = [];
    const s = emu.stream({ serial: 'e', grpc: { port: srv.port, token: 'tok' } }, { width: 2, height: 1 }, (f) => frames.push(f));
    while (!release) await new Promise((r) => setTimeout(r, 5));
    release([image(2, 1, Buffer.alloc(8, 1), 1), image(2, 1, Buffer.alloc(8, 2), 3)]);
    await s.done;
    assert.deepEqual(frames.map((f) => [f.width, f.height, f.seq, f.data[0]]), [[2, 1, 1, 1], [2, 1, 3, 2]]);
    assert.deepEqual(srv.seen[0].msg, emu.imageFormat({ width: 2, height: 1 }));
  } finally { await srv.close(); }
});

test('stream: stop() on an endless stream settles done without an error', async () => {
  let started;
  const srv = await fakeServer({ streamScreenshot: (s) => { s.write(Buffer.from([0, 0, 0, 0, 0])); started = true; return new Promise(() => {}); } });
  try {
    const frames = [];
    const s = emu.stream({ serial: 'e', grpc: { port: srv.port, token: 'tok' } }, { width: 2, height: 1 }, (f) => frames.push(f));
    while (!started || !frames.length) await new Promise((r) => setTimeout(r, 5));
    s.stop();
    await s.done; // a rejection here would also be an unhandledRejection for a caller that never awaits done
    assert.equal(frames.length, 1);
  } finally { srv.close(); }
});

test('keyboard fallback: gRPC keys only when config.ini says hw.keyboard = yes', () => {
  const avd = (config) => {
    const dir = tmp();
    if (config !== undefined) fs.writeFileSync(path.join(dir, 'config.ini'), config);
    return dir;
  };
  assert.equal(emu.hwKeyboard(avd('hw.dPad = no\nhw.keyboard = yes\nhw.keyboard.lid = yes\n')), true);
  assert.equal(emu.hwKeyboard(avd('hw.keyboard = no\n')), false);
  assert.equal(emu.hwKeyboard(avd('hw.dPad = no\n')), false); // the emulator's default is no
  assert.equal(emu.hwKeyboard(avd()), false);
  assert.equal(emu.hwKeyboard(null), false); // adb-only emulator: no avd.dir
});

test('discovery: reads live pid_*.ini files (the AVD by its id, not its display name), skips stale ones, adds adb-only emulators', async () => {
  const dir = tmp();
  const dead = spawn(process.execPath, ['-e', '']);
  await new Promise((r) => dead.on('exit', r));
  fs.writeFileSync(path.join(dir, `pid_${process.pid}.ini`),
    'port.serial=5554\nport.adb=5555\navd.id=phone\navd.name=My Phone\navd.dir=/avds/phone.avd\ngrpc.port=8554\ngrpc.token=secret\n');
  fs.writeFileSync(path.join(dir, `pid_${dead.pid}.ini`), 'port.serial=5556\navd.name=gone\ngrpc.port=8556\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x=1\n');
  const list = await emu.running({ dir, others: async () => [{ serial: 'emulator-5554', avd: 'phone' }, { serial: 'emulator-5570', avd: 'studio' }] });
  assert.deepEqual(list, [
    { serial: 'emulator-5554', avd: 'phone', pid: process.pid, avdDir: '/avds/phone.avd', grpc: { port: 8554, token: 'secret' } },
    { serial: 'emulator-5570', avd: 'studio', pid: null, avdDir: null, grpc: null },
  ]);
});

test('boot fast-fails on a 16 KB-page image log, not on a normal boot log', () => {
  const head = 'INFO         | Android emulator version 36.5.11.0\nINFO         | Checking system compatibility:\n';
  const ps16k = head + 'WARNING      | hvf is not enabled on this aarch64 host.\nINFO         | Initializing gfxstream backend\n'
    + 'qemu-system-aarch64: qemu_mprotect__osdep: mprotect failed: Permission denied\n'.repeat(5);
  assert.match(emu.bootFailure(ps16k), /This Mac can't run this system image \(16 KB pages\)/);
  assert.equal(emu.bootFailure(head + 'INFO         | Boot completed in 9000 ms\n'), null);
  assert.equal(emu.bootFailure(head + 'WARNING      | hvf is not enabled on this aarch64 host.\n'), null); // not yet looping
});

test('describe: keeps the nodes an agent can act on, with bounds as numbers', () => {
  const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc="" clickable="false" bounds="[0,0][1080,2400]">
<node index="0" text="Search &amp; go" resource-id="com.example:id/search" class="android.widget.EditText" content-desc="" clickable="true" bounds="[42,200][1038,320]" />
<node index="1" text="" resource-id="" class="android.widget.ImageView" content-desc="Phone" clickable="true" bounds="[100,2000][300,2200]" />
<node index="2" text="Clock" resource-id="" class="android.widget.TextView" content-desc="" clickable="false" bounds="[10,10][90,40]" />
</node></hierarchy>UI hierchary dumped to: /dev/tty`;
  assert.deepEqual(emu.parseUi(xml), [
    { text: 'Search & go', id: 'com.example:id/search', bounds: [42, 200, 1038, 320], clickable: true },
    { desc: 'Phone', bounds: [100, 2000, 300, 2200], clickable: true },
    { text: 'Clock', bounds: [10, 10, 90, 40] },
  ]);
});

test('sdk lookup: ANDROID_HOME, then ANDROID_SDK_ROOT, then ~/Library/Android/sdk', () => {
  assert.equal(emu.sdkRoot({ ANDROID_HOME: '/a', ANDROID_SDK_ROOT: '/b' }), '/a');
  assert.equal(emu.sdkRoot({ ANDROID_SDK_ROOT: '/b' }), '/b');
  assert.equal(emu.sdkRoot({}), path.join(os.homedir(), 'Library/Android/sdk'));
});

// ---- the overlay's bridge (bridge.mjs): JSON lines in, JSON lines out ----

function startBridge(device) {
  const input = new PassThrough(), lines = [];
  const done = bridge({ input, write: (o) => lines.push(o), find: async (serial) => (serial === device.serial ? device : undefined) });
  const until = async (pred) => { for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(pred(), JSON.stringify(lines)); };
  return { send: (o) => input.write(JSON.stringify(o) + '\n'), lines, until, end: () => { input.end(); return done; } };
}

test('bridge: attach answers the screen size in device px; an unknown or adb-only emulator is an error', async () => {
  const srv = await fakeServer({ getScreenshot: () => [image(4, 6, Buffer.alloc(96))] });
  try {
    const b = startBridge({ serial: 'emulator-5554', grpc: { port: srv.port, token: 'tok' } });
    b.send({ attach: { serial: 'emulator-5554' } });
    await b.until(() => b.lines.length);
    assert.deepEqual(b.lines[0], { attached: { width: 4, height: 6 } });
    b.send({ attach: { serial: 'emulator-9999' } });
    await b.until(() => b.lines.length > 1);
    assert.match(b.lines[1].error, /no running emulator emulator-9999/);
    await b.end();
    const c = startBridge({ serial: 'emulator-5570', grpc: null });
    c.send({ attach: { serial: 'emulator-5570' } });
    await c.until(() => c.lines.length);
    assert.match(c.lines[0].error, /boot it from here for a live view/);
    await c.end();
  } finally { await srv.close(); }
});

test('bridge: touches go in order on one connection; moves behind a touch in flight fold into the latest; lift = pressure 0', async () => {
  let slow = true;
  const srv = await fakeServer({ getScreenshot: () => [image(1, 1, Buffer.alloc(4))], sendTouch: async () => { if (slow) { slow = false; await new Promise((r) => setTimeout(r, 80)); } } });
  try {
    const b = startBridge({ serial: 'e', grpc: { port: srv.port, token: 'tok' } });
    b.send({ attach: { serial: 'e' } });
    await b.until(() => b.lines.length);
    b.send({ touch: { x: 10, y: 20, id: 0, pressure: 1 } }); // in flight for 80 ms
    for (const y of [30, 40, 50]) b.send({ touch: { x: 10, y, id: 0, pressure: 1 } });
    b.send({ touch: { x: 10, y: 50, id: 0, pressure: 0 } });
    b.send({ touch: { x: 5, y: 5, id: 0, pressure: 1 } }); // a new down right after the lift is never folded away
    b.send({ touch: { x: 5, y: 5, id: 0, pressure: 0 } });
    await b.until(() => srv.seen.filter((s) => s.method === 'sendTouch').length === 5);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(srv.seen.filter((s) => s.method === 'sendTouch').map((s) => s.msg), [
      emu.touchEvent(10, 20, true), emu.touchEvent(10, 50, true), emu.touchEvent(10, 50, false), emu.touchEvent(5, 5, true), emu.touchEvent(5, 5, false)]);
    await b.end();
  } finally { await srv.close(); }
});

test('bridge: the emulator writes frames into the file (MMAP); each is announced with the size the emulator chose', async () => {
  let release;
  const srv = await fakeServer({ getScreenshot: () => [image(2, 1, Buffer.alloc(8))], streamScreenshot: () => new Promise((r) => { release = r; }) });
  try {
    const b = startBridge({ serial: 'e', grpc: { port: srv.port, token: 'tok' } });
    b.send({ attach: { serial: 'e' } });
    await b.until(() => b.lines.length);
    b.send({ stream: { width: 600, height: 1334, file: '/tmp/x/frame' } });
    await b.until(() => release);
    assert.deepEqual(srv.seen.find((s) => s.method === 'streamScreenshot').msg, emu.imageFormat({ width: 600, height: 1334, mmap: '/tmp/x/frame' }));
    release([image(600, 1333, Buffer.alloc(0), 4)]); // the emulator keeps the aspect: 1333, not 1334
    await b.until(() => b.lines.some((l) => l.frame));
    assert.deepEqual(b.lines.find((l) => l.frame), { frame: { seq: 1, width: 600, height: 1333 } });
    await b.until(() => b.lines.some((l) => l.ended)); // the fake's stream ended by itself
    await b.end();
  } finally { await srv.close(); }
});

test('bridge: a stream of size 0 is refused before the emulator hears of it (0 crashes it)', async () => {
  const srv = await fakeServer({ getScreenshot: () => [image(1, 1, Buffer.alloc(4))] });
  try {
    const b = startBridge({ serial: 'e', grpc: { port: srv.port, token: 'tok' } });
    b.send({ attach: { serial: 'e' } });
    await b.until(() => b.lines.length);
    b.send({ stream: { width: 0, height: 100, file: '/nonexistent' } });
    await b.until(() => b.lines.length > 1);
    assert.match(b.lines[1].error, /width and height > 0/);
    await b.end();
    assert.ok(!srv.seen.some((s) => s.method === 'streamScreenshot'));
  } finally { await srv.close(); }
});

test('avdInfo: the AVD\'s display name, API level and whether its image has 16 KB pages, from its config.ini', () => {
  const home = tmp();
  const avd = (name, config) => {
    const dir = path.join(home, `${name}.avd`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(home, `${name}.ini`), `avd.ini.encoding=UTF-8\npath=${dir}\ntarget=android-35\n`);
    fs.writeFileSync(path.join(dir, 'config.ini'), config);
  };
  avd('Pixel_9', 'avd.ini.displayname = Pixel 9\nimage.sysdir.1 = system-images/android-35/google_apis/arm64-v8a/\n');
  avd('Big_Pages', 'image.sysdir.1 = system-images/android-37.0/google_apis_playstore_ps16k/arm64-v8a/\ntag.id = google_apis_playstore_ps16k\n');
  assert.deepEqual(emu.avdInfo('Pixel_9', home), { name: 'Pixel 9', api: 35, pages16k: false });
  assert.deepEqual(emu.avdInfo('Big_Pages', home), { name: 'Big Pages', api: 37, pages16k: true });
  assert.deepEqual(emu.avdInfo('Missing', home), { name: 'Missing', api: null, pages16k: false });
});

test('keys: the overlay\'s editing keys go over gRPC by their W3C names, else as adb keyevents', async () => {
  const sdk = fakeSdk(Buffer.alloc(0));
  try {
    const d = { serial: 'emulator-5570', grpc: null };
    for (const k of ['enter', 'backspace', 'left', 'tab']) await emu.key(d, k);
    assert.deepEqual(sdk.calls(), ['66', '67', '21', '61'].map((c) => `-s emulator-5570 shell input keyevent ${c}`));
    assert.deepEqual(emu.KEYS.enter, ['Enter', 66]);
  } finally { sdk.restore(); }
});

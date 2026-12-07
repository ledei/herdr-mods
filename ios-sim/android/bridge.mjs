// `herdr-android bridge`: the Android half of `herdr-sim overlay`. The overlay starts it as its child and talks JSON
// lines over stdio; it exits when stdin closes (the overlay quit or died).
// in:  attach {serial} | stream {width, height, file} | stop | touch {x, y, pressure, rotation?}
//      | swipe {x1, y1, x2, y2, ms, rotation?} | key <back|home|...> | text <string> | rotate <right|left>
//      | annotate <true|false> | hit {ref, x, y, image?}
// out: attached {width, height, rotation, turn} | frame {seq, width, height, rotation} | display {rotation} | swiped
//      | hit {ref, el: {label, type, id, frame: [x, y, w, h]} | null, image?} | ended <why> | error <message>
// Sizes: `attached` is the screen's own size in px (unturned) and `turn` the device's turn now; a frame is the picture
// the emulator wrote, turned `rotation` quarters counterclockwise when the device is turned (rotate). The display's rotation
// (`attached`, `display`; Android's ROTATION_n, also counterclockwise) is how the screen shows upright: it follows the
// device's turn when the app allows, and an app can force it alone (a landscape game in a portrait device). It comes
// from `dumpsys input`, watched while streaming. Touches carry the display rotation the overlay drew with: their x, y
// are on the screen as shown, mapped back here to the screen's own px (what sendTouch takes, turned or not).
// Frames: the emulator writes the pixels into `file` itself (gRPC MMAP transport; the file must exist and hold
// width*height*4 bytes); a frame line says one is there. Measured against frames sent inline and written here by the
// bridge: the same ~55 fps, at a fifth of the bridge's CPU. A new stream sends the current screen at once. Touches go
// one at a time on one connection, in order; moves waiting behind a touch in flight fold into the latest. Keys and text use emulator.mjs key()/type() (gRPC with hw.keyboard = yes, else adb).
// Annotate: one uiautomator dump (~2 s) answers every hit (in the display's px) until the screen changes; a hit then
// dumps again in the background. A hit with `image` writes the element's pixels there (raw screencap: it is turned with
// the display, which gRPC frames are not).
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as emu from './emulator.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const findRunning = async (serial) => (await emu.running()).find((d) => d.serial === serial);
const ORIENTATION = `dumpsys input 2>/dev/null | grep -m1 -o 'orientation=[0-3]'`;
// On the device: print the display's rotation when it changes. It exits only with adb (the device went): then a new one.
const WATCH = `o=; while :; do n=$(${ORIENTATION}); [ "$n" != "$o" ] && echo "$n" && o=$n; sleep 0.15; done`;
const Z = [0, 90, 180, -90]; // the device's z angle for each quarter turn counterclockwise
const dbg = process.env.HERDR_SIM_TEST_INPUT ? (m) => process.stderr.write(`bridge: ${m} ${Date.now()}\n`) : () => {};

/** Runs until `input` ends. write(obj) sends one line out. */
export async function bridge({ input, write, find = findRunning }) {
  let d = null, conn = null, s = null, gen = 0, watcher = null;
  let size = null, turn = 0, display = 0; // the screen's own px; the device's quarter turns; the display's
  let tree = null, hits = Promise.resolve(); // annotate: {nodes, stale, dumping}
  const jobs = [];
  let busy = false, down = false; // down: the finger, as queued
  const fail = (e) => write({ error: String(e?.message ?? e) });
  const queue = (job) => {
    if (job.move && jobs.at(-1)?.move) jobs.pop(); // the latest point wins
    jobs.push(job);
    pump();
  };
  async function pump() {
    if (busy) return;
    busy = true;
    while (jobs.length) { try { await jobs.shift().run(); } catch (e) { fail(e); } }
    busy = false;
  }
  const stop = () => { gen++; s?.stop(); s = null; watcher?.kill(); watcher = null; };
  const toPanel = (x, y, r) => (r ? emu.unrotate(x, y, r, size.width, size.height) : [x, y]);
  const touch = ([x, y], press) => conn.call('sendTouch', emu.touchEvent(Math.round(x), Math.round(y), press));
  const displayed = (r) => {
    if (r === null || r === display) return;
    display = r;
    if (tree) tree.stale = true;
    write({ display: { rotation: r } });
  };

  async function attach(serial) {
    stop();
    conn?.close();
    tree = null;
    d = await find(serial);
    if (!d) throw new Error(`no running emulator ${serial}`);
    if (!d.grpc) throw new Error(`${serial} has no gRPC (started from Android Studio?): boot it from here for a live view`);
    conn = emu.connect(d.grpc);
    const img = emu.parseImage((await conn.call('getScreenshot', emu.imageFormat({})))[0]);
    turn = img.rotation;
    size = turn % 2 ? { width: img.height, height: img.width } : { width: img.width, height: img.height };
    display = emu.displayRotation(await emu.adb(d.serial, ['shell', ORIENTATION], { timeout: 5000 }).catch(() => '')) ?? 0;
    write({ attached: { ...size, rotation: display, turn } });
  }

  function watch(mine) {
    const adb = path.join(emu.sdkRoot(), 'platform-tools/adb');
    const w = spawn(adb, ['-s', d.serial, 'shell', WATCH], { stdio: ['ignore', 'pipe', 'ignore'] });
    w.on('error', () => {});
    readline.createInterface({ input: w.stdout }).on('line', (l) => { if (gen === mine) displayed(emu.displayRotation(l)); });
    w.on('exit', () => { if (gen === mine) setTimeout(() => { if (gen === mine) watcher = watch(mine); }, 250); });
    return w;
  }

  function stream({ width, height, file }) {
    if (!d?.grpc) throw new Error('stream: not attached');
    if (!(width > 0 && height > 0) || !file) throw new Error('stream: needs width and height > 0 and a file'); // 0 crashes the emulator
    stop();
    const mine = gen;
    let seq = 0;
    dbg(`stream ${width}x${height} gen ${mine}`);
    const frame = (f) => {
      turn = f.rotation;
      if (tree) tree.stale = true;
      write({ frame: { seq: ++seq, width: f.width || width, height: f.height || height, rotation: f.rotation } });
    };
    s = emu.stream(d, { width, height, mmap: file }, (f) => {
      if (seq === 0) dbg(`first frame ${f.width}x${f.height} gen ${mine} now ${gen}`);
      if (gen === mine) frame(f);
    });
    // Right after a rotation a new stream may send nothing until the screen changes (13 of 15 tries): one screenshot
    // into the file instead, so the panel isn't left on the last frame (or nothing).
    setTimeout(async () => {
      if (gen !== mine || seq) return;
      const img = emu.parseImage((await conn.call('getScreenshot', emu.imageFormat({ width, height })).catch(() => []))[0] ?? Buffer.alloc(0));
      if (gen !== mine || seq || !img.width || img.data.length !== img.width * img.height * 4) return;
      dbg(`screenshot for a silent stream ${img.width}x${img.height} gen ${mine}`);
      const fd = fs.openSync(file, 'r+');
      try { fs.writeSync(fd, img.data, 0, img.data.length, 0); } finally { fs.closeSync(fd); }
      frame(img);
    }, 300);
    s.done.then(() => { dbg(`stream done gen ${mine}`); if (gen === mine) write({ ended: 'the emulator ended the stream' }); },
      (e) => { dbg(`stream failed gen ${mine}: ${e?.message}`); if (gen === mine) write({ ended: String(e?.message ?? e) }); });
    watcher = watch(mine);
  }

  async function rotate(dir) {
    const [x, y] = emu.parseRotationModel((await conn.call('getPhysicalModel', Buffer.from([0x08, 0x01])))[0] ?? Buffer.alloc(0));
    turn = (turn + (dir === 'left' ? 1 : 3)) % 4; // right: clockwise
    await conn.call('setPhysicalModel', emu.rotationModel([x, y, Z[turn]]));
  }

  /** A new dump unless one is on its way; resolves when the tree has one. */
  function dump() {
    const t = tree;
    if (!t.dumping) {
      t.stale = false;
      t.dumping = emu.describe(d).then((n) => { t.nodes = n; }, fail).finally(() => { t.dumping = null; });
    }
    return t.dumping;
  }

  async function hit({ ref, x, y, image }) {
    tree ??= { nodes: null, stale: true, dumping: null };
    if (!tree.nodes) await dump();
    else if (tree.stale) dump();
    const n = emu.elementAt(tree?.nodes ?? [], x, y);
    const out = { ref, el: n && { label: n.text ?? n.desc ?? null, type: n.type ?? null, id: n.id ?? null,
      frame: [n.bounds[0], n.bounds[1], n.bounds[2] - n.bounds[0], n.bounds[3] - n.bounds[1]] } };
    if (n && image) {
      const raw = await emu.adb(d.serial, ['exec-out', 'screencap'], { encoding: 'buffer', timeout: 10000 });
      fs.writeFileSync(image, emu.cropRaw(raw, n.bounds), { mode: 0o600 });
      out.image = image;
    }
    write({ hit: out });
  }

  const handle = (m) => {
    if (m.attach) queue({ run: () => attach(m.attach.serial) });
    else if (m.stream) { try { stream(m.stream); } catch (e) { fail(e); } }
    else if (m.stop) stop();
    else if (!d) fail('not attached');
    else if (m.touch) {
      const press = m.touch.pressure > 0, move = press && down; // a press while the finger is down is a move
      down = press;
      const p = toPanel(m.touch.x, m.touch.y, m.touch.rotation);
      queue({ move, run: () => touch(p, press) });
    }
    else if (m.swipe) {
      const { x1, y1, x2, y2, ms = 100, rotation } = m.swipe, steps = Math.max(1, Math.round(ms / 16));
      queue({ run: async () => {
        for (let i = 0; i <= steps; i++) {
          await touch(toPanel(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps, rotation), true);
          if (i < steps) await sleep(ms / steps);
        }
        await touch(toPanel(x2, y2, rotation), false);
        write({ swiped: true });
      } });
    } else if (m.key) queue({ run: () => emu.key(d, m.key) });
    else if (m.text) queue({ run: () => emu.type(d, m.text) });
    else if (m.rotate) queue({ run: () => rotate(m.rotate) });
    else if (m.annotate !== undefined) { tree = m.annotate ? { nodes: null, stale: true, dumping: null } : null; if (tree) dump(); }
    else if (m.hit) hits = hits.then(() => hit(m.hit)).catch(fail);
  };

  for await (const line of readline.createInterface({ input })) {
    let m;
    try { m = JSON.parse(line); } catch { fail(`bad line: ${line.slice(0, 80)}`); continue; }
    handle(m);
  }
  stop();
  conn?.close();
}

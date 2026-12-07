// `herdr-android bridge`: the Android half of `herdr-sim overlay`. The overlay starts it as its child and talks JSON
// lines over stdio; it exits when stdin closes (the overlay quit or died).
// in:  attach {serial} | stream {width, height, file} | stop | touch {x, y, pressure} | swipe {x1, y1, x2, y2, ms}
//      | key <back|home|...> | text <string>
// out: attached {width, height} (device px) | frame {seq, width, height} (the RGBA pixels, rows top-down, are at the
//      start of `file`) | swiped | ended <why> | error <message>
// Frames: the emulator writes the pixels into `file` itself (gRPC MMAP transport; the file must exist and hold
// width*height*4 bytes); a frame line says one is there. Measured against frames sent inline and written here by the
// bridge: the same ~55 fps, at a fifth of the bridge's CPU. A new stream sends the current screen at once. Touches are
// in device px and go one at a time on one connection, in order; moves waiting behind a touch in flight fold into the
// latest. Keys and text use emulator.mjs key()/type() (gRPC with hw.keyboard = yes, else adb).
import readline from 'node:readline';
import * as emu from './emulator.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const findRunning = async (serial) => (await emu.running()).find((d) => d.serial === serial);

/** Runs until `input` ends. write(obj) sends one line out. */
export async function bridge({ input, write, find = findRunning }) {
  let d = null, conn = null, s = null, gen = 0;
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
  const stop = () => { gen++; s?.stop(); s = null; };
  const touch = (x, y, press) => conn.call('sendTouch', emu.touchEvent(Math.round(x), Math.round(y), press));

  async function attach(serial) {
    stop();
    conn?.close();
    d = await find(serial);
    if (!d) throw new Error(`no running emulator ${serial}`);
    if (!d.grpc) throw new Error(`${serial} has no gRPC (started from Android Studio?): boot it from here for a live view`);
    conn = emu.connect(d.grpc);
    const img = emu.parseImage((await conn.call('getScreenshot', emu.imageFormat({})))[0]);
    write({ attached: { width: img.width, height: img.height } });
  }

  function stream({ width, height, file }) {
    if (!d?.grpc) throw new Error('stream: not attached');
    if (!(width > 0 && height > 0) || !file) throw new Error('stream: needs width and height > 0 and a file'); // 0 crashes the emulator
    stop();
    const mine = gen;
    let seq = 0;
    s = emu.stream(d, { width, height, mmap: file }, (f) => {
      if (gen !== mine) return;
      write({ frame: { seq: ++seq, width: f.width || width, height: f.height || height } });
    });
    s.done.then(() => { if (gen === mine) write({ ended: 'the emulator ended the stream' }); },
      (e) => { if (gen === mine) write({ ended: String(e?.message ?? e) }); });
  }

  const handle = (m) => {
    if (m.attach) queue({ run: () => attach(m.attach.serial) });
    else if (m.stream) { try { stream(m.stream); } catch (e) { fail(e); } }
    else if (m.stop) stop();
    else if (!d) fail('not attached');
    else if (m.touch) {
      const press = m.touch.pressure > 0, move = press && down; // a press while the finger is down is a move
      down = press;
      queue({ move, run: () => touch(m.touch.x, m.touch.y, press) });
    }
    else if (m.swipe) {
      const { x1, y1, x2, y2, ms = 100 } = m.swipe, steps = Math.max(1, Math.round(ms / 16));
      queue({ run: async () => {
        for (let i = 0; i <= steps; i++) { await touch(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps, true); if (i < steps) await sleep(ms / steps); }
        await touch(x2, y2, false);
        write({ swiped: true });
      } });
    } else if (m.key) queue({ run: () => emu.key(d, m.key) });
    else if (m.text) queue({ run: () => emu.type(d, m.text) });
  };

  for await (const line of readline.createInterface({ input })) {
    let m;
    try { m = JSON.parse(line); } catch { fail(`bad line: ${line.slice(0, 80)}`); continue; }
    handle(m);
  }
  stop();
  conn?.close();
}

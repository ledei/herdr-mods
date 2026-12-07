#!/usr/bin/env node
// herdr-android: one-shot CLI for agents to see and drive an Android emulator (the Android twin of herdr-sim).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as emu from './emulator.mjs';

const usage = `herdr-android: see and drive an Android emulator from a terminal.
Coordinates are DEVICE PIXELS, origin top-left (screenshot prints the pixel size). Screenshot after acting to see the result.
Device = adb serial (emulator-5554) or AVD name. --device is required for commands that act on a device; screenshot and
describe default to the only running one. Add --json for structured output. Errors: one line on stderr, exit 1.

  list [--json]                          AVDs and running emulators (--json adds name, api, pages16k)
  boot <avd>                             starts it headless and waits until Android has booted
  shutdown <device>
  screenshot [--device D] [out.png]      prints path and pixel size
  tap --device D <x> <y>
  swipe --device D <x1> <y1> <x2> <y2> [ms]
  type --device D <text>                 ASCII text into the focused field
  key --device D back|home|recents|power
  describe [--device D]                  on-screen elements (text, desc, id, bounds in pixels, clickable); takes ~2 s
  open-url --device D <url>
  launch --device D <package>            e.g. com.android.settings
`;

const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
const argv = process.argv.slice(2);
let json = false, device;
const args = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--json') json = true;
  else if (argv[i] === '--device') device = argv[++i] ?? fail('--device needs a serial or AVD name');
  else if (argv[i] === '-h' || argv[i] === '--help') { process.stdout.write(usage); process.exit(0); }
  else args.push(argv[i]);
}
const cmd = args.shift();
if (!cmd) { process.stdout.write(usage); process.exit(0); }
const out = (text, obj) => console.log(json ? JSON.stringify(obj) : text);
const nums = (n, usageLine) => {
  const v = args.slice(0, n).map(Number);
  if (args.length < n || v.some((x) => !Number.isFinite(x) || x < 0)) fail('usage: ' + usageLine);
  return v.map(Math.round);
};
const named = (d) => `${d.serial}${d.avd ? ` (${d.avd})` : ''}`;

async function pick(name, mayDefault) {
  const all = await emu.running();
  const list = all.length ? `running: ${all.map(named).join(', ')}` : 'no emulator is running (herdr-android boot <avd>)';
  if (!name) {
    // Acting on a device nobody named could drive someone else's emulator; only reads may default.
    if (mayDefault && all.length === 1) return all[0];
    fail(`${cmd} ${mayDefault ? 'needs a device when not exactly one runs' : 'acts on a device'}: pass --device <serial or AVD name>; ${list}`);
  }
  return all.find((d) => d.serial === name || d.avd === name) ?? fail(`no running emulator '${name}'; ${list}`);
}

try {
  switch (cmd) {
    case 'list': {
      const [avds, devs] = await Promise.all([emu.listAvds(), emu.running()]);
      const rows = [...avds.map((avd) => ({ avd, ...devs.find((d) => d.avd === avd) })),
        ...devs.filter((d) => !avds.includes(d.avd))]
        .map((r) => ({ avd: r.avd ?? null, serial: r.serial ?? null, state: r.serial ? 'running' : 'stopped', grpc: !!r.grpc,
          ...(r.avd ? emu.avdInfo(r.avd) : { name: null, api: null, pages16k: false }) }));
      out(rows.map((r) => [r.avd ?? '?', r.state, r.serial ?? '', r.serial && !r.grpc ? '(no gRPC: screenshot, tap and swipe use slower adb)' : '']
        .join('  ').trim()).join('\n') || 'no AVDs', rows);
      break;
    }
    case 'bridge': { // the simulator overlay's child (see bridge.mjs), not for agents
      const { bridge } = await import('./bridge.mjs');
      await bridge({ input: process.stdin, write: (o) => process.stdout.write(JSON.stringify(o) + '\n') });
      process.exit(0);
    }
    case 'boot': {
      const avd = args[0] ?? fail('usage: boot <avd> (see herdr-android list)');
      const t = Date.now(); const d = await emu.boot(avd);
      out(`booted ${named(d)} in ${((Date.now() - t) / 1000).toFixed(1)} s`, { serial: d.serial, avd: d.avd, log: d.log });
      break;
    }
    case 'shutdown': {
      const d = await pick(args[0] ?? device, false);
      await emu.shutdown(d);
      out(`shutdown ${named(d)}`, { serial: d.serial, avd: d.avd });
      break;
    }
    case 'screenshot': case 'describe': {
      const d = await pick(device, true);
      if (cmd === 'describe') { const els = await emu.describe(d); console.log(json ? JSON.stringify(els) : els.map((e) => JSON.stringify(e)).join('\n')); break; }
      const file = path.resolve(args[0] ?? path.join(os.tmpdir(), `herdr-android-${d.serial}-${Date.now()}.png`));
      const s = await emu.screenshot(d);
      fs.writeFileSync(file, s.png);
      out(`${file} ${s.width}x${s.height} px`, { path: file, width: s.width, height: s.height, via: s.via });
      break;
    }
    default: {
      const run = {
        tap: async (d) => { const [x, y] = nums(2, 'tap --device D <x> <y>'); return [`tap ${x} ${y}`, await emu.tap(d, x, y)]; },
        swipe: async (d) => {
          const [x1, y1, x2, y2] = nums(4, 'swipe --device D <x1> <y1> <x2> <y2> [ms]');
          const ms = args[4] === undefined ? 300 : nums(5, 'swipe --device D <x1> <y1> <x2> <y2> [ms]')[4];
          return [`swipe ${x1},${y1} -> ${x2},${y2} in ${ms} ms`, await emu.swipe(d, x1, y1, x2, y2, ms)];
        },
        type: async (d) => {
          if (args.length !== 1) fail('usage: type --device D <text> (quote the text)');
          return [`typed ${args[0].length} characters`, await emu.type(d, args[0])];
        },
        key: async (d) => [`key ${args[0]}`, await emu.key(d, args[0] ?? fail('usage: key --device D back|home|recents|power'))],
        'open-url': async (d) => { await emu.openUrl(d, args[0] ?? fail('usage: open-url --device D <url>')); return [`opened ${args[0]}`, 'adb']; },
        launch: async (d) => { await emu.launch(d, args[0] ?? fail('usage: launch --device D <package>')); return [`launched ${args[0]}`, 'adb']; },
      }[cmd] ?? fail(`unknown command '${cmd}'; see --help`);
      const d = await pick(device, false);
      const [msg, via] = await run(d);
      out(`${msg} (${via})`, { ok: true, serial: d.serial, via });
    }
  }
} catch (e) { fail(e.message); }

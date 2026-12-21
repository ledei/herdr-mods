// Personal, local-only dev log for a Herdr mod. SOURCE OF TRUTH: <repo>/devlog/devlog.js.
// Every mod folder holds a copy (devlog/sync.mjs keeps them equal; a test fails when one drifts).
//
//   import { devlog } from "./devlog.js";
//   const log = devlog("swarm");
//   log("init", { build: "abc" });      // one line: ISO time, mod, event, JSON data
//   log.error("refresh", err);          // caught error: message + first stack lines
//   log.watchGaps(cx);                  // in init(): logs "stall" when ticks arrive late
//
// Off unless the flag file <appHome>/data/devlog/on exists. When off, the only host call is one
// readTextFile of the flag; every log call after that is a no-op. When on, lines are buffered in
// memory (cap 200, oldest dropped and counted) and flushed at most once per 10 s to
// <appHome>/data/devlog/<mod>.log, rotated at about 900 KB (bytes) to <mod>.log.1. Nothing here throws.
import * as host from "herdr";
import { redactSecrets, redactReplacer } from "./redact.js";

const FLUSH_MS = 10_000;
const MAX_LINES = 200;
const MAX_BUF_BYTES = 64_000;
const ROTATE_BYTES = 900_000; // readTextFile reads at most 1 MiB, so stay under it
const STACK_LINES = 3;

let flagState; // undefined: not asked yet; Promise<boolean> once asked (shared by every mod copy in this module)

const dir = () => {
  try { return `${host.appHome()}/data/devlog`; } catch { return null; }
};

function flagOn() {
  if (flagState === undefined) {
    flagState = (async () => {
      try {
        const d = dir();
        if (!d || typeof host.readTextFile !== "function") return false;
        return (await host.readTextFile(`${d}/on`)) !== null;
      } catch { return false; }
    })();
  }
  return flagState;
}

// UTF-8 byte length without TextEncoder or Buffer: the mod runtime is QuickJS, not Node.
const bytes = (str) => {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length && (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
};

// Every line is redacted (devlog/redact.js) before it is buffered: a log must never hold a token.
const safeJson = (data) => {
  try { return JSON.stringify(data, redactReplacer()); } catch { return JSON.stringify(redactSecrets(String(data))); }
};

// The host write API cannot set a mode, so lock the files down with chmod once per file per process.
const locked = new Set();
async function lockDown(files) {
  const todo = files.filter((f) => !locked.has(f));
  if (!todo.length || typeof host.exec !== "function") return;
  try {
    const d = dir();
    await host.exec("chmod", ["700", d], { timeout: 3000 });
    const r = await host.exec("chmod", ["600", ...todo], { timeout: 3000 });
    if (!r || !r.code) for (const f of todo) locked.add(f);
  } catch {}
}

export function devlog(mod) {
  let on; // undefined until the flag read settles, then true or false
  let lines = [];
  let bufBytes = 0;
  let dropped = 0;
  let lastFlush = Date.now();
  let flushing = false;
  let asked = false;

  const ask = () => {
    if (asked) return;
    asked = true;
    flagOn().then((v) => { on = v; if (!v) { lines = []; bufBytes = 0; dropped = 0; } }, () => { on = false; lines = []; bufBytes = 0; });
  };

  // Rate limited to one write per 10 s unless forced (close): an error storm is one write, the lines wait for the next one.
  async function flush(force = false) {
    if (flushing || !lines.length) return;
    if (!force && on === true && Date.now() - lastFlush < FLUSH_MS) return;
    flushing = true;
    try { if (on === undefined) on = await flagOn(); } catch { on = false; }
    if (on !== true) { lines = []; bufBytes = 0; dropped = 0; flushing = false; return; }
    lastFlush = Date.now();
    const batch = lines;
    const lost = dropped;
    lines = [];
    bufBytes = 0;
    dropped = 0;
    let wrote = false;
    try {
      const d = dir();
      if (!d || typeof host.writeTextFile !== "function") return;
      const file = `${d}/${mod}.log`;
      const head = lost ? `${new Date().toISOString()} ${mod} dropped ${safeJson({ lines: lost })}\n` : "";
      const add = head + batch.join("\n") + "\n";
      const orig = await host.readTextFile(file);
      const body = (orig ?? "") + add;
      await host.writeTextFile(file, body, orig);
      wrote = true;
      await lockDown([file]);
      // Rotate only after the main write succeeded, so no line lands in both files.
      if (bytes(body) > ROTATE_BYTES) {
        try {
          await host.writeTextFile(`${file}.1`, body, await host.readTextFile(`${file}.1`));
          await host.writeTextFile(file, "", body);
          await lockDown([`${file}.1`]);
        } catch {}
      }
    } catch {
      // A stale snapshot or write failure loses this batch; count it and report it on the next line.
      if (!wrote) dropped += batch.length + lost;
    } finally {
      flushing = false;
    }
  }

  const maybeFlush = () => { if (on === true && Date.now() - lastFlush >= FLUSH_MS) void flush(); };

  function push(line) {
    if (on === false) return;
    lines.push(line);
    bufBytes += bytes(line) + 1;
    while (lines.length > MAX_LINES || (bufBytes > MAX_BUF_BYTES && lines.length > 1)) { bufBytes -= bytes(lines.shift()) + 1; dropped += 1; }
    maybeFlush();
  }

  const log = (event, data) => {
    try {
      ask();
      if (on === false) return;
      push(redactSecrets(`${new Date().toISOString()} ${mod} ${event}${data === undefined ? "" : " " + safeJson(data)}`));
    } catch {}
  };

  log.error = (where, err) => {
    try {
      const e = err instanceof Error ? err : { message: String(err) };
      const stack = String(e.stack || "").split("\n").slice(1, 1 + STACK_LINES).map((s) => s.trim());
      log(`error:${where}`, { message: String(e.message ?? err), stack });
    } catch {}
  };

  log.flush = (force = false) => flush(force);

  log.watchGaps = (cx, ms = 2000) => {
    try {
      ask();
      let last = Date.now();
      cx.timer.every(ms, () => {
        try {
          const now = Date.now();
          const gap = now - last;
          last = now;
          if (on === true && gap > 3 * ms) log("stall", { gapMs: gap, expectedMs: ms });
          maybeFlush();
        } catch {}
      });
    } catch {}
  };

  return log;
}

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
// <appHome>/data/devlog/<mod>.log, rotated at about 900 KB to <mod>.log.1. Nothing here throws.
import * as host from "herdr";

const FLUSH_MS = 10_000;
const MAX_LINES = 200;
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

const safeJson = (data) => {
  try { return JSON.stringify(data); } catch { return JSON.stringify(String(data)); }
};

export function devlog(mod) {
  let on; // undefined until the flag read settles, then true or false
  let lines = [];
  let dropped = 0;
  let lastFlush = Date.now();
  let flushing = false;
  let asked = false;

  const ask = () => {
    if (asked) return;
    asked = true;
    flagOn().then((v) => { on = v; if (!v) { lines = []; dropped = 0; } }, () => { on = false; lines = []; });
  };

  async function flush() {
    if (flushing || !lines.length) return;
    flushing = true;
    try { if (on === undefined) on = await flagOn(); } catch { on = false; }
    if (on !== true) { lines = []; dropped = 0; flushing = false; return; }
    lastFlush = Date.now();
    const batch = lines;
    const lost = dropped;
    lines = [];
    dropped = 0;
    try {
      const d = dir();
      if (!d || typeof host.writeTextFile !== "function") return;
      const file = `${d}/${mod}.log`;
      const head = lost ? `${new Date().toISOString()} ${mod} dropped ${safeJson({ lines: lost })}\n` : "";
      const add = head + batch.join("\n") + "\n";
      const orig = await host.readTextFile(file);
      let body = (orig ?? "") + add;
      if (orig && body.length > ROTATE_BYTES) {
        await host.writeTextFile(`${file}.1`, orig, await host.readTextFile(`${file}.1`));
        body = add;
      }
      await host.writeTextFile(file, body, orig);
    } catch {
      // A stale snapshot or write failure loses this batch; a log must never disturb the mod.
    } finally {
      flushing = false;
    }
  }

  const maybeFlush = () => { if (on === true && Date.now() - lastFlush >= FLUSH_MS) void flush(); };

  function push(line) {
    if (on === false) return;
    lines.push(line);
    if (lines.length > MAX_LINES) { lines.shift(); dropped += 1; }
    maybeFlush();
  }

  const log = (event, data) => {
    try {
      ask();
      if (on === false) return;
      push(`${new Date().toISOString()} ${mod} ${event}${data === undefined ? "" : " " + safeJson(data)}`);
    } catch {}
  };

  log.error = (where, err) => {
    try {
      const e = err instanceof Error ? err : { message: String(err) };
      const stack = String(e.stack || "").split("\n").slice(1, 1 + STACK_LINES).map((s) => s.trim());
      log(`error:${where}`, { message: String(e.message ?? err), stack });
    } catch {}
  };

  log.flush = () => flush();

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

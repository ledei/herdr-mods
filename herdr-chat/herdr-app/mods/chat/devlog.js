// STAND-IN for devlog/devlog.js (devlog-core's shared module). Replace with the real copy; same API.
import { appHome, exec, readTextFile } from "herdr";

export function devlog(mod) {
  let on = false;
  let buf = [];
  let last = 0;
  readTextFile(`${appHome()}/data/devlog/on`).then((t) => { on = t != null; }).catch(() => {});
  const flush = () => {
    if (!buf.length) return;
    const text = buf.join("");
    buf = [];
    last = Date.now();
    exec("/bin/sh", ["-c", 'mkdir -p "${0%/*}" && printf %s "$1" >> "$0"', `${appHome()}/data/devlog/${mod}.log`, text], { timeout: 3000 }).catch(() => {});
  };
  const log = (event, data) => {
    if (!on) return;
    try {
      buf.push(`${new Date().toISOString()} ${mod} ${event}${data === undefined ? "" : " " + JSON.stringify(data)}\n`);
      if (buf.length > 200) buf.shift();
      if (Date.now() - last >= 10000) flush();
    } catch {}
  };
  log.error = (where, err) => log("error", { where, message: String(err?.message ?? err), stack: String(err?.stack ?? "").split("\n").slice(1, 4).join(" | ") });
  log.watchGaps = (cx, ms = 2000) => {
    let at = Date.now();
    cx.timer.every(ms, () => {
      const now = Date.now();
      if (now - at > ms * 3) log("stall", { gapMs: now - at, expectedMs: ms });
      at = now;
    });
  };
  return log;
}

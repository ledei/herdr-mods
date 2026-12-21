// Flush a dev log on a trouble event (failed, reconnecting, stopped, an error): the lines reach the disk even when
// nothing is logged afterwards. At most one write per `ms` (an error storm is one write), but a call the window
// refuses is not lost: ONE trailing flush is armed for the rest of the window (one per mod, not per chat).
// `cx` (the caller's own, used now, never kept) gives the timer; without it a refused call waits for the next one.
export function flushGate(log, ms = 10000, now = Date.now) {
  let last = -Infinity;
  let dueAt = 0; // when the trailing flush fires; 0 = none armed. A copy closed under its timer leaves it stale: re-armed after dueAt + 1 s.
  const write = () => {
    last = now();
    try { log.flush?.(true); } catch {}
  };
  return (cx) => {
    const t = now();
    if (t - last >= ms) { write(); return true; }
    if (cx?.timer?.after && (!dueAt || t > dueAt + 1000)) {
      dueAt = last + ms;
      cx.timer.after(Math.max(0, dueAt - t), () => { dueAt = 0; write(); });
    }
    return false;
  };
}

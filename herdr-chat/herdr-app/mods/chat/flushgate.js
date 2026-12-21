// Flush a dev log now, at most once per `ms` (devlog's own flush() is not rate limited): a trouble event
// (failed, reconnecting, stopped, an error) reaches the disk even when nothing is logged afterwards, and an
// error storm is still one write per 10 s.
export function flushGate(log, ms = 10000, now = Date.now) {
  let last = -Infinity;
  return () => {
    const t = now();
    if (t - last < ms) return false;
    last = t;
    try { log.flush?.(); } catch {}
    return true;
  };
}

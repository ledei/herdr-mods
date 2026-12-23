// The clock of every wait that a rule decides (moves.js, the Back pill). A test puts its own in __atelierClock before the
// shell loads, so no test waits for real and a busy computer fails none.
export const clock = globalThis.__atelierClock ?? {
  now: () => performance.now(),
  after(ms, fn) { const t = setTimeout(fn, ms); return () => clearTimeout(t); }, // returns: call it off
};

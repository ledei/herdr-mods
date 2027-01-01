// A clock the test turns by hand, for shell/clock.js: here in Node, and as SOURCE in the shell before its own code
// (window.__tick(ms)). Timers run in their order; what they start is done before the next one.
export function fake(done = async () => { for (let i = 0; i < 30; i++) await null; }) {
  let t = 1e6, n = 0;
  const timers = new Map();
  return {
    now: () => t,
    after(ms, fn) { const id = ++n; timers.set(id, { at: t + ms, ms, fn }); return () => timers.delete(id); },
    /** Does something wait that looks again after ms? */
    waits: (ms) => [...timers.values()].some((x) => x.ms === ms),
    /** How long until what was set to come after ms does. */
    left: (ms) => Math.min(...[...timers.values()].filter((x) => x.ms === ms).map((x) => x.at)) - t,
    async tick(ms) {
      const end = t + ms;
      await done();
      for (;;) {
        const next = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        timers.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
        await done();
      }
      t = end;
    },
  };
}
export const SOURCE = `window.__atelierClock = (${fake})(() => new Promise((r) => setTimeout(r)));window.__tick = (ms) => __atelierClock.tick(ms);`;

/** Numbers from a seed, the same each time. */
export function random(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let x = Math.imul(a ^ (a >>> 15), a | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

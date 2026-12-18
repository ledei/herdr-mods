// Walking motion for Studio agents: pure, so it is testable without a GUI.
// Working agents walk to their desk and stay. Everyone else wanders the floor and pauses.

export const SPEED = 38; // stage units per second
export const LOUNGE = [
  { x: 250, y: 196 }, { x: 140, y: 190 }, { x: 360, y: 196 },
  { x: 250, y: 150 }, { x: 430, y: 176 }, { x: 70, y: 206 },
];

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Cheap deterministic RNG so a given agent wanders the same way in tests. */
function rng(seed) {
  let s = seed || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

export const atDesk = (status) => status === "working" || status === "blocked" || status === "rate_limited";

/**
 * actors: Map name -> { x, y, tx, ty, wait, walking, face, rand }
 * nodes: [{ name, status, bay: {x, y} }]. Returns true when anything moved.
 */
export function stepActors(actors, nodes, dt, now = 0) {
  let moved = false;
  const seen = new Set();
  for (const n of nodes) {
    if (!n.bay) continue;
    seen.add(n.name);
    let a = actors.get(n.name);
    if (!a) {
      a = { x: n.bay.x, y: n.bay.y, tx: n.bay.x, ty: n.bay.y, wait: 0, walking: false, face: 1, rand: rng(hash(n.name)) };
      actors.set(n.name, a);
    }
    if (atDesk(n.status)) {
      a.tx = n.bay.x; a.ty = n.bay.y; a.wait = 0;
    } else if (!a.walking && a.wait <= 0 && a.x === a.tx && a.y === a.ty) {
      // Pick the next stop: usually the lounge, sometimes back to the desk.
      const home = a.rand() < 0.25;
      const spot = home ? n.bay : LOUNGE[Math.floor(a.rand() * LOUNGE.length)];
      a.tx = spot.x + Math.round((a.rand() - 0.5) * 16);
      a.ty = spot.y + Math.round((a.rand() - 0.5) * 8);
    } else if (!a.walking && a.wait > 0) {
      a.wait -= dt;
    }
    const dx = a.tx - a.x;
    const dy = a.ty - a.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) {
      if (a.walking) { a.walking = false; a.wait = 1.5 + a.rand() * 3.5; }
      a.x = a.tx; a.y = a.ty;
      continue;
    }
    const stepLen = Math.min(dist, SPEED * dt);
    a.x += (dx / dist) * stepLen;
    a.y += (dy / dist) * stepLen;
    if (Math.abs(dx) > 0.5) a.face = dx > 0 ? 1 : -1;
    a.walking = true;
    moved = true;
  }
  for (const k of [...actors.keys()]) if (!seen.has(k)) actors.delete(k);
  return moved;
}

/** Two-frame step bob: 0 or -1 stage units while walking. */
export const bob = (a, now) => (a?.walking && Math.floor(now / 160) % 2 === 0 ? -1 : 0);

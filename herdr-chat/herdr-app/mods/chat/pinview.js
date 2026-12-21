// The Pinned card's rules, without GPUI (tests/host/pins.test.ts): when the tab
// shows, its count, and which poster lines carry the agent's mark.

// The tab: once the chat has a poster or a pin, or a key opened it. An older host has no pins state: never.
export function tabShown(pins, opened) {
  if (!pins) return false;
  return Boolean(opened || pins.poster?.trim() || pins.pins?.length);
}

// The orange count: the agent's changes since the person last opened the card.
export const unseenCount = (pins) => pins?.unseen ?? 0;

// Per poster line, whether the agent changed it since the person looked (marks taken when the card opened).
export function markedLines(poster, marks) {
  const set = new Set(marks ?? []);
  return String(poster ?? "").split("\n").map((l) => set.has(l));
}

// One poster line as the card draws it: a heading, a checkbox, a list item or text.
export function posterLine(line) {
  let m;
  if ((m = /^#{1,6}\s+(.*)$/.exec(line))) return { kind: "heading", text: m[1] };
  if ((m = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line))) return { kind: "check", done: m[1] !== " ", text: m[2] };
  if ((m = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(line))) return { kind: "item", text: m[1] };
  return { kind: line.trim() ? "text" : "blank", text: line };
}

// "1 min ago" from a time, by the clock `now`.
export function ago(at, now) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

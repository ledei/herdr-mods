// The side panel's state, for any layout with a `panel` node and a `panel-body` stack: which panels a space has open as
// tabs in the header (per space), and the layout commands that open, close or toggle one. The layout is the truth for
// what shows; the layout's own tab bar (main's sheet-tabs, tabs) restores the shown panel per space once its id is in
// shared "workspace.panels". install.sh copies this file into each panel mod (a mod can't import another's files).
// No imports: tested in node.

export const PANELS = [
  { id: "files", label: "Files", icon: "mods/files/file.svg" },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg" },
  { id: "browser", label: "Browser", icon: "mods/browser/globe.svg", mod: "browser" },
  { id: "atelier", label: "Atelier", icon: "mods/atelier/atelier.svg", mod: "atelier" },
  { id: "simulator", label: "Simulator", icon: "mods/ios-sim/phone.svg", mod: "ios-sim" },
];

export const SHOW = ["layout.show", { id: "panel" }], HIDE = ["layout.hide", { id: "panel" }];
export const select = (child) => ["layout.select", { stack: "panel-body", child }];
const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));

/** What a look at the layout sees: {shown (the panel), active (panel-body's child), ids (the PANELS it holds)}. */
export function seen(tree) {
  const panel = find(tree, "panel"), body = find(tree, "panel-body");
  const kids = new Set((body?.children ?? []).map((c) => c.id));
  return { shown: Boolean(panel && !panel.hidden), active: body?.active ?? body?.children?.[0]?.id, ids: PANELS.filter((p) => kids.has(p.id)).map((p) => p.id), ok: Boolean(panel && body) };
}

/** A key's command: `panel` shows or hides the panel; a panel id shows it, or hides the panel when it already shows.
 *  Null when this layout has no such panel. */
export function toggle(tree, id) {
  const s = seen(tree);
  if (!s.ok) return null;
  if (id === "panel") return [s.shown ? HIDE : SHOW];
  if (!s.ids.includes(id)) return null;
  return s.shown && s.active === id ? [HIDE] : [select(id), SHOW];
}

// A hide this soon after a space switch is the tab bar restoring that space's panel, not the person closing it.
const SWITCH_MS = 1000;
const entry = (mem, space) => mem.tabs?.[space] ?? { open: [], active: null };

/** One look, each tick. mem: {space, at (the last switch, ms), shown, tabs: {[space]: {open, active}}}; look: {space,
 *  now} plus seen(). Returns {mem, closed}: closed when the person hid the panel (then "panel.closed" ends the hidden
 *  panel mods' processes). A newly shown panel joins the space's tabs; a tab just closed stays closed while the
 *  layout catches up. */
export function record(mem, { space, shown, active, ids, now }) {
  if (!space) return { mem, closed: false };
  const switched = space !== mem.space, at = switched ? now : mem.at;
  const closed = Boolean(mem.shown && !shown && !switched && now - at >= SWITCH_MS);
  const was = entry(mem, space), on = shown && ids.includes(active) ? active : null;
  const open = on && on !== was.active && !was.open.includes(on) ? [...was.open, on] : was.open;
  const next = { open, active: on ?? was.active };
  const same = mem.tabs?.[space] && open === was.open && next.active === was.active;
  return { mem: { ...mem, space, at, shown, tabs: same ? mem.tabs : { ...mem.tabs, [space]: next } }, closed };
}

/** A request from the header, the + menu or a panel mod ("panel.ask"): {op: "open" | "close", id}. */
export function ask(mem, { op, id }, { space, shown, active, ids }) {
  if (!space || !ids.includes(id)) return { mem, cmds: [] };
  if (op === "open") return { mem, cmds: [select(id), SHOW] };
  if (op !== "close") return { mem, cmds: [] };
  // shortcut: a closed tab's mod keeps running until the panel hides ("panel.closed" is one signal for every panel).
  const e = entry(mem, space), i = e.open.indexOf(id), open = e.open.filter((x) => x !== id);
  const tabs = { ...mem.tabs, [space]: { ...e, open } };
  if (!(shown && active === id)) return { mem: { ...mem, tabs }, cmds: [] };
  const rest = open.filter((x) => ids.includes(x)), next = rest[Math.min(Math.max(i, 0), rest.length - 1)];
  return { mem: { ...mem, tabs }, cmds: [next ? select(next) : HIDE] };
}

/** "workspace.panels" with this layout's mod panels added (the tab bar restores only the ids listed), or null when
 *  nothing is missing. Unset means the welcome's default, Files and Changes: never start from []. */
export function offer(current, ids) {
  const base = Array.isArray(current) ? current : ["files", "changes"];
  const add = ids.filter((id) => PANELS.some((p) => p.id === id && p.mod) && !base.includes(id));
  return add.length ? [...base, ...add] : null;
}

/** A keys.json chord as the Mac menu writes it: "cmd-shift-b" is "⇧⌘B". */
export function hint(chord) {
  if (!chord) return "";
  const parts = chord.split("-"), key = parts.pop() || "-";
  const mods = [["ctrl", "⌃"], ["alt", "⌥"], ["shift", "⇧"], ["cmd", "⌘"]].filter(([m]) => parts.includes(m)).map(([, s]) => s);
  return mods.join("") + key.toUpperCase();
}

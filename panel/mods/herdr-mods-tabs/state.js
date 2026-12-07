// The shared side panel's state, per space: which panels are open as tabs (open), which one shows (active, null for
// the empty state) and whether the panel shows (shown). The layout is the truth for shown and active: sync records
// them from it, and the asks only change the open list and send layout commands. No imports: tested in node.

const EMPTY = "panel-empty"; // the panel-body child that shows when no tab is open
export const PANELS = [
  { id: "files", label: "Files", icon: "mods/files/file.svg" },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg" },
  { id: "browser", label: "Browser", icon: "mods/browser/globe.svg", mod: "browser" },
  { id: "atelier", label: "Atelier", icon: "mods/atelier/atelier.svg", mod: "atelier" },
  { id: "simulator", label: "Simulator", icon: "mods/ios-sim/phone.svg", mod: "ios-sim" },
];

const SHOW = ["layout.show", { id: "panel" }], HIDE = ["layout.hide", { id: "panel" }];
const select = (child) => ["layout.select", { stack: "panel-body", child }];
const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));

/** The panels to offer: a child of the layout's panel-body whose mod is installed (Files and Changes: the welcome's
 *  choice, shared "workspace.panels"). */
export function offered(tree, installed, builtin = ["files", "changes"]) {
  const kids = new Set((find(tree, "panel-body")?.children ?? []).map((c) => c.id));
  return PANELS.filter((p) => kids.has(p.id) && (p.mod ? installed.includes(p.mod) : builtin.includes(p.id)));
}

/** What the + menu and the empty state list: the mod panels (Files and Changes are the top bar's pills). */
export const menu = (list) => list.filter((p) => p.mod);

const entry = (mem, space) => mem.tabs?.[space] ?? { open: [], active: null, shown: false };
// What a stored entry shows: its active panel if still offered, else its first open one, else the empty state.
const target = (e, ids) => ({ shown: e.shown, active: ids.includes(e.active) ? e.active : e.open.find((id) => ids.includes(id)) ?? EMPTY });
const differs = (want, shown, active) => want.shown !== shown || (shown && want.active !== active);

/** One look at the layout. mem: {space, pending, tabs: {[space]: {open, active, shown}}}; seen: {space, shown (the
 *  panel), active (panel-body's child), ids (offered), now (ms)}. Returns {mem, cmds, closed}: closed is true when the
 *  person hid the panel (the tab bar then sets "panel.closed", which ends the hidden panel mods' processes). */
export function sync(mem, { space, shown, active, ids, now }) {
  if (!space) return { mem, cmds: [] };
  const switched = space !== mem.space;
  let pending = switched ? null : mem.pending;
  // A space switch shows that space's panel (closed if it never had one). At start the shown state is kept as it is.
  if (switched && !(mem.space === undefined && !(space in (mem.tabs ?? {})))) {
    const want = target(entry(mem, space), ids);
    if (differs(want, shown, active)) {
      return { mem: { ...mem, space, pending: { ...want, until: now + 1000 } }, cmds: want.shown ? [select(want.active), SHOW] : [HIDE] };
    }
  }
  // Until the restore lands (or something else won), the old state isn't a choice.
  const restored = Boolean(pending);
  if (pending) {
    if (differs(pending, shown, active) && now < pending.until) return { mem: { ...mem, space }, cmds: [] };
    pending = null;
  }
  // Something showed a panel that isn't offered (its mod is gone): show the empty state instead.
  if (shown && active !== EMPTY && !ids.includes(active)) return { mem: { ...mem, space, pending }, cmds: [select(EMPTY)] };
  const was = entry(mem, space);
  const now_ = shown ? (active === EMPTY ? null : active) : was.active;
  // A tab just closed stays closed while the layout catches up: only a newly shown panel joins the tabs.
  const open = now_ && now_ !== was.active && !was.open.includes(now_) ? [...was.open, now_] : was.open;
  const closed = was.shown && !shown && !restored && !switched;
  const next = { open, active: now_, shown };
  if (JSON.stringify(next) === JSON.stringify(was) && mem.tabs?.[space]) return { mem: { ...mem, space, pending }, cmds: [], closed };
  return { mem: { ...mem, space, pending, tabs: { ...mem.tabs, [space]: next } }, cmds: [], closed };
}

/** A request from the panel's header, menu, empty state or keys: {op: "open" | "toggle" | "close", id}. */
export function ask(mem, { op, id }, { space, shown, active, ids }) {
  // The panel itself (⌘. and the top bar's button): through here, not layout.toggle, so its widths come in the same batch.
  if (op === "toggle" && id === "panel") return { mem, cmds: [shown ? HIDE : SHOW] };
  if (!space || !ids.includes(id)) return { mem, cmds: [] };
  if (op === "toggle" && shown && active === id) return { mem, cmds: [HIDE] };
  if (op === "open" || op === "toggle") return { mem, cmds: [select(id), SHOW] };
  if (op !== "close") return { mem, cmds: [] };
  // shortcut: a closed tab's mod keeps running until the panel hides ("panel.closed" is one signal for every panel);
  // upgrade with a per-panel close key that browser and atelier watch.
  const e = entry(mem, space), i = e.open.indexOf(id), open = e.open.filter((x) => x !== id);
  const tabs = { ...mem.tabs, [space]: { ...e, open } };
  if (!(shown && active === id)) return { mem: { ...mem, tabs }, cmds: [] };
  const rest = open.filter((x) => ids.includes(x)), next = rest[Math.min(Math.max(i, 0), rest.length - 1)] ?? EMPTY;
  return { mem: { ...mem, tabs }, cmds: [select(next)] };
}

/** A keys.json chord as the Mac menu writes it: "cmd-shift-b" is "⇧⌘B". */
export function hint(chord) {
  if (!chord) return "";
  const parts = chord.split("-"), key = parts.pop() || "-";
  const mods = [["ctrl", "⌃"], ["alt", "⌥"], ["shift", "⇧"], ["cmd", "⌘"]].filter(([m]) => parts.includes(m)).map(([, s]) => s);
  return mods.join("") + key.toUpperCase();
}

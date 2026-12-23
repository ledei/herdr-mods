// A small Herdr for the width tests, around the real panel-header: commands land a little late, a file is only written when
// it is what the writer last read, each layout has its own tree, and the clock is the test's. Every number is in points.
import { host } from "../host.mjs";
import { emptyOwners, askFileName } from "../../lib/owners.js";
import { withSizes } from "../../lib/sizes.js"; // what the installed tab bar does (its copy is the same file)
import { select, SHOW, HIDE } from "../../lib/state.js";
const { default: PanelHeader } = await import("../../mods/panel-header/main.js");

export const FILE = "/h/data/panel/width.json";
const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const copy = (x) => JSON.parse(JSON.stringify(x));

/** A layout: sidebar 199, a line of 1, 8 around and between. In a 1600 wide window the chat and the panel share 1376. */
export const tree = ({ panel = 500, chat = null, active = "prs", hidden = false } = {}) => ({ id: "root", type: "row", divider: { width: 1 }, children: [
  { id: "sidebar", type: "block", size: { px: 199 } },
  { id: "work", type: "column", children: [{ id: "body", type: "row", gap: 8, padding: 8, children: [
    { id: "main", type: "block", size: chat === null ? { weight: 1 } : { px: chat } },
    { id: "panel", type: "column", min: 280, max: 2400, hidden, size: chat === null ? { px: panel } : { weight: 1 }, children: [
      { id: "panel-body", type: "stack", active, children: ["prs", "browser", "atelier"].map((id) => ({ id, type: "block", content: { mod: id } })) }] }] }] }] });
export const ROOM = 1376;

const realNow = Date.now;
let clock = 0, n = 0;
export const restoreClock = () => { Date.now = realNow; };

/** Lets the promises that are ready run. No turn of the event loop: thousands of ticks stay quick on a busy computer. */
const settle = async () => { for (let i = 0; i < 80; i++) await null; };

export class World {
  constructor({ layouts = { a: tree() }, shown = "a", copies = 1, late = 60, paint = 0, width = 1600, zoom = 1, owners = emptyOwners() } = {}) {
    Date.now = () => clock;
    clock = Math.max(clock, 1.7e12) + 1e6;
    Object.assign(this, { layouts, shown, copies, late, paint, paints: [], screen: null, none: {}, width, queue: [], headers: [], fail: null, hold: null, pinned: null, saved: [] });
    const live = (address, chat) => ({ address, state: "live", labels: chat ? { "herdr-chat.chat": chat } : {}, program: { agent: true } });
    Object.assign(host, {
      home: "/h", hc: [], runs: [], options: {}, zoom, shared: { layout: shown }, stored: { owners: JSON.stringify(owners) },
      files: { "/h/data/herdr-swarm/gate/members.json": JSON.stringify({ coordinator: { terminal: "t1", name: "coordinator" }, members: { dev: { name: "dev", role: "worker", provider: "codex", terminal: "t21" } } }) },
      terminals: [live("t5", "c5"), live("t6", "c6"), live("t7", "c7"), live("t8"), live("t21", "c21")],
      spaces: [{ id: "s1", active: true, tabs: [{ id: "tab1", active: true }, { id: "tab2", active: false }] }],
      panes: [["t5", "tab1"], ["t6", "tab1"], ["t21", "tab1"], ["t7", "tab2"]].map(([terminal, tab]) => ({ pane: `p-${terminal}`, tab, terminal })),
      // from: the layout it was sent in, for a click and for the panel's own upkeep (sizes.js); not for what is set or put back for an agent
      onRun: (name, args) => this.queue.push({ at: clock + this.late, name, args, from: /stepWidth|startSize/.test(new Error().stack) ? null : this.shown }),
      onWrite: async (f, text, expected) => {
        if (this.hold && f === FILE) await this.hold;
        if (this.fail?.(f)) throw new Error("ENOSPC");
        if ((host.files[f] ?? null) !== (expected ?? null)) throw new Error("The file changed outside Herdr.");
        host.files[f] = text;
        if (f === FILE) this.saved.push(text);
      },
    });
    this.show(shown);
  }
  get tree() { return this.layouts[this.shown]; }
  get now() { return clock; }
  px(id) { return find(this.tree, id).size?.px ?? null; }
  /** What the person sees: the panel's width. */
  get drawn() {
    if (this.screen !== null) return this.screen;
    const panel = find(this.tree, "panel"), px = panel.size?.px, room = this.width / host.zoom - 224;
    return Math.max(280, px ?? room - this.px("main"));
  }
  record() { return host.shared["panel.sizes"] ?? {}; }
  file() { return JSON.parse(host.files[FILE] ?? "null"); }

  start() {
    const cx = { notify() {}, spawn: (f) => { void f(cx); }, timer: { every() {} } };
    this.cx = cx;
    this.headers = Array.from({ length: this.copies }, () => { const h = new PanelHeader(); h.init({}, cx); return h; });
    this.measure();
  }
  /** What the headers are told of their own width: what is drawn, `paint` ms late. */
  measure() {
    globalThis.window = { viewport_size: () => ({ width: this.width, height: 800 }) };
    this.paints.push([clock, this.drawn * host.zoom]);
    while (this.paints[1]?.[0] <= clock - this.paint) this.paints.shift();
    for (const h of this.headers) { h.width = this.paints[0][1]; h.height = 36; }
  }
  /** Another layout: Herdr starts its mods fresh. */
  show(name) { this.shown = name; this.screen = null; this.paints = []; host.shared = { ...host.shared, layout: name }; host.layout = this.tree; this.start(); }

  land(upTo = clock) {
    while (this.queue[0]?.at <= upTo) {
      const { name, args, from } = this.queue.shift();
      if (name === "layout.switch") { this.show(args.name); continue; } // in its turn, as in Herdr: what comes after it lands in the new layout
      const node = find(this.tree, args.id ?? args.stack);
      if (!node || (name === "layout.resize" && this.pinned === args.id)) continue;
      if (from && from !== this.shown && args.px !== undefined) this.none[`${this.shown} ${args.id}`] = true; // Herdr's own doing, also without agents
      if (name === "layout.resize") node.size = args.px !== undefined ? { px: args.px } : { weight: args.weight };
      else if (name === "layout.select") node.active = args.child;
      else if (name === "layout.show" || name === "layout.hide") node.hidden = name === "layout.hide";
      for (const id of ["main", "panel"]) if (this.px(id) === null) this.none[`${this.shown} ${id}`] = true; // no width of its own for a moment
    }
  }
  async tick(ms = 50) {
    clock += ms;
    this.land(); this.measure();
    for (const h of this.headers) { void h.scanAsks(); }
    await settle();
    for (const h of this.headers) h.tick(this.cx);
    await settle();
  }
  /** Looks every 50 ms, and after a second less often, as on a busy computer. */
  async go(ms = 500) { for (let t = 0; t < ms;) { const d = Math.min(t < 1000 ? 50 : 200, ms - t); await this.tick(d); t += d; } }

  // ---- the person ----
  /** The first moment of a drag: the edge moves on the screen, and layout() does not say so yet. */
  hand(px) { this.screen = px; }
  drag(px, id = this.px("main") === null ? "panel" : "main") { this.screen = null; find(this.tree, id).size = { px }; }
  /** The installed tab bar: the panel and its widths in one batch, from the shared record. */
  pick(child) { for (const [name, args] of withSizes(this.tree, child ? [select(child), SHOW] : [HIDE], this.record()).cmds) host.onRun(name, args); }
  /** The person picks another layout: a command like any other. */
  switchTo(name) { host.onRun("layout.switch", { name }); }
  type() { host.shared["panel.typing"] = clock; }
  /** Herdr quits and starts again. lost: what the shared store had not written yet goes back to `lost`. */
  restart(lost) { this.queue = []; if (lost) host.shared = { ...copy(lost), layout: this.shown }; host.layout = this.tree; this.start(); }
  snapshot() { return copy(host.shared); }

  // ---- an agent ----
  file_(req) { const ref = (++n).toString(16).padStart(16, "0"); host.files[`/h/data/panel/ask/${askFileName(clock, `s${n}`)}`] = JSON.stringify({ op: "size", ref, at: clock, ...req }); return ref; }
  answer(ref) { const a = JSON.parse(host.files[`/h/data/panel/size/${ref}.json`] ?? "null"); return a && "ok" in a ? a : null; }
  /** `herdr-panel size <width>` from a terminal, until it is answered. */
  async size(width, { t = "t5", asked = false, ms = 20000 } = {}) {
    const ref = this.file_({ ...(width === undefined ? {} : { width }), ...(asked ? { asked } : {}), terminal: t }), from = clock;
    while (clock - from < ms) { await this.tick(); const a = this.answer(ref); if (a) return { ...a, took: clock - from }; }
    return null;
  }
}

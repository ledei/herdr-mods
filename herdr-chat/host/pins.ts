// The chat's Pinned poster and pinned messages: one store per chat at
// <stateDir>/pins/<chat>.json, written only by this host. The person edits from
// the mod (pin_* ops), the agent through `herdr-chat pin` (the same ops, `as:
// "agent"`). Writes merge line by line against the rev the writer started
// from, so neither side loses a line; the agent's writes wait while the person
// types. The agent sees the store as a <chat-poster> tail on its next prompt.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { atomicWrite } from "./registry.ts";

export type Who = "you" | "agent";
export type Pin = { id: string; text: string; author: string; by: Who; at: number; ts: number | null; item?: string };
/** What the mod and the CLI get. */
export type PinView = {
  poster: string;
  rev: number;
  /** The last edit, for the footer. lines: how many lines it changed. */
  edited: { by: Who; at: number; lines: number } | null;
  /** The agent's last edit can be undone. */
  undo: boolean;
  /** Lines the agent changed since the person last opened the card. */
  marks: string[];
  /** The agent's changes since the person last opened the card. */
  unseen: number;
  pins: Pin[];
  /** Agent edits waiting for the person to stop typing. */
  waiting: number;
};

type Stored = Omit<PinView, "undo" | "waiting"> & {
  /** This chat's tail key (stripPosterTail): stays in this file, never on the wire. */
  key: string;
  undo: { before: string; after: string } | null;
  pending: { base: string; text: string; at: number }[];
  /** Recent revs, for merging a writer's buffer against the rev it started from. */
  history: { rev: number; text: string; by: Who | null }[];
};

/** Typed within this long: the person is typing, so the agent's edits wait. */
export const TYPING_MS = 2500;
const MAX_POSTER = 16 * 1024;
const MAX_PIN = 2000;
const MAX_PINS = 50;
const KEEP_REVS = 30;

// ---------------------------------------------------------------- merge

/** The matched lines of a and b (a longest common subsequence), as index pairs. */
function lcs(a: string[], b: string[]): [number, number][] {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) out.push([i++, j++]);
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

type Hunk = { s: number; e: number; lines: string[]; side: 0 | 1 };

/** One side's changes to base: base[s, e) becomes lines (s === e: an insert before base[s]). */
function hunks(base: string[], side: string[], tag: 0 | 1): Hunk[] {
  const out: Hunk[] = [];
  let b = 0, s = 0;
  for (const [bi, si] of [...lcs(base, side), [base.length, side.length] as [number, number]]) {
    if (bi > b || si > s) out.push({ s: b, e: bi, lines: side.slice(s, si), side: tag });
    b = bi + 1;
    s = si + 1;
  }
  return out;
}

const inside = (p: number, h: Hunk) => h.s < p && p < h.e;
const clash = (x: Hunk, y: Hunk) =>
  (x.s < y.e && y.s < x.e) || (x.s === x.e && y.s === y.e && x.s === y.s) || (x.s === x.e && inside(x.s, y)) || (y.s === y.e && inside(y.s, x));

function apply(base: string[], s: number, e: number, hs: Hunk[]): string[] {
  const out: string[] = [];
  let p = s;
  for (const h of hs) {
    out.push(...base.slice(p, h.s), ...h.lines);
    p = h.e;
  }
  return out.concat(base.slice(p, e));
}

/**
 * Line merge of two edits of `base`. Where both changed the same lines, both
 * versions stay, `ours` first, a line both wrote once: no line is lost.
 */
export function merge3(base: string, ours: string, theirs: string): string {
  if (ours === theirs || theirs === base) return ours;
  if (ours === base) return theirs;
  const B = base.split("\n");
  const all = [...hunks(B, ours.split("\n"), 0), ...hunks(B, theirs.split("\n"), 1)]
    .sort((a, b) => a.s - b.s || (a.e - a.s) - (b.e - b.s) || a.side - b.side);
  const out: string[] = [];
  let pos = 0;
  for (let i = 0; i < all.length; ) {
    const group = [all[i++]!];
    while (i < all.length && group.some((h) => clash(h, all[i]!))) group.push(all[i++]!);
    const s = Math.min(...group.map((h) => h.s)), e = Math.max(...group.map((h) => h.e));
    out.push(...B.slice(pos, s));
    const o = apply(B, s, e, group.filter((h) => h.side === 0));
    const t = apply(B, s, e, group.filter((h) => h.side === 1));
    const mine = group.some((h) => h.side === 0), theirsToo = group.some((h) => h.side === 1);
    out.push(...(!theirsToo ? o : !mine ? t : [...o, ...t.filter((l) => !o.includes(l))]));
    pos = e;
  }
  return out.concat(B.slice(pos)).join("\n");
}

/** The lines of `after` that aren't in `before` (changed or added), and how many went. */
function changed(before: string, after: string): { added: string[]; removed: number } {
  const a = before.split("\n"), b = after.split("\n");
  const pairs = lcs(a, b);
  const kept = new Set(pairs.map(([, j]) => j));
  return { added: b.filter((l, j) => !kept.has(j) && l.trim()), removed: a.length - pairs.length };
}

// ---------------------------------------------------------------- the agent's tail

/** The poster and pins as the agent gets them after a prompt, with the one line that points at the command. */
export function posterTail(v: PinView, bin: string, key: string): string {
  const esc = (s: string) => s.replace(/<\/chat-poster/gi, "<\\/chat-poster");
  const pins = v.pins.map((p) => `- ${p.author}, pinned by ${p.by === "agent" ? "you" : "the person"}: ${esc(p.text).replace(/\s+/g, " ").slice(0, 400)}`);
  return [
    `<chat-poster rev="${v.rev}" key="${key}">`,
    `This chat's Pinned poster, shared with the person (they may have changed it since your last turn; their edits never wake you). Read it, edit it or pin a message with \`${bin} pin\` (\`${bin} pin help\`).`,
    v.poster.trim() ? esc(v.poster) : "(The poster is empty.)",
    ...(pins.length ? ["Pinned messages:", ...pins] : []),
    "</chat-poster>",
  ].join("\n");
}

/**
 * A user message without the tail this chat's host added (what the person sees). Only a tail
 * with the chat's own key, at the very end, goes: a message from anyone else can't hide text
 * from the person by wrapping it in the tag.
 */
export function stripPosterTail(text: string, key: string | null): string {
  if (!key || !text.includes(`key="${key}"`)) return text;
  return text.replace(new RegExp(`\\s*<chat-poster rev="\\d+" key="${key}">[\\s\\S]*?</chat-poster>\\s*$`), "");
}

// ---------------------------------------------------------------- the store

const empty = (): Stored => ({ key: randomBytes(8).toString("hex"), poster: "", rev: 0, edited: null, undo: null, marks: [], unseen: 0, pins: [], pending: [], history: [{ rev: 0, text: "", by: null }] });

export class PinBoard {
  readonly file: string;
  private s: Stored;
  private typingAt = -Infinity;
  private now: () => number;

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
    this.s = empty();
    try {
      if (existsSync(file)) this.s = { ...empty(), ...(JSON.parse(readFileSync(file, "utf8")) as Partial<Stored>) };
    } catch {}
    // Edits that waited when the last host stopped: nobody is typing now.
    if (this.s.pending.length) this.drain();
  }

  /** The key of this chat's tails. */
  get key(): string {
    return this.s.key;
  }

  view(): PinView {
    const { pending, history, undo, key, ...rest } = this.s;
    void history, key;
    return { ...rest, undo: undo !== null, waiting: pending.length };
  }

  /** The person typed within TYPING_MS. */
  typing(): boolean {
    return this.now() - this.typingAt < TYPING_MS;
  }

  private textAt(rev: number, who: Who): string {
    // The person's own later saves don't count against their buffer: it already has them.
    let r = rev;
    if (who === "you") while (r < this.s.rev && this.s.history.find((h) => h.rev === r + 1)?.by === "you") r++;
    return this.s.history.find((h) => h.rev === r)?.text ?? this.s.poster;
  }

  private commit(text: string, by: Who): void {
    const s = this.s;
    s.poster = text.slice(0, MAX_POSTER);
    s.rev++;
    s.history.push({ rev: s.rev, text: s.poster, by });
    if (s.history.length > KEEP_REVS) s.history.splice(0, s.history.length - KEEP_REVS);
  }

  /** A write of the whole poster by `who`, from the buffer they started at `baseRev`. */
  write(who: Who, text: string, baseRev: number): { rev: number; waiting: boolean } {
    text = String(text).replace(/\r\n?/g, "\n");
    const base = this.textAt(baseRev, who);
    if (who === "you") {
      this.typingAt = this.now();
      const merged = merge3(base, text, this.s.poster);
      if (merged !== this.s.poster) {
        this.commit(merged, "you");
        this.s.edited = { by: "you", at: this.now(), lines: 0 };
        this.save();
      }
      return { rev: this.s.rev, waiting: false };
    }
    if (this.typing()) {
      this.s.pending.push({ base, text, at: this.now() });
      this.save();
      return { rev: this.s.rev, waiting: true };
    }
    this.agentApply(base, text);
    this.save();
    return { rev: this.s.rev, waiting: false };
  }

  private agentApply(base: string, text: string): void {
    const before = this.s.poster;
    const after = merge3(base, before, text);
    if (after === before) return;
    this.commit(after, "agent");
    const c = changed(before, after);
    this.s.undo = { before, after: this.s.poster };
    this.s.edited = { by: "agent", at: this.now(), lines: c.added.length || c.removed };
    this.s.marks = [...new Set([...this.s.marks, ...c.added])];
    this.s.unseen++;
  }

  /** Lands the agent's waiting edits once the person stopped typing. True when something landed. */
  drain(): boolean {
    if (!this.s.pending.length || this.typing()) return false;
    for (const p of this.s.pending.splice(0)) this.agentApply(p.base, p.text);
    this.save();
    return true;
  }

  /** Takes back the agent's last edit, keeping what the person wrote since. */
  undo(): void {
    const u = this.s.undo;
    if (!u) return;
    this.commit(merge3(u.after, this.s.poster, u.before), "you");
    const gone = new Set(changed(u.before, u.after).added);
    this.s.marks = this.s.marks.filter((l) => !gone.has(l));
    this.s.undo = null;
    this.s.edited = { by: "you", at: this.now(), lines: 0 };
    this.save();
  }

  /** The person opened the card. */
  seen(): void {
    if (!this.s.unseen && !this.s.marks.length) return;
    this.s.unseen = 0;
    this.s.marks = [];
    this.save();
  }

  pin(p: { text: string; author: string; by: Who; ts: number | null; item?: string }): Pin {
    const pin: Pin = { id: `p-${randomBytes(4).toString("hex")}`, text: stripPosterTail(String(p.text), this.s.key).slice(0, MAX_PIN), author: p.author, by: p.by, at: this.now(), ts: p.ts, ...(p.item ? { item: p.item } : {}) };
    this.s.pins = [pin, ...this.s.pins.filter((x) => !(x.text === pin.text && x.author === pin.author))].slice(0, MAX_PINS);
    if (p.by === "agent") this.s.unseen++;
    this.save();
    return pin;
  }

  unpin(id: string): boolean {
    const n = this.s.pins.length;
    this.s.pins = this.s.pins.filter((p) => p.id !== id);
    if (this.s.pins.length === n) return false;
    this.save();
    return true;
  }

  /** Each pin's message in a new timeline, for the mod's scroll and its Pin button; none found: no id. */
  relink(find: (p: Pin) => string | undefined): boolean {
    let moved = false;
    for (const p of this.s.pins) {
      const id = find(p);
      if (id === p.item) continue;
      if (id) p.item = id;
      else delete p.item;
      moved = true;
    }
    return moved;
  }

  private save(): void {
    atomicWrite(this.file, JSON.stringify(this.s) + "\n");
  }
}

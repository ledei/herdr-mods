// The chat's Pinned poster and pinned messages: one store per chat at
// <stateDir>/pins/<chat>.json, written only by this host. The person edits from
// the mod (pin_* ops), the agent through `herdr-chat pin` (the same ops, `as:
// "agent"`). Writes merge line by line against the rev the writer started
// from (the agent must name it: a rev no longer kept is refused), so neither side
// loses a line; the agent's writes wait while the person types. The agent sees the
// store as a <chat-poster> tail on its next prompt, signed with the chat's key. The key is not sent to the agent,
// but sits in the pins file, readable by the same OS user (protocol.md).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IS_WIN } from "./platform.ts";
import { atomicWrite } from "./registry.ts";
import type { Question } from "./providers/types.ts";

export type Who = "you" | "agent";
export type Pin = { id: string; text: string; author: string; by: Who; at: number; ts: number | null; item?: string };
/** A session as a question remembers it: what the adapter has reported of it so far. */
export type SessionKey = { provider: string; id: string | null; file: string | null };
/** What was asked, as its dialog shows it. */
export type QuestionBody = {
  kind: "questions" | "select" | "confirm" | "input" | "editor";
  title: string; message?: string; options?: string[]; placeholder?: string; prefill?: string;
  questions?: Question[];
};
export type QuestionAnswer = { answers: Record<string, string | string[]> } | { value: string } | { confirmed: boolean };
/** Why the agent stopped waiting. */
export type Ended = "restart" | "stopped" | "turn" | "timeout" | "agent";
/** A question the pin keeps (protocol.md v3.18 has each field and state). */
export type QuestionView = QuestionBody & {
  id: string;
  asked: "wait" | "pin";
  at: number;
  timeoutAt?: number;
  item?: string;
  state: "waiting" | "open" | "answered" | "declined" | "withdrawn";
  ended?: Ended;
  earlier: boolean;
  closed: boolean;
  private: boolean;
  answer?: QuestionAnswer;
  delivery?: "sending" | "delivered" | "undelivered";
  closedAt?: number;
};
/** `near`: the text of the message before it (`item`); `news`: declined, and the agent hasn't heard; `replaces`: its answer replaces one the agent has. */
type Kept = Omit<QuestionView, "earlier"> & { session: SessionKey; near?: string; news?: boolean; replaces?: boolean };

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
  /** The agent's questions, newest first. */
  questions: QuestionView[];
};

type Stored = Omit<PinView, "undo" | "waiting" | "questions"> & {
  questions: Kept[];
  /** This chat's tail signing key (stripPosterTail): stays in this file, never on the wire. (Not `key`: that one went out in old tails.) */
  secret: string;
  undo: { before: string; after: string } | null;
  pending: { base: string; text: string; at: number }[];
  /** Recent revs, for merging a writer's buffer against the rev it started from; read: the agent was shown it. */
  history: { rev: number; text: string; by: Who | null; read?: boolean }[];
};

/** Typed within this long: the person is typing, so the agent's edits wait. */
export const TYPING_MS = 2500;
const MAX_POSTER = 16 * 1024;
export const MAX_PIN = 2000;
const MAX_PINS = 50;
/** Closed questions kept; the others are never dropped. */
const MAX_CLOSED = 50;
/** Revs kept for writers' buffers; the ones the agent was shown are kept longer (KEEP_READ), until its next turns. */
const KEEP_REVS = 30;
const KEEP_READ = 20;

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

/** Where base[i] is in `cur`, unchanged; undefined when it changed, or when lines alike leave open which one it was. */
function sameLine(base: string[], cur: string[], i: number): number | undefined {
  const at = lcs(base, cur).find(([b]) => b === i)?.[1];
  const back = lcs([...base].reverse(), [...cur].reverse()).find(([b]) => b === base.length - 1 - i)?.[1];
  return at !== undefined && back === cur.length - 1 - at ? at : undefined;
}

/** A checkbox line, around its mark (pinview.js posterLine draws the same ones). */
const BOX = /^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/;
/** `line` with its box set; a line that is no box, as it is. */
const boxed = (line: string, done: boolean) => line.replace(BOX, (_m, open: string, _mark, close: string) => `${open}${done ? "x" : " "}${close}`);

/**
 * Where a pressed line is now: the same line, ticked or not as it was seen. Lines alike that only a tick
 * tells apart are found with the ticks left out, so your own press on one doesn't lose you the other.
 */
function pressedLine(base: string[], cur: string[], i: number): number | undefined {
  const at = sameLine(base, cur, i);
  if (at !== undefined) return at;
  const j = sameLine(base.map((l) => boxed(l, false)), cur.map((l) => boxed(l, false)), i);
  return j !== undefined && cur[j] === base[i] ? j : undefined;
}

/**
 * The line of `before` that after[j] came from: the same line, or in a rewritten stretch the one with the
 * same words or the same place. null: it was added. undefined: rewritten so that it can't be told.
 */
function cameFrom(before: string[], after: string[], j: number): number | null | undefined {
  let b = 0, a = 0; // where the stretch before the next kept line starts, on each side
  for (const [bk, ak] of [...lcs(before, after), [before.length, after.length] as [number, number]]) {
    if (j === ak) return bk;
    if (j < ak) {
      const old = before.slice(b, bk);
      if (!old.length) return null;
      const words = old.findIndex((l) => boxed(l, false) === boxed(after[j]!, false));
      return words >= 0 ? b + words : old.length === ak - a ? b + (j - a) : undefined;
    }
    b = bk + 1;
    a = ak + 1;
  }
  return null;
}

// ---------------------------------------------------------------- the agent's tail

/** The poster and pins as the agent gets them after a prompt, with the one line that points at the command. */
/** `before`: the message the tail goes after; the signature binds the two, so the tail can't be moved under another text. */
export function posterTail(v: PinView, bin: string, key: string, before: string, q: AgentQuestions = { open: [], declined: [] }): string {
  const esc = (s: string) => s.replace(/<(\/?)chat-poster/gi, "<$1chat-poster\u200b");
  const pins = v.pins.map((p) => `- ${p.author}, pinned by ${p.by === "agent" ? "you" : "the person"}: ${esc(p.text).replace(/\s+/g, " ").slice(0, 400)}`);
  const body = [
    `This chat's Pinned poster, shared with the person (they may have changed it since your last turn; their edits never wake you). Read it, edit it or pin a message with \`${bin} pin\` (\`${bin} pin help\`); \`${bin} pin write --rev ${v.rev}\` writes from this rev.`,
    v.poster.trim() ? esc(v.poster) : "(The poster is empty.)",
    ...(pins.length ? ["Pinned messages:", ...pins] : []),
    ...(q.open.length ? [`Your questions that are still open (you don't wait for them: an answer comes as a message; \`${bin} pin withdraw <id>\` takes back one you left with \`pin ask\`):`, ...q.open.map((x) => `- [${x.id}] ${esc(asText(x))}`)] : []),
    ...(q.declined.length ? ["The person won't answer these:", ...q.declined.map((x) => `- [${x.id}] ${esc(asText(x))}`)] : []),
  ].join("\n");
  return `<chat-poster rev="${v.rev}" sig="${sign(key, v.rev, body, before)}">\n${body}\n</chat-poster>`;
}

/** The tail's signature: over its rev, exact body and the message before it, with the chat's key, never sent to the agent (it is in the pins file). */
function sign(key: string, rev: number | string, body: string, before: string): string {
  return createHmac("sha256", key).update(JSON.stringify([String(rev), body, before.trimEnd()])).digest("hex").slice(0, 32);
}

const TAIL = /^<chat-poster rev="(\d+)" sig="([0-9a-f]{32})">\n([\s\S]*)\n<\/chat-poster>\s*$/;

/**
 * A user message without the tail this chat's host added (what the person sees). Only one
 * block goes: the last one, running to the very end, whose signature matches its exact text.
 * The key is not sent to the agent, so nothing it or a message writes can hide other text from
 * the person, and a real tail signed for one message doesn't verify after another. (It is in the
 * pins file, which the same OS user can read: protocol.md.)
 */
export function stripPosterTail(text: string, key: string | null): string {
  if (!key) return text;
  const at = text.lastIndexOf("<chat-poster rev=\"");
  const m = at < 0 ? null : TAIL.exec(text.slice(at));
  if (!m) return text;
  const before = text.slice(0, at).trimEnd(); // not /\s+$/: quadratic on a long run of spaces
  const want = Buffer.from(sign(key, m[1]!, m[3]!, before)), got = Buffer.from(m[2]!);
  return want.length === got.length && timingSafeEqual(want, got) ? before : text;
}

/** The poster with `line` added on a line of its own. (?<!\n): one try per run of newlines, linear (\n+$ was quadratic). */
export function withLine(poster: string, line: string): string {
  return `${poster.replace(/(?<!\n)\n+$/, "")}${poster.trim() ? "\n" : ""}${line}`;
}

// ---------------------------------------------------------------- questions

/** Open questions of the agent's session that nobody waits for, and those the person declined since it last heard. */
export type AgentQuestions = { open: QuestionBodyWithId[]; declined: QuestionBodyWithId[] };
type QuestionBodyWithId = QuestionBody & { id: string };

/**
 * The same conversation: by the ids, or the files where an id is missing (`by` "file": the files first).
 * Nothing to compare is never the same: an answer must not land where the question wasn't asked.
 */
export function sameSession(a: SessionKey, b: SessionKey, by: "id" | "file" = "id"): boolean {
  if (a.provider !== b.provider) return false;
  for (const k of by === "id" ? (["id", "file"] as const) : (["file", "id"] as const)) if (a[k] && b[k]) return a[k] === b[k];
  return false;
}

const oneLine = (s: string, max = 400) => s.replace(/\s+/g, " ").trim().slice(0, max);
/** A question in one line. */
export const asText = (q: QuestionBody): string =>
  oneLine(q.kind === "questions" && q.questions?.length ? q.questions.map((x) => x.question).join(" ") : [q.title, q.message].filter(Boolean).join(" "));

/** An answer as an op carries it, checked against what was asked. */
export function readAnswer(kind: QuestionBody["kind"], options: string[] | undefined, a: Record<string, unknown>): QuestionAnswer {
  if (kind === "confirm") {
    if (typeof a.confirmed !== "boolean") throw new Error("confirm needs `confirmed: true|false`");
    return { confirmed: a.confirmed };
  }
  if (kind === "questions") {
    const given = a.answers;
    if (!given || typeof given !== "object" || Array.isArray(given)) throw new Error("questions needs `answers: {questionId: string | string[]}`");
    const answers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(given)) {
      if (typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"))) answers[k] = v;
      else throw new Error(`Answer for ${k} must be a string or a list of strings`);
    }
    return { answers };
  }
  if (typeof a.value !== "string") throw new Error(`${kind} needs a string \`value\``);
  if (kind === "select" && options && !options.includes(a.value)) throw new Error("Not one of the options");
  return { value: a.value };
}

/** The message that brings answers to an agent that no longer waits. It starts with our words, so nothing in it can run as a command. */
export function answerMessage(list: { q: QuestionBody; answer: QuestionAnswer; replaces?: boolean }[]): string {
  const rows = list.flatMap(({ q, answer, replaces }) => {
    const row = (question: string, a: string | string[] | undefined) => ({ question: oneLine(question), text: Array.isArray(a) ? a.join(", ") : a ?? "(no answer)", replaces });
    if ("answers" in answer) return (q.questions ?? []).map((x) => row(x.question, answer.answers[x.id]));
    return [row(asText(q), "confirmed" in answer ? (answer.confirmed ? "Yes" : "No") : answer.value)];
  });
  if (rows.length === 1) {
    const r = rows[0]!;
    return r.replaces ? `New answer to your question "${r.question}" (it replaces my earlier one): ${r.text}` : `Answer to your question "${r.question}": ${r.text}`;
  }
  return ["Answers to your questions:", ...rows.map((r) => `- "${r.question}": ${r.text}${r.replaces ? " (it replaces my earlier answer)" : ""}`)].join("\n");
}

/** `herdr-chat pin` as the agent runs it: this checkout's or release's bin, by its full path (Windows: the host's entry). */
const HOST_DIR = dirname(fileURLToPath(import.meta.url));
export const PIN_COMMAND = IS_WIN
  ? `"${process.execPath}" "${join(HOST_DIR, existsSync(join(HOST_DIR, "main.js")) ? "main.js" : "main.ts")}"`
  : join(HOST_DIR, "..", "bin", "herdr-chat");

/**
 * Tells an agent about the pin's questions while the card is still empty. By its name, which an agent has on its PATH
 * (main.ts; not on Windows): an agent that replays its first message shows the same words after an update.
 * Reworded, the old words show up in chats begun before: `stripStartNote` hides only the exact words of today.
 */
export const START_NOTE = `<chat-note>The person sees a Pinned card beside this chat. For a question you don't need answered before you go on, run \`${IS_WIN ? PIN_COMMAND : "herdr-chat"} pin ask "<question>"\`: it waits in the card and the answer comes to you later as a message. \`pin withdraw <id>\` takes it back; \`pin help\` lists the rest.</chat-note>`;

/**
 * Whether the installed chat screen can show the pin's questions: it says so in its own mod.json. While it doesn't (an
 * older screen, no app home, anything unreadable), no agent hears of them. Read each time: a screen can be installed while the host runs.
 */
export function showsQuestions(appHome: string | null | undefined): boolean {
  if (!appHome) return false;
  try {
    return JSON.parse(readFileSync(join(appHome, "mods", "chat", "mod.json"), "utf8"))?.pin_questions === true;
  } catch {
    return false;
  }
}

/** A first message without the start note, the last line of it: only that exact note goes, so a message can't hide words in one. */
export function stripStartNote(text: string): string {
  if (!text.endsWith(START_NOTE)) return text;
  const rest = text.slice(0, -START_NOTE.length);
  return rest === "" || rest.endsWith("\n") ? rest.trimEnd() : text;
}

// ---------------------------------------------------------------- the store

/** The rev of the empty poster shown while the file can't be read: nothing may be written from it. */
const UNREAD = -1;
const empty = (): Stored => ({ secret: randomBytes(32).toString("hex"), poster: "", rev: 0, edited: null, undo: null, marks: [], unseen: 0, pins: [], questions: [], pending: [], history: [{ rev: 0, text: "", by: null }] });

export class PinBoard {
  readonly file: string;
  private s: Stored;
  private typingAt = -Infinity;
  private now: () => number;
  private log: (msg: string) => void;
  /** Why the file, which is there, can't be read now. While it is set nothing is written: what the file has is not in memory. */
  private unread: string | null = null;
  /** The last save failed: what is here is not in the file. */
  private unsaved = false;
  /** What the person has to hear of the file, until it is taken (`takeTrouble`). */
  private trouble: string | null = null;

  constructor(file: string, now: () => number = Date.now, log: (msg: string) => void = () => {}) {
    this.file = file;
    this.now = now;
    this.log = log;
    this.s = empty();
    this.load();
  }

  /** Reads the file. The questions asked while it couldn't be read stay, beside its own. */
  private load(): void {
    const asked = this.s.questions;
    let text: string | null = null;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return this.cantRead((e as Error).message);
    }
    let had: Partial<Stored> = {};
    let kept: string | null = null;
    if (text !== null) {
      try {
        had = JSON.parse(text);
        if (!had || typeof had !== "object" || Array.isArray(had)) throw new Error("no object");
      } catch {
        had = {};
        kept = `${this.file}.broken-${this.now()}-${randomBytes(4).toString("hex")}`;
        try {
          renameSync(this.file, kept);
        } catch (e) {
          return this.cantRead(`its content is broken, and it can't be put aside: ${(e as Error).message}`);
        }
      }
    }
    this.unread = null;
    this.trouble = kept && `The content of the Pinned card's file is broken, so the card starts empty. The old file is kept as ${basename(kept)}, in ${dirname(kept)}.`;
    if (this.trouble) this.log(this.trouble);
    this.s = { ...empty(), ...had };
    if (!Array.isArray(this.s.questions)) this.s.questions = [];
    delete (this.s as { key?: string }).key; // an old file's key went out in its tails: never a secret
    // The last host may have been killed: nothing it waited for, or had on its way, still is.
    for (const q of this.s.questions) {
      if (q.state === "waiting") this.end(q, "restart");
      if (q.delivery === "sending") q.delivery = "undelivered";
    }
    this.s.questions = [...asked, ...this.s.questions];
    if (asked.length) this.note(); // they are only in memory till now
    // Edits that waited when the last host stopped: nobody is typing now.
    if (this.s.pending.length) this.drain();
  }

  private cantRead(why: string): void {
    if (this.unread === null) {
      this.trouble = `The Pinned card can't be read right now (${why}). Nothing is written over it, and it comes back when its file can be read. Until then nothing new can be pinned.`;
      this.log(this.trouble);
      this.s.rev = UNREAD;
    }
    this.unread = why;
  }

  /** Tries a file that couldn't be read again. True: it is back. */
  retry(): boolean {
    if (this.unread === null) return false;
    this.load();
    return this.unread === null;
  }

  /** For what needs the poster and the pins themselves: an error while they can't be read. */
  ready(): void {
    this.retry();
    if (this.unread !== null) throw new Error(`The Pinned card can't be read right now, so nothing is changed: ${this.unread}`);
  }

  /** What the person has to hear, once. */
  takeTrouble(): string | null {
    const t = this.trouble;
    this.trouble = null;
    return t;
  }

  /** The key of this chat's tails. */
  get key(): string {
    return this.s.secret;
  }

  /** `here`: whether a session is the one open now (without it, every question counts as this session's). */
  view(here: (s: SessionKey) => boolean = () => true): PinView {
    const { pending, history, undo, secret, questions, ...rest } = this.s;
    void history, secret;
    return {
      ...rest, undo: undo !== null, waiting: pending.length,
      questions: questions.map(({ session, near, news, replaces, ...q }) => (void near, news, replaces, { ...q, earlier: !here(session) })),
    };
  }

  /** The person typed within TYPING_MS. */
  typing(): boolean {
    return this.now() - this.typingAt < TYPING_MS;
  }

  /**
   * The poster at `rev`, the base of a buffer started there. The person's own later saves
   * don't count against their buffer (it already has them); their buffer is the card's, so a
   * rev no longer kept is the current one. The agent's must be kept: else it reads again.
   */
  textAt(rev: number, who: Who = "agent"): string {
    let r = rev;
    if (who === "you") while (r < this.s.rev && this.s.history.find((h) => h.rev === r + 1)?.by === "you") r++;
    const h = this.s.history.find((x) => x.rev === r);
    if (h) return h.text;
    if (who === "you") return this.s.poster;
    throw new Error(`Rev ${rev} of the poster is no longer kept (now rev ${this.s.rev}): read the poster again (herdr-chat pin) and write from that rev.`);
  }

  /** The agent was shown `rev` (a tail or a read): kept for its write until KEEP_READ later reads. */
  read(rev: number): void {
    const h = this.s.history.find((x) => x.rev === rev);
    if (!h || h.read) return;
    h.read = true;
    this.prune();
    this.note();
  }

  private prune(): void {
    const h = this.s.history;
    const reads = h.filter((x) => x.read);
    const dropRead = new Set(reads.slice(0, Math.max(0, reads.length - KEEP_READ)));
    const recent = new Set(h.slice(-KEEP_REVS));
    this.s.history = h.filter((x) => recent.has(x) || (x.read && !dropRead.has(x)));
  }

  private commit(text: string, by: Who): void {
    const s = this.s;
    s.poster = text.slice(0, MAX_POSTER);
    s.rev++;
    s.history.push({ rev: s.rev, text: s.poster, by });
    this.prune();
  }

  /** A write of the whole poster by `who`, from the buffer they started at `baseRev` (the agent must name it). */
  write(who: Who, text: string, baseRev: number): { rev: number; waiting: boolean } {
    text = String(text).replace(/\r\n?/g, "\n");
    if (!Number.isInteger(baseRev)) throw new Error("A write of the poster needs the rev it started from (--rev: herdr-chat pin shows it).");
    this.ready();
    if (baseRev === UNREAD) throw new Error("The Pinned card has been read again, and it isn't the empty one you started from. Copy what you wrote, open the card again and add it there.");
    const base = this.textAt(baseRev, who);
    if (who === "you") {
      this.typingAt = this.now();
      const merged = merge3(base, text, this.s.poster);
      if (merged !== this.s.poster) {
        this.commit(merged, "you");
        this.s.edited = { by: "you", at: this.now(), lines: 0 };
        this.save();
      } else if (this.unsaved) this.save();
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

  /**
   * The person pressed a box: line `line` of the poster as they saw it at `rev`, set to `done`. Not a
   * write of the text: an agent's change of that same line wins and nothing is checked, where a merge
   * would keep both lines. Returns the line's place now, or null when it is not the line pressed.
   */
  check(line: number, rev: number, done: boolean): number | null {
    this.ready();
    // A press is not typing: what the agent wrote meanwhile lands first, and the press is judged against it.
    for (const p of this.s.pending.splice(0)) this.agentApply(p.base, p.text);
    const base = this.s.history.find((h) => h.rev === rev)?.text.split("\n");
    const cur = this.s.poster.split("\n");
    const at = base && pressedLine(base, cur, line);
    const box = at === undefined ? null : BOX.exec(cur[at]!);
    if (box && (box[2] !== " ") !== done) {
      this.pressUnderUndo(cur, at!, done);
      cur[at!] = boxed(cur[at!]!, done);
      this.commit(cur.join("\n"), "you"); // `edited` stays: the footer goes on offering Undo of the agent's edit
    }
    this.save();
    return box ? at! : null;
  }

  /**
   * A press goes under the agent's last edit, so Undo doesn't take it for a change of that line: the box is
   * set in the edit's result and in the line it came from. Undo then restores that line with your mark, where
   * a merge would keep both. A line the agent added is left to the merge, which keeps it, with your mark, once.
   */
  private pressUnderUndo(poster: string[], at: number, done: boolean): void {
    const u = this.s.undo;
    if (!u) return;
    const before = u.before.split("\n"), after = u.after.split("\n");
    const j = sameLine(poster, after, at);
    if (j === undefined) return; // written since the agent's edit: Undo keeps it anyway
    const i = cameFrom(before, after, j);
    if (i === null) return;
    after[j] = boxed(after[j]!, done);
    if (i !== undefined) before[i] = boxed(before[i]!, done);
    this.s.undo = { before: before.join("\n"), after: after.join("\n") };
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
    this.note();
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
    this.ready();
    const pin: Pin = { id: `p-${randomBytes(4).toString("hex")}`, text: stripPosterTail(String(p.text), this.s.secret).slice(0, MAX_PIN), author: p.author, by: p.by, at: this.now(), ts: p.ts, ...(p.item ? { item: p.item } : {}) };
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

  // ---- questions

  /** Keeps a question; its id here. `near`: the text of `item`, the message before it. One that can't be saved is an error, and not kept. */
  ask(body: QuestionBody, o: { asked: "wait" | "pin"; session: SessionKey; private?: boolean; timeoutAt?: number; item?: string; near?: string }): string {
    this.retry();
    const q: Kept = {
      ...body, id: `q-${randomBytes(6).toString("hex")}`, asked: o.asked, at: this.now(), state: o.asked === "wait" ? "waiting" : "open", closed: false, private: o.private === true, session: o.session,
      ...(o.timeoutAt !== undefined ? { timeoutAt: o.timeoutAt } : {}), ...(o.item ? { item: o.item, near: (o.near ?? "").slice(0, MAX_PIN) } : {}),
    };
    const { questions, unseen } = this.s;
    this.s.questions = [q, ...questions];
    if (o.asked === "pin") this.s.unseen++;
    try {
      this.save();
    } catch (e) {
      // Asked while the file can't be read: kept here, and saved beside what the file has when it is back.
      if (this.unread !== null && o.asked === "wait") return q.id;
      Object.assign(this.s, { questions, unseen });
      throw e;
    }
    return q.id;
  }

  question(id: string): Readonly<Kept> | undefined {
    return this.s.questions.find((q) => q.id === id);
  }

  /** `f` tells what has happened, which holds whether it can be saved or not. */
  private change(id: string, f: (q: Kept) => boolean | void): void {
    this.retry();
    const q = this.s.questions.find((x) => x.id === id);
    if (q && f(q) !== false) this.note();
  }

  /**
   * What the person or the agent does to a question. To one the agent waits for it happens now, saved or not: that ask
   * ends with it. To any other only when it is saved, else it is an error and all is as it was: an answer that goes as
   * a message must not go twice.
   */
  private act(id: string, f: (q: Kept) => void): void {
    this.retry();
    const i = this.s.questions.findIndex((x) => x.id === id);
    const q = this.s.questions[i];
    if (!q || q.state === "waiting") return this.change(id, f);
    const before = { ...q };
    f(q);
    try {
      this.save();
    } catch (e) {
      this.s.questions[i] = before;
      throw e;
    }
  }

  private end(q: Kept, why: Ended): void {
    q.state = "open";
    q.ended = why;
    q.closed = false;
    delete q.timeoutAt;
  }

  /** The agent stopped waiting: the question stays, for an answer that goes as a message. */
  ended(id: string, why: Ended): void {
    this.change(id, (q) => (q.state === "waiting" ? this.end(q, why) : false));
  }

  /** The agent had stopped waiting when its answer came: it has none. */
  notTaken(id: string): void {
    this.change(id, (q) => {
      delete q.delivery;
      delete q.answer;
      this.end(q, "agent");
    });
  }

  /** Closed in the chat, not here. */
  closeHere(id: string, closed: boolean): void {
    this.change(id, (q) => (q.state === "waiting" ? void (q.closed = closed) : false));
  }

  /** The person's answer; a private one, or one in words of their own (null), is not kept. */
  answered(id: string, answer: QuestionAnswer | null, delivery: "sending" | "delivered"): void {
    this.act(id, (q) => {
      // The agent has an answer, or was told there is none: this one replaces it.
      if (q.delivery === "delivered" || q.state === "declined") q.replaces = true;
      q.state = "answered";
      q.closed = false;
      delete q.timeoutAt;
      delete q.closedAt;
      delete q.news;
      if (q.private || !answer) delete q.answer;
      else q.answer = answer;
      this.arrived(q, delivery);
    });
    this.dropClosed();
  }

  private arrived(q: Kept, delivery: "sending" | "delivered" | "undelivered"): void {
    q.delivery = delivery;
    if (delivery !== "delivered") return;
    delete q.replaces;
    q.closedAt = this.now();
  }

  /** The agent showed that it has these answers. */
  delivered(ids: string[]): void {
    for (const id of ids) this.change(id, (q) => (q.delivery && q.delivery !== "delivered" ? this.arrived(q, "delivered") : false));
    this.dropClosed();
  }

  /** These answers, still on their way, won't arrive. */
  undelivered(ids: string[]): void {
    for (const id of ids) this.change(id, (q) => (q.delivery === "sending" ? this.arrived(q, "undelivered") : false));
  }

  /** The person won't answer. `news`: the agent hears it with its next prompt. */
  decline(id: string, news: boolean): void {
    this.shut(id, "declined", news);
  }

  withdraw(id: string): void {
    this.shut(id, "withdrawn", false);
  }

  private shut(id: string, state: "declined" | "withdrawn", news: boolean): void {
    this.act(id, (q) => {
      q.state = state;
      q.closed = false;
      q.closedAt = this.now();
      delete q.timeoutAt;
      delete q.delivery;
      if (news) q.news = true;
    });
    this.dropClosed();
  }

  /** What the agent of this session should know with its next prompt. */
  forAgent(here: (s: SessionKey) => boolean): AgentQuestions {
    const mine = this.s.questions.filter((q) => here(q.session));
    return { open: mine.filter((q) => q.state === "open" || q.delivery === "undelivered"), declined: mine.filter((q) => q.news) };
  }

  /** The agent heard that these were declined. */
  told(ids: string[]): void {
    for (const id of ids) this.change(id, (q) => delete q.news);
  }

  private dropClosed(): void {
    const closed = this.s.questions.filter((q) => q.closedAt !== undefined).sort((a, b) => b.closedAt! - a.closedAt!);
    if (closed.length <= MAX_CLOSED) return;
    const gone = new Set(closed.slice(MAX_CLOSED));
    this.s.questions = this.s.questions.filter((q) => !gone.has(q));
    this.note();
  }

  /** Each pin's message in a new timeline, for the mod's scroll and its Pin button; none found: no id. */
  relink(find: (text: string) => string | undefined): boolean {
    let moved = false;
    for (const p of [...this.s.pins, ...this.s.questions.filter((q) => q.near)]) {
      const id = find("near" in p ? p.near! : (p as Pin).text);
      if (id === p.item) continue;
      if (id) p.item = id;
      else delete p.item;
      moved = true;
    }
    return moved;
  }

  /** Saves what has happened already: a disk that is full must not undo it, or stop what comes after it. The next save has it. */
  private note(): void {
    try {
      this.save();
    } catch (e) {
      this.log(`could not save the pins: ${(e as Error).message}`);
    }
  }

  private save(): void {
    if (this.unread !== null) throw new Error(`the Pinned card can't be read right now: ${this.unread}`);
    this.unsaved = true;
    atomicWrite(this.file, JSON.stringify(this.s) + "\n");
    this.unsaved = false;
  }
}

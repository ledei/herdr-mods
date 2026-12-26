// One chat: supervises the agent through its provider adapter, turns normalized
// events into ChatState + Items, runs ops. Provider-neutral: it sees the agent
// only through host/providers/types.ts.
import { mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IS_WIN } from "./platform.ts";
import { homedir } from "node:os";
import { commandLines, execFileResolved, unwrapEnv } from "./process.ts";
import { programName } from "./providers/tui.ts";
import { randomUUID } from "node:crypto";
import { Timeline, toWire } from "./timeline.ts";
import type { Item, WireItem, UserSource, ImageBlock, ToolDetail, NoticeItem, Plan } from "./timeline.ts";
import { toSpans, toSpanLines, stripAnsi } from "./ansi.ts";
import type { Span } from "./ansi.ts";
import { mergeCommands, parseBuiltin, builtins } from "./commands.ts";
import { splitSkills, typedText } from "./skill.ts";
import { parseHcEnvelope } from "./sender.ts";
import type { SkillLead, SkillRef } from "./skill.ts";
import type { Command } from "./commands.ts";
import { takeLock, releaseLock, readLock, pidAlive, processRuns, processStamp, readRegistry, servesChat } from "./registry.ts";
import { ChatClient } from "./client.ts";
import { FileIndex } from "./files.ts";
import { GitWatch } from "./git.ts";
import type { GitState } from "./git.ts";
import { SessionCatalog } from "./sessions.ts";
import type { SessionList } from "./sessions.ts";
import { loadImages } from "./clipboard.ts";
import type { Attachments } from "./attachments.ts";
import type { ImageFile } from "./imagesize.ts";
import { Pictures } from "./pictures.ts";
import { Renderer, diffLines, warmRender } from "./render.ts";
import { presentTool, prettyArgs } from "./tools.ts";
import { AgentError } from "./providers/types.ts";
import type { TaskInfo } from "./providers/types.ts";
import { createAdapter, PROVIDERS, providerNames } from "./providers/index.ts";
import { prepareCheckpoint, readAgySwarmState } from "./checkpoint.ts";
import { buildBtwPrompt, formatBtwCard, runBtwQuery, type BtwQueryRequest } from "./btw.ts";
import { recordSegmentSwitch } from "./segments.ts";
import { answerMessage, MAX_PIN, PIN_COMMAND, PinBoard, posterTail, readAnswer, sameSession, showsQuestions, START_NOTE, stripPosterTail, TYPING_MS, withLine } from "./pins.ts";
import type { Ended, PinView, QuestionAnswer, QuestionBody, SessionKey, Who } from "./pins.ts";
import type { SegmentRecord } from "./segments.ts";
import type {
  ProviderAdapter, AdapterHost, NormalizedEvent, EventOf, Capabilities, Ask, AskAnswer, ModelInfo, PermissionChoice, Question, AgentModel, ForkPoint, UsageLimit, RateLimitInfo,
} from "./providers/types.ts";

export type { ModelInfo, Capabilities, UsageLimit, RateLimitInfo };

export const MAX_SNAPSHOT_ITEMS = 200;
const MAX_SNAPSHOT_BYTES = 6 * 1024 * 1024;
const SEND_REPLY_WAIT_MS = 1500;
const STARTUP_DIALOG_HINT_MS = 10_000;
const STARTUP_TIMEOUT_MS = 45_000;
const COMMAND_HINT_MS = 10_000;
/** What an agent can leave in the pin with `pin ask`: this many open questions, each this long. */
const MAX_LEFT = 50;
const MAX_QUESTION = 16 * 1024;
// A chat host's own command line (bin/herdr-chat-host or its .mjs, or host/main.ts/.js run by node): not a TUI.
const CHAT_HOST = /herdr-chat-(host|subagent)(\.mjs)?$|host[\\/]main\.[jt]s$/;

export type Phase = "starting" | "idle" | "working" | "compacting" | "handoff" | "conflict" | "exited" | "error";
/** The session is in the agent's TUI: `argv` runs it, `terminal` is the TUI's terminal once the client reports it. */
export type Handoff = { argv: string[]; terminal: string | null; since: number };
/** Another live writer has the session: a chat's host (`chat`, `terminal`), or an agent process outside any chat (`chat: null`). */
export type Conflict = { chat: string | null; terminal: string | null; pid: number | null };
export type ExtensionDialog = {
  id: string; method: "select" | "confirm" | "input" | "editor"; title: string;
  message?: string; options?: string[]; placeholder?: string; prefill?: string; timeoutAt?: number;
};
export type PermissionDialog = {
  id: string; method: "permission"; title: string; message?: string;
  tool?: { name: string; title: string; detail?: ToolDetail; args?: string };
  choices: PermissionChoice[]; timeoutAt?: number;
};
export type QuestionsDialog = { id: string; method: "questions"; title: string; questions: Question[]; timeoutAt?: number };
export type Dialog = ExtensionDialog | PermissionDialog | QuestionsDialog;

const diffLinesOf = (diff: string, path: string) => {
  const r = diffLines(diff, path);
  return { diffLines: r.lines, added: r.added, removed: r.removed };
};
export type ChatState = {
  phase: Phase;
  error: string | null;
  cwd: string;
  sessionFile: string | null;
  sessionName: string | null;
  agentVersion: string | null;
  model: ModelInfo | null;
  thinking: string | null;
  /** The agent's current plan (Timeline.plan), shown above the composer; null: none. */
  plan: Plan | null;
  /** The chat's running sub-agents and background tasks (a Claude feed); [] when none run. */
  tasks: TaskInfo[];
  usage: { contextTokens: number | null; contextWindow: number | null; percent: number | null; cost: number | null } | null;
  /** The account's usage limits (a subscription's windows, as the agent reports them: the `limits` event); null: none yet. */
  limits: UsageLimit[] | null;
  /** Structured rate-limit / quota-exhaustion state, cleared on a successful new turn or provider switch. */
  rateLimit: RateLimitInfo | null;
  queue: Queue;
  dialog: Dialog | null;
  dialogsPending: number;
  statuses: { key: string; spans: Span[] }[];
  widgets: { key: string; placement: "aboveEditor" | "belowEditor"; lines: Span[][] }[];
  title: string | null;
  editorText: string | null;
  commands: Command[];
  provider: string;
  providerName: string;
  capabilities: Capabilities;
  permissionMode: string | null;
  handoff: Handoff | null;
  conflict: Conflict | null;
  /** The branch of the folder (git.ts); null outside a repo. */
  git: GitState | null;
  /**
   * The agent is starting on a session whose history isn't in the timeline yet. A client
   * that already shows the conversation (a restarted host) keeps it until this clears.
   */
  historyPending: boolean;
  /** The Pinned poster and pinned messages (pins.ts); null: no state dir. */
  pins: PinView | null;
};

const URGENT = new Set<keyof ChatState>(["phase", "dialog", "dialogsPending", "queue", "error", "editorText", "handoff", "conflict", "rateLimit"]);

/**
 * The two lanes above the composer. Steering is the agent's queue; the
 * follow-ups are the agent's (rare) then the ones the host holds until the run
 * settles. The arrays are aligned with the texts and present when a lane has
 * something: `…Ids` the host's message id (null = not the host's: it can't be
 * removed, moved or edited), `…Removable` whether the host can take it back
 * now, `…From` who sent it (an `hc send` report's `from`, null = the user;
 * present only when some entry has a sender).
 */
export type Queue = {
  steering: string[]; followUp: string[];
  steeringIds?: (string | null)[]; followUpIds?: (string | null)[];
  steeringRemovable?: boolean[]; followUpRemovable?: boolean[];
  steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[];
};

export type Patch = { state: Partial<ChatState>; upsert: WireItem[]; remove: string[] };
export type Sink = {
  patch(p: Patch): void;
  snapshot(): void;
  toast(level: "info" | "warning" | "error", text: string): void;
  bye(reason: string): void;
};

export type ChatOptions = {
  chat: string;
  cwd: string;
  session: string | null;
  adapter: ProviderAdapter;
  terminal: string | null;
  /** Where images from tool results and user messages are saved (<stateDir>/images/<chat>). */
  imageDir?: string | null;
  /** The composer's pasted and dropped images (<stateDir>/attachments/<chat>). The folder outlives this host: main.ts removes it once the chat's pane is gone. */
  attachments: Attachments;
  /** The state dir: other chats' registries (take_over) and the hand-off file (<stateDir>/handoff/<chat>.json). */
  stateDir?: string | null;
  /** Herdr app home directory (for Codex ambient hooks). */
  appHome?: string | null;
  /** Antigravity brain directory (override for testing swarm checkpoint export). */
  agyBrainDir?: string | null;
  /** Optional runner override for ephemeral `/btw` side questions (testing). */
  btwRunner?: (req: BtwQueryRequest) => Promise<string>;
  /** Factory for switching providers in-process. */
  createAdapter?: (provider: string) => ProviderAdapter;
  /** The `hc` binary that watches the hand-off's terminal. */
  hcCommand?: string;
  /** Hand-off watch: poll interval, and how long to wait for the TUI's terminal before watching processes. */
  handoffPollMs?: number;
  handoffGraceMs?: number;
  /**
   * A process that still writes `session` (the Pi TUI a chat took over:
   * --after-pid). While it lives, the session is in conflict; main.ts waits
   * for it to exit before the first start.
   */
  afterPid?: number | null;
  log: (msg: string) => void;
  onSessionFile?: (file: string | null) => void;
  onProvider?: (provider: string) => void;
  onVersion?: (v: string | null) => void;
  onShutdown?: () => void;
  /** Checks that the installed host runs, then gives what turns this process into it (restart.ts). Absent: it can't here. */
  prepareRestart?: () => Promise<() => Promise<void>>;
};

/**
 * A message the host sent that its echo hasn't confirmed yet. `item`: its user
 * item, shown at send time (a queued one shows in the queue until delivered).
 * `text` and `images` (paths) are what was sent, for taking a queued one back.
 */
type Sent = {
  source: UserSource; from?: string; item?: string; text: string; images: string[];
  /** The pin's questions it answers, and the declined ones its poster tail tells of. */
  questions?: string[]; news?: string[];
  /** The person edited the answer: unsent, it is theirs in the composer. */
  typed?: boolean;
  /** It carries the poster tail. */
  tail?: boolean;
  /** The run it belongs to, unless it waits in the agent's queue. */
  run: number;
  /** Taken as not arrived. Its echo can still come. */
  lost?: boolean;
};
/** A follow-up the host holds until the run settles. `questions`: the pin's, that it answers. */
type Held = { id: string; text: string; images: string[]; from?: string; questions?: string[]; typed?: boolean };
/** `questions`: the pin's questions the text answers. It goes only into the conversation they were asked in. `typed`: the person edited it. */
type SendArgs = { text?: string; images?: string[]; mode?: string; source?: UserSource; from?: string; questions?: string[]; typed?: boolean };
const NO_QUEUE: EventOf<"queue_changed"> = { type: "queue_changed", steering: [], followUp: [] };
/** Unconfirmed messages kept: one whose echo never comes (aborted before its turn started) is dropped after this many newer ones. */
const MAX_UNCONFIRMED = 100;

/** The agent's own work on a message: it has it. (Not `assistant_start`: a failed run has one too.) */
const HEARD = new Set<NormalizedEvent["type"]>(["assistant_block_start", "assistant_delta", "tool_call_start", "tool_call", "tool_started", "plan"]);

type Rec = Record<string, any>;
/** What became of one answer from the pin (docs/dev/protocol.md v3.18). */
type AnswerResult = { question: string; result: "answered" | "sent" | "too_late" | "earlier" | "closed" | "undelivered"; why?: string };
/** Who sent an op: only the mod's own connection is the person (server.ts). */
export type OpFrom = { person: boolean };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class Chat {
  opts: ChatOptions;
  adapter: ProviderAdapter;
  state: ChatState;
  timeline: Timeline;
  render: Renderer;
  private warm: Promise<unknown> = Promise.resolve();
  sinks: Sink[] = [];

  private dirtyState = new Set<keyof ChatState>();
  private flushTimer: NodeJS.Timeout | null = null;
  private urgentQueued = false;

  private dialogs: Dialog[] = [];
  private dialogRun = new Map<string, number>(); // dialog id -> the run it opened in
  private dialogTimers = new Map<string, NodeJS.Timeout>();
  /** A kept question's dialog has the pin's id for it: the adapter's own. */
  private askIds = new Map<string, string>();
  private statusMap = new Map<string, Span[]>();
  private widgetMap = new Map<string, { placement: "aboveEditor" | "belowEditor"; lines: Span[][] }>();

  private runActive = false;
  private runAborted = false;
  private abortSeq = 0;
  private expectRun = 0;
  private autonomousNotice: string | null = null;
  private autonomousCause: string | null = null;
  private activity = 0;
  /** By the host's message id (the adapters put it on the echo as `clientId`). */
  private unconfirmed = new Map<string, Sent>();
  /** Messages the adapter reports as sent, with no sign yet that the agent has them (`unproven`). */
  private unproven: Sent[] = [];
  /** The agent's last queue (`queue_changed`). */
  private agentQueue: EventOf<"queue_changed"> = NO_QUEUE;
  /** Follow-ups the host holds: the next goes as a prompt when the run settles, one per run. */
  private held: Held[] = [];
  private pendingSendNow: Held | null = null;
  private heldSending = false;
  private retryNotice: string | null = null;
  private compactionNotice: string | null = null;
  private onceRun = new Map<string, number>(); // notice key -> the run it was shown in
  private runSeq = 0;
  private lastRunError: string | null = null;
  private stopping = false;
  private ready: Promise<void> = Promise.resolve();
  private readyResolve: (() => void) | null = null;
  private startupTimers: NodeJS.Timeout[] = [];
  private commandHint: NodeJS.Timeout | null = null;
  private statsBusy = false;
  private statsAgain = false;
  private turnRateLimited = false;
  private switching = false;
  private lockedFile: string | null = null;
  private sessionId: string | null = null;
  private files: FileIndex;
  private git: GitWatch;
  private catalog: SessionCatalog;
  private generation = 0;
  private pins: PinBoard | null = null;
  /** The pins the agent last got as a tail, and the open questions it knows of; null: it needs them again (a new host, session or compaction). */
  private pinsSent: { key: string; open: string[] } | null = null;
  private pinsDrain: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: ChatOptions) {
    this.opts = opts;
    this.adapter = opts.adapter;
    if (opts.stateDir) this.pins = new PinBoard(join(opts.stateDir, "pins", `${opts.chat}.json`), undefined, opts.log);
    this.timeline = this.newTimeline();
    this.render = new Renderer(opts.imageDir ?? null, (id) => this.timeline.rawOutput.get(id), opts.log,
      opts.stateDir ? new Pictures(join(opts.stateDir, "pictures"), opts.cwd, opts.log) : null);
    this.files = new FileIndex(opts.cwd);
    this.catalog = new SessionCatalog(opts.adapter.sessions, opts.cwd, () => this.state.sessionFile);
    this.state = {
      phase: "starting", error: null, cwd: opts.cwd, sessionFile: opts.session, sessionName: null, agentVersion: null,
      model: null, thinking: null, plan: null, tasks: [], usage: null, limits: null, rateLimit: null, queue: { steering: [], followUp: [] }, dialog: null, dialogsPending: 0,
      statuses: [], widgets: [], title: null, editorText: null, commands: [],
      provider: this.adapter.id, providerName: this.adapter.name, capabilities: structuredClone(this.adapter.capabilities), permissionMode: null,
      // Until start() knows the session: a client may connect before it runs (main.ts listens first).
      handoff: null, conflict: null, git: null, historyPending: true, pins: null,
    };
    this.state.pins = this.pinsView();
    this.state.commands = this.menu();
    this.git = new GitWatch(opts.cwd, (git) => this.set({ git }), opts.log);
    this.tellTrouble();
  }

  /** The agent's own commands, from the last `commands()`. */
  private agentCommands: unknown = [];

  /** The slash menu: the built-ins this provider supports, then the agent's commands. */
  private menu(): Command[] {
    const a = this.adapter;
    const builtin = builtins({
      name: a.name, capabilities: this.state.capabilities, tuiCommands: a.tuiCommands?.() ?? [],
      utility: (n) => a.utilityCommand?.(n) ?? null,
      tuiInput: (n) => a.tuiInput?.(n) ?? null,
      remoteControl: typeof a.remoteControl === "function",
    });
    return mergeCommands(builtin, this.agentCommands);
  }

  /** The agent's display name, for messages ("Pi", "Claude Code"). */
  private get agent(): string {
    return this.adapter.name;
  }

  private newTimeline(): Timeline {
    const t = this.makeTimeline();
    this.pins?.retry(); // its key takes the tails off the history
    t.posterKey = this.pins?.key ?? null;
    return t;
  }

  private makeTimeline(): Timeline {
    const dir = this.opts.imageDir;
    if (!dir) return new Timeline(this.opts.cwd, null, this.adapter.tools);
    const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp" };
    return new Timeline(this.opts.cwd, ({ itemId, n, bytes, mimeType }) => {
      const ext = EXT[mimeType.toLowerCase()];
      if (!ext) return null;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const path = join(dir, `${itemId}-${n}.${ext}`);
        writeFileSync(path, bytes, { mode: 0o600 });
        return path;
      } catch (e) {
        this.opts.log(`could not save an image: ${errText(e)}`);
        return null;
      }
    }, this.adapter.tools);
  }

  // ---------------------------------------------------------------- publishing

  private set(patch: Partial<ChatState>): void {
    for (const k of Object.keys(patch) as (keyof ChatState)[]) {
      const v = patch[k];
      if (JSON.stringify(this.state[k]) === JSON.stringify(v)) continue;
      (this.state as Record<string, unknown>)[k] = v;
      this.dirtyState.add(k);
      if (URGENT.has(k)) this.urgent();
    }
    this.schedule();
  }

  /** Something in the timeline changed: flush within 50 ms. */
  schedule(): void {
    if (this.flushTimer || this.urgentQueued) return;
    this.flushTimer = setTimeout(() => this.flush(), 50);
  }

  private urgent(): void {
    if (this.urgentQueued) return;
    this.urgentQueued = true;
    setImmediate(() => this.flush());
  }

  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.urgentQueued = false;
    if (this.timeline.planChanged) {
      this.timeline.planChanged = false;
      this.state.plan = this.timeline.plan;
      this.dirtyState.add("plan");
    }
    if (!this.dirtyState.size && !this.timeline.dirty.size && !this.timeline.removed.size) return;
    const state: Partial<ChatState> = {};
    for (const k of this.dirtyState) (state as Record<string, unknown>)[k] = this.state[k];
    this.dirtyState.clear();
    const upsert: Item[] = [];
    for (const it of this.timeline.items) if (this.timeline.dirty.has(it.id)) upsert.push(it);
    for (const it of upsert) this.render.prepare(it);
    const remove = [...this.timeline.removed];
    this.timeline.dirty.clear();
    this.timeline.removed.clear();
    const p = { state, upsert: upsert.map(toWire), remove };
    for (const s of this.sinks) s.patch(p);
  }

  snapshotData(): { state: ChatState; items: WireItem[]; hasOlder: boolean } {
    const all = this.timeline.items;
    let items = all.slice(-MAX_SNAPSHOT_ITEMS);
    for (const it of items) this.render.prepare(it);
    let bytes = 0;
    let start = items.length;
    while (start > 0) {
      const b = JSON.stringify(items[start - 1]).length;
      if (bytes + b > MAX_SNAPSHOT_BYTES && start < items.length) break;
      bytes += b;
      start--;
    }
    items = items.slice(start);
    // The timeline's plan: `state.plan` catches up at the next flush.
    return { state: structuredClone({ ...this.state, plan: this.timeline.plan }), items: items.map(toWire), hasOlder: items.length < all.length };
  }

  /**
   * Replace the whole timeline (new session, switch, resume). `state`: changes that go out in
   * the same snapshot (the end of historyPending must not arrive before the history).
   */
  private replaceTimeline(t: Timeline, state: Partial<ChatState> = {}): void {
    this.flush();
    const old = this.timeline;
    this.timeline = t;
    this.pinsSent = null;
    this.pins?.relink((text) => this.pinTarget(text));
    this.state.pins = this.pinsView(); // goes out with the snapshot below
    Object.assign(this.state, state);
    t.dirty.clear();
    t.planChanged = false;
    this.state.plan = t.plan;
    this.dirtyState.clear();
    for (const s of this.sinks) s.snapshot();
    // The old items' image files are no longer referenced.
    const files = (it: Item) => (it.kind === "tool" || it.kind === "user" ? it.imageFiles ?? [] : []).map((f) => f.path);
    const keep = new Set(t.items.flatMap(files));
    for (const p of old.items.flatMap(files)) if (!keep.has(p)) rmSync(p, { force: true });
  }

  private toast(level: "info" | "warning" | "error", text: string): void {
    for (const s of this.sinks) s.toast(level, text);
  }

  notice(level: NoticeItem["level"], text: string, source: NoticeItem["source"] = "host"): string {
    const n = this.timeline.addNotice(level, source, text);
    if (level === "error") this.urgent();
    this.schedule();
    return n.id;
  }

  // ---------------------------------------------------------------- agent lifecycle

  /** The adapter's view of this chat, bound to one start: events from an older process are dropped. */
  private hostFor(gen: number): AdapterHost {
    const chat = this;
    return {
      emit: (ev) => {
        if (gen === chat.generation) chat.onEvent(ev);
      },
      log: (msg) => chat.opts.log(msg),
      get running() {
        return chat.runActive;
      },
      get working() {
        return chat.state.phase === "working";
      },
    };
  }

  /**
   * Starts the agent on `sessionFile`, unless another live writer has it
   * (phase "conflict"). `agentGuard: false` skips the agent's own guard: after
   * a hand-off the holder is the chat's own TUI on its way out.
   */
  start(sessionFile: string | null = this.state.sessionFile, opts: { agentGuard?: boolean } = {}): void {
    const gen = ++this.generation;
    this.statsBusy = false;
    this.statsAgain = false;
    this.git.refresh();
    this.stopping = false;
    this.runActive = false;
    this.expectRun = 0;
    this.ready = new Promise((r) => (this.readyResolve = r));
    const conflict = sessionFile ? this.findConflict(sessionFile, opts.agentGuard !== false) : null;
    if (conflict) {
      this.enterConflict(sessionFile!, conflict);
      return;
    }
    this.leaveSession(sessionFile);
    // limits: the agent may come back on another account (/login), so it reports them again.
    this.set({ phase: "starting", error: null, sessionFile, conflict: null, historyPending: sessionFile !== null, limits: null, tasks: [] });
    this.warm = warmRender().catch((e) => this.opts.log(`render warm-up failed: ${errText(e)}`)); // while the agent starts
    void this.boot(gen, sessionFile);
  }

  // ---------------------------------------------------------------- one writer per session

  /**
   * Another live host holding the session lock: its pid runs, with the start time the lock
   * recorded (a host that died leaves its lock; its pid may go to another process). One of this
   * same chat counts too: a chat has one host (claim.ts), so a live one that isn't this process is
   * a second writer, a host from before the claim (the mod's orphan sweep ends it). Such a host's
   * lock records no start time: its pid must still run this chat's host (its command line).
   */
  private lockHolder(file: string): Conflict | null {
    const l = readLock(file);
    if (!l || !Number.isInteger(l.pid) || l.pid === process.pid || !processRuns(l.pid, l.stamp)) return null;
    if (l.chat === this.opts.chat && !l.stamp && !servesChat(l.pid, this.opts.chat)) return null;
    return { chat: l.chat ?? null, terminal: l.terminal ?? null, pid: l.pid };
  }

  private findConflict(file: string, agentGuard: boolean): Conflict | null {
    const host = this.lockHolder(file);
    if (host) return host;
    if (!agentGuard) return null;
    const tui = this.opts.afterPid;
    if (tui && tui !== process.pid && file === this.opts.session && pidAlive(tui)) return { chat: null, terminal: null, pid: tui };
    const agent = this.adapter.sessionHolder?.(file);
    return agent ? { chat: null, terminal: null, pid: agent.pid } : null;
  }

  private enterConflict(file: string, c: Conflict, why?: string): void {
    for (const t of this.startupTimers) clearTimeout(t);
    this.releaseLock();
    if (file !== this.state.sessionFile && this.timeline.items.length) this.replaceTimeline(this.newTimeline());
    const again = this.state.phase === "conflict" && JSON.stringify(this.state.conflict) === JSON.stringify(c);
    this.leaveSession(file);
    this.set({ phase: "conflict", conflict: c, sessionFile: file, error: null, handoff: null, historyPending: false });
    this.refreshPins(); // which questions are this session's
    this.dropQueue();
    if (!again) this.notice("warning", `${why ? why + "\n" : ""}${this.conflictText(c)} ${this.conflictWayOut(c)}`);
    this.terminalState("idle");
    this.opts.onSessionFile?.(file);
    this.readyResolve?.();
  }

  private conflictText(c: Conflict): string {
    if (c.chat === this.opts.chat) return `This session is open in a second host of this chat (pid ${c.pid}), one started before herdr-chat kept one host per chat.`;
    if (c.chat) return `This session is open in another chat${c.terminal ? ` (terminal ${c.terminal})` : ""}.`;
    return `This session is open in ${this.agent} outside a chat${c.pid ? ` (pid ${c.pid})` : ""}.`;
  }

  private conflictWayOut(c: Conflict): string {
    if (c.chat === this.opts.chat) return "The chat ends that host within a minute; then use resume.";
    return c.chat ? "Go to that chat, or use take_over to move it here." : "Quit it there, then use resume.";
  }

  /** take_over: close the other chat's host (through its registry), then open the session here. */
  async takeOver(): Promise<void> {
    const file = this.state.sessionFile;
    if (this.state.phase !== "conflict" || !file) throw new Error("Nothing to take over: no other chat has this session.");
    const c = this.lockHolder(file) ?? this.state.conflict;
    if (c?.pid && pidAlive(c.pid)) {
      if (!c.chat) throw new Error(`${this.conflictText(c)} Quit it there, then use resume.`);
      await this.closeOtherChat(c);
    }
    this.set({ conflict: null });
    this.start(file);
    await this.whenReady(30_000);
    const phase = this.state.phase as Phase; // start() changed it
    if (phase === "conflict" && this.state.conflict) throw new Error(this.conflictText(this.state.conflict));
    if (phase === "error") throw new Error(this.state.error ?? `${this.agent} failed to start`);
  }

  private async closeOtherChat(c: Conflict): Promise<void> {
    const where = c.terminal ? `terminal ${c.terminal}` : c.chat;
    const reg = this.opts.stateDir && c.chat ? readRegistry(this.opts.stateDir, c.chat) : null;
    if (!reg?.port || reg.pid !== c.pid) throw new Error(`Can't reach the other chat (${where}). Close it there, then use resume.`);
    const client = await ChatClient.connect(reg.port, reg.token, "host", 5000);
    try {
      await client.req("shutdown", {}, 5000);
    } finally {
      client.close();
    }
    const t0 = Date.now();
    while (pidAlive(c.pid!)) {
      if (Date.now() - t0 > 15_000) throw new Error(`The other chat (${where}) did not close. Close it there, then use resume.`);
      await new Promise((r) => setTimeout(r, 100));
    }
    this.opts.log(`took the session over from chat ${c.chat} (pid ${c.pid})`);
  }

  private stalledPrefixes(): string[] {
    return ["An extension is waiting", `${this.agent} did not answer`];
  }

  private bootedAt = Date.now();

  private async boot(gen: number, sessionFile: string | null): Promise<void> {
    for (const t of this.startupTimers) clearTimeout(t);
    this.startupTimers = [
      setTimeout(() => {
        if (gen !== this.generation || this.state.phase !== "starting") return;
        const d = this.dialogs[0];
        if (d) {
          const msg = `An extension is waiting for input during startup, which ${this.agent} RPC can't deliver: "${d.title}". Disable that extension or answer it in the TUI${d.timeoutAt ? ` (${this.agent} will resolve it itself when its timeout runs out)` : ""}.`;
          this.set({ error: msg });
          this.notice("warning", msg);
        } else {
          this.notice("warning", `${this.agent} is taking a long time to start.`);
        }
      }, STARTUP_DIALOG_HINT_MS),
      setTimeout(() => {
        if (gen !== this.generation || this.state.phase !== "starting") return;
        if (this.dialogs.length) return; // the hint already explains it; keep waiting
        const msg = `${this.agent} did not answer within 45 s of starting.`;
        this.set({ error: msg });
        this.notice("error", msg);
      }, STARTUP_TIMEOUT_MS),
    ];
    let info: Awaited<ReturnType<ProviderAdapter["start"]>>;
    try {
      info = await this.adapter.start(sessionFile, this.hostFor(gen), { note: () => this.startNote() });
    } catch (e) {
      if (gen !== this.generation) return;
      if (e instanceof AgentError && e.sessionBusy && sessionFile) {
        // The agent's own guard refused a second writer (Codex "active writer").
        // Taking over a TUI that just quit (Continue as chat): its agent may hold
        // the session a while longer (Codex's daemon: up to a minute), so try again.
        if (this.opts.afterPid && sessionFile === this.opts.session && Date.now() - this.bootedAt < 90_000) {
          await this.stopAgent();
          this.opts.log(`session busy after the TUI quit: trying again in 5 s`);
          setTimeout(() => { if (gen === this.generation) this.start(sessionFile); }, 5000).unref();
          return;
        }
        await this.stopAgent();
        this.enterConflict(sessionFile, this.lockHolder(sessionFile) ?? { chat: null, terminal: null, pid: null }, errText(e));
        return;
      }
      if (this.adapter.alive) this.fatal(`${this.agent} failed to start: ${errText(e)}`);
      return;
    }
    if (gen !== this.generation) return;
    await this.warm; // history and live items are rendered from here on
    if (gen !== this.generation) return;
    for (const it of this.timeline.items) if (this.render.renderedCold(it)) this.timeline.touch(it.id); // re-sent highlighted
    for (const t of this.startupTimers) clearTimeout(t);
    if (this.stalledPrefixes().some((p) => this.state.error?.startsWith(p))) this.set({ error: null });
    // A startup dialog with a timeout: the agent resolved it itself, which is how it got past startup.
    for (const d of this.dialogs.filter((d) => d.timeoutAt !== undefined)) this.removeDialog(d.id, "timeout");
    this.refreshCommands();
    this.refreshStats();
    // Stay "starting" until the history is in, so a send can't race the timeline swap.
    if (sessionFile !== null || info.hasHistory) {
      try {
        const events = await this.adapter.history();
        if (gen !== this.generation) return;
        this.loadHistory(events);
      } catch (e) {
        if (gen !== this.generation) return;
        // What a client kept from before is no longer this timeline: it takes this one.
        this.replaceTimeline(this.timeline, { historyPending: false });
        this.notice("warning", `Could not load the session history: ${errText(e)}`);
      }
    } else if (this.state.historyPending) this.set({ historyPending: false });
    if (info.streaming && !this.runActive) {
      this.runActive = true;
      this.adapter.watchRun?.();
    }
    if (this.state.phase === "starting") this.set({ phase: this.runActive || info.streaming ? "working" : "idle" });
    this.readyResolve?.();
  }

  /** History's user messages with their skills split off, as live ones are. */
  private historyWithSkills(events: NormalizedEvent[]): NormalizedEvent[] {
    return events.map((ev) => (ev.type === "user_message" ? { ...ev, ...this.withSkills(ev.text, ev.skills) } : ev));
  }

  private loadHistory(events: NormalizedEvent[]): void {
    const t = this.newTimeline();
    t.load(this.historyWithSkills(events));
    this.render.fromHistory(t.items);
    // Keep what arrived during startup (extension notices) after the history.
    const keep = this.timeline.items.filter((i) => i.kind === "notice");
    for (const it of keep) {
      t.items.push(it);
      t.byId.set(it.id, it);
    }
    this.replaceTimeline(t, { historyPending: false });
  }

  private setLock(file: string | null): void {
    if (file === this.lockedFile) return;
    if (this.lockedFile) releaseLock(this.lockedFile);
    this.lockedFile = file;
    if (file) {
      const stamp = processStamp(process.pid);
      const other = takeLock(file, { pid: process.pid, chat: this.opts.chat, terminal: this.opts.terminal, startedAt: Date.now(), stamp: stamp === "gone" ? null : stamp });
      if (other) this.notice("warning", `This session is also open in another chat (pid ${other.pid}${other.terminal ? `, terminal ${other.terminal}` : ""}). Two writers can corrupt it.`);
    }
    this.opts.onSessionFile?.(file);
  }

  releaseLock(): void {
    if (this.lockedFile) releaseLock(this.lockedFile);
    this.lockedFile = null;
  }

  private fatal(msg: string): void {
    this.set({ phase: "error", error: msg, historyPending: false });
    this.notice("error", msg);
  }

  private onExit(ev: EventOf<"exited">): void {
    for (const t of this.startupTimers) clearTimeout(t);
    this.clearDialogs(false, "restart");
    const wasStarting = this.state.phase === "starting";
    this.runActive = false;
    this.expectRun = 0;
    this.timeline.autonomous = false;
    this.timeline.closeOpen("exited", this.agent);
    this.releaseLock();
    this.readyResolve?.();
    if (this.stopping) {
      this.schedule();
      return;
    }
    const why = ev.spawnError
      ? `Could not start ${this.agent} (${ev.command ?? this.adapter.id}): ${ev.spawnError}`
      : `${this.agent} ${wasStarting ? "failed to start" : "exited"} (${ev.signal ? `signal ${ev.signal}` : `code ${ev.code}`})`;
    const tail = stripAnsi(ev.stderrTail).trim().split("\n").filter(Boolean).slice(-3).join("\n");
    const msg = tail ? `${why}: ${tail}` : why;
    this.opts.log(msg);
    this.set({ phase: wasStarting || ev.spawnError ? "error" : "exited", error: msg, historyPending: false });
    this.dropQueue();
    this.onTerminalState("error", why);
    this.notice("error", `${msg}\nSend a message or use /reload to restart ${this.agent} on this session.`);
  }

  async stopAgent(): Promise<void> {
    if (!this.adapter.alive) return;
    this.stopping = true;
    this.generation++;
    await this.adapter.dispose();
    this.runActive = false;
    this.expectRun = 0;
    this.clearDialogs(false, "restart");
    this.timeline.closeOpen("aborted", this.agent);
    this.releaseLock();
    this.dropQueue();
  }

  /** Synchronous last resort (process exit handlers). */
  killAgent(): void {
    this.adapter.kill();
  }

  /** Waits until the agent answered (or exited). */
  whenReady(timeoutMs = 60_000): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([
      this.ready,
      new Promise<void>((r) => {
        timer = setTimeout(r, timeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  // ---------------------------------------------------------------- events

  private onEvent(ev: NormalizedEvent): void {
    switch (ev.type) {
      case "heartbeat":
        this.activity++;
        return;
      case "run_started":
        this.onRunStart();
        return;
      case "run_settled":
        this.settle(ev.aborted);
        return;
      case "run_cause":
        this.setCause(ev.text);
        return;
      case "turn_end":
        this.refreshStats();
        return;
      case "queue_changed":
        this.agentQueue = ev;
        this.publishQueue();
        return;
      case "user_message":
        if (ev.source || ev.parent) {
          this.timeline.apply({ ...ev, ...this.withSkills(ev.text, ev.skills), source: ev.source ?? "extension" });
          this.schedule();
        } else this.onUserEcho(ev);
        return;
      case "compaction":
        this.onCompaction(ev);
        return;
      case "retry":
        this.onRetry(ev);
        return;
      case "notice": {
        if (ev.once === "run") {
          const key = `${ev.source}:${ev.level}`;
          if (this.onceRun.get(key) === this.runSeq) return;
          this.onceRun.set(key, this.runSeq);
        }
        this.notice(ev.level, ev.text, ev.source);
        return;
      }
      case "ask":
        this.onAsk(ev.ask);
        return;
      case "ask_closed":
        this.askClosed(ev.id);
        return;
      case "status":
        if (ev.text !== null) this.statusMap.set(ev.key, toSpans(ev.text.replace(/\n/g, " ")));
        else this.statusMap.delete(ev.key);
        this.set({ statuses: [...this.statusMap].map(([k, spans]) => ({ key: k, spans })) });
        return;
      case "limits":
        // The account's, not the session's: kept across a session change, like the statuses.
        this.set({ limits: ev.limits.length ? ev.limits : null });
        return;
      case "tasks":
        this.set({ tasks: ev.tasks });
        return;
      case "rate_limit":
        this.turnRateLimited = true;
        this.set({
          rateLimit: {
            provider: ev.provider,
            ...(ev.window !== undefined ? { window: ev.window } : {}),
            ...(ev.resetAt !== undefined ? { resetAt: ev.resetAt } : {}),
            message: ev.message,
          },
        });
        return;
      case "widget":
        if (ev.lines) this.widgetMap.set(ev.key, { placement: ev.placement, lines: toSpanLines(ev.lines.slice(0, 200)) });
        else this.widgetMap.delete(ev.key);
        this.set({ widgets: [...this.widgetMap].map(([k, w]) => ({ key: k, ...w })) });
        return;
      case "title":
        this.set({ title: ev.text ? stripAnsi(ev.text) : null });
        return;
      case "editor_text":
        this.set({ editorText: ev.text });
        return;
      case "session": {
        const patch: Partial<ChatState> = {};
        if (ev.id !== undefined) this.sessionId = ev.id;
        if (ev.name !== undefined) patch.sessionName = ev.name;
        if (ev.file !== undefined) patch.sessionFile = ev.file;
        this.set(patch);
        this.refreshPins(); // which questions are this session's
        if (ev.file !== undefined) this.setLock(ev.file);
        return;
      }
      case "model":
        this.set({ model: ev.model });
        return;
      case "thinking":
        this.set({ thinking: ev.level });
        return;
      case "permission_mode":
        this.set({ permissionMode: ev.mode });
        return;
      case "capabilities":
        this.set({ capabilities: { ...structuredClone(this.adapter.capabilities), ...this.state.capabilities, ...ev.capabilities } });
        this.set({ commands: this.menu() });
        return;
      case "version":
        this.set({ agentVersion: ev.version });
        this.opts.onVersion?.(ev.version);
        return;
      case "commands_changed":
        this.refreshCommands();
        return;
      case "exited":
        this.onExit(ev);
        return;
    }
    if (this.unproven.length && HEARD.has(ev.type)) for (const p of this.unproven.splice(0)) this.arrived(p);
    if (this.timeline.apply(ev)) {
      if (ev.type === "assistant_end" && ev.stopReason === "error") this.lastRunError = ev.error ?? "error";
      this.schedule();
    }
  }

  /** The lanes: the agent's queue, then the follow-ups the host holds, with each one's id, sender and whether it can be taken back. */
  private publishQueue(): void {
    const ev = this.agentQueue;
    // A queued text in an `hc send` envelope (one the agent queued itself) shows without it, its sender in `…From`.
    // Nor with the poster tail the host added.
    const steeringEnv = ev.steering.map((x) => parseHcEnvelope(this.untail(x)));
    const followUpEnv = [...ev.followUp, ...this.held.map((h) => h.text)].map((x) => parseHcEnvelope(this.untail(x)));
    const steering = steeringEnv.map((e) => e.text);
    const followUp = followUpEnv.map((e) => e.text);
    if (!steering.length && !followUp.length) {
      this.set({ queue: { steering: [], followUp: [] } });
      return;
    }
    const steeringIds = steering.map((_, i) => ev.steeringIds?.[i] ?? null);
    const followUpIds = [...ev.followUp.map((_, i) => ev.followUpIds?.[i] ?? null), ...this.held.map((h) => h.id)];
    const fromOf = (id: string | null): string | null => (id && (this.unconfirmed.get(id)?.from ?? this.held.find((h) => h.id === id)?.from)) || null;
    const q: Queue = {
      steering, followUp, steeringIds, followUpIds,
      steeringRemovable: steeringIds.map((id) => this.removable(id)), followUpRemovable: followUpIds.map((id) => this.removable(id)),
    };
    const steeringFrom = steeringIds.map((id, i) => fromOf(id) ?? steeringEnv[i]!.from ?? null);
    const followUpFrom = followUpIds.map((id, i) => fromOf(id) ?? followUpEnv[i]!.from ?? null);
    if ([...steeringFrom, ...followUpFrom].some(Boolean)) Object.assign(q, { steeringFrom, followUpFrom });
    this.set({ queue: q });
  }

  /** The host can take this queued message back now: one it holds, or the agent's where the agent allows it. */
  private removable(id: string | null): boolean {
    if (!id) return false;
    if (this.held.some((h) => h.id === id)) return true;
    return this.unconfirmed.has(id) && this.adapter.alive && (this.adapter.canRemoveQueued?.(id) ?? false);
  }

  /** The agent's queue is gone (it exited, or another writer has the session); held follow-ups go back to the composer. */
  private dropQueue(): void {
    this.agentQueue = NO_QUEUE;
    if (this.pendingSendNow) {
      this.held.unshift(this.pendingSendNow);
      this.pendingSendNow = null;
    }
    this.loseUnheard();
    this.returnHeld();
    this.publishQueue();
  }

  /** The held follow-ups go back to the composer, unsent: the run was stopped or failed, or the agent went away. */
  private returnHeld(): void {
    if (!this.held.length) return;
    const held = this.held;
    this.held = [];
    this.returnToComposer(this.unsent(held));
    this.publishQueue();
  }

  /** Unsent text goes back to the person's composer (`editorText`), after any not yet acknowledged. */
  private returnToComposer(texts: string[]): void {
    // A queued message that carried the poster tail never reached the agent: send it again next time.
    if (!texts.length) return;
    if (this.pins && texts.some((t) => t !== this.untail(t))) this.pinsSent = null;
    texts = texts.map((t) => this.untail(t));
    this.set({ editorText: [this.state.editorText, ...texts].filter(Boolean).join("\n\n") });
  }

  /** Idle with follow-ups held: send the next one as a prompt. One per run; the next waits for this one's run to settle. */
  private drainHeld(): void {
    if (this.busy || this.heldSending || !this.held.length || !this.adapter.alive) return;
    // Until `send` answers (it may wait for images before the phase says working), no second one goes.
    this.heldSending = true;
    const h = this.held.shift()!;
    this.publishQueue();
    let returned = false;
    const giveBack = () => {
      if (returned) return;
      returned = true;
      this.returnToComposer(this.unsent([h]));
    };
    this.send({ text: h.text, images: h.images, mode: "auto", source: "queued", from: h.from, questions: h.questions, typed: h.typed }, { onRejected: giveBack })
      .catch((e) => {
        if (!returned) this.notice("error", `Could not send the follow-up: ${errText(e)}`);
        giveBack();
      })
      .finally(() => {
        this.heldSending = false;
        this.drainHeld(); // its run may have settled already
      });
  }

  private onCompaction(ev: EventOf<"compaction">): void {
    if (ev.phase !== "start") this.pinsSent = null;
    if (ev.phase === "start") {
      this.compactionNotice = this.timeline.addNotice("info", "compaction", ev.reason === "overflow" ? "Context overflow: compacting the conversation…" : "Compacting the conversation…").id;
      this.set({ phase: "compacting" });
      this.schedule();
      return;
    }
    const text = ev.outcome === "done"
      ? ev.tokensBefore === undefined
        ? "Compacted the conversation."
        : `Compacted the conversation: ${Math.round(ev.tokensBefore / 1000)}k → ${Math.round((ev.tokensAfter ?? 0) / 1000)}k tokens.`
      : ev.outcome === "aborted"
        ? "Compaction cancelled."
        : `Compaction failed: ${ev.error ?? "unknown error"}`;
    const level = ev.outcome === "failed" ? "error" : "info";
    if (this.compactionNotice) this.timeline.updateNotice(this.compactionNotice, { text, level });
    else this.timeline.addNotice(level, "compaction", text);
    this.compactionNotice = null;
    this.set({ phase: this.runActive ? "working" : "idle" });
    this.refreshStats();
    if (!this.runActive && this.held.length) this.drainHeld();
    else if (!this.runActive) this.terminalState("idle");
  }

  private onRetry(ev: EventOf<"retry">): void {
    if (ev.phase === "start") {
      const text = `Retrying (attempt ${ev.attempt}/${ev.maxAttempts ?? "?"}) in ${Math.round(ev.delayMs / 100) / 10} s: ${ev.error}`;
      if (this.retryNotice) this.timeline.updateNotice(this.retryNotice, { text, level: "warning" });
      else this.retryNotice = this.timeline.addNotice("warning", "retry", text).id;
      this.schedule();
      return;
    }
    // An agent may report the failed attempt as an errored message before retrying; a successful retry supersedes it.
    if (ev.success) {
      this.lastRunError = null;
      this.turnRateLimited = false;
    }
    const text = ev.success ? `Retry succeeded (attempt ${ev.attempt ?? "?"}).` : `Retry failed: ${ev.error ?? "error"}`;
    if (this.retryNotice) this.timeline.updateNotice(this.retryNotice, { text, level: ev.success ? "info" : "error" });
    else this.timeline.addNotice(ev.success ? "info" : "error", "retry", text);
    this.retryNotice = null;
    this.schedule();
  }

  private onRunStart(): void {
    if (this.runActive) return; // a nested low-level run (retry, follow-up) in the same session-level run
    this.runActive = true;
    this.runAborted = false;
    this.turnRateLimited = false;
    this.runSeq++;
    this.lastRunError = null;
    this.clearCommandHint();
    if (this.expectRun > 0) {
      this.expectRun--;
      this.timeline.autonomous = false;
      this.autonomousNotice = null;
    } else {
      this.timeline.autonomous = true;
      this.autonomousCause = null;
      this.autonomousNotice = this.timeline.addNotice("info", "host", `${this.agent} started a run on its own.`).id;
    }
    this.set({ phase: "working" });
    this.terminalState("working");
  }

  private setCause(text: string): void {
    if (!this.autonomousNotice || this.autonomousCause) return;
    this.autonomousCause = text;
    this.timeline.updateNotice(this.autonomousNotice, { text });
  }

  /** A user message's skills: the adapter's, else the ones its text starts with (by the chat's skill commands). */
  private withSkills(text: string, skills?: SkillRef[]): { text: string; skills?: SkillRef[] } {
    if (skills?.length) return { text, skills };
    const lead = this.skillLead(text);
    return lead ? { text: lead.rest, skills: lead.skills } : { text };
  }

  /** The skills `text` starts with, by the chat's skill commands. */
  private skillLead(text: string): SkillLead | null {
    return splitSkills(text, this.state.commands.filter((c) => c.source === "skill").map((c) => c.name));
  }

  /** The echo of a message: confirms (and enriches) the item `send` showed, adds a queued one's, or adds one from elsewhere. */
  private onUserEcho(ev: EventOf<"user_message">): void {
    const p = ev.clientId ? this.unconfirmed.get(ev.clientId) : undefined;
    if (p) {
      this.unconfirmed.delete(ev.clientId!);
      if (ev.unproven) this.unproven.push(p);
      else this.arrived(p);
    }
    const shown = p?.item ? this.timeline.get(p.item) : undefined;
    const { text, skills } = this.withSkills(ev.text, ev.skills);
    if (shown?.kind === "user") this.timeline.confirmUser(shown, text, ev.imageBlocks ?? [], ev.ts, skills);
    // Not one the chat sent: the agent's own route when the adapter names its sender (an extension, a
    // background task), else from outside (typed in the agent's TUI, a send the chat no longer tracks).
    else this.timeline.addUser(text, ev.images, p ? p.source : ev.from ? "extension" : "external", p?.from ?? ev.from, ev.ts ?? Date.now(), ev.imageBlocks ?? [], skills);
    if (p?.from) this.setCause(`Started by a message from ${p.from}.`);
    else if (!p && this.adapter.unsentMessageCause) this.setCause(this.adapter.unsentMessageCause);
    this.schedule();
  }

  private settle(aborted: boolean): void {
    const wasRun = this.runActive || this.state.phase === "working";
    // A dialog opened inside this run can't outlive it (an aborted hook); cancel it.
    for (const [id, run] of [...this.dialogRun]) {
      if (run === this.runSeq) {
        this.adapter.answer(this.askIds.get(id) ?? id, { cancelled: true });
        this.removeDialog(id, "turn");
      }
    }
    this.runActive = false;
    this.expectRun = 0;
    this.timeline.autonomous = false;
    this.autonomousNotice = null;
    const stopped = aborted || this.runAborted;
    this.timeline.closeOpen(stopped ? "aborted" : "settled", this.agent);
    for (const p of this.unproven.splice(0)) if (stopped || this.lastRunError) this.missed(p); else this.arrived(p);
    // A message of this run the agent never took, and doesn't hold any more.
    const waits = [...(this.agentQueue.steeringIds ?? []), ...(this.agentQueue.followUpIds ?? [])];
    for (const [id, p] of this.unconfirmed) if (p.questions && p.run <= this.runSeq && !waits.includes(id)) this.missed(p);
    if (this.state.phase === "working" || this.state.phase === "starting") this.set({ phase: "idle" });
    if (wasRun && !stopped && !this.lastRunError && !this.turnRateLimited && this.state.rateLimit !== null) {
      this.set({ rateLimit: null });
    }
    this.clearCommandHint();
    this.refreshStats();
    this.git.refresh(); // a repo the run made, or a switch the watcher missed
    this.schedule();
    if (this.pendingSendNow && this.adapter.alive) {
      const urgent = this.pendingSendNow;
      this.pendingSendNow = null;
      this.held.unshift(urgent);
      this.publishQueue();
      return this.drainHeld();
    }
    // Stopped (from elsewhere: our own abort took them already) or failed: the follow-ups wait in the composer.
    if (stopped || this.lastRunError) this.returnHeld();
    // The next follow-up continues the work: no "done" in between.
    if (this.held.length && this.adapter.alive) return this.drainHeld();
    if (wasRun) this.terminalState(stopped ? "idle" : this.lastRunError ? "error" : "done", this.lastRunError ?? undefined);
  }

  // ---------------------------------------------------------------- dialogs (asks)

  private onAsk(ask: Ask): void {
    let id = ask.id;
    const title = stripAnsi(ask.title) || `${this.agent} asks`;
    let d: Dialog;
    switch (ask.kind) {
      case "permission": {
        let tool: PermissionDialog["tool"];
        if (ask.tool) {
          const p = presentTool(this.adapter.tools, ask.tool.name, ask.tool.args, this.opts.cwd);
          // An edit to approve shows its change, highlighted like an edit card's.
          const detail = p.detail.type === "edit" && p.detail.diff ? { ...p.detail, ...diffLinesOf(p.detail.diff, p.detail.path) } : p.detail;
          tool = { name: ask.tool.name, title: p.title, detail, ...(ask.tool.args !== undefined ? { args: prettyArgs(ask.tool.args) } : {}) };
        }
        d = {
          id, method: "permission", title, ...(ask.message !== undefined ? { message: stripAnsi(ask.message) } : {}),
          ...(tool ? { tool } : {}), choices: ask.choices.map((c) => ({ ...c, label: stripAnsi(c.label) })),
        };
        break;
      }
      case "questions":
        d = { id, method: "questions", title, questions: ask.questions };
        break;
      default: {
        const x: ExtensionDialog = { id, method: ask.kind, title };
        if (typeof ask.message === "string") x.message = stripAnsi(ask.message);
        if (Array.isArray(ask.options)) x.options = ask.options.map((o) => stripAnsi(o));
        if (typeof ask.placeholder === "string") x.placeholder = ask.placeholder;
        if (typeof ask.prefill === "string") x.prefill = ask.prefill;
        d = x;
      }
    }
    if (d.method !== "permission" && this.pins && this.state.phase !== "starting") {
      const { id: _, method: kind, ...body } = d;
      const secret = kind === "input" || kind === "editor" || (ask.kind === "questions" && ask.private === true);
      try {
        id = d.id = this.pins.ask({ kind, ...body }, { asked: "wait", session: this.sessionKey(), private: secret, timeoutAt: ask.timeoutAt, ...this.near() });
        this.askIds.set(id, ask.id);
      } catch (e) {
        this.opts.log(`a question is only in the chat, the pin could not save it: ${errText(e)}`); // the agent waits: it is always shown
      }
    }
    if (ask.timeoutAt !== undefined) {
      d.timeoutAt = ask.timeoutAt;
      // The agent resolves it itself at the timeout; drop it then.
      this.dialogTimers.set(id, setTimeout(() => this.removeDialog(id, "timeout"), Math.max(0, ask.timeoutAt - Date.now())));
    }
    this.dialogs.push(d);
    if (this.runActive) this.dialogRun.set(id, this.runSeq);
    this.clearCommandHint();
    this.syncDialogs();
  }

  private syncDialogs(): void {
    this.refreshPins();
    // One closed in the chat only is still the agent's to wait for.
    this.set({ dialog: this.dialogs.find((d) => !this.pins?.question(d.id)?.closed) ?? null, dialogsPending: this.dialogs.length });
    const d = this.dialogs[0];
    if (d) this.terminalState("blocked", d.title);
    else this.terminalState(this.runActive || this.state.phase === "working" || this.state.phase === "compacting" ? "working" : "idle");
  }

  /** The agent took an ask back; `askId`: its own id for it. */
  private askClosed(askId: string): void {
    this.removeDialog([...this.askIds].find(([, a]) => a === askId)?.[0] ?? askId, "agent");
  }

  /** `why`: the agent stopped waiting. A question it asked stays in the pin and says so. */
  private removeDialog(id: string, why?: Ended): boolean {
    const i = this.dialogs.findIndex((d) => d.id === id);
    const t = this.dialogTimers.get(id);
    if (t) clearTimeout(t);
    this.dialogTimers.delete(id);
    this.dialogRun.delete(id);
    if (why && this.askIds.has(id)) this.pins?.ended(id, why);
    this.askIds.delete(id);
    if (i < 0) return false;
    this.dialogs.splice(i, 1);
    this.syncDialogs();
    return true;
  }

  private clearDialogs(answer: boolean, why: Ended): void {
    for (const d of [...this.dialogs]) {
      if (answer) this.adapter.answer(this.askIds.get(d.id) ?? d.id, { cancelled: true });
      this.removeDialog(d.id, why);
    }
  }

  /** The terminal title: session name, else the extension title, else the first prompt, else the agent's name. */
  chatTitle(): string {
    const pick = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
    const name = pick(this.state.sessionName) || pick(this.state.title);
    if (name) return name;
    const first = this.timeline.items.find((i) => i.kind === "user");
    const text = first && first.kind === "user" ? pick(first.text) || pick(typedText("", first.skills)) : "";
    if (text) return text.length > 60 ? text.slice(0, 59) + "…" : text;
    return this.agent;
  }

  // ---------------------------------------------------------------- terminal status hook

  onTerminalState: (state: "working" | "blocked" | "done" | "error" | "idle", msg?: string) => void = () => {};
  private terminalState(state: "working" | "blocked" | "done" | "error" | "idle", msg?: string): void {
    if (this.dialogs.length && state !== "blocked") {
      this.onTerminalState("blocked", this.dialogs[0]!.title);
      return;
    }
    // A turn's end: its last items reach the terminal first, so `hc wait` then `hc read` has the answer.
    if (state !== "working") this.flush();
    this.onTerminalState(state, msg ?? (state === "working" || state === "done" ? this.state.sessionName ?? undefined : undefined));
  }

  // ---------------------------------------------------------------- stats & commands

  private refreshStats(): void {
    if (!this.adapter.alive) return;
    if (this.statsBusy) {
      this.statsAgain = true;
      return;
    }
    this.statsBusy = true;
    const gen = this.generation;
    this.adapter
      .usage()
      .then((u) => {
        if (gen !== this.generation) return;
        this.set({
          usage: {
            contextTokens: u.contextTokens,
            contextWindow: u.contextWindow ?? this.state.model?.contextWindow ?? null,
            percent: u.percent,
            cost: u.cost,
          },
        });
      })
      .catch(() => {})
      .finally(() => {
        if (gen !== this.generation) return;
        this.statsBusy = false;
        if (this.statsAgain) {
          this.statsAgain = false;
          this.refreshStats();
        }
      });
  }

  private refreshCommands(): void {
    if (!this.adapter.alive) return;
    const gen = this.generation;
    this.adapter
      .commands()
      .then((list) => {
        if (gen !== this.generation) return;
        this.agentCommands = list;
        this.set({ commands: this.menu() });
      })
      .catch(() => {});
  }

  private clearCommandHint(): void {
    if (this.commandHint) clearTimeout(this.commandHint);
    this.commandHint = null;
  }

  // ---------------------------------------------------------------- ops

  private requireAgent(): ProviderAdapter {
    if (!this.adapter.alive) {
      if (this.state.phase === "handoff") {
        const t = this.state.handoff?.terminal;
        throw new Error(`${this.agent} is open in the terminal UI${t ? ` (terminal ${t})` : ""}. Quit it there, or use resume (Return to chat) to come back.`);
      }
      if (this.state.phase === "conflict" && this.state.conflict) throw new Error(`${this.conflictText(this.state.conflict)} ${this.conflictWayOut(this.state.conflict)}`);
      throw new Error(`${this.agent} is not running. Use /reload to restart it.`);
    }
    return this.adapter;
  }

  private get busy(): boolean {
    return this.runActive || this.state.phase === "working" || this.state.phase === "compacting";
  }

  /**
   * `onRejected`: the agent refused the message after it was sent, or exited before it replied (the
   * timeline item is gone again). `unheard`: `send` has answered without an error (`pending`), so its
   * caller won't learn of it: the caller gives the text back if it is anyone's to keep.
   */
  async send(args: SendArgs, opts: { onRejected?: (unheard: boolean) => void } = {}): Promise<{ disposition: string }> {
    try {
      return await this.sendNow(args, opts);
    } catch (e) {
      this.loseAnswers(args.questions);
      throw e;
    }
  }

  private async sendNow(args: SendArgs, opts: { onRejected?: (unheard: boolean) => void }): Promise<{ disposition: string }> {
    const text = String(args.text ?? "");
    const imagePaths = Array.isArray(args.images) ? args.images.map(String) : [];
    if (!text.trim() && !imagePaths.length) throw new Error("Nothing to send");
    const builtin = imagePaths.length ? null : parseBuiltin(text, this.state.commands.filter((c) => c.source === "builtin"));
    // `/btw <question>` runs immediately as an out-of-band side question even mid-run without entering the queue.
    if (builtin?.name === "btw") {
      await this.runBuiltin("btw", builtin.rest);
      return { disposition: "handled" };
    }
    // A follow-up while working: the host holds it (a command too: it runs after the run) and sends it when the run settles.
    // An agent that takes no steers (capabilities.steer false) gets every message sent mid-run that way.
    const holds = args.mode === "followUp" || !this.state.capabilities.steer;
    if (holds && this.busy && this.adapter.alive) {
      this.held.push({ id: randomUUID(), text, images: imagePaths, ...(args.from ? { from: args.from } : {}), ...(args.questions ? { questions: args.questions, typed: args.typed } : {}) });
      this.publishQueue();
      return { disposition: "queued" };
    }
    if (builtin) {
      await this.runBuiltin(builtin.name, builtin.rest);
      // No run, so no settle sends the next follow-up (a compaction's end does).
      if (builtin.name !== "compact") this.drainHeld();
      return { disposition: "handled" };
    }
    if (this.switching) throw new Error("A provider switch is in progress.");
    if (this.state.phase === "exited" || (this.state.phase === "error" && !this.adapter.alive)) {
      this.start(this.state.sessionFile);
      await this.whenReady(30_000);
    }
    if (this.state.phase === "starting") await this.whenReady(30_000);
    const agent = this.requireAgent();
    let message = text;
    let images: ImageBlock[] = imagePaths.length ? (await loadImages(imagePaths)).map((i) => ({ data: i.data, mimeType: i.mimeType })) : [];
    if (images.length && !this.state.capabilities.images) {
      message += (message ? "\n\n" : "") + imagePaths.map((p) => `[Image available at: ${p}]`).join("\n");
      images = [];
    }
    // From here to the agent nothing waits, so the conversation can't change under it.
    if (args.questions?.some((q) => !this.asksHere(q))) throw new Error("Not sent: the question was asked in another conversation.");
    const mode = args.mode === "steer" || args.mode === "followUp" ? args.mode : "auto";
    const working = this.busy;
    const source: UserSource = working ? "queued" : args.source ?? "composer";
    // The message is on the timeline at once (the agent may echo it seconds later, when its turn starts); the echo confirms it.
    const id = randomUUID();
    const sent: Sent = {
      source, text, images: imagePaths, run: this.runActive ? this.runSeq : this.runSeq + 1,
      ...(args.from ? { from: args.from } : {}), ...(args.questions ? { questions: args.questions, typed: args.typed } : {}),
    };
    // One split: the pills shown and the skills the agent gets.
    const lead = this.skillLead(message);
    if (!working) {
      sent.item = this.timeline.addUser(lead ? lead.rest : message, images.length, source, args.from, Date.now(), images, lead?.skills).id;
      this.urgent();
    }
    this.unconfirmed.set(id, sent);
    if (this.unconfirmed.size > MAX_UNCONFIRMED) {
      const [old, p] = this.unconfirmed.entries().next().value!;
      this.missed(p);
      this.unconfirmed.delete(old);
    }
    const counted = !working;
    if (counted) {
      this.expectRun++;
      this.set({ phase: "working" });
      this.terminalState("working");
    }
    const isCommand = /^\/\S/.test(message);
    if (isCommand) {
      this.clearCommandHint();
      const rev = this.activity;
      this.commandHint = setTimeout(() => {
        if (rev === this.activity && !this.dialogs.length) {
          this.notice("warning", `${message.split(/\s/)[0]} hasn't answered. It may need ${this.agent}'s terminal UI: use /tui to open the session there, or press Esc to stop.`);
        }
      }, COMMAND_HINT_MS);
    }
    // The poster and pins ride after the message when they changed since the agent last had them (never for a slash command).
    const tail = isCommand ? null : this.pinTail();
    if (tail) Object.assign(sent, { tail: true, news: tail.news });
    const withTail = (t: string) => (tail ? `${t}${t ? "\n\n" : ""}${tail.text(t)}` : t);
    const undo = () => {
      this.missed(sent);
      this.unconfirmed.delete(id);
      if (sent.item && this.timeline.remove(sent.item)) this.schedule();
      if (counted && this.expectRun > 0 && !this.runActive) {
        this.expectRun--;
        if (this.expectRun === 0 && this.state.phase === "working") {
          this.set({ phase: "idle" });
          this.terminalState("idle");
        }
      }
    };
    const reply = agent.prompt({ id, text: withTail(message), ...(lead ? { lead: { ...lead, rest: withTail(lead.rest) } } : {}), images, mode, busy: working }).then((d) => {
      if (isCommand) this.clearCommandHint();
      if (d.disposition === "aborted") {
        undo();
        if (opts.onRejected) opts.onRejected(true);
        else if (source === "composer") this.returnToComposer(this.unsent([sent]));
        return { disposition: "aborted" };
      }
      if (d.disposition === "handled") {
        undo();
        // An extension command answered without a run: no settle will send the next follow-up.
        this.drainHeld();
      }
      return { disposition: String(d.disposition) };
    });
    const exited = (e: unknown) => e instanceof AgentError && e.agentExited;
    // `send` answers `pending` if the agent hasn't replied in SEND_REPLY_WAIT_MS.
    let answeredPending = false;
    let pendingTimer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Promise<{ disposition: string }>((r) => {
      pendingTimer = setTimeout(() => {
        answeredPending = true;
        r({ disposition: "pending" });
      }, SEND_REPLY_WAIT_MS);
    });
    reply.catch((e) => {
      if (isCommand) this.clearCommandHint();
      undo();
      opts.onRejected?.(answeredPending || exited(e));
      if (!exited(e)) {
        this.toast("error", errText(e));
        this.notice("error", `${this.agent} rejected the message: ${errText(e)}`);
      }
    });
    // The agent exiting before it replies is reported by the exit notice, not as a failed send.
    const settled = reply
      .catch((e) => {
        if (exited(e)) return { disposition: "pending" };
        throw e;
      })
      .finally(() => clearTimeout(pendingTimer));
    return Promise.race([settled, pending]);
  }

  private async runBuiltin(name: string, rest: string): Promise<void> {
    switch (name) {
      case "compact":
        return this.compact(rest || undefined);
      case "new":
      case "clear":
        return this.newSession();
      case "name":
        if (!rest) throw new Error("Usage: /name <name>");
        return this.setName(rest);
      case "reload":
        return this.resume();
      case "model": {
        const m = /^([^/\s]+)\/(\S+)$/.exec(rest);
        if (m) return this.setModel(m[1]!, m[2]!);
        break;
      }
      case "thinking":
        if (rest) return this.setThinking(rest);
        break;
      case "btw":
        if (!rest) throw new Error("Usage: /btw <question>");
        this.startBtw(rest);
        return;
      case "remote-control":
      case "rc":
        return this.remoteControl(rest);
    }
    this.toast("info", `/${name} is available in the chat window.`);
  }

  /** /rc [on|off]: Remote Control inside the chat, with the link as a notice. */
  private async remoteControl(arg: string): Promise<void> {
    const a = this.adapter;
    if (!a.remoteControl) return this.toast("info", `${this.agent} has no Remote Control in the chat.`);
    const word = arg.trim().toLowerCase();
    const on = word === "on" || word === "start" ? true : word === "off" || word === "stop" ? false : undefined;
    try {
      const r = await a.remoteControl(on);
      this.notice("info", r.active
        ? `Remote Control is on. Open this session from the web or phone:\n${r.url ?? "(no link yet)"}\nRun /rc again to stop it.`
        : "Remote Control is off.");
    } catch (e) {
      this.notice("warning", `Remote Control: ${errText(e)}`);
    }
  }

  private startBtw(question: string): void {
    const card = this.timeline.addCustom("btw", formatBtwCard(question, null));
    this.urgent();
    const provider = this.adapter.id;
    const swarm = provider === "agy" && this.sessionId
      ? readAgySwarmState(this.opts.agyBrainDir ?? join(homedir(), ".gemini", "antigravity-cli", "brain"), this.sessionId)
      : null;
    const prompt = buildBtwPrompt({
      question,
      provider,
      phase: this.state.phase,
      cwd: this.opts.cwd,
      sessionName: this.state.sessionName,
      model: this.state.model,
      plan: this.timeline.plan,
      items: this.timeline.items,
      swarm,
    });
    const command = process.env[`HERDR_CHAT_${provider.toUpperCase()}`] ?? PROVIDERS[provider]?.command ?? provider;
    (this.opts.btwRunner ?? runBtwQuery)({
      provider,
      command,
      cwd: this.opts.cwd,
      modelId: this.state.model?.id ?? null,
      prompt,
    }).then(
      (answer) => {
        this.timeline.updateCustom(card.id, formatBtwCard(question, answer));
        this.schedule();
      },
      (err) => {
        this.timeline.updateCustom(card.id, formatBtwCard(question, null, errText(err)));
        this.schedule();
      },
    );
  }

  async abort(): Promise<{ restored: string[] }> {
    this.abortSeq++;
    if (!this.adapter.alive) return { restored: [] };
    // The held follow-ups first: none of them may start a run when this one settles.
    const held = this.unsent([...(this.pendingSendNow ? [this.pendingSendNow] : []), ...this.held]);
    this.pendingSendNow = null;
    this.held = [];
    const queued = [...(await this.adapter.clearQueue()), ...held];
    // They go back to the composer without the poster tail; one that carried it never reached the agent.
    const restored = queued.map((t) => this.untail(t));
    if (restored.some((t, i) => t !== queued[i])) this.pinsSent = null;
    // An answer stays with its question in the pin, not in the composer.
    for (const p of this.unconfirmed.values()) if (p.questions && !p.typed && !p.lost && restored.includes(p.text)) restored.splice(restored.indexOf(p.text), 1);
    this.loseUnheard();
    // The queue is gone (its texts go back to the composer): none of it will be echoed.
    for (const [id, p] of this.unconfirmed) if (p.source === "queued" && !p.questions) this.unconfirmed.delete(id);
    this.agentQueue = NO_QUEUE;
    this.publishQueue();
    this.clearDialogs(true, "stopped");
    if (this.busy || this.expectRun > 0) {
      this.runAborted = true;
      this.adapter.abort();
    }
    return { restored };
  }

  // ---------------------------------------------------------------- the queue's rows

  /** Takes a queued message out of its lane: a held follow-up, or one the agent lets go of. Its text and images are returned. */
  private async takeQueued(id: string): Promise<Omit<Held, "id"> & { lane: "steer" | "followUp" }> {
    if (!id) throw new Error("Which message? Pass `message`: its id from state.queue");
    const i = this.held.findIndex((h) => h.id === id);
    if (i >= 0) {
      const { id: _, ...h } = this.held.splice(i, 1)[0]!;
      this.publishQueue();
      return { lane: "followUp", ...h };
    }
    const q = this.agentQueue;
    const lane = q.steeringIds?.includes(id) ? "steer" : q.followUpIds?.includes(id) ? "followUp" : null;
    const sent = this.unconfirmed.get(id);
    if (!lane || !sent) throw new Error("That message is no longer queued");
    if (!this.adapter.alive || !this.adapter.removeQueued || !(this.adapter.canRemoveQueued?.(id) ?? false)) {
      throw new Error(`${this.agent} can't take back a message it already has: it gets it at its next step.`);
    }
    if (!(await this.adapter.removeQueued(id))) throw new Error(`Too late: ${this.agent} already took that message.`);
    this.unconfirmed.delete(id);
    this.publishQueue();
    return { lane, text: sent.text, images: sent.images, ...(sent.from ? { from: sent.from } : {}), ...(sent.questions ? { questions: sent.questions, typed: sent.typed } : {}) };
  }

  /** queue_remove: the row's ×. */
  async queueRemove(id: string): Promise<Record<string, never>> {
    this.loseAnswers((await this.takeQueued(id)).questions);
    return {};
  }

  /** queue_edit: a click on the row. It leaves the queue; its text and images go back to the composer, and sending again re-queues it. */
  async queueEdit(id: string): Promise<{ text: string; images: string[]; questions?: string[] }> {
    const m = await this.takeQueued(id);
    this.loseAnswers(m.questions);
    return { text: m.text, images: m.images, ...(m.questions ? { questions: m.questions } : {}) };
  }

  /** queue_move: the row's ⇄. A follow-up becomes a steer now; a steer the agent gives back waits for the run's end. */
  async queueMove(id: string, to: string): Promise<Record<string, never>> {
    if (to !== "steer" && to !== "followUp") throw new Error("queue_move needs `to`: \"steer\" or \"followUp\"");
    const inLane = to === "steer" ? this.agentQueue.steeringIds?.includes(id) : this.held.some((h) => h.id === id) || this.agentQueue.followUpIds?.includes(id);
    if (inLane) return {};
    if (to === "steer" && !this.state.capabilities.steer) throw new Error(`${this.agent} takes no steers: it gets this after the run.`);
    const m = await this.takeQueued(id);
    const { lane: _, ...args } = m;
    // It has left its lane: rejected, it goes back to the composer, as a held follow-up does (drainHeld).
    const onRejected = () => this.returnToComposer(this.unsent([m]));
    if (to === "steer") await this.send({ ...args, mode: "steer" }, { onRejected });
    else await this.send({ ...args, mode: "followUp" }, { onRejected }); // held while working; sent now if the run just ended
    return {};
  }

  /** queue_send_now: sends a queued follow-up immediately (steers when supported, else cancels the current run and runs it next). */
  async queueSendNow(id: string): Promise<Record<string, never>> {
    if (!this.busy) {
      const m = await this.takeQueued(id);
      await this.send(
        { text: m.text, images: m.images, mode: "auto", source: "queued", from: m.from, questions: m.questions, typed: m.typed },
        { onRejected: () => this.returnToComposer(this.unsent([m])) },
      );
      return {};
    }
    if (this.state.capabilities.steer) {
      return this.queueMove(id, "steer");
    }
    const m = await this.takeQueued(id);
    if (this.pendingSendNow) this.held.unshift(this.pendingSendNow);
    const { lane: _, ...rest } = m;
    this.pendingSendNow = { id: randomUUID(), ...rest };
    this.publishQueue();
    this.clearDialogs(true, "stopped");
    this.runAborted = true;
    this.adapter.abort();
    return {};
  }

  dialogAnswer(args: { dialog?: string; value?: unknown; confirmed?: unknown; cancelled?: unknown; choice?: unknown; message?: unknown; answers?: unknown }, from: OpFrom): Record<string, never> {
    const id = String(args.dialog ?? "");
    const late = () => new Error(`That dialog is no longer open: too late, ${this.agent} stopped waiting. ${this.pins?.question(id) && showsQuestions(this.opts.appHome) ? "Answer it in the Pinned card." : "Write it in the chat."}`);
    const d = this.dialogs.find((x) => x.id === id);
    if (!d) throw this.pins?.question(id)?.state === "open" ? late() : new Error("That dialog is no longer open");
    if (d.method !== "permission") Chat.personOnly(from, "Answering a question");
    if (args.cancelled === true) this.answerDialog(d, { cancelled: true });
    else if (d.method === "permission") {
      if (typeof args.choice !== "string" || !d.choices.some((c) => c.id === args.choice)) throw new Error("permission needs `choice`: one of the choice ids");
      this.answerDialog(d, { choice: args.choice, ...(typeof args.message === "string" && args.message ? { message: args.message } : {}) });
    } else if (!this.answerDialog(d, readAnswer(d.method, "options" in d ? d.options : undefined, args))) throw late();
    return {};
  }

  /** The one way an answer reaches an agent that waits. False: it no longer did, and the question stays open. */
  private answerDialog(d: Dialog, a: AskAnswer): boolean {
    const agent = this.requireAgent();
    const ask = this.askIds.get(d.id);
    // Noted before the agent hears it: after a host that died in between, it isn't an open question to answer once more.
    if (ask !== undefined && "cancelled" in a) this.pins!.decline(d.id, false);
    else if (ask !== undefined) this.pins!.answered(d.id, a as QuestionAnswer, "sending");
    const heard = agent.answer(ask ?? d.id, a) !== false;
    if (ask !== undefined && !("cancelled" in a)) {
      if (heard) this.pins!.delivered([d.id]);
      else this.pins!.notTaken(d.id);
    }
    this.removeDialog(d.id);
    return heard;
  }

  ackEditorText(): Record<string, never> {
    this.set({ editorText: null });
    return {};
  }

  async models(): Promise<{ models: AgentModel[] }> {
    return { models: await this.requireAgent().listModels() };
  }

  async setModel(provider: string, id: string): Promise<void> {
    await this.requireAgent().setModel(provider, id);
    this.refreshStats();
  }

  async setThinking(level: string): Promise<void> {
    await this.requireAgent().setThinking(level);
  }

  async setPermissionMode(mode: string): Promise<void> {
    if (!mode) throw new Error("set_permission_mode needs `mode`");
    const known = this.state.capabilities.permissionModes;
    if (!known.some((m) => m.id === mode)) throw new Error(known.length ? `Not one of the permission modes: ${known.map((m) => m.id).join(", ")}` : `${this.agent} has no permission modes`);
    await this.requireAgent().setPermissionMode(mode);
  }

  async compact(instructions?: string): Promise<void> {
    const agent = this.requireAgent();
    if (this.runActive) throw new Error(`Wait until ${this.agent} is done, or press Esc, before compacting.`);
    if (instructions && !this.state.capabilities.compactInstructions) throw new Error(`${this.agent} compacts without instructions: send /compact alone.`);
    agent.compact(instructions).catch((e) => {
      if (this.state.phase === "compacting") this.set({ phase: "idle" });
      this.drainHeld();
      this.toast("error", `Compaction failed: ${errText(e)}`);
      if (!this.compactionNotice) this.notice("error", `Compaction failed: ${errText(e)}`);
    });
  }

  private async afterSessionChange(): Promise<void> {
    let events: NormalizedEvent[] = [];
    try {
      events = await this.requireAgent().history();
    } catch {}
    const t = this.newTimeline();
    t.load(this.historyWithSkills(events));
    this.render.fromHistory(t.items);
    // Extension statuses and widgets are UI state; they survive a session change like in the TUI.
    this.replaceTimeline(t);
    this.set({ usage: null, editorText: null, phase: "idle" });
    // What still waits for the last conversation's answer can't get one that belongs in it.
    for (const d of [...this.dialogs]) {
      if (!this.askIds.has(d.id) || this.asksHere(d.id)) continue;
      this.adapter.answer(this.askIds.get(d.id)!, { cancelled: true });
      this.removeDialog(d.id, "turn");
    }
    // Another session: the last one's "done" (or error) isn't this one's.
    this.terminalState("idle");
    this.refreshCommands();
    this.refreshStats();
  }

  async newSession(): Promise<void> {
    if (this.switching) throw new Error("A provider switch is in progress.");
    if (this.state.phase === "conflict") {
      this.replaceTimeline(this.newTimeline());
      this.start(null);
      await this.whenReady(30_000);
      return;
    }
    const agent = this.requireAgent();
    if (this.runActive) await this.abort();
    await agent.newSession();
    await this.afterSessionChange();
  }

  async switchSession(path: string): Promise<void> {
    if (this.switching) throw new Error("A provider switch is in progress.");
    if (!path) throw new Error("switch_session needs `path`");
    // Before anything stops (a run, the agent for a conflict, or a start in conflict): a refusal leaves the chat as it was.
    const cant = this.adapter.cantResume?.(path);
    if (cant) throw new Error(cant);
    if (this.state.phase === "conflict") {
      if (path !== this.state.sessionFile) this.replaceTimeline(this.newTimeline());
      this.start(path);
      await this.whenReady(30_000);
      return;
    }
    const agent = this.requireAgent();
    const conflict = path === this.state.sessionFile ? null : this.findConflict(path, true);
    if (conflict) {
      if (this.runActive) await this.abort();
      await this.stopAgent();
      this.enterConflict(path, conflict);
      return;
    }
    if (this.runActive) await this.abort();
    try {
      await agent.switchSession(path);
    } catch (e) {
      if (!(e instanceof AgentError && e.sessionBusy)) throw e;
      await this.stopAgent();
      this.enterConflict(path, this.lockHolder(path) ?? { chat: null, terminal: null, pid: null }, errText(e));
      return;
    }
    await this.afterSessionChange();
  }

  /** Switches the chat's active provider in-process with lazy checkpointing and boot rollback. */
  async switchProvider(args: {
    provider: string;
    model?: string;
    thinking?: string;
    mode?: string;
    continueNow?: boolean;
  }): Promise<{ provider: string; checkpointPrepared: boolean; checkpointPath: string | null }> {
    const provider = String(args.provider ?? "").trim();
    if (!provider) throw new Error("switch_provider needs `provider`");
    if (!providerNames().includes(provider)) {
      throw new Error(`Unknown provider "${provider}" (known: ${providerNames().join(", ")})`);
    }
    if (this.switching) throw new Error("A provider switch is already in progress.");
    if (this.busy) {
      throw new Error(`Cannot switch provider while ${this.agent} is working. Wait for the turn to finish or press Esc first.`);
    }
    if (this.state.phase === "handoff") {
      throw new Error(`Cannot switch provider while ${this.agent} is open in its terminal UI.`);
    }
    if (provider === this.state.provider && this.adapter.alive) {
      await this.applySwitchOverrides(args);
      return { provider, checkpointPrepared: false, checkpointPath: null };
    }

    this.switching = true;
    try {
      const oldSegment: SegmentRecord = {
        provider: this.state.provider,
        sessionId: this.sessionId,
        sessionFile: this.state.sessionFile,
        switchedAt: Date.now(),
      };
      const cp = prepareCheckpoint({
        chat: this.opts.chat,
        fromProvider: this.state.provider,
        toProvider: provider,
        cwd: this.opts.cwd,
        stateDir: this.opts.stateDir,
        appHome: this.opts.appHome,
        terminal: this.opts.terminal,
        sessionId: this.sessionId,
        agyBrainDir: this.opts.agyBrainDir,
        sessionName: this.state.sessionName,
        git: this.state.git,
        plan: this.timeline.plan,
        items: this.timeline.items,
      });

      const nextAdapter = this.opts.createAdapter
        ? this.opts.createAdapter(provider)
        : createAdapter(provider, { cwd: this.opts.cwd, args: [], log: this.opts.log, appHome: this.opts.appHome ?? null, chat: this.opts.chat, terminal: this.opts.terminal });

      let committedGen: number | null = null;
      const buffered: NormalizedEvent[] = [];
      let exitDuringBootMsg: string | null = null;
      const chat = this;
      const bootHost: AdapterHost = {
        emit: (ev) => {
          if (committedGen === null) {
            if (ev.type === "exited") exitDuringBootMsg = ev.spawnError ?? null;
            buffered.push(ev);
          } else if (committedGen === this.generation) {
            this.onEvent(ev);
          }
        },
        log: (msg) => this.opts.log(msg),
        get running() {
          return committedGen !== null && chat.runActive;
        },
        get working() {
          return committedGen !== null && chat.state.phase === "working";
        },
      };

      const startGen = this.generation;
      try {
        await nextAdapter.start(null, bootHost, { checkpoint: cp.checkpoint, note: () => this.startNote() });
        if (this.stopping || this.generation !== startGen) {
          throw new Error("Provider switch cancelled");
        }
        if (!nextAdapter.alive) {
          throw new Error(exitDuringBootMsg || `${nextAdapter.name} exited during startup`);
        }
      } catch (e) {
        await nextAdapter.dispose().catch(() => {});
        throw e;
      }

      const prevAdapter = this.adapter;
      const newGen = ++this.generation;
      this.statsBusy = false;
      this.statsAgain = false;
      this.clearCommandHint();
      for (const t of this.startupTimers) clearTimeout(t);
      this.startupTimers = [];
      this.clearDialogs(false, "restart");
      this.dropQueue();
      this.unconfirmed.clear();
      this.onceRun.clear();
      this.statusMap.clear();
      this.widgetMap.clear();
      this.releaseLock();
      this.stopping = true;
      await prevAdapter.dispose().catch(() => {});
      this.stopping = false;
      if (this.generation !== newGen) {
        await nextAdapter.dispose().catch(() => {});
        throw new Error("Provider switch cancelled");
      }

      this.adapter = nextAdapter;
      this.pinsSent = null; // a new agent: it gets the poster with its first prompt
      this.sessionId = null;
      this.agentCommands = [];
      this.catalog = new SessionCatalog(nextAdapter.sessions, this.opts.cwd, () => this.state.sessionFile);
      this.timeline.setTools(nextAdapter.tools);
      this.set({
        phase: "idle",
        error: null,
        provider: nextAdapter.id,
        providerName: nextAdapter.name,
        capabilities: structuredClone(nextAdapter.capabilities),
        sessionFile: null,
        sessionName: null,
        agentVersion: null,
        model: null,
        thinking: null,
        permissionMode: null,
        usage: null,
        limits: null,
        tasks: [],
        rateLimit: null,
        statuses: [],
        widgets: [],
        conflict: null,
        handoff: null,
        historyPending: false,
      });
      this.set({ commands: this.menu() });

      committedGen = newGen;
      for (const ev of buffered) this.onEvent(ev);
      this.opts.onSessionFile?.(this.state.sessionFile);
      this.opts.onProvider?.(nextAdapter.id);
      this.terminalState("idle");

      recordSegmentSwitch(this.opts.stateDir, this.opts.chat, oldSegment, {
        provider: nextAdapter.id,
        sessionId: this.sessionId,
        sessionFile: this.state.sessionFile,
        switchedAt: Date.now(),
      });

      this.refreshCommands();
      this.refreshStats();

      try {
        await this.applySwitchOverrides(args);
      } catch (e) {
        this.notice("warning", `Switched to ${nextAdapter.name}, but could not apply override: ${errText(e)}`);
      }

      this.notice("info", `Switched to ${nextAdapter.name}${cp.checkpoint ? " (context handed off)" : ""}.`);
      this.switching = false;
      if (args.continueNow) {
        await this.send({ text: "Continue.", source: "composer" });
      }
      return {
        provider: nextAdapter.id,
        checkpointPrepared: Boolean(cp.checkpoint),
        checkpointPath: cp.transcriptPath,
      };
    } finally {
      this.switching = false;
    }
  }

  private async applySwitchOverrides(args: { model?: string; thinking?: string; mode?: string }): Promise<void> {
    if (args.model) {
      const slash = args.model.indexOf("/");
      if (slash > 0) await this.setModel(args.model.slice(0, slash), args.model.slice(slash + 1));
      else await this.setModel(this.state.model?.provider ?? this.adapter.id, args.model);
    }
    if (args.thinking) await this.setThinking(args.thinking);
    if (args.mode) await this.setPermissionMode(args.mode);
  }

  async setName(name: string): Promise<void> {
    await this.requireAgent().setName(name);
  }

  /** /fork's list: the person's messages in this session, newest first. */
  async forkPoints(): Promise<{ points: ForkPoint[] }> {
    const agent = this.requireAgent();
    if (!agent.forkPoints || !agent.fork) throw new Error(`${this.agent} can't fork from the chat`);
    return { points: (await agent.forkPoints()).reverse().map((p) => ({ id: p.id, text: this.asTyped(p.text) })) };
  }

  /** A message as the person would type it again: a skill as its `/command`. */
  private asTyped(text: string): string {
    const s = this.withSkills(stripPosterTail(text, this.pins?.key ?? null));
    return typedText(s.text, s.skills);
  }

  /** A new session holding what came before that message; its text goes back to the client's composer. */
  async fork(point: string): Promise<{ text: string }> {
    if (this.switching) throw new Error("A provider switch is in progress.");
    if (!point) throw new Error("fork needs `point`: an id from fork_points");
    const agent = this.requireAgent();
    if (!agent.fork) throw new Error(`${this.agent} can't fork from the chat`);
    if (this.runActive) await this.abort();
    const { text } = await agent.fork(point);
    await this.afterSessionChange();
    this.notice("info", "Forked: a new session up to that message. The original is unchanged (/resume).");
    return { text: this.asTyped(text) };
  }

  /** /resume's list (host/sessions.ts): `here` sessions switch this chat; another folder's opens a chat there (the client's). */
  async sessions(a: Rec): Promise<SessionList> {
    return this.catalog.list(a.scope === "all" ? "all" : "cwd", {
      query: typeof a.query === "string" ? a.query : "", refresh: a.refresh === true,
    });
  }

  async filesOp(query: string, limit?: number): Promise<{ files: string[] }> {
    return { files: await this.files.search(String(query ?? ""), typeof limit === "number" ? limit : 50) };
  }

  async clipboardImage(): Promise<ImageFile | { path: null }> {
    return (await this.opts.attachments.fromClipboard()) ?? { path: null };
  }

  /** detach_image: the chip's ✕. A held or queued message that lists the image keeps it (a guard for other clients: protocol.md "Attachments"). */
  detachImage(path: string): Record<string, never> {
    if (![...this.held, ...this.unconfirmed.values()].some((m) => m.images.includes(path))) this.opts.attachments.remove(path);
    return {};
  }

  /** sweep_attachments: `open`, the chats with a pane in the app's layout (the mod's orphan sweep). */
  sweepAttachments(open: unknown): { removed: string[] } {
    if (!Array.isArray(open)) throw new Error("sweep_attachments needs open: the chats with a pane");
    const stateDir = this.opts.stateDir;
    const live = (chat: string) => {
      const r = stateDir ? readRegistry(stateDir, chat) : null;
      return Boolean(r?.pid && pidAlive(r.pid));
    };
    const removed = this.opts.attachments.sweepClosed(new Set(open.map(String)), live);
    if (removed.length) this.opts.log(`removed the attachments of closed chats: ${removed.join(", ")}`);
    return { removed };
  }

  history(before: string, limit?: number): { items: WireItem[]; hasOlder: boolean } {
    const r = this.timeline.older(String(before ?? ""), typeof limit === "number" && limit > 0 ? Math.min(limit, 500) : 100);
    for (const it of r.items) this.render.prepare(it);
    return { items: r.items.map(toWire), hasOlder: r.hasOlder };
  }

  toolOutput(itemId: string): { text: string } {
    const it = this.timeline.get(String(itemId ?? ""));
    if (!it || it.kind !== "tool") throw new Error("No such tool item");
    return { text: this.timeline.fullOutput.get(it.id) ?? it.output };
  }

  // ---------------------------------------------------------------- hand-off to the agent's TUI

  /** Where the TUI reports the session it is on (Pi's lock extension, HERDR_CHAT_HANDOFF). */
  private handoffPath(): string | null {
    return this.opts.stateDir ? join(this.opts.stateDir, "handoff", `${this.opts.chat}.json`) : null;
  }

  private readHandoffFile(): { sessionFile?: string; pid?: number } | null {
    const p = this.handoffPath();
    if (!p) return null;
    try {
      const r = JSON.parse(readFileSync(p, "utf8"));
      return r && typeof r === "object" ? r : null;
    } catch {
      return null;
    }
  }

  private handoffTimer: NodeJS.Timeout | null = null;
  private handoffBusy = false;
  private hcFailures = 0;

  private watchHandoff(): void {
    this.stopHandoffWatch();
    this.hcFailures = 0;
    this.handoffTimer = setInterval(() => void this.handoffTick(), this.opts.handoffPollMs ?? 2000);
    this.handoffTimer.unref();
  }

  private stopHandoffWatch(): void {
    if (this.handoffTimer) clearInterval(this.handoffTimer);
    this.handoffTimer = null;
  }

  /** One look at the hand-off: resume once the TUI's terminal is finished or gone and no TUI process is left. */
  private async handoffTick(): Promise<void> {
    const h = this.state.handoff;
    if (this.state.phase !== "handoff" || !h) return this.stopHandoffWatch();
    if (this.handoffBusy) return;
    this.handoffBusy = true;
    try {
      if (h.terminal && this.hcFailures < 5) {
        const t = await this.tuiTerminal(h.terminal);
        if (t === "live") return;
        if (t === "unknown") {
          this.hcFailures++;
          return;
        }
        // Finished or gone: resume once the TUI process is gone too (it may still be writing).
      } else if (Date.now() - h.since < (this.opts.handoffGraceMs ?? 60_000)) return;
      if (await this.tuiHolder()) return;
      if (this.state.phase !== "handoff" || this.state.handoff?.since !== h.since) return;
      this.opts.log(`hand-off over (${h.terminal ? `terminal ${h.terminal} ended` : "no TUI process left"}): resuming`);
      await this.resume({ auto: true }).catch((e) => this.opts.log(`resume after the hand-off failed: ${errText(e)}`));
    } finally {
      this.handoffBusy = false;
    }
  }

  /** `hc get <terminal>`: "live", "gone" (finished or no such terminal), or "unknown" (hc failed). */
  private tuiTerminal(address: string): Promise<"live" | "gone" | "unknown"> {
    return new Promise((resolve) => {
      execFileResolved(this.opts.hcCommand ?? "hc", ["get", address, "--json"], { timeout: 5000 }, (err, stdout, stderr) => {
        for (const text of [stdout, stderr]) {
          let r: Rec;
          try {
            r = JSON.parse(String(text));
          } catch {
            continue;
          }
          if (r?.error?.kind === "not_found") return resolve("gone");
          if (r?.state === "finished") return resolve("gone");
          if (r?.state === "live") return resolve("live");
        }
        this.opts.log(`hc get ${address} failed: ${err ? errText(err) : "unexpected output"}`);
        resolve("unknown");
      });
    });
  }

  /** A live TUI process on the session: the pid the lock extension reported, the agent's own guard, else a process scan. */
  private async tuiHolder(): Promise<number | null> {
    const f = this.readHandoffFile();
    if (typeof f?.pid === "number" && f.pid !== process.pid && pidAlive(f.pid)) return f.pid;
    const file = this.state.sessionFile;
    const agent = file ? this.adapter.sessionHolder?.(file) : null;
    if (agent) return agent.pid;
    return this.processHolder(this.state.handoff?.argv ?? []);
  }

  /** A process whose argv names the TUI's session (its last argument) and the agent's program. */
  private processHolder(argv: string[]): Promise<number | null> {
    const token = argv.at(-1);
    // The TUI's own program: past its env (process.ts withEnv), and past node before a script (Windows).
    const run = unwrapEnv(argv).argv;
    const program = programName(run[0] ?? "") === "node" && run[1] ? run[1] : run[0];
    if (!token || !program) return Promise.resolve(null);
    const names = new Set(["pi", "claude", "codex", programName(program)]);
    return commandLines().then((procs) => {
      for (const { pid, args } of procs) {
        if (pid === process.pid || !args.includes(token)) continue;
        if (args.some((a) => CHAT_HOST.test(a))) continue; // a chat host, not a TUI
        if (args.slice(0, 3).some((a) => names.has(programName(a)))) return pid;
      }
      return null;
    }, () => null);
  }

  /** handoff_started: the client reports the TUI's terminal; the host watches it from now on. */
  handoffStarted(terminal: string): Record<string, never> {
    if (!terminal) throw new Error("handoff_started needs `terminal`");
    const h = this.state.handoff;
    if (this.state.phase !== "handoff" || !h) throw new Error(`${this.agent} is not open in its terminal UI.`);
    this.hcFailures = 0;
    if (h.terminal !== terminal) this.set({ handoff: { ...h, terminal } });
    return {};
  }

  /** Stops the agent so its TUI can take the session. `argv` is the TUI's command, run in the chat's cwd. */
  async handoff(): Promise<{ sessionFile: string; argv: string[] }> {
    if (this.switching) throw new Error("A provider switch is in progress.");
    const file = this.state.sessionFile;
    if (!file) throw new Error("This chat has no session file to hand off");
    if (this.state.phase === "handoff" && this.state.handoff) return { sessionFile: file, argv: this.state.handoff.argv };
    if (this.state.phase === "conflict" && this.state.conflict) throw new Error(`${this.conflictText(this.state.conflict)} ${this.conflictWayOut(this.state.conflict)}`);
    const hf = this.handoffPath();
    if (hf) rmSync(hf, { force: true });
    const argv = this.adapter.tuiCommand(this.sessionId ?? file, { handoffFile: hf });
    if (this.adapter.alive && this.busy) {
      const { restored } = await this.abort();
      if (restored.length) this.set({ editorText: restored.join("\n\n") });
      const t0 = Date.now();
      while (this.runActive && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
    }
    await this.stopAgent();
    this.set({ phase: "handoff", error: null, handoff: { argv, terminal: null, since: Date.now() } });
    this.watchHandoff();
    this.terminalState("idle");
    this.opts.onSessionFile?.(file);
    return { sessionFile: file, argv };
  }

  /**
   * Restarts the agent on the session. After a hand-off: on the session the
   * TUI ended on (a fork or /resume there), when it reported one. `auto`: the
   * hand-off watch saw the TUI end.
   */
  async resume(opts: { auto?: boolean } = {}): Promise<void> {
    if (this.switching) throw new Error("A provider switch is in progress.");
    this.stopHandoffWatch();
    const fromHandoff = this.state.phase === "handoff";
    let file = this.state.sessionFile;
    if (fromHandoff) {
      const holder = opts.auto ? null : await this.tuiHolder();
      const r = this.readHandoffFile();
      const hf = this.handoffPath();
      if (hf) rmSync(hf, { force: true });
      if (typeof r?.sessionFile === "string" && r.sessionFile !== file && existsSync(r.sessionFile)) {
        file = r.sessionFile;
        this.leaveSession(file);
        this.set({ sessionFile: file });
        this.opts.onSessionFile?.(file);
        this.notice("info", "Continuing on the session the terminal UI ended on.");
      }
      if (holder) this.notice("warning", `${this.agent}'s terminal UI is still running (pid ${holder}). Quit it there: two ${this.agent} processes writing one session corrupt it.`);
      this.set({ handoff: null });
    }
    if (this.adapter.alive) await this.stopAgent();
    this.start(file, { agentGuard: !fromHandoff });
    await this.whenReady(30_000);
    if (this.state.phase === "error") throw new Error(this.state.error ?? `${this.agent} failed to start`);
  }

  async shutdown(): Promise<void> {
    this.stopHandoffWatch();
    for (const s of this.sinks) s.bye("shutdown");
    await this.stopAgent();
    this.opts.onShutdown?.();
  }

  /** Turns this host into the installed one, in place. Refuses while there is something to lose; the caller has its answer before the swap. */
  async restart(): Promise<void> {
    if (!this.opts.prepareRestart) throw new Error("this host can't restart in place");
    const refuseBusy = () => {
      const s = this.state;
      if (!["idle", "exited", "error"].includes(s.phase) || s.dialogsPending || s.queue.steering.length || s.queue.followUp.length) throw new Error(`${this.agent} is not done`);
    };
    refuseBusy();
    const go = await this.opts.prepareRestart();
    refuseBusy(); // checking the install took a moment
    setImmediate(() => {
      this.stopHandoffWatch();
      for (const s of this.sinks) s.bye("restart");
      void go();
    });
  }

  /** Colors for host-rendered SVGs; the closed mermaid blocks are re-rendered and re-sent. */
  setTheme(colors: unknown, dark: unknown): void {
    if (!colors || typeof colors !== "object") throw new Error("set_theme needs `colors`");
    if (!this.render.setTheme(colors as Rec, dark !== false)) return;
    for (const it of this.timeline.items) if (this.render.hasMermaid(it)) this.timeline.touch(it.id);
    this.schedule();
  }

  // ---------------------------------------------------------------- pins (pins.ts)

  /** A text without this chat's poster tail. */
  private untail(text: string): string {
    return stripPosterTail(text, this.pins?.key ?? null);
  }

  private requirePins(): PinBoard {
    if (!this.pins) throw new Error("This chat keeps no pins (no state dir)");
    if (this.pins.retry()) this.refreshPins();
    return this.pins;
  }

  private pinsChanged(): PinView {
    this.requirePins();
    this.refreshPins();
    return this.state.pins!;
  }

  private pinsView(): PinView | null {
    return this.pins?.view((s) => this.isHere(s)) ?? null;
  }

  private refreshPins(): void {
    if (!this.pins) return;
    this.set({ pins: this.pinsView() });
    this.timeline.posterKey = this.pins.key; // another one once a file that couldn't be read is back
    this.tellTrouble();
  }

  /** The pins file can't be read, or was put aside: the person hears it once. */
  private tellTrouble(): void {
    const text = this.pins?.takeTrouble();
    if (text) this.notice("warning", text);
  }

  /** The start note, for an agent in a chat with a pin that shows its questions. */
  private startNote(): string | null {
    return this.pins && showsQuestions(this.opts.appHome) ? START_NOTE : null;
  }

  // ---- the agent's questions (docs/dev/protocol.md v3.18)

  private sessionKey(): SessionKey {
    return { provider: this.adapter.id, id: this.sessionId, file: this.state.sessionFile };
  }

  private isHere(s: SessionKey): boolean {
    return sameSession(s, this.sessionKey(), this.adapter.sessionBy);
  }

  private asksHere(question: string): boolean {
    const q = this.pins?.question(question);
    return !!q && this.isHere(q.session);
  }

  /** The chat goes to the session in `file`: the last one's id must not name it. */
  private leaveSession(file: string | null): void {
    if (!file || file !== this.state.sessionFile) this.sessionId = null;
  }

  /** The message before a question asked now ("Show in chat"). */
  private near(): { item?: string; near?: string } {
    const it = this.timeline.items.findLast((i) => i.kind === "user" || i.kind === "assistant");
    return it ? { item: it.id, near: this.pinText(it) } : {};
  }

  /** The agent has this message, and so the answers and the news in it. */
  private arrived(p: Sent): void {
    if (!this.pins) return;
    // One given up on, then echoed after all: it speaks for its answer unless a newer one is on its way.
    if (p.questions) this.pins.delivered(p.lost ? p.questions.filter((q) => this.pins!.question(q)?.delivery === "undelivered") : p.questions);
    if (p.news) this.pins.told(p.news);
    if (p.questions || p.news?.length) this.refreshPins();
  }

  /** This message didn't reach the agent. */
  private missed(p: Sent): void {
    if (p.lost) return;
    p.lost = true;
    if (p.tail) this.pinsSent = null; // the next prompt carries it
    this.loseAnswers(p.questions);
  }

  /** Every answer the agent hasn't shown it has: Stop, its exit, another session. */
  private loseUnheard(): void {
    for (const p of [...this.unproven.splice(0), ...this.unconfirmed.values()]) if (p.questions || p.news?.length) this.missed(p);
  }

  /** These answers won't arrive: they stay in the pin, and the person sends them again. */
  private loseAnswers(questions: string[] | undefined): void {
    if (!questions?.length || !this.pins) return;
    this.pins.undelivered(questions);
    this.refreshPins();
  }

  /** The texts that go back to the composer: not an answer from the pin, which stays with its question. */
  private unsent(list: { text: string; questions?: string[]; typed?: boolean }[]): string[] {
    for (const h of list) this.loseAnswers(h.questions);
    return list.filter((h) => !h.questions || h.typed).map((h) => h.text);
  }

  /** The undelivered ones of these questions, of this conversation: their answer is on its way again, as `text`. */
  private answerAgain(questions: unknown, text: string): string[] {
    const ids = (Array.isArray(questions) ? questions.map(String) : []).filter((id) => this.pins?.question(id)?.delivery === "undelivered" && this.asksHere(id));
    const kept = ids.map((id) => this.pins!.question(id)!).flatMap((q) => (q.answer ? [{ q, answer: q.answer, replaces: q.replaces }] : []));
    // Edited, it is no longer the answer the pin keeps, and nobody can tell which one it is now.
    const same = kept.length === ids.length && answerMessage(kept) === text;
    for (const id of ids) this.pins!.answered(id, same ? this.pins!.question(id)!.answer! : null, "sending");
    if (ids.length) this.refreshPins();
    return ids;
  }

  /** The person's answers from the pin: to an agent that waits at once, the others together as one message. */
  private async pinAnswer(list: unknown): Promise<PinView & { results: AnswerResult[] }> {
    const pins = this.requirePins();
    if (!Array.isArray(list) || !list.length) throw new Error("pin_answer needs `answers`: a list");
    // All of it is read before any of it goes.
    const ids = list.map((e: Rec) => String(e?.question ?? ""));
    const entries = list.map((e: Rec, i) => {
      const id = ids[i]!;
      const q = pins.question(id);
      if (ids.indexOf(id) !== i) throw new Error(`Question ${id} is in the list twice`);
      return { id, late: e?.late === true, change: e?.change === true, again: e?.again === true, answer: !q || e.again === true ? q?.answer : readAnswer(q.kind, q.options, e) };
    });
    const go: { id: string; answer: QuestionAnswer }[] = [];
    const results: AnswerResult[] = entries.map(({ id, late, change, again, answer }) => {
      const say = (result: AnswerResult["result"], why?: string): AnswerResult => ({ question: id, result, ...(why ? { why } : {}) });
      const tooLate = `${this.agent} no longer waits for this answer. Sent now, it goes into the chat as a message.`;
      const q = pins.question(id);
      const d = this.dialogs.find((x) => x.id === id);
      if (!q || q.state === "withdrawn") return say("closed", `${this.agent} took this question back.`);
      if (d && answer) return this.answerDialog(d, answer) ? say("answered") : say("too_late", tooLate);
      if (q.delivery === "sending") return say("closed", "Its answer is on its way.");
      if ((q.delivery === "delivered" || q.state === "declined") && (!change || again)) return say("closed", "It is answered already.");
      if (!this.isHere(q.session)) return say("earlier", "It was asked in another conversation. Open that one to answer it.");
      if (q.asked === "wait" && !late) return say("too_late", tooLate);
      if (!answer) return say("undelivered", "Its answer isn't kept: write it again.");
      go.push({ id, answer });
      return say("sent");
    });
    if (go.length) {
      for (const x of go) pins.answered(x.id, x.answer, "sending");
      this.refreshPins();
      const text = answerMessage(go.map((x) => ({ q: pins.question(x.id)!, ...x, replaces: pins.question(x.id)!.replaces })));
      const why = await this.send({ text, source: "composer", questions: go.map((x) => x.id) }).then(() => undefined, errText);
      for (const r of results) {
        if (r.result === "sent" && pins.question(r.question)?.delivery === "undelivered") Object.assign(r, { result: "undelivered", why: why ?? `${this.agent} didn't take it.` });
      }
    }
    return { ...this.pinsChanged(), results };
  }

  /** "Don't answer": an agent that waits hears no; else it is told with its next prompt. */
  private pinDecline(id: string): PinView {
    const pins = this.requirePins();
    const q = pins.question(id);
    const d = this.dialogs.find((x) => x.id === id);
    if (d && q) this.answerDialog(d, { cancelled: true });
    else if (q?.delivery === "sending") throw new Error("Its answer is on its way.");
    else if (q && (q.state === "open" || q.delivery === "undelivered")) pins.decline(id, true);
    else throw new Error("That question is closed.");
    return this.pinsChanged();
  }

  /** The agent leaves a question it doesn't wait for (`herdr-chat pin ask`). */
  private pinAsk(a: Rec): PinView & { question: string } {
    const pins = this.requirePins();
    if (!showsQuestions(this.opts.appHome)) throw new Error("The pin can't show questions yet: ask in the chat.");
    const list: Rec[] = typeof a.text === "string" ? [{ question: a.text }] : Array.isArray(a.questions) ? a.questions : [];
    const text = (v: unknown, what: string): string => {
      if (typeof v !== "string" || !v.trim()) throw new Error(`pin_ask needs ${what}`);
      return stripAnsi(v).trim();
    };
    const questions = list.map((q, i): Question => ({
      id: `q${i}`, ...(q?.header ? { header: text(q.header, "a header that is text") } : {}), question: text(q?.question, "`question`: the text of each question"),
      options: (Array.isArray(q?.options) ? q.options : []).map((o: unknown) => {
        const x: Rec = typeof o === "string" ? { label: o } : (o as Rec) ?? {};
        return { label: text(x.label, "a `label` for each option"), ...(x.description ? { description: text(x.description, "a description that is text") } : {}), ...(x.recommended === true ? { recommended: true } : {}) };
      }),
      multiSelect: q?.multiSelect === true, allowOther: true,
    }));
    if (!questions.length) throw new Error("pin_ask needs `text` (one question) or `questions` (a list)");
    const body: QuestionBody = { kind: "questions", title: `${this.agent} has ${questions.length > 1 ? "some questions" : "a question"}`, questions };
    if (JSON.stringify(body).length > MAX_QUESTION) throw new Error(`That question is too long (more than ${MAX_QUESTION / 1024} KB)`);
    if (pins.view().questions.filter((q) => q.asked === "pin" && q.state === "open").length >= MAX_LEFT) throw new Error(`${MAX_LEFT} questions of yours are open already: take one back first (pin withdraw <id>)`);
    const question = pins.ask(body, { asked: "pin", session: this.sessionKey(), ...this.near() });
    this.pinsSent?.open.push(question); // it is in its context
    return { ...this.pinsChanged(), question };
  }

  /** The agent takes back a question it left (`herdr-chat pin withdraw`). */
  private pinWithdraw(id: string): PinView {
    const q = this.requirePins().question(id);
    if (!q) throw new Error(`No question ${id} (herdr-chat pin lists them)`);
    if (q.asked !== "pin") throw new Error("Only a question you left with `pin ask` can be taken back");
    if (!this.isHere(q.session)) throw new Error("That question was asked in another conversation");
    if (q.state !== "open") throw new Error(q.state === "answered" ? "The person gave an answer to that question" : `That question is already ${q.state}`);
    this.pins!.withdraw(id);
    return this.pinsChanged();
  }

  /** The person is the mod's own connection; every other client (`herdr-chat pin`, `op`) is the agent. */
  private static who(from: OpFrom): Who {
    return from.person ? "you" : "agent";
  }

  /** The person's own buttons (Undo, the card opened): never the agent's. */
  private static personOnly(from: OpFrom, what: string): void {
    if (!from.person) throw new Error(`${what} is the person's, from the Pinned card`);
  }

  /** A write of the poster: `text` (the whole poster) or `append` (a line), from the buffer at `rev`. */
  private pinPoster(a: Rec, from: OpFrom): PinView & { queued: boolean } {
    const pins = this.requirePins();
    const who = Chat.who(from);
    // A whole poster names the rev it started from (pins.write refuses one without); a line appends to the current one.
    // The person's card always sends one; without, theirs is the current rev (their own saves never clash).
    const rev = typeof a.append === "string" || (who === "you" && !Number.isInteger(a.rev)) ? pins.view().rev : (a.rev as number);
    const text = typeof a.append === "string" ? withLine(pins.view().poster, a.append) : a.text;
    if (typeof text !== "string") throw new Error("pin_poster needs `text` (the whole poster) or `append` (a line)");
    const r = pins.write(who, text, rev);
    // The agent's own edit is in its context already; the person's goes with its next prompt.
    if (who === "agent" && !r.waiting && pins.view().poster === text) this.agentKnowsPins();
    if (who === "you" || r.waiting) this.scheduleDrain();
    return { ...this.pinsChanged(), queued: r.waiting };
  }

  /** The agent's edits that waited land once the person stops typing. */
  private scheduleDrain(): void {
    if (this.pinsDrain) clearTimeout(this.pinsDrain);
    this.pinsDrain = setTimeout(() => {
      this.pinsDrain = null;
      if (this.pins?.view().waiting && !this.pins.drain()) return this.scheduleDrain();
      this.pinsChanged();
    }, TYPING_MS + 50);
    this.pinsDrain.unref?.();
  }

  /** Pin a message: `item` (a timeline id), else `text` (the latest message that has it), else `last` (the agent's last answer). */
  private pinMessage(a: Rec, from: OpFrom): PinView {
    const pins = this.requirePins();
    const by = Chat.who(from);
    const msgs = this.timeline.items.filter((i): i is Extract<Item, { kind: "user" | "assistant" }> => i.kind === "user" || i.kind === "assistant");
    let it: (typeof msgs)[number] | undefined;
    if (typeof a.item === "string" && a.item) it = msgs.find((i) => i.id === a.item);
    else if (typeof a.text === "string" && a.text.trim()) it = msgs.findLast((i) => (i.text ?? "").includes(String(a.text).trim()));
    else if (a.last === true) it = msgs.findLast((i) => i.kind === "assistant");
    if (!it && !(typeof a.text === "string" && a.text.trim())) throw new Error("pin_message needs `item`, `text` or `last`: no such message");
    const text = it ? (it.text ?? "").trim() : String(a.text).trim();
    const author = !it ? (by === "agent" ? this.agent : "You") : it.kind === "user" ? (it.from ?? "You") : this.agent;
    pins.pin({ text, author, by, ts: it?.ts ?? null, ...(it ? { item: it.id } : {}) });
    if (by === "agent") this.agentKnowsPins();
    return this.pinsChanged();
  }

  /** A message's text as a pin keeps it. */
  private pinText(it: Item): string {
    return this.untail((it as { text?: string }).text ?? "").trim().slice(0, MAX_PIN);
  }

  /** A pin's message in a new timeline, by its text (ids are minted per host: an old one may name another message). */
  private pinTarget(text: string): string | undefined {
    return this.timeline.items.findLast((i) => (i.kind === "user" || i.kind === "assistant") && this.pinText(i) === text)?.id;
  }

  /** The agent's own change is in its context: no tail for it (unless it still needs the whole poster). */
  private agentKnowsPins(): void {
    if (this.pinsSent !== null) this.pinsSent.key = this.pinsKey();
  }

  private pinsKey(): string {
    const v = this.pins!.view();
    return `${v.rev}:${v.pins.map((p) => p.id).join(",")}`;
  }

  /**
   * The tail for the next prompt, while the chat has a poster, a pin or an open question nobody waits for: once per
   * host, session and compaction, and again after the person changed them, a question stopped being waited for, or the
   * person declined one (`news`: those). An empty card costs the agent nothing.
   */
  private pinTail(): { text: (before: string) => string; news: string[] } | null {
    if (!this.pins) return null;
    if (this.pins.retry()) this.refreshPins();
    const v = this.pins.view();
    if (v.rev < 0) return null; // its file can't be read
    const q = showsQuestions(this.opts.appHome) ? this.pins.forAgent((s) => this.isHere(s)) : { open: [], declined: [] };
    const told = [...this.unconfirmed.values(), ...this.unproven].flatMap((p) => (p.lost ? [] : p.news ?? []));
    q.declined = q.declined.filter((x) => !told.includes(x.id));
    if (!v.poster.trim() && !v.pins.length && !q.open.length && !q.declined.length) return null;
    const key = this.pinsKey();
    if (key === this.pinsSent?.key && !q.declined.length && q.open.every((x) => this.pinsSent!.open.includes(x.id))) return null;
    this.pinsSent = { key, open: q.open.map((x) => x.id) };
    this.pins.read(v.rev);
    const secret = this.pins.key;
    return { text: (before) => posterTail(v, PIN_COMMAND, secret, before, q), news: q.declined.map((x) => x.id) };
  }

  /** The `op` dispatcher used by the server. */
  async op(name: string, a: Rec, from: OpFrom = { person: false }): Promise<unknown> {
    switch (name) {
      case "send": {
        const sender = typeof a.from === "string" ? a.from : undefined;
        const own = a.source !== "external" && !sender; // the person's draft, not another sender's message
        const text = String(a.text ?? "");
        // A draft the client won't hear was rejected (the failed `send` gives it back otherwise) goes back to the composer.
        const onRejected = own ? (unheard: boolean) => { if (unheard) this.returnToComposer([text]); } : undefined;
        // An answer taken out of the queue to edit (queue_edit's `questions`): this message is it now.
        const questions = from.person && own && !/^\/\S/.test(text) ? this.answerAgain(a.questions, text) : [];
        return this.send({
          text: a.text, images: a.images, mode: a.mode, source: own ? "composer" : "external", from: sender, ...(questions.length ? { questions, typed: true } : {}),
        }, { onRejected });
      }
      case "abort":
        return this.abort();
      // `message`, not `id`: `id` is the request's own.
      case "queue_remove":
        return this.queueRemove(String(a.message ?? ""));
      case "queue_edit":
        return this.queueEdit(String(a.message ?? ""));
      case "queue_move":
        return this.queueMove(String(a.message ?? ""), String(a.to ?? ""));
      case "queue_send_now":
        return this.queueSendNow(String(a.message ?? ""));
      case "dialog_answer":
        return this.dialogAnswer(a, from);
      case "ack_editor_text":
        return this.ackEditorText();
      case "models":
        return this.models();
      case "set_model": {
        // `id` is the request's own id, so the model id is `modelId` (or `model: "provider/id"`).
        let provider = String(a.provider ?? "");
        let modelId = String(a.modelId ?? "");
        const m = typeof a.model === "string" ? /^([^/]+)\/(.+)$/.exec(a.model) : null;
        if (m) [provider, modelId] = [m[1]!, m[2]!];
        if (!provider || !modelId) throw new Error("set_model needs `provider` and `modelId`");
        await this.setModel(provider, modelId);
        return {};
      }
      case "set_thinking":
        await this.setThinking(String(a.level ?? ""));
        return {};
      case "set_permission_mode":
        await this.setPermissionMode(String(a.mode ?? ""));
        return {};
      case "compact":
        await this.compact(typeof a.instructions === "string" && a.instructions ? a.instructions : undefined);
        return {};
      case "new_session":
        await this.newSession();
        return {};
      case "set_name":
        await this.setName(String(a.name ?? ""));
        return {};
      case "fork_points":
        return this.forkPoints();
      case "fork":
        return this.fork(String(a.point ?? ""));
      case "sessions":
        return this.sessions(a);
      case "switch_session":
        await this.switchSession(String(a.path ?? ""));
        return {};
      case "switch_provider":
        return this.switchProvider({
          provider: String(a.provider ?? ""),
          ...(typeof a.model === "string" && a.model ? { model: a.model } : {}),
          ...(typeof a.thinking === "string" && a.thinking ? { thinking: a.thinking } : {}),
          ...(typeof a.mode === "string" && a.mode ? { mode: a.mode } : {}),
          ...(a.continueNow === true ? { continueNow: true } : {}),
        });
      case "files":
        return this.filesOp(a.query, a.limit);
      case "clipboard_image":
        return this.clipboardImage();
      case "attach_image":
        return this.opts.attachments.fromFile(String(a.path ?? ""));
      case "detach_image":
        return this.detachImage(String(a.path ?? ""));
      case "sweep_attachments":
        return this.sweepAttachments(a.open);
      case "history":
        return this.history(a.before, a.limit);
      case "tool_output":
        return this.toolOutput(a.item);
      case "handoff":
        return this.handoff();
      case "handoff_started":
        return this.handoffStarted(String(a.terminal ?? ""));
      case "take_over":
        await this.takeOver();
        return {};
      case "utility": {
        // A terminal utility built-in (/login, /settings…): the argv to run, cwd = the chat's.
        const c = this.state.commands.find((x) => x.source === "builtin" && x.name === String(a.name ?? "") && x.argv);
        if (!c) throw new Error(`${this.agent} has no /${String(a.name ?? "")}`);
        return { argv: c.argv };
      }
      case "resume":
        await this.resume();
        return {};
      case "shutdown":
        setImmediate(() => void this.shutdown());
        return {};
      case "restart":
        await this.restart();
        return {};
      case "set_theme":
        this.setTheme(a.colors, a.dark);
        return {};
      case "pins": {
        const pins = this.requirePins();
        if (!from.person) pins.ready();
        const v = this.pinsView()!;
        if (from.person) return v;
        this.requirePins().read(v.rev); // the agent read it: its write may start there
        return showsQuestions(this.opts.appHome) ? v : { ...v, questions: [] };
      }
      case "pin_poster":
        return this.pinPoster(a, from);
      case "pin_check": {
        Chat.personOnly(from, "Checking a box");
        if (!Number.isInteger(a.line) || !Number.isInteger(a.rev) || typeof a.done !== "boolean") throw new Error("pin_check needs `line`, `rev` and `done`");
        const line = this.requirePins().check(a.line as number, a.rev as number, a.done);
        return { ...this.pinsChanged(), line };
      }
      case "pin_undo":
        Chat.personOnly(from, "Undo");
        this.requirePins().undo();
        return this.pinsChanged();
      case "pin_seen":
        Chat.personOnly(from, "Marking the card seen");
        this.requirePins().seen();
        return this.pinsChanged();
      case "pin_answer":
        Chat.personOnly(from, "Answering a question");
        return this.pinAnswer(a.answers);
      case "pin_decline":
        Chat.personOnly(from, "Declining a question");
        return this.pinDecline(String(a.question ?? ""));
      case "pin_close":
        Chat.personOnly(from, "Closing a question");
        this.requirePins().closeHere(String(a.question ?? ""), a.closed !== false);
        this.syncDialogs();
        return this.pinsChanged();
      case "pin_ask":
        if (from.person) throw new Error("pin_ask is the agent's (herdr-chat pin ask)");
        return this.pinAsk(a);
      case "pin_withdraw":
        if (from.person) throw new Error("pin_withdraw is the agent's (herdr-chat pin withdraw)");
        return this.pinWithdraw(String(a.question ?? ""));
      case "pin_message":
        return this.pinMessage(a, from);
      case "pin_remove":
        if (!this.requirePins().unpin(String(a.pin ?? ""))) throw new Error(`No pin ${String(a.pin ?? "")}`);
        if (Chat.who(from) === "agent") this.agentKnowsPins();
        return this.pinsChanged();
    }
    throw new Error(`Unknown op: ${name}`);
  }
}

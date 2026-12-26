# herdr-chat wire protocol (v1)

The contract between **herdr-chat-host** (Node, owns `pi --mode rpc`) and its
clients (the Herdr mod `chat` (folder `herdr-app/mods/chat`), the `herdr-chat-host inspect` CLI, tests).
Both sides change only together. Bump `v` on breaking changes.

## Transport

The host listens on `127.0.0.1`, on two OS-assigned ports that carry the same
records:

- **`port`: JSONL over TCP**, for Node clients (`inspect`, the tests, another
  host taking a session over). One JSON object per record, UTF-8, terminated by
  `\n`. Split on `\n` only. Never treat U+2028/U+2029 as separators.
- **`wsPort`: WebSocket**, for the mod. A handshake with an `Origin` header (a
  web page) is refused before the token.
  - Host → mod: a text message carries one or more records, separated by
    `\n` (as in JSONL, with no trailing `\n`). A message is at most 8 MiB.
  - Mod → host: one record per text message, plus `{"t":"ack"}`, which the mod
    sends for each message as soon as it reads it, before applying it. An ACK
    is transport only: it isn't a request and gets no reply.
  - The host keeps at most 4 messages unacknowledged per client. Records it
    can't send yet wait in order; when an ACK frees a slot, everything waiting
    goes out in one message (split at 8 MiB). Herdr's runtime closes a
    WebSocket when 8 messages wait unread, which happens whenever any mod keeps
    the app's JS thread busy while the agent streams. A link that missed an ACK
    never gets that slot back, so the mod reconnects when an ACK fails to send.

The mod uses the WebSocket because of how Herdr frees a mod's sockets. A mod
reload (an install) leaves the old build's objects to QuickJS's cycle collector,
which can take hours. A socket of Herdr's `net` module (3 descriptors) is freed
only with its object; after about 80 the app can't open a file or connect.
A WebSocket is freed as soon as it's closed, so each new build of the mod closes
the links older builds left open (`transport.js`), and a closed chat closes its
own. A host from before 0.4 has no `wsPort`, and the mod reaches it over TCP.

On either transport:

- The first client record must be `hello` within 5 s, else the host closes the
  connection. A wrong token closes it without a reply. Compare tokens in
  constant time.
- Several clients may be connected at once. They all get the same records.
- A client whose unsent records pass 64 MiB (it stopped reading, or stopped
  ACKing) is cut off.

## Chat registry (discovery)

The host writes `<stateDir>/chats/<chat>.json` with mode 0600:

```json
{ "v": 1, "chat": "c-1a2b3c4d", "pid": 4242, "port": 51234, "wsPort": 51235, "token": "<64 hex>",
  "cwd": "/abs/dir", "sessionFile": "/abs/x.jsonl" | null, "terminal": "t7" | null,
  "startedAt": 1793700000000, "agentVersion": "1.5.0" | null }
```

- `stateDir` is passed on the host command line (`--state-dir`). The mod uses
  `appHome() + "/data/herdr-chat"`.
- **Atomic write:** write a temp file, then rename it over the old one.
- `terminal` is `$HC_TERMINAL_ID` of the host's terminal. It is how the mod
  knows which terminal is the chat's host (connection.js `registeredHost`,
  that terminal while it is live and labelled with the chat): the
  herdr-chat.chat label alone doesn't say, since a starting, refusing or
  older second host carries it too.
- Only the chat's host writes it: the one holding the chat's claim (below).
  The host checks every 2 s that the file still names it (its `token`) and
  writes its entry back when it doesn't (a host from before the claim wrote
  it, or it was removed), so the chat's live host can always be reached.
- On clean exit the host rewrites the file with `pid: null, port: null, wsPort: null` and
  keeps `sessionFile`, so a client can restart the chat on the same session.
  It does so only while the file still names it (a second host from before
  the claim may have written it since).
- A client treats the host as alive only after a successful `hello`/`welcome`.
  A `pid` alone doesn't prove it.

### One host per chat (the claim)

A chat has one host process. Before anything else (the registry, the chat's
images, the agent), `serve` claims the chat (`host/claim.ts`):

- `<stateDir>/chats/<chat>.lock/` holds numbered generations `<n>.json`,
  each `{pid, started, terminal, at}` (`started`: the process's start time as
  `ps -o lstart` prints it in UTC, to the second; `registry.ts`
  `processStamp`). The highest is the chat's claim.
- A host claims by reading the highest, n. If that host still runs (its pid
  is alive with the same start time, and it hasn't written `<n>.released`),
  it refuses: `herdr-chat-host: chat <id> already has a host (pid P,
  terminal T): not starting a second one` on stderr, the same line (`refused:`)
  in the chat's log, exit code 3. Otherwise it creates n + 1 with an
  exclusive link of a file it wrote first. Of several racing hosts exactly
  one creates n + 1; the rest read it, live, and refuse.
- A host that dies without releasing (SIGKILL, a crash) leaves its
  generation; the next host takes it over (its log says `took over the claim
  of a host that died`). A pid reused by another process has another start
  time, so it doesn't hold the chat.
- On exit (any way but SIGKILL) the host writes `<n>.released`, last, after
  the registry. A restart (the old host shuts down, then the mod starts a new
  one) and `--after-pid` (the new host waits for the TUI's pid after it has
  claimed the chat) are unaffected.

## Records: client → host

```jsonc
{"t":"hello","v":1,"token":"…","client":"mod"|"cli"|"test","deltas":true}   // deltas: optional, see Deltas
{"t":"req","id":"r1","op":"<op>", ...args}          // see Ops
{"t":"ack"}                                        // WebSocket only: one per message read (see Transport)
```

## Records: host → client

```jsonc
{"t":"welcome","v":1,"chat":"c-…","host":{"pid":1,"version":"0.3.0","build":"9b33f09757a7","startedAt":1793700000000}}   // build, startedAt: v3.5
{"t":"snapshot","seq":12,"state":ChatState,"items":Item[],"hasOlder":false}
{"t":"patch","seq":13,"state":{…partial ChatState},"upsert":[Item…],"remove":["id"]}
{"t":"res","id":"r1","ok":true,"data":…}            // or {"ok":false,"error":"text"}
{"t":"toast","level":"info"|"warning"|"error","text":"…"}
{"t":"bye","reason":"…"}
{"t":"ping"}                                      // TCP only, every 15 s; clients ignore it (keeps a mod's idle TCP socket readable)
```

- `snapshot` is sent right after `welcome`, and again whenever the host
  replaces its whole timeline (new session, switch session). `items` holds the
  newest `MAX_SNAPSHOT_ITEMS` (200) items, oldest first. `hasOlder` says
  whether more exist; fetch them with `history`.
- `seq` grows by 1 for every snapshot and patch.
- A `patch` applies to the client's copy in this order:
  1. Shallow-merge `state` into the client's `ChatState`. A key set to `null`
     clears it.
  2. Upsert each item by `id`: replace it whole if known, else append. New
     items always come after existing ones in timeline order. An item with
     `"d": 1` is a delta (see Deltas): apply it to the known item instead.
  3. Drop the `remove` ids.
- **Ordering:** before every `res`, the host flushes pending state and items, so
  an op's effects (e.g. `phase: "handoff"`) arrive before its `res`.
- **Coalescing:** the host flushes changed items and state at most every
  50 ms. Changes to `phase`, `dialog`, `queue` and errors flush immediately.
  An item is sent whole (bounded, see Limits), except a streaming one to a
  client that asked for deltas.

### Deltas

A client that sends `deltas: true` in its `hello` gets a streaming assistant or thinking item it already has
(from a snapshot or an earlier patch) in `upsert` as a delta instead of the whole item:
`{ "id", "kind", "d": 1, … }`, with only the fields that changed; `text` that grew as `textAppend` (what was added);
`blocks` as `blocksFrom: n` (the first `n` blocks are unchanged) and `blocks` (the rest); when the markdown block at `n`
only grew, `blockAppend` is what it gained and `blocks` starts after it; `unset: [fields]` for removed ones.
Apply: `{ ...old, ...fields }`, then `text = old.text + textAppend`; `blocks = old.blocks.slice(0, n)`, plus
`{type: "markdown", text: old.blocks[n].text + blockAppend}` with `blockAppend`, then `.concat(blocks)`
(`blocks` without `blocksFrom`: the client had none, take them as they are); delete `unset`.
A delta for an item the client lacks means it is out of step: resync. A snapshot resets what the host assumes the client has,
so the next patch for a streaming item may carry it whole. A client without `deltas: true` always gets whole items.

## ChatState

```ts
type ChatState = {
  phase: "starting" | "idle" | "working" | "compacting" | "handoff" | "exited" | "error";
  error: string | null;          // last fatal or startup error, plain text
  cwd: string;
  sessionFile: string | null;
  sessionName: string | null;
  agentVersion: string | null;
  model: { provider: string; id: string; name: string; reasoning: boolean; contextWindow: number | null;
           input: string[] } | null;
  thinking: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | null;
  plan: { explanation?: string;  // the agent's current plan, shown above the composer (v3.6); null: none
          steps: { text: string; status: "pending" | "in_progress" | "completed" }[] } | null;
  usage: { contextTokens: number | null; contextWindow: number | null; percent: number | null;
           cost: number | null } | null;
  limits: { id: string; label: string; usedPercent: number; resetsAt: number | null }[] | null;  // v3.11
  queue: { steering: string[]; followUp: string[] };
  dialog: Dialog | null;         // the oldest open extension dialog; answer it to see the next
  dialogsPending: number;        // open dialogs, including `dialog`
  statuses: { key: string; spans: Span[] }[];             // extension setStatus, key order
  widgets: { key: string; placement: "aboveEditor" | "belowEditor"; lines: Span[][] }[];
  title: string | null;          // extension setTitle (ANSI stripped)
  editorText: string | null;     // text for the composer (extension set_editor_text; unsent text the host returns); client adds it after any typed text (only the part after what it already added: the host piles text up until acknowledged), then calls ack_editor_text
  commands: Command[];           // the slash menu, built-ins first
};

type Span = { text: string; fg?: string; bg?: string; bold?: true; dim?: true; italic?: true; underline?: true };
// fg/bg: "ansi0".."ansi15" (the theme's ANSI colors), "#rrggbb", or (v2) "syn:<token>" for syntax highlighting.
// Tokens: keyword, string, number, literal, function, title, type, class, comment, variable, attr, property,
// meta, tag, punctuation, operator, regexp, symbol, built_in, params, section, bullet, link, emphasis, strong,
// addition, deletion. The client maps them to theme colors (visual-v2.md §3).

type Dialog = {
  id: string;                    // Pi's extension_ui_request id
  method: "select" | "confirm" | "input" | "editor";
  title: string; message?: string; options?: string[]; placeholder?: string; prefill?: string;
  timeoutAt?: number;            // epoch ms, when Pi auto-resolves it
};

type Command = {
  name: string;                  // without "/"
  description: string;
  source: "builtin" | "extension" | "prompt" | "skill";
  handler: "host" | "client";    // client: the mod handles it (pickers, terminal hand-offs)
  args?: string;                 // hint, e.g. "[instructions]"
  argv?: string[];               // a terminal utility's command (/login, /settings)
  input?: string;                // a command that opens the agent's terminal: typed there once it's idle ("/login")
};
```

## Item (timeline)

Each item has `id` (stable for its lifetime), `kind` and `ts` (epoch ms).

```ts
type Item =
  | { id; kind: "user"; ts; text: string; images: number; imagePaths?: string[];
      imageSizes?: ({ w: number; h: number } | null)[];   // v3.7: pixel size of each of imagePaths
      source: "composer" | "external" | "queued" | "extension";
      from?: string;             // v3.12: who sent it when not the person: an `hc send` sender ("t7 review"), "an extension", "a background task"
      skills?: { name: string; command: string; path?: string; body?: string }[];   // v3.8
      skill?: { name: string; command: string; path?: string; body?: string } }     // the first of skills, for mods before v3.8
  | { id; kind: "assistant"; ts; text: string; streaming: boolean;
      stopReason?: "stop" | "length" | "toolUse" | "error" | "aborted"; error?: string; autonomous?: true;
      blocks?: Block[];           // v2: `text` split for rendering; absent = one markdown block
      model?: string;             // v2: "provider/id" that produced it
      durationMs?: number;        // v2: message_start → message_end
      usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number | null } }
  | { id; kind: "thinking"; ts; text: string; streaming: boolean; durationMs?: number }
  | { id; kind: "tool"; ts; toolCallId: string; name: string;
      title: string;              // one line: "$ ls -la", "Read src/x.ts:10-40", "Edit src/x.ts", "mcp figma · get_file"
      status: "pending" | "running" | "done" | "error";
      noResult?: true;            // v3.16
      args: string;               // pretty JSON, bounded
      output: string;             // text output, bounded (tail kept); ANSI stripped
      outputTruncated: boolean;   // full text via op "tool_output"
      durationMs?: number;
      images?: string[];          // absolute paths of images in the result, saved by the host
      imageSizes?: ({ w: number; h: number } | null)[];   // v3.7: pixel size of each of images
      outputLines?: Span[][];     // v2: `output` as styled lines: bash keeps ANSI colors, read is syntax highlighted
                                  //     by the file's extension (same bounds as `output`)
      detail: ToolDetail }
  | { id; kind: "notice"; ts; level: "info" | "warning" | "error";
      source: "notify" | "retry" | "compaction" | "extension_error" | "host" | "queue" | "plan";
      text: string; spans?: Span[] }
  | { id; kind: "custom"; ts; customType: string; text: string };   // display:true custom messages

// v2: assistant text split into render blocks by the host (fences in the order they appear).
type Block =
  | { type: "markdown"; text: string }
  | { type: "image"; … }                  // v3.15 (below)
  | { type: "code"; lang: string | null; code: string; open: boolean;   // open: fence not closed yet (streaming)
      lines?: Span[][] }                                                // syntax highlighted, one Span[] per line (≤ 2000 lines)
  | { type: "mermaid"; source: string; open: boolean;
      svg?: string;                 // abs path of the rendered SVG (closed blocks only), themed by `set_theme`
      ascii?: Span[][];             // box-drawing fallback (when SVG fails)
      error?: string };

type ToolDetail =
  | { type: "bash"; command: string; exitCode?: number | null }
  | { type: "read"; path: string; offset?: number; limit?: number }
  | { type: "edit"; path: string; diff: string | null;             // unified diff text when known
      added?: number; removed?: number;                             // v2: line counts
      diffLines?: { kind: "hunk" | "add" | "del" | "ctx" | "meta"; old?: number; new?: number; spans: Span[] }[] }  // v2: highlighted
  | { type: "write"; path: string; bytes?: number }
  | { type: "search"; tool: string; query?: string; path?: string } // grep, find, ls
  | { type: "generic"; server?: string; tool: string };             // MCP (mcp__server__tool) and anything else
```

- **Order:** items are in timeline order. For one assistant response, the
  thinking, text and tool items appear in Pi's `contentIndex` order. A tool
  item is created at `toolcall_start`, or at `tool_execution_start` if that
  comes first, and finished at `tool_execution_end`.
- **History:** the same items are rebuilt from history (`get_messages` on
  resume), so live and resumed timelines look the same.
- **Images:**
  - The host saves the images in tool results, and those attached to user messages, as files: `<stateDir>/images/<chat>/<item id>-<n>.<png|jpg|gif|webp>`.
  - It lists them in `images` / `imagePaths` (absolute paths). These are at most 8 per item.
  - `imageSizes` (v3.7) gives each one's pixel size, in the same order.
  - The mod shows them with `image()`, using a path relative to the app home when it can.
  - Base64 never goes over the wire.
- **Attachments** (the composer's images, `host/attachments.ts`):
  - A pasted image (`clipboard_image`) and a copy of a dropped one (`attach_image`) are files of the chat's own: `<stateDir>/attachments/<chat>/`. The app's `image()` and viewer take only files under its home, so this is what lets the composer show an image before it's sent. The chip holds that path, and `send` sends it.
  - They live with the chat, not one host. The chip's ✕ removes one (`detach_image`). Sending keeps it: a queued message taken back (`queue_edit`) and an agent without image input (`[Image available at: …]`) read it later.
  - `detach_image` keeps a file a held follow-up or a queued steer lists. The bundled composer never holds such a path (`send` clears it, `queue_edit` takes the message out of its lane first), so this guards other clients, and only as far as the host remembers queued messages (`unconfirmed` forgets its oldest past 100).
  - The folder goes only when the chat closes, which is when its pane is gone. The host's pane watch removes it before the host exits. Every other end of a host keeps it, because the chat's composer may still hold its files: `shutdown` (a restart, a take-over), a signal (a restart that falls back to a kill), a crash.
  - A chat whose pane closed while its host was down (crashed, killed, between a restart's two hosts) has no host left to see it go. Every open chat's view asks its host to sweep (`sweep_attachments`, with the mod's orphan sweep, every 30 s): a folder whose chat has no pane in the layout and no live host (its registry pid) goes once two sweeps in a row agree. So the attachments on disk are bounded by the open chats' composers and sent messages, plus at most a minute for a closed one.
  - Not bounded within an open chat: every image sent stays, as the original bytes (up to 64 MiB each), until the chat closes. Downscaling the copies is a later change.
- **Skills** (`skills`, v3.8; see "v3.8" below):
  - A message that runs skills carries `skills`, in the order typed, and
    `text` is only what the person wrote after them. The mod draws each skill
    as a pill (a click shows `body`, what the agent got).
  - `command` is what the person types to run it again, without the slash: Pi
    `skill:<name>`, Claude Code and Codex `<name>`.
  - As sent and as typed again (Edit and resend, `fork_points`, the session
    list, the transcript), a message names its skills first: `/a /b text`.
    The mod's composer puts every skill pill there, wherever it stands; a pill
    inside the text also leaves its name in the text.
  - The core splits the skills off once (`host/skill.ts`, by the chat's
    `skill` commands) and gives the adapter that split (`Prompt.lead`). Each
    agent gets them its own way, since none runs several from one leading
    line in the mode the host drives:
    - **Pi** expands only the first `/skill:` itself; the adapter adds the
      others' `<skill …>` blocks after it, read from the files Pi lists
      (`get_commands` → `sourceInfo.path`, asked again for a skill it doesn't
      know yet), in Pi's format. A skill without a file, or one it can't
      read, refuses the message (nothing is sent without a skill).
    - **Claude Code** `-p` loads only the first stacked skill. A message with
      several asks the model to run each with the Skill tool, every one named
      as `/name` (which is also the person's permission for a skill with
      `disable-model-invocation`). One skill stays a plain `/name`.
    - **Codex** gets `$a $b text` and a `skill` input item for each.
  - The host reads them back from Pi's run of `<skill …>` blocks, Codex's
    `skill` input items, Claude Code's request (`host/providers/claude/skills.ts`),
    or the leading `/<command>`s that name the chat's `skill` commands
    (`host/skill.ts`). The transcript prints `/a /b text`.
- **Autonomous runs:** an assistant response whose run the user didn't start
  gets `autonomous: true`, preceded by a notice (`source: "host"`) naming the
  cause when known. Examples: an extension wake, a queued follow-up, a
  subagent report.

## Ops (`{"t":"req","id","op",...}`)

| op | args | data | notes |
|---|---|---|---|
| `send` | `text`, `images?: string[]` (abs paths), `mode?: "auto"\|"steer"\|"followUp"` | `{disposition: "started"\|"queued"\|"handled"\|"pending"}` | `auto`: steer while working, else prompt. `followUp` while working: held by the host until the run settles (v3.2). A leading `/name` that is a host built-in runs that built-in. Pi's prompt reply can come late or never (an extension command waiting on a dialog or `custom()`), so the host answers with Pi's `disposition` if it arrives within 1.5 s, else `pending`. Later failures arrive as a toast + notice |
| `abort` | | `{restored: string[]}` | `clear_queue` then `abort`. `restored` is the queued text, for the composer: the steers, then the follow-ups |
| `dialog_answer` | `dialog`, one of `value` / `confirmed` / `cancelled: true` | `{}` | a question (every `method` but `permission`) takes it from the mod only (v3.18) |
| `ack_editor_text` | | `{}` | clears `state.editorText` |
| `models` | | `{models: {provider,id,name,reasoning,enabled}[]}` | `enabled` = in the user's `enabledModels` |
| `set_model` | `provider`, `modelId` (or `model: "provider/id"`) | `{}` | not `id`: that is the request's own id |
| `set_thinking` | `level` | `{}` | |
| `compact` | `instructions?` | `{}` | |
| `new_session` | | `{}` | then a new snapshot |
| `set_name` | `name` | `{}` | |
| `sessions` | `scope?` (`cwd` \| `all`), `query?`, `refresh?` | `{sessions: {path,name,firstMessage,modified,messageCount,cwd,here}[], loading}` | every session of this cwd (or of every folder), newest first; `query`: words that must all be in the name or first message, or (`all`) the folder; name/first message matches first. `messageCount` null when the agent doesn't count (Codex); `here`: ran in this chat's folder (else the client opens a chat in `cwd`). The host reads session files in the background and remembers them until they change: `refresh` reads again (the picker opening); `loading: {done, total}` while reading (`total` 0: not known yet, Codex's pages), null once done, so the client asks again |
| `switch_session` | `path` | `{}` | then a new snapshot |
| `fork_points` | | `{points: {id, text}[]}` | the person's messages in this session, newest first, as typed (a skill as its `/command`). Refused when the agent can't fork (`capabilities.fork`) |
| `fork` | `point` | `{text}` | a new session holding what came before that message (the agent's own fork: Pi `fork`, Claude Code `--fork-session --resume-session-at`, Codex `thread/fork`); the original is unchanged. Then a new snapshot, and `text` (the message, as typed) is the client's to put in its composer |
| `files` | `query`, `limit?` | `{files: string[]}` | cwd-relative paths, fuzzy-ranked. `git ls-files` (else a bounded walk), cached and refreshed every 30 s |
| `clipboard_image` | | `{path: string \| null, size?}` | saves the clipboard image as an attachment, `<stateDir>/attachments/<chat>/<ms>-<hex>-paste.png` (macOS: osascript «class PNGf»; Linux: `wl-paste` on Wayland, else `xclip` on X11, a PNG only); null when the clipboard holds none. An error when the host can't read the clipboard at all (Linux: no `wl-paste`/`xclip`, or neither `WAYLAND_DISPLAY` nor `DISPLAY`), its message for the person. `size` (v3.7): its pixel size `{w, h}`, or null |
| `attach_image` | `path` | `{path, size}` | a copy of an image file (a drop) as an attachment, `<ms>-<hex>-<name>` (a name over 200 bytes is shortened, its extension kept). It checks the file as `send` does and fails with the same messages (type, unreadable or over 64 MiB, not a valid PNG/JPEG/GIF/WebP). `size` (v3.7): its pixel size `{w, h}`, or null |
| `detach_image` | `path` | `{}` | the chip's ✕: removes an attachment, unless a held or queued message lists it. Any path outside the chat's attachments is left alone |
| `sweep_attachments` | `open: string[]` | `{removed: string[]}` | `open`: the chats with a pane in the app's layout. Removes the attachments of other chats that have no pane and no live host, once two calls in a row agree (see "Attachments") |
| `history` | `before` (item id), `limit?` | `{items, hasOlder}` | older items |
| `tool_output` | `item` | `{text}` | full output, up to 1 MiB |
| `handoff` | | `{sessionFile}` | stops Pi (aborts first if working), releases the lock, phase → `handoff` |
| `resume` | | `{}` | after a handoff, or to restart Pi: `--session <sessionFile>` (re-reads auth and settings) |
| `restart` | | `{}` | v3.17: the host becomes the installed one in its own process. Errors: it isn't done, or the installed host doesn't start |
| `shutdown` | | `{}` | stop Pi and the host. The mod's restart and another chat's take-over send it while the chat's pane stays open, so its attachments stay |
| `set_theme` | `colors: {background, foreground, muted, border, accent, ansi0..ansi15}`, `dark: boolean` | `{}` | v2: colors for host-rendered SVGs (mermaid). Re-renders the closed mermaid blocks and sends them as upserts |

## Built-in slash commands (in `state.commands`, `source: "builtin"`)

| name | handler | does |
|---|---|---|
| `model` | client | opens the model picker (`models` / `set_model`) |
| `thinking` | client | opens the thinking picker (`set_thinking`) |
| `compact` | host | `compact` with the rest of the line as instructions |
| `new` (alias `clear`) | host | `new_session` |
| `name` | host | `set_name` |
| `resume` | client | sessions picker (`sessions` / `switch_session`) |
| `reload` | host | `resume` (restart Pi on the same session) |
| `copy` | client | last assistant text to the clipboard |
| `tui` | client | hand off to Pi's TUI in a terminal pane (`handoff`, then `resume` when it exits) |
| `login`, `settings`, `scoped-models` | client | run `pi --no-session` in a terminal pane, then `resume` once it exits |
| `fork` | client | a picker of `fork_points`, then `fork` |
| `tree`, `export`, `hotkeys` | client | like `tui` (they need the session in Pi's TUI) |

Anything else starting with `/` goes to Pi as prompt text: extension
commands, prompt templates and `skill:` commands.

## Host ↔ Herdr (the host's own terminal)

- **Status (stdout):** OSC 7501, same states as Pi's TUI:
  `working` (run or compaction), `blocked` (open dialog; `msg` = its title),
  `done`, `error`, `idle`. Always `app=pi`. Format:
  `ESC ] 7501 ; state=…:app=pi[:msg=<base64>] ESC \`.
- **Input (stdin, raw mode, bracketed paste on with `ESC[?2004h`):** text
  pasted by `hc send` is submitted on `\r` as `send` with
  `source: "external"`. A leading `<hc from="t7 name">…</hc>` sets `from` (v3.12: the sender).
  `ESC` alone or `Ctrl-C` → `abort`.
- **Title (stdout):** OSC 0 with the chat's title. That is the session name, else the extension `setTitle`, else the first user message trimmed to 60 chars, else "Pi". Herdr names notifications after it.
- **Screen:** an append-only plain transcript for `hc read`:
  `> user text` (`> [t7 review] user text` for a message from another agent, v3.12), the final assistant text, one line per tool
  (`· $ ls -la ✓`), notices. No full-screen redraw.

## Limits

| What | Limit |
|---|---|
| tool `output` in an item | tail 16 KiB (`outputTruncated: true`) |
| `args` | 4 KiB |
| tool output kept by the host | 1 MiB |
| assistant/thinking text per item | 256 KiB (head kept, then a truncation marker) |
| snapshot items | 200 |
| record size, both directions | 8 MiB; larger records are dropped and logged |
| an agent's reply to a request (host ← agent: `get_messages`, a thread's pages) | 64 MiB; a larger one fails only that request |
| code block highlighting | 2000 lines per block, 60k spans per item |
| `diffLines` | 256 KiB of diff |
| mermaid source | 32 KiB |

v2 wire details:
- `diffLines[].spans` exclude the `+`/`-`/space marker; `kind` says which.
- `old`/`new` are omitted when the hunk header has no line positions.
- A code or mermaid block is `open` only while its item is streaming.
- A tool-only assistant message's `usage`/`durationMs` carry over to the next item with text, so a run's assistant items add up to the run.
- Mermaid SVGs are flattened for native renderers (resvg): no `var()`, `color-mix`, `@import` or `foreignObject`; generic font families; a background rect.


## v3: providers (Pi, Claude Code, Codex)

The wire stays the same. Everything below is additive, and Pi chats keep
working unchanged.

### ChatState additions

```ts
provider: "pi" | "claude" | "codex";
providerName: string;                 // "Pi", "Claude Code", "Codex"
capabilities: {
  steer: boolean;                     // a message mid-run is folded into the current run
  followUp: boolean;                  // a message mid-run can wait for the run to end
  thinkingLevels: string[];           // the picker's levels for the current model; [] = no picker
  permissions: boolean;               // the agent asks for approval itself (permission dialogs)
  permissionModes: { id: string; label: string; description?: string }[];  // [] = no mode chip
  extensionUi: boolean;               // statuses/widgets can arrive (Pi extensions)
  compact: boolean; rename: boolean; fork: boolean;
  compactInstructions: boolean;       // /compact takes instructions (Codex: no)
  images: boolean;                    // the current model takes images
  cost: boolean;                      // usage.cost is meaningful (Codex: tokens only)
  tui: boolean;                       // a TUI hand-off exists
};
permissionMode: string | null;        // current id from capabilities.permissionModes
```

`state.commands` (the slash menu) is per provider. The host merges its
built-ins with the agent's commands:
- Pi: `get_commands`;
- Claude: `initialize.commands`, minus the terminal-only ones;
- Codex: skills plus `~/.codex/prompts`.

### Dialog additions

```ts
// method "permission": the agent asks before running a tool.
{ id; method: "permission"; title: string; message?: string;
  tool?: { name: string; title: string; detail?: ToolDetail; args?: string };   // what will run, rendered like a tool card header
  choices: { id: string; label: string; kind: "allow" | "allow_always" | "deny" | "other"; description?: string;
             reasonPrompt?: string }[];   // a deny: the question its reason field asks (the client's default: "Why not?")
  timeoutAt?: number }
// method "questions": the agent asks the user (Claude AskUserQuestion, Codex requestUserInput).
{ id; method: "questions"; title: string;
  questions: { id: string; header?: string; question: string;
               options: { label: string; description?: string; recommended?: boolean }[]; multiSelect: boolean; allowOther: boolean }[] }
```

An option's `recommended` marks the one the agent suggests: the card's highlight starts there. Claude
marks it with a "(Recommended)" suffix, which stays in the label because the answer must echo the label.

`dialog_answer` takes, as well as `value` / `confirmed` / `cancelled`:
- for `permission`: `choice` (a choice id), plus an optional `message` (the reason for a deny, or feedback for the agent);
- for `questions`: `answers: { [questionId]: string | string[] }`.

### Item additions

```ts
// any item: `parent?: string`, the id of the tool item (a subagent) whose run produced it.
// The client nests it under that card, collapsed.
| { id; kind: "plan"; ts; explanation?: string;
    steps: { text: string; status: "pending" | "in_progress" | "completed" }[] }      // a subagent's todo list (always with `parent`), replaced in place; the chat's own plan is `state.plan` (v3.6)
// tool items: status may be "declined" (a permission was denied or the tool was blocked by a rule)
ToolDetail +=
  | { type: "web"; tool: "fetch" | "search"; url?: string; query?: string }
  | { type: "agent"; description: string; agentType?: string }                        // subagent (Claude Agent/Task, Codex collab)
```

### Ops

| op | args | notes |
|---|---|---|
| `set_permission_mode` | `mode` | one of `capabilities.permissionModes` |
| `models` | | as before. The list is the provider's, and `set_model` takes that provider's ids |

### The launcher and the registry

- Chat props become `{chat, cwd, provider}`, default `pi`. The host is started as `serve --provider <p>`.
- The registry records `provider`.
- OSC 7501 reports `app=<provider>`.
- The TUI hand-off argv comes from the adapter: `pi --session <f>`, `claude --resume <id>`, `codex resume <threadId>`.


### Built-in commands per provider (v3)

- **Wording.** `state.commands` built-ins depend on the provider. Descriptions use `providerName`, e.g. "/reload restarts Claude Code".
- **Offered by capability:**
  - `thinking` needs `thinkingLevels`;
  - `compact` needs `compact` (its `[instructions]` argument `compactInstructions`; without it, `/compact <text>` is refused);
  - `name` needs `rename`;
  - `fork` needs `fork` (the adapter has `forkPoints` and `fork`);
  - `tui` needs `tui`;
  - `btw` (`<question>`) runs an isolated ephemeral side question immediately without entering the queue or session history.
- **Terminal utilities** (`login`, `settings`, `scoped-models`) are offered only when the adapter has an argv for them. The menu entry carries it as `Command.argv`, and the client runs that argv in a terminal in the chat's cwd (no pane: a dialog over the chat shows it), then sends `resume`.
- **What to type** (`Command.input`): for a utility or a TUI command, the client types it into the terminal once the agent is idle (`hc wait`, then `hc send --if idle`), so the person lands on that screen. A TUI command's is `/<name>`; a utility's is the adapter's `tuiInput(name)` (Pi: `/login`, `/settings`, `/scoped-models`; Claude Code: `/config` for `settings`).

  | provider | login | settings |
  |---|---|---|
  | Pi | `pi --no-session` | `pi --no-session` |
  | Claude | `claude auth login` | `claude` |
  | Codex | `codex login` | not offered |

  Pi also offers `scoped-models` (`pi --no-session`).
- **TUI commands**: the agent's commands that work only in its own TUI, from the adapter's `tuiCommands()` (Pi: its built-ins RPC doesn't run, such as `tree`, `export`, `share`, `session`; Claude Code: its terminal-only commands such as `doctor`, `theme`, `statusline`; Codex: its TUI's, such as `init`, `status`, `review`, `diff`, `mcp`; each minus those the chat has its own way for). Offered when `tui`; each is a `/tui`-style hand-off that types `/<name>`.
- **Op `utility {name}`** returns `{argv}`, or errors with "<Agent> has no /<name>".
- An agent command named like a built-in stays hidden. A built-in that isn't offered is sent to the agent as text.


## v3.1: hand-off watch, session conflicts, report senders (feedback round 1)

## ChatState

```ts
phase: … | "conflict";               // new value: another live writer has the session; the agent is not started
handoff: { argv: string[]; terminal: string | null; since: number } | null;
  // set by `handoff` (argv = the TUI command, terminal = null until `handoff_started`), cleared on resume
conflict: { chat: string | null; terminal: string | null; pid: number | null } | null;
  // chat/terminal/pid of the other chat's host (from its session lock: a live holder is its pid with the
  // start time the lock records, `stamp`; a lock from before 0.6 has none). chat may be this same chat: a
  // second host of it from before the claim ("One host per chat"; its pid must still run `serve --chat`
  // for the chat), which the mod's sweep ends;
  // chat: null = an agent process outside any chat (Claude Code's ~/.claude/sessions registry, Codex "active writer"; pid null when Codex doesn't say)
queue: { steering: string[]; followUp: string[];
         steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[] };
  // aligned with the texts: the `from` of an `hc send` report (e.g. "t7 review"), null = the user. Present only when some entry has a sender.
```
`handoff` and `conflict` flush immediately (like `phase`).

## Ops

| op | args | data | notes |
|---|---|---|---|
| `handoff` | | `{sessionFile, argv}` | as before, plus: `state.handoff` is set and the host watches the hand-off. Pi's argv is now `["env", "HERDR_CHAT_HANDOFF=<stateDir>/handoff/<chat>.json", "pi", "--session", <file>]`. Asking again during a hand-off returns the same argv. Refused in `conflict` |
| `handoff_started` | `terminal` (the TUI terminal's hc address) | `{}` | from then on the host polls `hc get <terminal> --json` every 2 s. Idempotent: a reloaded mod can send it again. Error if not in a hand-off |
| `resume` | | `{}` | works at any time. From a hand-off: reads `<stateDir>/handoff/<chat>.json`; if its `sessionFile` differs and exists, resumes that one (registry updated, an info notice). If the TUI still runs, resumes anyway with a warning notice. In `conflict`: re-checks, stays in conflict (no error) if still held |
| `take_over` | | `{}` | in `conflict` with another chat: connects to it through its registry, sends `shutdown`, waits for its pid to exit (15 s), then opens the session. Errors: "…outside a chat (pid N). Quit it there, then use resume." when `conflict.chat` is null; "Can't reach the other chat…" / "…did not close…" |
| `new_session` | | `{}` | in `conflict`: leaves it and starts a new session |
| `switch_session` | `path` | `{}` | a path another chat holds → stops the agent, phase `conflict` on that path (timeline emptied). In `conflict`: tries `path` |

## Hand-off watch (host)

- `terminal` reported: `hc` says `finished` or `not_found` → wait until the TUI pid (from the hand-off file) and any process on the session are gone → resume by itself. `hc` errors 5x in a row → falls back to the process watch below.
- No terminal within 60 s: resume when no live process is on the session: the hand-off file's pid, the agent's guard (Claude registry), else a `ps` scan for a pi/claude/codex process whose argv has the session (the argv's last arg).
- Independent of clients: works with no mod connected.
- Refused ops in `handoff`: "Pi is open in the terminal UI (terminal t7). Quit it there, or use resume (Return to chat) to come back."
- Refused ops in `conflict`: "This session is open in another chat (terminal t7). Go to that chat, or use take_over to move it here." / "This session is open in Claude Code outside a chat (pid N). Quit it there, then use resume."

## Built-ins

`transcript` (handler `client`, "Show the plain transcript"), after `copy`, for every provider.

## Host env (tests, tuning)

`HERDR_CHAT_HC` (hc binary, default `hc`), `HERDR_CHAT_HANDOFF_POLL_MS` (2000), `HERDR_CHAT_HANDOFF_GRACE_MS` (60000), `HERDR_CHAT_PLATFORM` (the OS whose clipboard and image tools the host uses, default Node's `process.platform`: the tests run Linux's on any machine).

## Notes for the mod

1. Send `handoff_started {terminal}` right after `hc run` returns the TUI's address, and again after a reload if `state.handoff` is set. You can drop the mod's own TUI watch and its `resume` on exit: the host resumes by itself.
2. The settings' `<agent>.tui` replaces the program after the `env K=V…` prefix (Pi's argv starts `env HERDR_CHAT_HANDOFF=…`).
3. Show the "Return to chat" banner from `phase === "handoff"` / `state.handoff`. Show the conflict banner from `state.conflict`: "Go to that chat" when `conflict.chat` is set (registry `<chat>.json` → its terminal), else only "Quit it there"; "Take over" → `take_over`.
4. After `take_over`, the other chat's host sends `bye {reason: "shutdown"}` and exits. Its mod should treat that as the chat being closed.
5. Report cards: the queued user item keeps `from` (source `queued`), and the queue chip can read `queue.steeringFrom[i]`.

## v3.2: the steering and follow-up lanes

Steering goes to the agent as before. **Follow-ups are held by the host**: a
`send {mode: "followUp"}` while the agent works never reaches the agent. When
the run settles, the host sends the oldest one as the next prompt (its user
item has `source: "queued"`), one per run: the next waits for that run to
settle. Between them the terminal status stays `working` (no `done`). The
same for every provider, so remove, edit and move work alike.

- **Stopped or failed run:** the follow-ups are not sent. `abort` returns them
  in `restored`, after the steers. A run stopped from elsewhere, a failed run,
  an agent exit, `resume`, a conflict: they go to `state.editorText` (the
  composer).
- **Rejected message:** a `send` the agent rejects fails with the agent's
  error, and the client puts its draft back. Rejected after `send` answered
  `pending` (no error left to fail with), a composer message's text goes to
  `state.editorText` instead (its text only: image chips are not returned),
  as it does if the agent exits before replying; one from another sender
  (`source: "external"`, `from`) does not. A queue row moved (`queue_move`)
  and then rejected goes back the same way. A `send` that times out or loses
  the link may still have gone through: the client gives the draft back and
  says so.
- **Idle:** `mode: "followUp"` just sends. A held command (`/compact`, `/name …`)
  runs when its turn comes; one that answers without a run lets the next go.
- **Reconnect:** the held follow-ups are in `state.queue`, so a snapshot has them.
- **Host restart:** they live in the host's memory only and are lost, like the
  steers in the agent's queue (the agent restarts too).

### ChatState

```ts
queue: {
  steering: string[]; followUp: string[];          // the texts, oldest first; followUp = the agent's own, then the host's
  // Present when a lane has something, aligned with the texts:
  steeringIds?: (string | null)[]; followUpIds?: (string | null)[];  // the host's message id; null = not the host's (no ×, ⇄ or edit)
  steeringRemovable?: boolean[]; followUpRemovable?: boolean[];      // the host can take it back now (show ×, allow edit and ⇄)
  steeringFrom?: (string | null)[]; followUpFrom?: (string | null)[]; // as in v3.1
};
```

Which steers can be taken back, per provider (`ProviderAdapter.canRemoveQueued` / `removeQueued`):

| Provider | How | When |
|---|---|---|
| Pi | `clear_queue`, then the others re-sent as steers, in order | every entry of Pi's queue is the host's (it has their text and images) |
| Claude Code | `control cancel_async_message {message_uuid}` | until the CLI dequeues it (`cancelled: false` → "Too late") |
| Codex | no: `turn/steer` has no way back | never; only a follow-up the adapter holds (sent while compacting or between turns) |
| Antigravity, omp, Devin | take no steers (`capabilities.steer: false`): every message sent mid-run is a held follow-up, `queue_move` to steer is refused | always, as a held follow-up |

Held follow-ups can always be taken back.

### Ops

`message`, not `id`: `id` is the request's own.

| op | args | data | notes |
|---|---|---|---|
| `queue_remove` | `message` (an id from `state.queue`) | `{}` | the row's ×. Errors: "That message is no longer queued", "<Agent> can't take back a message it already has…", "Too late: <Agent> already took that message." |
| `queue_edit` | `message` | `{text, images: string[]}` | the row leaves the queue; the client puts `text` and the image paths in the composer. Sending again queues it anew |
| `queue_move` | `message`, `to: "steer" \| "followUp"` | `{}` | the row's ⇄. A follow-up is sent as a steer now; a steer the agent gives back joins the follow-ups' tail. Already in that lane: nothing happens |
| `queue_send_now` | `message` | `{}` | the follow-up row's **Send now**. Sends immediately if idle; steers on agents with `capabilities.steer`; otherwise aborts the active run and dispatches that queued message first while keeping remaining follow-ups queued |

## v3.3: sub-agent chats (no wire change)

The wire protocol is unchanged. What's new is how a host starts and how the mod
finds and treats it ([research/subagent-chat.md](research/subagent-chat.md)).

### The host as a sub-agent: `herdr-chat-host run`

`bin/herdr-chat-subagent [--provider pi|claude|codex|agy|omp|devin] [--session <f>] [--cwd <d>] [-- <agent args>]`
(= `herdr-chat-host run …`) is what a parent agent's `hc run` starts, directly or
through the hc templates `pi-chat`, `claude-chat`, `codex-chat`, `agy-chat`, `omp-chat`, `devin-chat`. It `serve`s with:

- `--chat c-<8 hex>`: a fresh id each time (`--chat` is refused: a known id resumes that chat's session);
- `--state-dir ${HERDR_APP_HOME:-~/.config/herdr-app}/data/herdr-chat`, where the mod reads the registry;
- the agent from install's `mods/chat/config.json` and the person's `data/herdr-chat/settings.json`
  (host/settings.ts: `<agent>.command`, `<agent>.args` before the caller's args, `env` and
  `<agent>.env` for keys the caller didn't set), and `node` and `hc` from install's config;
- `--cwd`: the terminal's folder unless given.

Before it serves, it labels its own terminal (`hc label $HC_TERMINAL_ID …`):

| Label | Value | Read by |
|---|---|---|
| `herdr-chat.chat` | the chat id | the mod (`registeredHost` checks it on the registry's terminal; the orphan sweep), chat-agents, chat-menu |
| `herdr-chat.role` | `subagent` (a chat's own host: `host`) | `sweepOrphans` ends only `role=host` terminals |
| `herdr-chat.provider` | `pi` / `claude` / `codex` | the dialog's `provider` prop |

A failed label is a `! hc label …` line on the transcript; the host serves its parent anyway.
The transcript's second line is a hint: `sub-agent chat · in Herdr: right-click → Open as chat`.

### Mod props for a sub-agent's chat

| Props | Where | The view |
|---|---|---|
| `{chat, peek: <address>, provider?}` | a `dialog` overlay 0.8 × 0.8 (chat-agents' row click, chat-menu's Open as chat); `then: "tab"` goes straight on to Open as tab | no place lookup, no layout-document writes, no tab rename, no seen marks |
| `{chat, subagent: <address>, provider?, cwd?}` | a tab (Open as tab): `tab.new` in the parent's space, the chat pane alone | the host is never adopted as the tab's pane (closing a tab ends its panes' terminals) |

Both: the connection only attaches (never starts a host); `close()` never reaps,
and `healHost` never restarts, a host that has a `parent`; hand-offs (`/tui`,
`/login`…) are refused with a hint; a gone host shows "The sub-agent ended" with
no Restart; the header bar shows name, status, "from <parent>" (and in the
dialog ↗ Open as tab, ✕). In the dialog Esc stops a run, cancels a dialog or
closes a menu as in a tab, and closes the dialog when there's nothing to stop.
The dialog's debug dump is `debug/<chat>.peek.json`. Commands:
`chat.click:peek:tab|peek:close`, `chat-agents.peek:<address>` (a row's
click), `chat-agents.menu:<address>` (the right-click menu for a terminal),
`chat-menu.pick:<n>` (its n-th chat item).

## v3.4: the branch (additive)

### ChatState

```ts
git: { name: string;             // the branch, or the short commit when detached
       detached: boolean }
   | null;                       // null: the folder isn't in a repo (or there's no git)
```

The host (`host/git.ts`) reads it when the agent starts, when a run settles
(a repo the agent made), and when the repo's `HEAD` changes, so a switch
from the agent's bash or another terminal shows without a turn. Read-only:
no op switches branches. The mod shows it at the right end of the hint line
under the composer; a click copies it.

## v3.5: updates (additive)

- **The host's build.** `welcome.host` is `{pid, version, build, startedAt}`: `version` from package.json, `build` a hash of the host's own code (`host/build.ts`), `startedAt` the process start (ms). The registry records `version` and `build` (it has `startedAt`). `herdr-chat-host build` prints `{version, build}`; the install writes them into `mods/chat/config.json` with `installedAt` (ms), `channel` (`release` when the one-liner installed it, else `clone`) and `update` (the command that updates a release).
- **An outdated chat.** A host that started before `installedAt` and whose `build` differs (or has none: before 0.3) runs older code. A host started after the install never counts, so in a clone, edited code isn't an update until `./install.sh`. The chat (`mods/chat/update.js`, one `Updater`) restarts it on the same session (`shutdown`, then a new host, as `healHost` does) once the person asks and the chat is quiet: idle (or the agent exited), no dialog, nothing queued, no live sub-agent of its own (their reports go to the host's terminal). Never a sub-agent's chat. One try per install build.
- **The questions** (`mods/new-chat/update.js`, the layout's floating block; each one a window, never a dialog, so the app stays usable while nobody answers, and one at a time: asking again replaces it in place): after an install, "Update N chats?" (Update sets the shared `herdr-chat.update.restart` to the build: each chat restarts once quiet and on screen, so the one showing restarts now and the others as they are opened (v3.10); Later sets `herdr-chat.update.later`: a bar in each chat, its Restart and `/reload` still work). For a release install, once a day (or `new-chat.update-check`), GitHub's latest release (tags `X.Y.Z` only): "X is available" → Update runs `update --version X` in a core terminal, with a PATH holding the node, hc and agents config.json names (a core terminal lacks the login PATH). The update is done when that terminal ends (shared `herdr-chat.update.running`, then `.result`); on success the restart question follows. Settings: `"updates": {"check": false}` turns the lookup off; `feed` points it elsewhere. The lookup sends `User-Agent: herdr-chat/<version>`: GitHub's API refuses a request without one (403), and the app's `fetch` sends none (before 0.7.1, every lookup failed this way and was taken for being offline). The daily lookup fails quietly; `new-chat.update-check` shows why it failed.
- **Shutdown** cuts a client that doesn't close its side within 500 ms, so a restart never waits on a client.

## v3.7: running tasks (state)

```
tasks: { id; label; kind: "subagent" | "shell" | "monitor" | "other";
         status: "running" | "done" | "failed"; startedAt: number /* epoch ms */; endedAt?: number;
         detail?: string /* a sub-agent's type */; progress?: string /* its last tool, while it runs */ }[]   // [] when none
```

The chat's sub-agents and background commands and monitors, shown as the "N running tasks" row above the composer. Claude Code only (its `task_started`, `task_progress`, `task_updated` and `task_notification` records, `host/providers/claude/tasks.ts`); the other agents send `[]`. A finished task stays in the list while another still runs; when none runs the list is `[]`. A new session or a provider switch clears it. The client counts elapsed time from `startedAt`.

## v3.6: the plan (state, not an item)

### ChatState

```ts
plan: { explanation?: string;
        steps: { text: string; status: "pending" | "in_progress" | "completed" }[] }
    | null;                      // null: no plan (Pi has none)
```

The agent's current plan: Claude Code's task list or TodoWrite, Codex's `update_plan`. The host keeps one per chat (`Timeline.plan`; the timeline reports each change and the next flush sends it). A new plan (a `plan` event) replaces it, whichever tool made it. A plan with no steps clears it. A plan whose steps are all completed stays until the next top-level user message, which clears it. A message the agent rejects or handles without a run puts it back. History rebuilds it as live:
- Claude Code's transcript. A plan made by a subagent's step (the shared task list) is placed in time against the top-level items, so a background agent's change after the next user message comes after it.
- Codex's rollout files (`thread/turns/list` has no item for `update_plan` calls): each call after the user message of its turn it came after, a steer being a second one. A fork's history is its source's rollout up to the fork (`session_meta.history_base`).

A subagent's plan (a `subagent_plan` event, with `parent` and a `key`) is a `plan` item with `parent`, a card in its group, replaced in place per key. One whose subagent card isn't on the timeline (cut from the history) is dropped.

### The marker row

The transcript gets a notice (`source: "plan"`, `level: "info"`) instead of a card, at most one per turn (from one top-level user message to the next):
- `Plan created · N steps` when the plan starts: no plan before, or no step text carried over from the last one.
- `Plan updated · N steps` when steps were added, removed or renamed.
- `Plan cleared` when a plan with no steps ends it.
- A later change in the same turn edits that row to the turn's last plan (`created` wins). A change of status or explanation only makes no row.

The mod shows the plan as a strip above the composer (`2/5`, a progress bar, the step in progress, else the first pending one). A click opens the full list above it, another closes it. All done: `N/N done`.

## v3.7: image sizes (additive)

- Items with saved images carry `imageSizes`: user items next to `imagePaths`, tool items next to `images`. Entry `i` is the pixel size `{w, h}` of path `i` as `image()` draws it, read by the host from the image's header when it saves it (`host/imagesize.ts`: PNG, JPEG, GIF, WebP; a JPEG whose EXIF orientation turns it a quarter, 5–8, has w and h swapped). It is `null` when the header can't be read. Inside the host an item keeps one `{path, size}` list (`imageFiles`); `toWire()` splits it into these arrays.
- The mod draws each thumbnail at that aspect ratio from the first frame (`cards.js` `images()`), within 320 × 320 points and 60 % of the column, never enlarged. A row with images then has its final height when it first appears, so the rows above it never jump. The size also goes to the viewer when a thumbnail is enlarged.
- The composer's images carry theirs too: `clipboard_image` and `attach_image` answer `{path, size}`, the size read from the attachment's bytes. A chip keeps its fixed 64 × 48 box (the composer's height doesn't wait on the host's answer), so its size only goes to the viewer when the chip is enlarged. A message sent with chips gets sizes as any user item does, from the images the host saved for it.
- The mod can't read raster files itself (the manifest grants no `fs.read`). An image without a size (a `null`, or a host older than v3.7) gets a 16:10 box as wide as a thumbnail may be, and the viewer opens it at a 1600 × 1000 guess. SVGs (mermaid blocks) are still sized by the mod, from the file's `viewBox`.

## v3.8: several skills per message

- A user item names its skills as `skills`, in the order typed; before, one as `skill`. `text` is what the person wrote after all of them. The host still sends the first as `skill`, so a mod older than v3.8 shows one pill instead of none; it drops the others, and nothing else changes for it. A mod at v3.8 reads `skills` and falls back to `skill` from an older host (`util.js` `skillsOf`).
- Not additive for an old mod: a message with several skills shows only its first there. Mod and host ship together (the installer updates both), so this lasts only while an old mod still runs against a newer host, until the app reloads it.
- `send` takes any number of leading skill commands (`/a /b text`). The core splits them once, by the chat's `skill` commands, and the adapter gets that split with the message (`Prompt.lead`, providers/types.ts): what the timeline shows and what the agent runs are the same skills. A skill named twice runs once.
- How each agent gets them is under **Skills** in "Item (timeline)". A Pi skill whose file Pi doesn't give or can't be read refuses the message (`send` fails, the item goes): it is never sent without it.

## v3.9: a restart keeps the conversation (additive)

### ChatState

```ts
historyPending: boolean;   // the agent is starting on a session whose history isn't in the timeline yet
```

- **The host.** `true` from the moment the host starts (a client can connect before it has the session) until the history is in: the snapshot that carries the history also carries `false`, so a client never sees it end ahead of the history. It ends without a history too: a new chat with no session, a failed `get_messages` (the warning says why), a conflict, an agent that exits or fails to start.
- **The mod.** A snapshot with `historyPending` while the chat already shows a conversation (a restarted host: an update's restart, `healHost`, `/reload` on an outdated host) keeps the items on screen and takes only the state (`Store.held`). Patches meanwhile change only the state: the new host's item ids are its own. The next snapshot without it replaces the items. A chat that shows nothing yet takes the empty timeline as before.
- **Large sessions.** Pi's `get_messages` answers the whole session on one line, which for a long one is over the 8 MiB record cap. The host frames Pi's output up to 64 MiB (`MAX_REPLY_BYTES`, framing.ts, as for Codex and Antigravity). An event over 8 MiB is still dropped as before.
- **Pins.** A chat is in Herdr's agents list as its host's terminal, and a pin ends with its terminal. The mod remembers whether its host was pinned and pins the next host it gets (`keepPin`, main.js), however the old one ended.

## v3.10: an update restarts the chats as they are opened (no wire change)

- **Why.** Restarting every chat at once started every chat's agent at once. With 13 chats, Pi took 7–30 s to be ready (each loads the person's extensions), past the host's 10 s "taking a long time to start" warning, and the machine's load froze the app for seconds. A chat nobody looks at doesn't need the new code until it's opened.
- **The rule** (`mods/chat/update.js` `due`): asked for every chat (the question's Update), a chat restarts once it is quiet **and** its tab is the one showing. Asked for this chat (its bar's Restart, `/reload`): once quiet, on screen or not. Only chats the person opens start an agent, one at a time.
- **An old host meanwhile.** It keeps running the version it started with, which the install may have removed (it keeps two): the host is one bundled file, loaded whole at start (highlight.js and beautiful-mermaid included), and reads nothing of its folder after that.

## v3.11: usage limits, and hiding the cost or the limits (additive)

### ChatState

```ts
limits: { id: string;            // the agent's name for the window: "five_hour", "seven_day", "primary"… (the chat never reads it)
          label: string;         // what the chat shows: "5h", "week"
          usedPercent: number;   // can pass 100: usage that legitimately ran past the cap
          resetsAt: number | null }[]   // when the window starts over (ms since the epoch)
      | null;                    // null: none reported yet (or the agent reports none)
```

- **The host.** The account's usage limits as the agent last reported them; each report replaces the last whole (a `limits` event; an empty one clears them). They are the account's, not the session's: a session change (`/new`, `/resume`) keeps them, as it keeps the statuses. An agent start (`Chat.start`: back from `/tui` or `/login`, a restart after an exit) clears them, since the agent may come back on another account; its next response reports them again.
  - Claude Code: every `rate_limit_event`'s `rate_limit_info.unifiedWindows` (`five_hour`, `seven_day`, `seven_day_overage_included`, in that order; any other after them, by name). Claude Code sends one when a window's rounded percentage, reset, status or threshold moves, after the first response carrying the headers. A record without `unifiedWindows` (an API key, Bedrock or Vertex; a Claude Code before them), or with windows none of which has a numeric `utilization`, keeps the last report; an empty `unifiedWindows` (the account tracks none) clears it. A `rejected` status still adds the warning notice.
  - Codex: `account/rateLimits/updated`'s `primary` and `secondary`, labelled by `windowDurationMins` (under a day in hours, 7 days `week`, else days). Only the account's own bucket (`limitId` `codex` or none): another bucket (a per-model one, `limitName`) is ignored, so it can't replace the account's numbers under the same labels. They used to be the `codex-limits` status, which a mod never showed: Codex has no extension UI.
  - Pi: none. It has no limits of its own, and no Pi or provider contract reports them. No chip.
  - Antigravity, omp, Devin and any other ACP agent: none (ACP has no usage report). No chip.
- **The mod.** A chip after the context meter, at the full tier only, for the windows whose `resetsAt` hasn't passed (one that has is gone at the next redraw: its number is the old window's): two as `5h 12% · week 57%` when they fit after the chips before it (`chrome.js` `fitLimits`): the first two, or the first and the most used one when that isn't among them (a third window at 95 % is never hidden). Else the most used alone, else no chip. Dim, amber past 75 %, red past 90 % of the most used window (the ring's colours; it is always one of those shown). The limits and the statuses fit inside the same right-hand reserve (`FOOTER_RESERVE`), so a chip that doesn't fit is dropped, not clipped. Its tooltip says where the numbers come from and when each window starts over: `Usage limits from Claude Code · 5h: 12% used, resets 14:32 · week: 57% used, resets Fri 10:00`. `footerChips` (the dump) has `limits` only when the chip is drawn, and `footerLimits` has its `{text, tip}`.
- **A narrow footer.** The limits go first: two windows, then the most used one, then none (they also go below the full tier). Then the cost (gone at md), and the context meter last (a bare ring from sm). Extension statuses take what's left after all of them, and a chip added before the limits (PR #81's prompt-cache countdown) adds its width to what they must fit after (`chrome.js` `chipsW`).
- **Hiding the cost or the limits.** The person's settings.json `"cost": false` hides the cost: the footer's chip and tooltip, and each run's footer row (`main.js` `costShown()`). `"limits": false` hides the limits chip (`limitsShown()`; none before the settings are read, so a restored chat's chip doesn't flash). Both come from the config the chat already reads (`update.js` `Updater.cfg`, `connection.js` `readConfig`: when the chat opens and on each host welcome). Mod only, no wire change.

## v3.12: the sender of a user message

- **The host decides it, once** (`host/sender.ts` `senderOf`, applied by the timeline as it adds a user item, live and from `history()`). A user item's `from` is set when the message is not the person's:
  - an `hc send` sender: the `<hc from="…">` envelope's, whichever way the message came (the host's terminal, an extension, the agent's history);
  - the sender the adapter names for a message the agent's own route brought in (`user_message.from`; `source: "extension"`): `"an extension"` for a Pi extension's `sendUserMessage` (the only user message nobody sent that Pi's RPC mode has) and a Codex sub-thread's, `"a background task"` for Claude Code's `<task-notification>` wake-up.
  Without `from`, the person sent it (`composer`, `queued`, `external`: an `hc send` without an envelope, text typed in the agent's TUI, a send the chat stopped tracking). An echo the chat didn't send and the adapter doesn't name is `external`, not another agent's.
- **History.** Pi's session stores no sender on a user message, so after a reload an extension's message shows as the person's (a bubble); an `hc` report keeps its sender (its envelope is in the text). Codex's history keeps a sub-thread's.
- **The envelope never reaches a client.** The host strips `<hc …>…</hc>` from a user item's `text`, and from queued texts (`queue.steering`, `queue.followUp`, the sender in `…From`).
- **The mod follows one rule** (`cards.js` `user()`): a user item with `from` is a report card ("from t7 review", "from an extension"), folded to its first lines when long, its text one view per paragraph, with copy but not Edit and resend; else a bubble. The mod parses no message text. Before v3.12 a host sent extension messages without `from` (bubbles) and could send an `hc` envelope in `text`; a v3.12 mod shows such an envelope as text.
- **`hc read`.** The transcript prints a user line with a sender as `> [t7 review] text`.

## v3.13: in-process provider switching and `rateLimit` (additive)

### ChatState

```ts
rateLimit: { provider: string; window?: string; resetAt?: number | null; message: string } | null;
```

- Set when the active adapter reports a rate-limit or quota-exhaustion condition (`claude` `rate_limit_event` rejected / 429 / overloaded, `codex` `usageLimitExceeded` / 429, `acp` 429 / `RESOURCE_EXHAUSTED`). Cleared on a successful new turn or on `switch_provider`.

### Ops

| op | args | data | notes |
|---|---|---|---|
| `switch_provider` | `provider`, `model?`, `thinking?`, `mode?`, `continueNow?` | `{provider, checkpointPrepared, checkpointPath}` | Refused while `phase` is `"working"`, `"compacting"`, or `"handoff"`. Lazily prepares a redacted `.md` transcript under `<stateDir>/handoffs/<chat>.md` and a bounded `<conversation-checkpoint>` (delivered via `--append-system-prompt-file` on Claude, `developerInstructions` on Codex `thread/start`, and hidden first-turn prefix on ACP without mutating timeline user items). Boots the new adapter and rolls back cleanly if startup fails. Updates `<stateDir>/chats/<chat>.segments.json`, `<stateDir>/chats/<chat>.json`, OSC 7501 `app=`, `Timeline.tools`, `capabilities`, `commands`, and `ChatState`. |

## v3.14: the Pinned card (additive)

One short Markdown poster per chat, plus pinned messages; the person and the agent both write them. The host keeps
them in `<stateDir>/pins/<chat>.json` (0600, this PC only; host/pins.ts) and is their one writer: the mod and the
agent's `herdr-chat pin` (host/pincli.ts) both go through the ops below.

### ChatState

```ts
pins: {
  poster: string; rev: number;
  edited: { by: "you" | "agent"; at: number; lines: number } | null; // the footer
  undo: boolean;          // the agent's last edit can be taken back
  marks: string[];        // lines the agent changed since the person last opened the card
  unseen: number;         // the agent's changes since then (the tab's count)
  pins: { id; text; author; by: "you" | "agent"; at; ts: number | null; item?: string }[]; // newest first
  waiting: number;        // agent edits held while the person types
} | null;                 // null: no state dir. A mod meeting an older host (no `pins`) shows no tab and no Pin button
```

### Ops

| op | args | reply | notes |
|---|---|---|---|
| `pins` | | the `pins` state | from a client other than the mod, the agent was shown this rev: it is kept for the agent's write |
| `pin_poster` | `text` (the whole poster) or `append` (a line); `rev`: the rev the writer's text started from (needed with `text`) | `pins` + `queued` | merges line by line against `rev` (a clash keeps both lines, the person's first). The person's later saves don't count against their own buffer. An agent `rev` no longer kept is refused (read again); the revs the agent was shown are kept for its last 20 reads, any other for the last 30 saves. An agent write within 2.5 s of the person's last keystroke waits (`queued`, `waiting`) and lands once they stop |
| `pin_check` | `line` (a line of the poster, from 0), `rev` (the poster the person saw), `done` | `pins` + `line` | the mod only: a press on a box. Not a write of the text: when that line is no longer as it was at `rev` (the agent changed it, or lines alike leave open which one it was), nothing is checked and `line` is `null`, and the mod says the line changed and shows the poster as it now is. A change of another line doesn't matter; `line` is where the box is now. Waiting agent edits land first. It does not count as typing, and leaves `edited` as it was: the agent's last edit can still be taken back, the mark staying on the restored line |
| `pin_undo` | | `pins` | the mod only: takes back the agent's last edit, keeping the person's lines since |
| `pin_seen` | | `pins` | the mod only: the person opened the card: clears `marks` and `unseen` |
| `pin_message` | `item` (a timeline id), or `text` (words from a message: the latest that has them), or `last: true` (the agent's last answer) | `pins` | a snapshot of the text, its author and time; `item` is relinked by text after a restart or compaction |
| `pin_remove` | `pin` | `pins` | |

Who wrote is the connection's, never an argument: only the mod's own connection (hello `client: "mod"`) is the person;
every other client (`herdr-chat pin`, `herdr-chat-host op`) is the agent. The agent runs as the same OS user and can read
the registry's token, so this holds against the agent's tools, not against code written to forge the mod's hello.

### The agent's side

- The host sets `HERDR_CHAT_ID` and `HERDR_CHAT_STATE_DIR`, which every agent inherits; `bin/herdr-chat pin`
  (`read`, `write`, `append`, `message`, `unpin`, `json`, `help`) finds the chat by them.
- After a prompt the host adds `<chat-poster rev="N" sig="S">…</chat-poster>`: the line that names the command by its
  full path, the poster and the pinned messages. Sent on a host's first prompt, after a compaction or a new session,
  and when the person changed the poster or the pins; never for a slash command, never for the agent's own change,
  and never on its own: the person's edits don't wake the agent.
- `S` signs the rev, the exact text of the tail and the message before it (HMAC-SHA256) with the chat's own key, kept in the pins file and never
  on the wire. The key is not sent to the agent, but the agent runs as the same OS user and can read the pins file, so
  this holds against what the agent sends and the messages it writes, not against code that reads that file. The timeline drops only the last block of a user message, running to its very end, whose `S` matches its
  text, so nothing the agent or a message (an `hc send` from another agent) writes can hide other text from the person.
- `write` needs `--rev`, the rev the agent read (the tail's or `herdr-chat pin`'s).

### A pins file that is there but can't be used

- **It can't be read now** (no permission, a disk error). It is never renamed or written over. The host tries it again
  before each save, op and prompt. Until it can: `pins` is an empty poster with `rev: -1`, a change of the poster, a new
  pin, `pin_ask` and an agent's `pins` are errors that say why, and the agent gets no tail. A question an agent waits for
  is asked and answered as ever, kept in memory only. Then the file's poster, pins and history are back, with those
  questions beside its own. A write from `rev: -1` stays refused: its writer never saw the poster.
- **Its content is broken** (no JSON object; an empty file too). It is renamed to `<chat>.json.broken-<time>-<random>`
  beside itself, and the pin starts empty. If it can't be renamed, it is as one that can't be read.
- The person hears of either once, by a `warning` notice of the host (the second with the new name); the log has it too.

## v3.15: pictures in an answer (additive)

A Markdown image in an assistant message is a block of its own, where the agent wrote it:

```ts
| { type: "image"; alt: string; name: string; // name: the file's, for the fallback
    text: string;                             // a Markdown link to the source: what a mod from before v3.15 draws
    path?: string; size?: { w: number; h: number }; // the host's copy, when it can be shown
    error?: string }                          // else why not ("file not found", …)
```

- **The host** (host/mdimages.ts finds them, host/pictures.ts checks and copies) takes an absolute path, `~/`,
  `file://`, or one relative to the chat's folder; spaces are fine. Syntax inside code stays text. In a table the cell
  gets a link and the picture follows the table. A half-written image is held back while the answer streams.
- **Never the web:** an `http(s)` picture becomes a link, and nothing is requested.  Reference images and HTML media are escaped, so no view can load them either. `data:`, other schemes and
  network paths (`//host`, `/net/`) aren't read.
- **The answer is untrusted:** only a regular file whose content is a PNG, JPEG, WebP or GIF, within the limits below.
- **Kept:** the copy goes to `<stateDir>/pictures/`, so a reopened chat shows it when the original has changed or gone.
  Nothing removes these copies yet.
- **The mod** draws `path` (click: enlarge), else `name` and `error`. An older host sends Markdown, which a v3.15 mod
  draws as before; an older mod draws `text`.

| what | limit |
|---|---|
| a file | 20 MB, 16384 px a side, 120 M pixels over all frames |
| pictures in one message | 20 (the rest are links) |

## v3.16: a call with no result (additive)

`noResult: true` on a tool item, always with `status: "error"`: the call ended with no result (Stop, a crash, or the
agent sent none), so the tool reported no error. The mod shows it grey and doesn't count it as failed; an older mod
shows an error, as before. A result that comes late clears it.

Claude's server tools (the advisor, web search, a connector's: `server_tool_use`, `mcp_tool_use`) are tool items like
any other. Their result is a `*_tool_result` block in the assistant's own message. `encrypted_content` never leaves
the adapter.

## v3.17: restart in place, and files the agent sends (additive)

- **`restart`** (op): the host checks that the host `config.json` names runs (`build`), answers, says `bye {reason: "restart"}`,
  stops its agent and replaces its own program with it (`execve`, `host/restart.ts`). The pid and the terminal stay, so
  the sub-agents started from the chat live on (`hc` ends them when their parent's program ends) and their reports
  still arrive; what is typed meanwhile waits in the terminal. The registry keeps the pid with no port until the new
  host listens, with a new token. Refused while the agent works, a question is open or a message is queued.
- **`welcome.host.restarts: true`**: this host can (never on Windows). The chat then updates a host that way (v3.5), and a
  live sub-agent no longer holds the update back unless a background task runs too. An older host gets
  `shutdown` and a new host, as before, with the older rule. A new host is known by its `startedAt`: its pid may be the same.
- **Files Claude sends** (its `SendUserFile` tool) are an assistant message after the tool's call: the caption, each
  picture as a v3.15 image, any other file as a link. A call that failed adds nothing.

## v3.18: the pin keeps every question (additive)

A question an agent asks is kept with the chat's pins, with its answer, until it is closed: also after a restart.
A question is a dialog of any `method` but `permission`: `questions`, `select`, `confirm`, `input`, `editor`.
Permission cards, and what an agent asks while it starts, are dialogs as before and never kept.
The agent can also leave a question it doesn't wait for (`herdr-chat pin ask`).

### ChatState

```ts
pins.questions: {                 // newest first. Missing: an older host, so no Questions tab, and the card as before
  id: string;                     // "q-…": the host's own. Never the adapter's id, which repeats after a restart
  asked: "wait" | "pin";          // the agent waited for the answer, or left it with `pin ask`
  kind: "questions" | "select" | "confirm" | "input" | "editor";
  title: string; message?: string; options?: string[]; placeholder?: string; prefill?: string; timeoutAt?: number;
  questions?: Question[];         // kind "questions" (as in the dialog): the parts, answered whole
  at: number;                     // when it was asked
  item?: string;                  // the message before it, for "Show in chat"; relinked by its text, as a pin's is
  state: "waiting"                // the agent waits
       | "open"                   // nobody waits: left with `pin ask`, or the agent stopped waiting (`ended`)
       | "answered"               // see `delivery`
       | "declined"               // the person said no
       | "withdrawn";             // the agent took back its `pin ask`
  ended?: "restart" | "stopped" | "turn" | "timeout" | "agent";
                                  // asked "wait", no longer waiting: the agent's program or the host stopped, the person
                                  // pressed Stop, the turn ended, time ran out, or the agent took the question back
  earlier: boolean;               // asked in another session than the one open now: no answer is sent
  closed: boolean;                // closed in the chat only (`pin_close`): the agent still waits
  private: boolean;               // the answer is never stored (below)
  answer?: { answers: Record<string, string | string[]> } | { value: string } | { confirmed: boolean }; // the last one; missing: `private`, or edited in the queue
  delivery?: "sending" | "delivered" | "undelivered";  // state "answered"
  closedAt?: number;              // answered and delivered, declined or withdrawn
}[]
```

- `state.dialog` is the first dialog that isn't `closed`. `dialogsPending` counts them all, and the terminal stays
  `blocked` while one is open. A question's `dialog.id` is its `pins.questions` id: the card in the chat and the one in
  the pin are the same question.
- Kept: every question that is `waiting`, `open`, or answered but not `delivered`; of the rest the newest 50.
- `delivery`: an answer to a waiting agent is `delivered` when its adapter took it. One that goes as a message is
  `sending` until the agent shows that it has it: its echo of the message (Claude Code, Codex, Pi), or for an agent
  without one (Antigravity, omp, Devin) the first output of that run or a turn that ends well. Rejected, stopped,
  deleted from the queue, or cut off by a restart: `undelivered`. The host never sends one again by itself.
- **Which session.** A question remembers the provider and the session it was asked in. It is the same session when the
  ids are the same, or the files where an id is missing (Claude Code: the files first). Two missing ones are never the
  same, and what can't be told is another session (`earlier`). Looked at right before the answer goes out, also for one
  that waited in the queue. Back in that session (/resume), the question can be answered again.
- **`private`:** the answer to an `input`, an `editor`, an MCP server's form or a question Codex marks secret can be a
  password. It is in no pins file and no log, and `answer` is never set. In time, it goes to the agent and nowhere else.
  Too late, it goes as a message like any other, so it stands in the chat; undelivered, the person writes it again.
- **A pins file that can't be written** (a full disk, no permission; the log says why). What an agent waits for always
  works: a new question is a dialog with the adapter's id and not in `pins.questions`, and an answer, "Don't answer" and
  Stop do what they do. What would go as a message, `pin_decline` of a question nobody waits for, `pin_ask` and
  `pin_withdraw` are an error that says why, and nothing is sent or changed. A `questions` that is no list counts as none.
- The questions belong to the chat, as the poster does: the same session opened in another chat (`take_over`) has none of them.
- No state dir (`pins: null`): questions are dialogs as before, with the adapter's id.

### Ops

Each names a question by `question`, its id (`id` is the request's own).

| op | args | reply | notes |
|---|---|---|---|
| `pin_answer` | `answers: { question, late?, change?, again?, and one of answers / value / confirmed }[]` | `pins` + `results` | the mod only. What can be sent, is: a waiting agent gets its answer at once; the others go together as ONE message. A malformed list is an error and nothing is sent |
| `pin_decline` | `question` | `pins` | the mod only: "Don't answer". A waiting agent hears no and goes on (what `cancelled: true` does). Else the question closes, and the agent is told with its next prompt, without being woken |
| `pin_close` | `question`, `closed?` (default true) | `pins` | the mod only: closes a waiting question in the chat, not in the pin; `closed: false` shows it there again |
| `pin_ask` | `text`, or `questions: { question, header?, options?: (string \| { label, description?, recommended? })[], multiSelect? }[]` | `pins` + `question` (its id) | the agent only. At most 50 open ones, 16 KB each. Counts in `unseen` |
| `pin_withdraw` | `question` | `pins` | the agent only: its own open `pin_ask`, from this session. One it waited for, or one that is answered, stays |

In `pin_answer`:
- **`late: true`: the person saw that the agent no longer waits and that the answer goes into the chat as a message.**
  Needed whenever an answer to a question with `asked: "wait"` would go as a message. A question can end between the
  last drawing and the press: without `late`, that one is refused with `too_late` and nothing of it is sent.
- `change: true` answers a question again that is `delivered` or `declined`. It goes as a message that says it replaces
  the earlier answer.
- `again: true` (instead of an answer) sends the kept answer of an `undelivered` one again.

`results`, one per entry: `{ question, result, why? }`. `why` is a sentence for the person.

| result | meaning | the typed text |
|---|---|---|
| `answered` | a waiting agent has it | done |
| `sent` | on its way as a message; `delivery` tells the rest | done |
| `too_late` | the agent stopped waiting and `late` wasn't set | keep it, show the warning; a new press sends it with `late` |
| `earlier` | asked in another session | keep it |
| `closed` | answered already (in the chat, or on its way), declined or withdrawn, and no `change` | drop it |
| `undelivered` | it could not go now (the session is open in the terminal UI, …) | kept with the question when that has an `answer`; else keep it |

`dialog_answer` on a question goes through the same record: an answer in the chat and one in the pin at the same moment
reach the agent once, and the second is an error ("no longer open"; "too late" when the agent stopped waiting, with
the way out: the Pinned card, or the chat while the screen doesn't show the pin's questions).
`cancelled: true` is `pin_decline`. Only the mod can answer a question; `permission` takes any client, as before.

**In the queue.** An answer that waits there keeps its question. Moved or sent now: still its answer. Deleted, or
Stop: `undelivered`, and its text does not go to the composer (it is with the question). `queue_edit` gives the text
back with `questions: string[]`, the questions it answers, now `undelivered`; the mod's `send` can pass those `questions`
along, and the edited message then counts as their answer. With another text than `queue_edit` gave, the host can't tell
what the answer is now: the question is `answered` without an `answer`, and undelivered, `again` is refused
(`undelivered`, "write it again") as for a `private` one. The words of an edited one are the person's own: Stop gives
them back to the composer like any other queued message (`abort`'s `restored`).

### The agent's side

- `herdr-chat pin ask "<question>" [--option <label>]… [--many]`, or `pin ask --json` with the `questions` list on
  stdin; `herdr-chat pin withdraw <id>`; `herdr-chat pin` lists the open ones with their ids.
- The tail (v3.14) also goes out for a question that is open in this session and nobody waits for, and once for one the
  person declined. Closed ones aren't repeated. With an empty poster, no pins and none of those, nothing is added.
- **The start note** tells an agent about `pin ask` and `pin withdraw` while the pin is still empty. Claude Code gets it
  with `--append-system-prompt-file` at every start, Codex as `developerInstructions` when a thread starts, resumes or
  forks. Those replace the person's own `developer_instructions`, so the host reads theirs (`config/read`) and sends
  them along, first; if they can't be read, the note stays out. Pi, Antigravity, omp and Devin get it as one line at
  the END of the first message of a new or forked session (Pi: the message's last line, after an empty one; the ACP
  agents: a text block of its own right behind the message's); a first message that is a command goes without it, and
  the next one carries it. The chat never shows it: it hides exactly today's words, so a reworded note would show the
  old one in chats begun before.
- **Only with a screen that shows them.** All of this waits until the installed chat screen can show the pin's
  questions. It says so in its own `mods/chat/mod.json`: `"pin_questions": true`. **The version of the chat mod that
  draws the pin's questions has to bring exactly that field, and no version before it.** The host reads the file from the
  app home each time, so a host that runs already notices a new install. Anything else (no field, another value, no
  file, a broken one, no app home) is a no. Then: no start note, `pin_ask` is an error ("The pin can't show questions yet: ask in the
  chat.") and keeps nothing, the tail has no lines about questions, and `pins` gives the agent `questions: []`. What an agent
  waits for is asked and kept as ever, and the mod gets all of it. Once the screen can: the tail has the open ones with
  the next message; Claude Code and Codex get the note when they start or open a conversation next, the others with the
  next message of a conversation that began in this host without it (one that is resumed gets none).
- Claude Code records its system prompt with the conversation and replays that on a resume, so one begun before v3.18 gets
  no note until it is compacted.
